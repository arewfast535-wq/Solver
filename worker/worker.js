// Solver worker for the iOS Safari userscript.
// Deploy free on Cloudflare Workers. Bind the stats D1 database as DB to
// record anonymous usage events into the shared statistics table.
// Secrets (Settings -> Variables):
//   OPENROUTER_API_KEY optional, free promo model until Dec 16 10:59 MSK
//   KADO_KEYS          optional free fallbacks, comma-separated (daily quota each)
//   KADO_API_KEY       optional single free fallback key
//   PACKET_API_KEY     optional free text fallback (until Dec 16)
//   VAAYA_API_KEY      optional free fallback
//   EXA_API_KEY        optional web-search key
//   SOLVER_TOKEN       optional shared token; the script must send it in X-Solver-Token

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Solver-Token',
  'Access-Control-Max-Age': '86400'
};

let lastKeyIndex = -1;
let orDownUntil = 0;
let kadoCursor = 0;
const kadoDownUntilArr = [];
let lastUsage = { prompt: 0, completion: 0, total: 0 };

function captureUsage(data) {
  const u = (data && data.usage) || {};
  lastUsage.prompt = u.prompt_tokens || 0;
  lastUsage.completion = u.completion_tokens || 0;
  lastUsage.total = u.total_tokens || (lastUsage.prompt + lastUsage.completion);
}
// Per-IP + per-install rate limit (per-isolate; good enough as abuse brake).
// The IP ceiling is high enough for a whole school Wi-Fi class behind one NAT,
// while the install ceiling still stops one script from looping requests.
const hits = new Map();
const installHits = new Map();
const IP_RATE_LIMIT = 120;
const INSTALL_RATE_LIMIT = 20;
function hitLimit(map, key, limit, now) {
  if (map.size > 4096) {
    for (const [k, arr] of map.entries()) {
      if (!(arr || []).some(t => now - t < 60000)) map.delete(k);
    }
  }
  const arr = (map.get(key) || []).filter(t => now - t < 60000);
  if (arr.length >= limit) return false;
  arr.push(now);
  map.set(key, arr);
  return true;
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json' }, CORS)
  });
}

function balancedObject(cleaned, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) return cleaned.slice(start, i + 1);
    }
  }
  return null;
}

function extractJson(raw) {
  const cleaned = String(raw || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const candidates = [];
  let from = 0;
  while (true) {
    const start = cleaned.indexOf('{', from);
    if (start < 0) break;
    const candidate = balancedObject(cleaned, start);
    if (candidate) {
      try { candidates.push(JSON.parse(candidate)); } catch { /* keep scanning */ }
    }
    from = start + 1;
  }
  if (!candidates.length) return null;
  return candidates.find(o => o && (typeof o.index === 'number' || o.text || o.letter)) || candidates[0];
}

async function callVaayaModel(env, messages, maxTokens, model, code) {
  const key = (env.VAAYA_API_KEY || '').trim();
  if (!key) throw new Error('No fallback key configured');
  const body = JSON.stringify({
    model,
    messages,
    stream: false,
    thinking: { type: 'disabled' },
    temperature: 0.2,
    max_tokens: maxTokens || 500
  });
  let lastError = 'Fallback failed';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch('https://vaaya.ai/api/llm/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body
      });
      const text = await resp.text();
      if (resp.ok) {
        const data = JSON.parse(text);
        captureUsage(data);
        const content = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || '';
        const parsed = extractJson(content);
        if (!parsed) throw new Error('Empty fallback answer');
        lastKeyIndex = code;
        return parsed;
      }
      lastError = 'Fallback error ' + resp.status;
      break;
    } catch (e) {
      lastError = 'Fallback network error';
    }
  }
  throw new Error(lastError);
}

// Benchmark (61 school questions): DeepSeek text 60/61 @ ~1.1s median;
// GPT-OSS-120B also 60/61 but ~2.4s and 2x tokens — failure-path retry only.
async function callVaaya(env, messages, maxTokens) {
  try {
    return await callVaayaModel(env, messages, maxTokens, 'deepseek/deepseek-v4-flash:free', 91);
  } catch (e) {
    try {
      return await callVaayaModel(env, messages, maxTokens, 'openai/gpt-oss-120b:free', 94);
    } catch (_) {
      throw e;
    }
  }
}

