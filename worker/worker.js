// Solver worker for the iOS Safari userscript.
// Deploy free on Cloudflare Workers. Bind the stats D1 database as DB to
// record anonymous usage events into the shared statistics table.
// Secrets (Settings -> Variables):
//   DEEPSEEK_KEYS      comma-separated API keys (rotation)
//   EXA_API_KEY        optional web-search key
//   SOLVER_TOKEN       optional shared token; the script must send it in X-Solver-Token
//   DEEPSEEK_BASE_URL  optional, default https://zro.moonmath.ai/v1/chat/completions
//   DEEPSEEK_MODEL     optional, default deepseek-v4.1-flash

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Solver-Token',
  'Access-Control-Max-Age': '86400'
};

let keyCursor = 0;
let lastKeyIndex = -1;
let primaryDownUntil = 0;
let lastUsage = { prompt: 0, completion: 0, total: 0 };

function captureUsage(data) {
  const u = (data && data.usage) || {};
  lastUsage.prompt = u.prompt_tokens || 0;
  lastUsage.completion = u.completion_tokens || 0;
  lastUsage.total = u.total_tokens || (lastUsage.prompt + lastUsage.completion);
}
// Crude per-IP rate limit (per-isolate; good enough as abuse brake).
const hits = new Map();

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json' }, CORS)
  });
}

function endpoint(env) {
  const base = (env.DEEPSEEK_BASE_URL || '').trim() || 'https://zro.moonmath.ai/v1/chat/completions';
  return base.endsWith('/chat/completions') ? base : base.replace(/\/$/, '') + '/chat/completions';
}

function keysOf(env) {
  return (env.DEEPSEEK_KEYS || '').split(',').map(s => s.trim()).filter(Boolean);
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

async function callVaaya(env, messages, maxTokens) {
  // Free-tier fallback provider (text only): used when the primary gateway
  // keys are exhausted (402) or otherwise failing.
  const key = (env.VAAYA_API_KEY || '').trim();
  if (!key) throw new Error('No fallback key configured');
  const body = JSON.stringify({
    model: 'deepseek/deepseek-v4-flash:free',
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
        lastKeyIndex = -1;
        return parsed;
      }
      lastError = 'Fallback error ' + resp.status;
      if (resp.status === 429 && attempt === 0) {
        await new Promise(r => setTimeout(r, 3000));
        continue;
      }
      break;
    } catch (e) {
      lastError = 'Fallback network error';
    }
  }
  throw new Error(lastError);
}

// Packet.ai free period ends Dec 16, 2026 (UTC); after that it is skipped.
const PACKET_UNTIL_MS = Date.parse('2026-12-17T00:00:00Z');

async function callKado(env, messages, maxTokens, installId) {
  const key = (env.KADO_API_KEY || '').trim();
  if (!key) throw new Error('No kado key configured');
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
  let lastError = 'Kado fallback failed';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch('https://api.kado.so/v1/chat/completions', {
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
        if (!parsed) throw new Error('Empty kado answer');
        lastKeyIndex = 92;
        return parsed;
      }
      lastError = 'Kado error ' + resp.status;
      if (resp.status === 429 && attempt === 0) {
        await new Promise(r => setTimeout(r, 3000));
        continue;
      }
      break;
    } catch (e) {
      lastError = 'Kado network error';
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
        lastKeyIndex = -1;
        return parsed;
      }
      lastError = 'Packet error ' + resp.status;
      if (resp.status === 429 && attempt === 0) {
        await new Promise(r => setTimeout(r, 3000));
        continue;
      }
      break;
    } catch (e) {
      lastError = 'Packet network error';
    }
  }
  throw new Error(lastError);
}

async function callModel(env, messages, maxTokens, installId) {
  try {
    return await callPrimary(env, messages, maxTokens);
  } catch (e) {
    // Kado free period ends Dec 16, same window as packet.
    if ((env.KADO_API_KEY || '').trim() && Date.now() < PACKET_UNTIL_MS) {
      try {
        return await callKado(env, messages, maxTokens, installId);
      } catch (_) { /* fall through */ }
    }
    if ((env.PACKET_API_KEY || '').trim() && Date.now() < PACKET_UNTIL_MS) {
      try {
        return await callPacket(env, messages, maxTokens);
      } catch (_) { /* fall through to vaaya */ }
    }
    if ((env.VAAYA_API_KEY || '').trim()) return callVaaya(env, messages, maxTokens);
    throw e;
  }
}

