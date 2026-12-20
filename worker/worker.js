// Solver worker for the iOS Safari userscript.
//
// Answers normally go straight from the page to the user's own provider API.
// This worker is a tiny backend for anonymous statistics, access checks
// (kill switch / blocked versions) and the stats-backend proxy used when an
// install has a server-verified access entitlement. It holds NO provider
// keys and no model pool.
//
// Deploy free on Cloudflare Workers. Bind the stats D1 database as DB to
// record anonymous usage events (install / daily open). Optional:
//   STATS_GATEWAY      service binding to solver-stats (preferred)
//   STATS_GATEWAY_URL  fallback URL, e.g. https://solver-stats.<sub>.workers.dev
//   GATEWAY_TOKEN      stats-backend token, forwarded as X-Stats-Token
//   SOLVER_TOKEN       optional shared token; the script sends X-Solver-Token

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Solver-Token',
  'Access-Control-Max-Age': '86400'
};

const IP_RATE_LIMIT = 120;
const INSTALL_RATE_LIMIT = 20;
const hits = new Map();
const installHits = new Map();

function json(obj, status, extra) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json' }, CORS, extra || {})
  });
}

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

function validInstallId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(id);
}

// Canonical telemetry/access version for the iOS userscript. New scripts send
// `version: "0.9.1"`; old scripts did not send a version and are grouped as
// `ios-script` (the row the owner can block to force an update).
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
// isolate and flushed in batches so page pings never block.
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
    e.completion_tokens || 0, e.options_count || 0, e.options_json || '',
    e.answer_letter || '', e.explanation || '', e.setting_key || '', e.setting_value || ''
  ];
}

const EVENTS_SQL = 'INSERT INTO events (install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index,question,answer_text,tokens,prompt_tokens,completion_tokens,options_count,options_json,answer_letter,explanation,setting_key,setting_value) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)';

async function insertStatsEvent(env, e) {
  if (!env.DB) return;
  try {
    await env.DB.prepare(EVENTS_SQL).bind(...statsEventBinds(e)).run();
  } catch (_) { /* stats must never break the script */ }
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
        const stmts = items.map(e => env.DB.prepare(EVENTS_SQL).bind(...statsEventBinds(e)));
        if (typeof env.DB.batch === 'function') await env.DB.batch(stmts);
        else for (const st of stmts) await st.run();
      } catch (_) { /* stats must never break the script */ }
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