// Packet.ai free period ends Dec 16, 2026 (UTC); after that it is skipped.
const PACKET_UNTIL_MS = Date.parse('2026-12-17T00:00:00Z');

// OpenRouter free promo (Muse Ember) ends Dec 16, 2026 10:59 MSK = 07:59 UTC.
const OR_UNTIL_MS = Date.parse('2026-12-16T07:59:00Z');

async function callOpenRouter(env, messages, maxTokens) {
  const key = (env.OPENROUTER_API_KEY || '').trim();
  if (!key) throw new Error('No openrouter key configured');
  if (Date.now() < orDownUntil) throw new Error('OpenRouter quota exhausted');
  const body = JSON.stringify({
    model: 'meta/muse-ember-1.1:free',
    messages,
    stream: false,
    temperature: 0.2,
    // Reasoning models can burn the whole budget before answering.
    max_tokens: Math.max(maxTokens || 500, 1200)
  });
  const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + key,
      'X-Title': 'Solver iOS'
    },
    body
  });
  const text = await resp.text();
  if (!resp.ok) {
    if (resp.status === 429) {
      orDownUntil = /daily|allowance|limit/i.test(text)
        ? Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1)
        : Date.now() + 5 * 60 * 1000;
    }
    throw new Error('OpenRouter error ' + resp.status);
  }
  const data = JSON.parse(text);
  captureUsage(data);
  const content = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || '';
  const parsed = extractJson(content);
  if (!parsed) throw new Error('Empty openrouter answer');
  lastKeyIndex = 93;
  return parsed;
}

function kadoKeysOf(env) {
  const raw = [env.KADO_KEYS || '', env.KADO_API_KEY || ''].join(',');
  return [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))];
}

async function callKadoOnce(env, key, messages, maxTokens, installId, statusOut) {
  const hashBuf = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(String(installId || 'ios-anon'))
  );
  const safetyId = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
  const body = JSON.stringify({
    model: 'kado',
    messages,
    stream: false,
    temperature: 0.2,
    max_tokens: maxTokens || 500,
    safety_identifier: safetyId
  });
  const resp = await fetch('https://api.kado.so/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body
  });
  const text = await resp.text();
  if (!resp.ok) {
    statusOut.status = resp.status;
    statusOut.daily = /daily|allowance/i.test(text);
    throw new Error('Kado error ' + resp.status);
  }
  const data = JSON.parse(text);
  captureUsage(data);
  const content = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || '';
  const parsed = extractJson(content);
  if (!parsed) throw new Error('Empty kado answer');
  lastKeyIndex = 92;
  return parsed;
}

// Rotate across Kado workspaces: each key has its own daily quota, and a
// key that hits it is skipped until the UTC reset.
async function callKado(env, messages, maxTokens, installId) {
  const keys = kadoKeysOf(env);
  if (!keys.length) throw new Error('No kado key configured');
  let lastError = 'Kado fallback failed';
  for (let offset = 0; offset < keys.length; offset++) {
    const idx = (kadoCursor + offset) % keys.length;
    if (kadoDownUntilArr[idx] && Date.now() < kadoDownUntilArr[idx]) continue;
    const st = {};
    try {
      const parsed = await callKadoOnce(env, keys[idx], messages, maxTokens, installId, st);
      kadoCursor = (idx + 1) % keys.length;
      return parsed;
    } catch (e) {
      lastError = e.message;
      if (st.status === 429) {
        const d = new Date();
        kadoDownUntilArr[idx] = st.daily
          ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
          : Date.now() + 5 * 60 * 1000;
      }
    }
  }
  throw new Error(lastError);
}