async function callPrimary(env, messages, maxTokens) {
  if (Date.now() < primaryDownUntil) throw new Error('Model error 402');
  const keys = keysOf(env);
  if (!keys.length) throw new Error('Server has no API keys configured');
  const model = (env.DEEPSEEK_MODEL || '').trim() || 'deepseek-v4.1-flash';
  const body = JSON.stringify({
    model,
    messages,
    stream: false,
    thinking: { type: 'disabled' },
    temperature: 0.2,
    max_tokens: maxTokens || 500
  });
  let lastError = 'Model request failed';
  const attempts = Math.min(keys.length, 3);
  for (let i = 0; i < attempts; i++) {
    const key = keys[(keyCursor + i) % keys.length];
    lastKeyIndex = (keyCursor + i) % keys.length;
    try {
      const resp = await fetch(endpoint(env), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body
      });
      const text = await resp.text();
      if (resp.ok) {
        lastKeyIndex = (keyCursor + i) % keys.length;
        keyCursor = (keyCursor + i + 1) % keys.length;
        const data = JSON.parse(text);
        captureUsage(data);
        const content = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || '';
        const parsed = extractJson(content);
        if (!parsed) throw new Error('Empty model answer');
        return parsed;
      }
      lastError = 'Model error ' + resp.status;
      if (resp.status === 402) primaryDownUntil = Date.now() + 10 * 60 * 1000;
      if (![401, 402, 403, 429, 500, 502, 503, 504].includes(resp.status)) break;
    } catch (e) {
      lastError = 'Network error';
    }
  }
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
        numResults: 3,
        type: 'auto',
        contents: { highlights: true }
      })
    });
    if (!resp.ok) return '';
    const root = await resp.json();
    const results = root.results || [];
    return results.map(r => {
      const hl = (r.highlights || []).slice(0, 3).join('\n');
      return '- ' + (r.title || '') + '\n' + (hl || r.text || '').slice(0, 1000);
    }).join('\n\n').slice(0, 4000);
  } catch {
    return '';
  }
}

function buildPrompt(payload, searchText) {
  const system =
    'You are a precise quiz solver. The user sends a question extracted from a test web page, ' +
    'plus the list of visible options in order. Reply with ONE JSON object only, no markdown: ' +
    '{"index":0,"letter":"A","text":"exact correct answer text","confidence":0.9,"needs_search":false,"search_query":""}. ' +
    'index is the 0-based position of the correct option in the options list, or -1 if there are no options / a typed answer is needed. ' +
    'letter is A for index 0, B for 1, C for 2, D for 3 (continue E,F,G,H). ' +
    'text is the exact correct answer text as shown in the options, or the text to type for open questions. ' +
    'Copy option texts EXACTLY. If several options are correct, choose the most complete one and mention others in text. ' +
    'needs_search: true only if you are genuinely unsure about a factual detail; then search_query is one short query. ' +
    'Use the page text only to identify the current question.';
  const userLines = [];
  if (payload.question) userLines.push('Question: ' + payload.question);
  if (Array.isArray(payload.options) && payload.options.length) {
    userLines.push('Options in order:');
    payload.options.forEach((o, i) => userLines.push((i + 1) + ') ' + o));
  }
  if (searchText) userLines.push('\nWeb search results:\n' + searchText);
  if (!searchText && payload.text) userLines.push('\nPage text (context):\n' + String(payload.text).slice(0, 4000));
  userLines.push('\nReturn the final JSON only.' + (searchText ? ' needs_search=false now.' : ''));
  return [
    { role: 'system', content: system },
    { role: 'user', content: userLines.join('\n') }
  ];
}