function statsGatewayRequest(env, path, init) {
  if (env.STATS_GATEWAY && typeof env.STATS_GATEWAY.fetch === 'function') {
    return env.STATS_GATEWAY.fetch(new Request('https://gateway.internal' + path, init));
  }
  const base = (env.STATS_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  return fetch(base + path, init);
}

async function statsBackendPost(env, path, payload) {
  const headers = { 'Content-Type': 'application/json' };
  const token = env.GATEWAY_TOKEN || env.STATS_TOKEN || '';
  if (token) headers['X-Stats-Token'] = token;
  const pending = statsGatewayRequest(env, path, {
    method: 'POST',
    headers: headers,
    body: JSON.stringify(payload)
  });
  if (!pending) return { status: 502, text: '' };
  try {
    const resp = await pending;
    return { status: resp.status, text: await resp.text() };
  } catch (_) {
    return { status: 502, text: '' };
  }
}

async function gateDecision(env, url) {
  const installId = url.searchParams.get('installId') || url.searchParams.get('install_id') || '';
  const version = url.searchParams.get('version') || url.searchParams.get('vn') || '';
  const qs = new URLSearchParams();
  if (installId) qs.set('installId', installId);
  if (version) qs.set('vn', version);
  qs.set('platform', 'ios');
  const p = statsGatewayRequest(env, '/api/config?' + qs.toString(), { method: 'GET' });
  if (!p) return { blocked: false, code: 'ok' };
  try {
    const resp = await p;
    const text = await resp.text();
    if (!resp.ok) return { blocked: false, code: 'ok' };
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : { blocked: false, code: 'ok' };
  } catch (_) {
    // Fail-open: a backend outage must never brick the script.
    return { blocked: false, code: 'ok' };
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'GET' && (path === '/health' || path === '/')) {
      return json({ ok: true, mode: 'byok' });
    }
    if (request.method === 'GET' && (path === '/config' || path === '/api/config')) {
      return json(await gateDecision(env, url));
    }

    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

    if (env.SOLVER_TOKEN) {
      const given = request.headers.get('X-Solver-Token') || '';
      if (given !== env.SOLVER_TOKEN) return json({ error: 'Unauthorized' }, 401);
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const now = Date.now();
    if (!hitLimit(hits, ip, IP_RATE_LIMIT, now)) return json({ error: 'Too many requests, wait a minute' }, 429);

    // Server-verified access (entitlement + daily/global limits) and one-time
    // access-code redemption are handled by the stats backend. The stats token
    // stays here on the server and never reaches the page.
    const accessRoutes = {
      '/promo/redeem': '/api/promo/redeem',
      '/api/promo/redeem': '/api/promo/redeem',
      '/premium/solve': '/api/premium/solve',
      '/api/premium/solve': '/api/premium/solve'
    };
    if (accessRoutes[path]) {
      let payload;
      try {
        payload = await request.json();
      } catch {
        return json({ error: 'Invalid JSON' }, 400);
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return json({ error: 'Invalid payload' }, 400);
      }
      const isPromo = accessRoutes[path] === '/api/promo/redeem';
      if (isPromo) {
        const promoInstall = String(payload.installId || payload.install_id || '').trim();
        if (promoInstall && !hitLimit(installHits, promoInstall, INSTALL_RATE_LIMIT, now)) {
          return json({ error: 'Забагато спроб. Спробуйте за хвилину.', code: 'rate_limited' }, 429);
        }
      }
      // This worker only serves the iOS userscript; the stats backend uses the
      // platform for version blocks in the redeem/solve gate checks.
      const outbound = { ...payload, platform: 'ios' };
      const upstream = await statsBackendPost(env, accessRoutes[path], outbound);
      let data = null;
      try { data = JSON.parse(upstream.text); } catch { data = null; }
      if (data && typeof data === 'object') return json(data, upstream.status || 200);
      const failStatus = upstream.status >= 400 ? upstream.status : 502;
      return json(isPromo
        ? { error: 'Сервіс тимчасово недоступний. Спробуйте пізніше.', code: 'unavailable' }
        : { error: { message: 'Сервіс тимчасово недоступний. Спробуйте ще раз.', code: 'premium_unavailable' } }, failStatus);
    }

    // The old pool gateway is closed: solving happens in the browser with the
    // user's own key. Old installed scripts get a clear update message.
    if (path === '/solve') {
      return json({
        error: 'Solver тепер працює на вашому власному API-ключі. Оновіть скрипт Solver до версії 0.9.1 у Userscripts.',
        code: 'own_key_required',
        version: '0.9.1'
      }, 410);
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return json({ error: 'Invalid JSON' }, 400);
    }
    if (!payload) return json({ error: 'Invalid payload' }, 400);

    if (!path.endsWith('/event')) return json({ error: 'Not found' }, 404);

    const installId = validInstallId(payload.installId) ? payload.installId : 'ios-unknown';
    if (installId !== 'ios-unknown' && !hitLimit(installHits, installId, INSTALL_RATE_LIMIT, now)) {
      return json({ error: 'Too many requests, wait a minute' }, 429);
    }
    const allowedEvents = { install: 1, app_open: 1, answer_success: 1, answer_error: 1 };
    if (!allowedEvents[payload.event]) {
      return json({ error: 'invalid event' }, 400);
    }

    const dev = deviceFromUA(request.headers.get('User-Agent'));
    if (!isInternalDevice(dev.manufacturer, dev.model)) {
      const data = payload.data || {};
      const options = Array.isArray(data.options) ? data.options.map(o => String(o).slice(0, 160)).slice(0, 12) : [];
      const str = (v, n) => String(v == null ? '' : v).slice(0, n);
      const num = v => (typeof v === 'number' && isFinite(v) ? Math.round(v) : 0);
      queueStatsEvent(env, {
        install_id: installId,
        event: payload.event,
        ts: Date.now(),
        country: request.headers.get('CF-IPCountry') || (request.cf && request.cf.country) || '',
        manufacturer: dev.manufacturer,
        model: dev.model,
        android: dev.android,
        app_version: scriptVersionTag(payload.version || payload.appVersion),
        mode: str(data.mode || (payload.event === 'answer_success' || payload.event === 'answer_error' ? 'IOS' : ''), 30),
        duration_ms: num(data.durationMs),
        confidence: typeof data.confidence === 'number' ? data.confidence : null,
        search_used: data.searchUsed ? 1 : 0,
        error: str(data.error, 120),
        key_index: typeof data.keyIndex === 'number' ? data.keyIndex : -1,
        question: str(data.question, 400),
        answer_text: str(data.answerText, 300),
        answer_letter: str(data.answerLetter, 40),
        options_count: num(data.optionsCount || options.length),
        options_json: JSON.stringify(options).slice(0, 2000),
        explanation: str(data.explanation, 240),
        tokens: num(data.tokens)
      }, ctx);
    }
    return json({ ok: true });
  }
};