async function callPacket(env, messages, maxTokens) {
  const key = (env.PACKET_API_KEY || '').trim();
  if (!key) throw new Error('No packet key configured');
  const body = JSON.stringify({
    model: 'deepseek-ai-deepseek-v4-1-flash-1017',
    messages,
    stream: false,
    thinking: { type: 'disabled' },
    temperature: 0.2,
    max_tokens: maxTokens || 500
  });
  let lastError = 'Packet fallback failed';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch('https://api.packet.ai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body
      });
      const text = await resp.text();
      if (resp.ok) {
        const data = JSON.parse(text);
        captureUsage(data);
        const content = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || '';
        const parsed = extractJson(content);
        if (!parsed) throw new Error('Empty packet answer');
        lastKeyIndex = 90;
        return parsed;
      }
      lastError = 'Packet error ' + resp.status;
      break;
    } catch (e) {
      lastError = 'Packet network error';
    }
  }
  throw new Error(lastError);
}

// iOS userscript gateway: forwards the solve request to the owner's stats
// worker (/api/gateway/solve), which routes through the server-side key pool
// (Gemini, Groq, DL.new, Vaaya) and never exposes keys to this worker.
// STATS_GATEWAY_URL is required; GATEWAY_TOKEN is the shared X-Gateway-Token secret.
function gatewayRequest(env, path, body) {
  // Prefer the Cloudflare service binding (Worker-to-Worker): same-zone
  // workers.dev fetches are blocked with error 1042. Fall back to the URL.
  const headers = { 'Content-Type': 'application/json' };
  if (env.GATEWAY_TOKEN) headers['X-Gateway-Token'] = env.GATEWAY_TOKEN;
  const init = { method: 'POST', headers, body: JSON.stringify(body) };
  if (env.STATS_GATEWAY && typeof env.STATS_GATEWAY.fetch === 'function') {
    return env.STATS_GATEWAY.fetch(new Request('https://gateway.internal' + path, init));
  }
  const base = (env.STATS_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('Gateway not configured');
  return fetch(base + path, init);
}

async function callPoolGateway(env, payload, searchText, maxTokens) {
  const body = {
    question: payload.question || '',
    options: Array.isArray(payload.options) ? payload.options : [],
    text: payload.text || '',
    thinking: payload.thinking || 'standard',
    searchText: searchText || '',
    maxTokens: maxTokens || 500,
    installId: payload.installId || 'ios-unknown',
    version: payload.version || 'ios-script'
  };
  const resp = await gatewayRequest(env, '/api/gateway/solve', body);
  const txt = await resp.text();
  if (!resp.ok) {
    let message = 'Gateway error ' + resp.status;
    let code = '';
    try {
      const j = JSON.parse(txt);
      if (j && typeof j.code === 'string') code = j.code;
      const e = j && (j.error || j.message);
      if (typeof e === 'string' && e) message = e;
      else if (e && typeof e.message === 'string' && e.message) message = e.message;
    } catch (_) { /* use generic status */ }
    const err = new Error(message);
    err.status = resp.status;
    err.code = code;
    throw err;
  }
  const data = JSON.parse(txt);
  if (data && data.error) throw new Error(data.error);
  if (!data || typeof data !== 'object') throw new Error('Gateway empty answer');
  const code = parseInt(resp.headers.get('X-Solver-Provider-Code') || '', 10);
  const u = data.usage || {};
  const meta = {
    code: isFinite(code) ? code : -1,
    usage: { prompt: u.prompt_tokens || 0, completion: u.completion_tokens || 0, total: u.total_tokens || 0 }
  };
  try {
    Object.defineProperty(data, '__meta', { value: meta, enumerable: false, configurable: true });
  } catch (_) { /* plain object fallback */ }
  lastKeyIndex = meta.code;
  lastUsage = meta.usage;
  return data;
}

async function callModel(env, messages, maxTokens, installId, payload, searchText) {
  // Server-side pool via stats worker is the primary path when configured.
  if ((env.STATS_GATEWAY || (env.STATS_GATEWAY_URL || '').trim()) && payload) {
    return await callPoolGateway(env, payload, searchText || '', maxTokens);
  }
  let lastError = 'No provider configured';
  // Fallbacks below use the legacy per-worker secrets; they stay only as a
  // safety net until the stats gateway is configured.
  if (kadoKeysOf(env).length) {
    try {
      return await callKado(env, messages, maxTokens, installId);
    } catch (e) { lastError = e.message; }
  }
  if ((env.VAAYA_API_KEY || '').trim()) return callVaaya(env, messages, maxTokens);
  throw new Error(lastError);
}

async function searchWeb(env, query) {
  if (!env.EXA_API_KEY || !query) return '';
  try {
    const resp = await fetch('https://api.exa.ai/search', {
      method: 'POST',
      headers: { 'x-api-key': env.EXA_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        numResults: 2,
        type: 'auto',
        contents: { highlights: true }
      })
    });
    if (!resp.ok) return '';
    const root = await resp.json();
    const results = root.results || [];
    return results.map(r => {
      const hl = (r.highlights || []).slice(0, 2).join('\n');
      return '- ' + (r.title || '') + '\n' + (hl || r.text || '').slice(0, 550);
    }).join('\n\n').slice(0, 1800);
  } catch {
    return '';
  }
}