function validInstallId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(id);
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
// Silently skipped when no DB binding is configured.
async function insertStatsEvent(env, e) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      'INSERT INTO events (install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index,question,answer_text,tokens,prompt_tokens,completion_tokens,options_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(
      e.install_id, e.event, e.ts, e.country || '', e.manufacturer || '', e.model || '',
      e.android || '', e.app_version || '', e.mode || '', e.duration_ms || 0,
      (typeof e.confidence === 'number' ? e.confidence : null),
      e.search_used ? 1 : 0, e.error || '', (typeof e.key_index === 'number' ? e.key_index : -1),
      e.question || '', e.answer_text || '', e.tokens || 0, e.prompt_tokens || 0,
      e.completion_tokens || 0, e.options_count || 0
    ).run();
  } catch (_) { /* stats must never break solving */ }
}

export default {
  async fetch(request, env) {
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
    const windowHits = (hits.get(ip) || []).filter(t => now - t < 60000);
    if (windowHits.length >= 30) return json({ error: 'Too many requests, wait a minute' }, 429);
    windowHits.push(now);
    hits.set(ip, windowHits);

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
    const dev = deviceFromUA(request.headers.get('User-Agent'));
    const country = request.headers.get('CF-IPCountry') || (request.cf && request.cf.country) || '';

    // Statistics pings from the script (install / daily open). Answer events
    // are recorded server-side below, after a real solve.
    if (new URL(request.url).pathname.endsWith('/event')) {
      if (payload.event !== 'install' && payload.event !== 'app_open') {
        return json({ error: 'invalid event' }, 400);
      }
      await insertStatsEvent(env, {
        install_id: installId, event: payload.event, ts: Date.now(), country,
        manufacturer: dev.manufacturer, model: dev.model, android: dev.android,
        app_version: 'ios-script'
      });
      return json({ ok: true });
    }

    if (!payload.question && !payload.text) {
      return json({ error: 'No question provided' }, 400);
    }
    const startedMs = Date.now();
    let searchUsed = false;

    try {
      let answer = await callModel(env, buildPrompt(payload, ''), 500, installId);
      // One optional verification round with web search, only when unsure.
      if (answer && answer.confidence < 0.75 && answer.needs_search && env.EXA_API_KEY) {
        const query = answer.search_query || payload.question || '';
        const searchText = await searchWeb(env, query);
        if (searchText) {
          searchUsed = true;
          const refined = await callModel(env, buildPrompt(payload, searchText), 700, installId);
          if (refined && (typeof refined.index === 'number' || refined.text)) answer = refined;
        }
      }
      const options = Array.isArray(payload.options) ? payload.options : [];
      let index = typeof answer.index === 'number' ? answer.index : -1;
      if (index < 0 || index >= options.length) {
        const byText = options.findIndex(o => String(o).trim().toLowerCase() === String(answer.text || '').trim().toLowerCase());
        index = byText;
      }
      const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
      const result = {
        index: index >= 0 ? index : -1,
        letter: index >= 0 ? letters[index] : (answer.letter || ''),
        text: answer.text || (index >= 0 ? options[index] : ''),
        confidence: typeof answer.confidence === 'number' ? answer.confidence : 0
      };
      await insertStatsEvent(env, {
        install_id: installId, event: 'answer_success', ts: Date.now(), country,
        manufacturer: dev.manufacturer, model: dev.model, android: dev.android,
        app_version: 'ios-script', mode: 'IOS',
        duration_ms: Date.now() - startedMs, confidence: result.confidence,
        search_used: searchUsed, key_index: lastKeyIndex,
        question: String(payload.question || '').slice(0, 180),
        answer_text: String(result.text || '').slice(0, 120),
        tokens: lastUsage.total, prompt_tokens: lastUsage.prompt,
        completion_tokens: lastUsage.completion, options_count: options.length
      });
      return json(result);
    } catch (e) {
      console.error('solve failed:', e && e.message);
      await insertStatsEvent(env, {
        install_id: installId, event: 'answer_error', ts: Date.now(), country,
        manufacturer: dev.manufacturer, model: dev.model, android: dev.android,
        app_version: 'ios-script', mode: 'IOS',
        error: String((e && e.message) || 'error').slice(0, 100),
        question: String(payload.question || '').slice(0, 180),
        key_index: lastKeyIndex
      });
      return json({ error: 'Server error: ' + (e && e.message ? e.message : 'unknown') }, 502);
    }
  }
};