function buildPrompt(payload, searchText) {
  const system =
    'You are an expert Ukrainian school tutor and a precise quiz solver. The user sends a question extracted from a test web page, ' +
    'plus all visible options in order. Reply with ONE valid JSON object only, no markdown. Put "solution" FIRST: ' +
    '{"solution":"step-by-step solution","index":0,"indexes":[0],"letters":["A"],"letter":"A","text":"exact correct answer text","confidence":0.9,"needs_search":false,"search_query":""}. ' +
    'STEP 1 — Read the question and EVERY option carefully, including signs, exponents, fractions, parentheses, negative numbers, decimal commas and Ukrainian letters. ' +
    'STEP 2 — Write a real solution in "solution" (2–6 short numbered steps; in Ukrainian if the test is Ukrainian; never guess). ' +
    'For math: show the actual calculation (common denominators, exponent rules, simplification, equation, domain check), verify by substitution and compare every option. ' +
    'For Ukrainian language: apply the exact spelling rule and check every word in every option (apostrophe, soft sign, doubled letters, straight-quote traps). ' +
    'STEP 3 — In a multiple-choice test there is always at least one correct option: never answer none/empty indexes. index is the 0-based position of the first correct option, or -1 only if there are no options / a typed answer is needed. ' +
    'letter is A for index 0, B for 1, C for 2, D for 3 (continue E,F,G,H). text is the exact correct answer text as shown in the options, or the text to type for open questions. ' +
    'Copy option texts EXACTLY. If SEVERAL options are correct, return indexes with ALL correct positions, letters with ALL their letters, and text with ALL correct texts joined by " • " — never only the first correct option. The question may say "кілька правильних відповідей". ' +
    'For matching tasks return every pair in text like "1-В. Листя • 2-А. Море" and letters like ["1-В","2-А"]. ' +
    'For any other task type do your best instead of refusing. ' +
    'needs_search: true only if you are genuinely unsure about a factual detail; then search_query is one short query. ' +
    'Use the page text only to identify the current question.';
  const userLines = [];
  if (payload.question) userLines.push('Question: ' + payload.question);
  if (Array.isArray(payload.options) && payload.options.length) {
    userLines.push('Options in order:');
    payload.options.forEach((o, i) => userLines.push((i + 1) + ') ' + o));
  }
  if (searchText) userLines.push('\nWeb search results:\n' + searchText);
  if (!searchText && payload.text) userLines.push('\nPage text (context):\n' + String(payload.text).slice(0, 2500));
  userLines.push('\nReturn the final JSON only.' + (searchText ? ' needs_search=false now.' : ''));
  return [
    { role: 'system', content: system },
    { role: 'user', content: userLines.join('\n') }
  ];
}

function validInstallId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(id);
}

// Canonical telemetry/access version for the iOS userscript. New scripts send
// `version: "0.5.2"`; old scripts didn't send a version at all and are grouped
// as `ios-script` (this is the row the owner can block to force an update).
function scriptVersionTag(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[^0-9a-z._-]/g, '').slice(0, 20);
  if (!s) return 'ios-script';
  if (s === 'ios-script' || s.startsWith('ios-')) return s;
  return 'ios-' + s;
}

const INTERNAL_DEVICE_RE = /24116RACCG|sdk_gphone|emulator|Android SDK built for|Android-x86_64|generic_x86|vbox86|goldfish|ranchu|AOSP on IA|Web \(Safari\)|Android \(browser\)/i;

function isInternalDevice(manufacturer, model) {
  const text = String(manufacturer || '') + ' ' + String(model || '');
  return INTERNAL_DEVICE_RE.test(text);
}

function deviceFromUA(ua) {
  const s = ua || '';
  const ios = s.match(/(?:iPhone|iPad).*?OS (\d+)[_.](\d+)/);
  if (ios) {
    return {
      manufacturer: 'Apple',
      model: s.includes('iPad') ? 'iPad (Safari)' : 'iPhone (Safari)',
      android: ios[1] + '.' + ios[2]
    };
  }
  const andr = s.match(/Android (\d+(?:\.\d+)?)/);
  if (andr) return { manufacturer: '', model: 'Android (browser)', android: andr[1] };
  return { manufacturer: '', model: 'Web (Safari)', android: '' };
}

// Best-effort write into the shared stats table (same D1 as the stats worker).
// Silently skipped when no DB binding is configured. Events are buffered per
// isolate and flushed in batches so iOS solving never waits for D1 per request.
const statsQueue = [];
let statsFlushInFlight = null;
let statsFlushTimer = null;
let statsFlushDirty = false;
const STATS_FLUSH_DELAY_MS = 500;
const STATS_QUEUE_MAX = 2000;

function statsEventBinds(e) {
  return [
    e.install_id, e.event, e.ts, e.country || '', e.manufacturer || '', e.model || '',
    e.android || '', e.app_version || '', e.mode || '', e.duration_ms || 0,
    (typeof e.confidence === 'number' ? e.confidence : null),
    e.search_used ? 1 : 0, e.error || '', (typeof e.key_index === 'number' ? e.key_index : -1),
    e.question || '', e.answer_text || '', e.tokens || 0, e.prompt_tokens || 0,
    e.completion_tokens || 0, e.options_count || 0,
    e.options_json || '', e.answer_letter || '', e.explanation || '',
    e.setting_key || '', e.setting_value || ''
  ];
}

async function insertStatsEvent(env, e) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      'INSERT INTO events (install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index,question,answer_text,tokens,prompt_tokens,completion_tokens,options_count,options_json,answer_letter,explanation,setting_key,setting_value) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(...statsEventBinds(e)).run();
  } catch (_) { /* stats must never break solving */ }
}

function flushStatsQueue(env) {
  if (statsFlushInFlight) return statsFlushInFlight;
  const task = (async () => {
    if (!env.DB) { statsQueue.length = 0; return; }
    while (statsQueue.length || statsFlushDirty) {
      statsFlushDirty = false;
      if (!statsQueue.length) break;
      const items = statsQueue.splice(0, Math.min(statsQueue.length, 80));
      try {
        const sql = 'INSERT INTO events (install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index,question,answer_text,tokens,prompt_tokens,completion_tokens,options_count,options_json,answer_letter,explanation,setting_key,setting_value) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)';
        const stmts = items.map(e => env.DB.prepare(sql).bind(...statsEventBinds(e)));
        if (typeof env.DB.batch === 'function') await env.DB.batch(stmts);
        else for (const st of stmts) await st.run();
      } catch (_) { /* stats must never break solving */ }
    }
  })().finally(() => {
    if (statsFlushInFlight === task) statsFlushInFlight = null;
  });
  statsFlushInFlight = task;
  return task;
}

function queueStatsEvent(env, e, ctx) {
  if (!env.DB) return;
  statsQueue.push(e);
  if (statsQueue.length > STATS_QUEUE_MAX) statsQueue.splice(0, statsQueue.length - STATS_QUEUE_MAX);
  if (statsFlushInFlight) {
    statsFlushDirty = true;
    return;
  }
  if (statsQueue.length >= 30) {
    const p = flushStatsQueue(env);
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p.catch(() => {}));
    else p.catch(() => {});
    return;
  }
  if (statsFlushTimer) return;
  const wait = new Promise(resolve => {
    statsFlushTimer = setTimeout(() => {
      statsFlushTimer = null;
      flushStatsQueue(env).catch(() => {}).finally(resolve);
    }, STATS_FLUSH_DELAY_MS);
  });
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(wait);
  else wait.catch(() => {});
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    if (env.SOLVER_TOKEN) {
      const given = request.headers.get('X-Solver-Token') || '';
      if (given !== env.SOLVER_TOKEN) return json({ error: 'Unauthorized' }, 401);
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const now = Date.now();
    if (!hitLimit(hits, ip, IP_RATE_LIMIT, now)) return json({ error: 'Too many requests, wait a minute' }, 429);

    let payload;
    try {
      payload = await request.json();
    } catch {
      return json({ error: 'Invalid JSON' }, 400);
    }
    if (!payload) {
      return json({ error: 'Invalid payload' }, 400);
    }

    const installId = validInstallId(payload.installId) ? payload.installId : 'ios-unknown';
    if (installId !== 'ios-unknown' && !hitLimit(installHits, installId, INSTALL_RATE_LIMIT, now)) {
      return json({ error: 'Too many requests, wait a minute' }, 429);
    }
    const scriptVersion = scriptVersionTag(payload.version || payload.appVersion);
    const dev = deviceFromUA(request.headers.get('User-Agent'));
    const country = request.headers.get('CF-IPCountry') || (request.cf && request.cf.country) || '';

    // Statistics pings from the script (install / daily open). Answer events
    // are recorded server-side below, after a real solve.
    const devInternal = isInternalDevice(dev.manufacturer, dev.model);
    if (new URL(request.url).pathname.endsWith('/event')) {
      if (payload.event !== 'install' && payload.event !== 'app_open') {
        return json({ error: 'invalid event' }, 400);
      }
      if (!devInternal) {
        queueStatsEvent(env, {
          install_id: installId, event: payload.event, ts: Date.now(), country,
          manufacturer: dev.manufacturer, model: dev.model, android: dev.android,
          app_version: scriptVersion
        }, ctx);
      }
      return json({ ok: true });
    }

    if (!payload.question && !payload.text) {
      return json({ error: 'No question provided' }, 400);
    }
    const startedMs = Date.now();
    let searchUsed = false;
    let answerMeta = { code: -1, usage: { prompt: 0, completion: 0, total: 0 } };
    const solvePayload = { question: payload.question || '', options: Array.isArray(payload.options) ? payload.options : [], text: payload.text || '', thinking: payload.thinking || 'standard', installId, version: scriptVersion };

    try {
      const thinkBudgets = { fast: [700, 900], standard: [900, 1300], deep: [1800, 2400] };
      const budget = thinkBudgets[payload.thinking] || thinkBudgets.standard;
      let answer = await callModel(env, buildPrompt(payload, ''), budget[0], installId, solvePayload, '');
      if (answer && answer.__meta) answerMeta = answer.__meta;
      else answerMeta = { code: lastKeyIndex, usage: lastUsage };
      // One optional verification round with web search, only when unsure.
      if (answer && answer.confidence < 0.75 && answer.needs_search) {
        let searchText = '';
        if (env.STATS_GATEWAY || (env.STATS_GATEWAY_URL || '').trim()) {
          // Search goes through the stats gateway pool (no EXA_API_KEY here).
          try {
            const sresp = await gatewayRequest(env, '/api/gateway/search', {
              query: answer.search_query || payload.question || '', numResults: 2,
              installId, version: scriptVersion
            });
            if (sresp.ok) {
              const sj = await sresp.json();
              const results = sj.results || [];
              searchText = results.map(r => {
                const hl = (r.highlights || []).slice(0, 2).join('\n');
                return '- ' + (r.title || '') + '\n' + (hl || r.text || '').slice(0, 550);
              }).join('\n\n').slice(0, 1800);
            }
          } catch { /* search is best-effort */ }
        } else if (env.EXA_API_KEY) {
          searchText = await searchWeb(env, answer.search_query || payload.question || '');
        }
        if (searchText) {
          searchUsed = true;
          const refined = await callModel(env, buildPrompt(payload, searchText), budget[1], installId, solvePayload, searchText);
          if (refined && (typeof refined.index === 'number' || refined.text)) {
            answer = refined;
            if (refined.__meta) answerMeta = refined.__meta;
            else answerMeta = { code: lastKeyIndex, usage: lastUsage };
          }
        }
      }
      const options = Array.isArray(payload.options) ? payload.options : [];
      const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
      let indexes = [];
      if (Array.isArray(answer.indexes)) {
        indexes = answer.indexes.filter(i => Number.isInteger(i) && i >= 0 && i < options.length);
      }
      if (!indexes.length && typeof answer.index === 'number' && answer.index >= 0 && answer.index < options.length) {
        indexes = [answer.index];
      }
      if (!indexes.length && answer.text) {
        const byText = options.findIndex(o => String(o).trim().toLowerCase() === String(answer.text || '').trim().toLowerCase());
        if (byText >= 0) indexes = [byText];
      }
      let letterOut = '';
      let textOut = '';
      if (indexes.length) {
        letterOut = indexes.map(i => letters[i]).join(', ');
        textOut = indexes.map(i => options[i]).join(' • ');
      } else {
        letterOut = Array.isArray(answer.letters) && answer.letters.length
          ? answer.letters.join(', ')
          : (answer.letter || '');
        textOut = answer.text || '';
      }
      const result = {
        index: indexes.length ? indexes[0] : -1,
        indexes,
        letter: letterOut,
        text: textOut,
        confidence: typeof answer.confidence === 'number' ? answer.confidence : 0
      };
      if (!devInternal) queueStatsEvent(env, {
        install_id: installId, event: 'answer_success', ts: Date.now(), country,
        manufacturer: dev.manufacturer, model: dev.model, android: dev.android,
        app_version: scriptVersion, mode: 'IOS',
        duration_ms: Date.now() - startedMs, confidence: result.confidence,
        search_used: searchUsed, key_index: answerMeta.code,
        question: String(payload.question || '').slice(0, 400),
        answer_text: String(result.text || '').slice(0, 300),
        tokens: answerMeta.usage.total, prompt_tokens: answerMeta.usage.prompt,
        completion_tokens: answerMeta.usage.completion, options_count: options.length,
        options_json: JSON.stringify(options.map(o => String(o).slice(0, 160))).slice(0, 2000),
        answer_letter: result.letter || '',
        explanation: String(answer.explanation || '').slice(0, 240)
      }, ctx);
      return json(result);
    } catch (e) {
      const blockCodes = ['kill_switch', 'version_blocked', 'banned', 'outdated'];
      if (e && blockCodes.includes(e.code)) {
        return json({ error: e.message || 'Доступ обмежено', code: e.code }, 403, { 'X-Solver-Blocked': e.code });
      }
      console.error('solve failed:', e && e.message);
      if (!devInternal) queueStatsEvent(env, {
        install_id: installId, event: 'answer_error', ts: Date.now(), country,
        manufacturer: dev.manufacturer, model: dev.model, android: dev.android,
        app_version: scriptVersion, mode: 'IOS',
        error: String((e && e.message) || 'error').slice(0, 100),
        question: String(payload.question || '').slice(0, 180),
        key_index: answerMeta.code
      }, ctx);
      // Provider/limit/model details stay in telemetry/logs; the user gets a
      // calm generic message and the script may retry later.
      return json({ error: 'Сервіс тимчасово недоступний. Спробуйте ще раз.' }, 502);
    }
  }
};
