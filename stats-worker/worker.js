// Solver statistics backend (Cloudflare Worker + D1, free tier).
// Deploy: create a Worker, paste this file, bind a D1 database as DB,
// run schema.sql (fresh) or migration.sql (existing DB) in the D1 console,
// set secrets:
//   ADMIN_TOKEN   - password for the dashboard (?token=...)
//   STATS_TOKEN   - optional shared token the Android app must send (X-Stats-Token)
//   TG_BOT_TOKEN / TG_CHAT_ID - optional, daily digest + install alerts
//
// Routes:
//   POST /event        collect one analytics event from the app
//   GET  /admin?token= dashboard HTML
//   GET  /api/summary?token=  dashboard data as JSON
//   GET  /api/export?token=&type=answers|events|settings&format=json|csv&days=7
//   GET  /health
//
// Without a DB binding it falls back to in-memory storage (local testing only).

const memoryEvents = [];
const ALLOWED_EVENTS = new Set([
  'install', 'app_open', 'overlay_allowed', 'assistant_started',
  'answer_success', 'answer_error', 'prep_used', 'icon_changed',
  'bubble_color_changed', 'stealth_changed',
  'setting_change', 'settings_snapshot'
]);

function json(obj, status, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, extraHeaders || {})
  });
}

function str(v, max) {
  return String(v == null ? '' : v).slice(0, max || 120);
}

function num(v) {
  return typeof v === 'number' && isFinite(v) ? v : 0;
}

function sanitizeOptions(v) {
  if (!Array.isArray(v)) return '';
  const cleaned = v.slice(0, 12).map(o => String(o == null ? '' : o).slice(0, 160)).filter(s => s.trim());
  try { return JSON.stringify(cleaned).slice(0, 2000); } catch { return ''; }
}

function parseOptions(e) {
  try {
    const parsed = JSON.parse(e.options_json || '[]');
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch { return []; }
}

const EVENT_COLUMNS = 'install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index,question,answer_text,tokens,prompt_tokens,completion_tokens,options_count,options_json,answer_letter,explanation,setting_key,setting_value';
const EVENT_LEGACY_COLUMNS = 'install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index,question,answer_text,tokens,prompt_tokens,completion_tokens,options_count';

// Events are buffered per isolate and written to D1 in batches. A single
// /event request therefore never waits for D1, and a burst of answers becomes
// one batch transaction instead of hundreds of individual round-trips.
const eventQueue = [];
const eventFlushState = { inFlight: null, timer: null, lastAt: 0, dirty: false };
const EVENT_FLUSH_DELAY_MS = 600;
const EVENT_FLUSH_THRESHOLD = 40;
const EVENT_QUEUE_MAX = 4000;
const EVENT_BATCH_MAX = 80;

function eventBaseBinds(e) {
  return [
    e.install_id, e.event, e.ts, e.country || '', e.manufacturer || '', e.model || '', e.android || '',
    e.app_version || '', e.mode || '', e.duration_ms || 0,
    (typeof e.confidence === 'number' ? e.confidence : null),
    e.search_used ? 1 : 0, e.error || '', (typeof e.key_index === 'number' ? e.key_index : -1),
    e.question || '', e.answer_text || '', e.tokens || 0, e.prompt_tokens || 0,
    e.completion_tokens || 0, e.options_count || 0
  ];
}

function eventStatements(env, items, legacy) {
  const marks = legacy ? '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)' : '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)';
  const colList = legacy ? EVENT_LEGACY_COLUMNS : EVENT_COLUMNS;
  return items.map(e => {
    const base = eventBaseBinds(e);
    const binds = legacy ? base : base.concat([
      e.options_json || '', e.answer_letter || '', e.explanation || '',
      e.setting_key || '', e.setting_value || ''
    ]);
    return env.DB.prepare('INSERT INTO events (' + colList + ') VALUES ' + marks).bind(...binds);
  });
}

async function insertEvent(env, e) {
  if (!env.DB) { memoryEvents.push(e); return; }
  try {
    await env.DB.prepare(
      'INSERT INTO events (' + EVENT_COLUMNS + ') VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(...eventBaseBinds(e),
      e.options_json || '', e.answer_letter || '', e.explanation || '',
      e.setting_key || '', e.setting_value || '').run();
  } catch (_) {
    // DB not migrated yet (migration2.sql): fall back to legacy columns.
    await env.DB.prepare(
      'INSERT INTO events (' + EVENT_LEGACY_COLUMNS + ') VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(...eventBaseBinds(e)).run();
  }
}

function scheduleEventFlush(env, ctx) {
  if (!env.DB || !eventQueue.length) return;
  if (eventFlushState.inFlight) {
    eventFlushState.dirty = true;
    return;
  }
  const now = Date.now();
  if (eventQueue.length >= EVENT_FLUSH_THRESHOLD || now - eventFlushState.lastAt >= EVENT_FLUSH_DELAY_MS) {
    const p = flushEventQueue(env);
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p.catch(() => {}));
    else p.catch(() => {});
    return;
  }
  if (eventFlushState.timer) return;
  const delay = Math.max(40, EVENT_FLUSH_DELAY_MS - (now - eventFlushState.lastAt));
  const wait = new Promise(resolve => {
    eventFlushState.timer = setTimeout(() => {
      eventFlushState.timer = null;
      flushEventQueue(env).catch(() => {}).finally(resolve);
    }, delay);
  });
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(wait);
  else wait.catch(() => {});
}

function flushEventQueue(env) {
  if (eventFlushState.inFlight) return eventFlushState.inFlight;
  const task = (async () => {
    if (!env.DB) { eventQueue.length = 0; return; }
    while (eventQueue.length || eventFlushState.dirty) {
      eventFlushState.dirty = false;
      if (!eventQueue.length) break;
      const items = eventQueue.splice(0, Math.min(eventQueue.length, EVENT_BATCH_MAX));
      let ok = false;
      try {
        const stmts = eventStatements(env, items, false);
        if (typeof env.DB.batch === 'function') await env.DB.batch(stmts);
        else for (const st of stmts) await st.run();
        ok = true;
      } catch (_) {
        try {
          const legacy = eventStatements(env, items, true);
          if (typeof env.DB.batch === 'function') await env.DB.batch(legacy);
          else for (const st of legacy) await st.run();
          ok = true;
        } catch (_) {
          ok = false;
        }
      }
      if (!ok) {
        // Put events back (bounded) so a transient D1 hiccup does not lose
        // telemetry; keep the queue from growing without limit.
        const requeue = items.concat(eventQueue);
        eventQueue.length = 0;
        for (const e of requeue.slice(-EVENT_QUEUE_MAX)) eventQueue.push(e);
        break;
      }
      if (eventQueue.length > EVENT_QUEUE_MAX) {
        eventQueue.splice(0, eventQueue.length - EVENT_QUEUE_MAX);
      }
    }
    eventFlushState.lastAt = Date.now();
  })().finally(() => {
    if (eventFlushState.inFlight === task) eventFlushState.inFlight = null;
  });
  eventFlushState.inFlight = task;
  return task;
}

function queueEvent(env, e, ctx) {
  if (!env.DB) { memoryEvents.push(e); return; }
  eventQueue.push(e);
  if (eventQueue.length > EVENT_QUEUE_MAX) eventQueue.splice(0, eventQueue.length - EVENT_QUEUE_MAX);
  scheduleEventFlush(env, ctx);
}

async function loadEvents(env) {
  if (env.DB) {
    for (let i = 0; i < 3 && (eventQueue.length || eventFlushState.inFlight); i++) {
      if (eventFlushState.inFlight) await eventFlushState.inFlight.catch(() => {});
      if (eventQueue.length) await flushEventQueue(env).catch(() => {});
    }
    const { results } = await env.DB.prepare(
      'SELECT * FROM events ORDER BY ts DESC LIMIT 200000'
    ).all();
    return results || [];
  }
  return memoryEvents.slice();
}

// ---------- Access control (bans, limits, force-update, kill switch) ----------
const memoryAccess = {
  control: {
    minVersionCode: 1, killSwitch: false, message: '', tgChannelUrl: 'https://t.me/qrewsolver',
    sitePassword: '', blockedVersions: []
  },
  bans: new Map()
};

function normalizeBlockPlatform(p) {
  const s = String(p || '').trim().toLowerCase();
  return s === 'ios' ? 'ios' : (s === 'android' ? 'android' : '');
}
function normalizeIosVersion(raw) {
  const s = String(raw || '').trim().replace(/[^0-9A-Za-z._-]/g, '').slice(0, 20).toLowerCase();
  if (!s) return 'ios-script';
  if (s === 'ios-script' || s.startsWith('ios-')) return s;
  return 'ios-' + s;
}
function isIosVersionValue(v) {
  const s = String(v || '').trim().toLowerCase();
  return s === 'ios-script' || s.startsWith('ios-');
}
function iosVersionDisplay(version) {
  const v = String(version || '').trim().replace(/^ios-/i, '');
  return v === 'script' ? '' : v;
}

function parseBlockedVersions(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    if (!Array.isArray(arr)) return [];
    return arr.map(x => ({
      version: str(x && (x.version || x.v), 30),
      platform: normalizeBlockPlatform(x && (x.platform || x.os)),
      reason: str(x && (x.reason || x.message), 500),
      blockedAt: num(x && x.blockedAt) || 0
    })).filter(x => x.version);
  } catch { return []; }
}

function controlFromRows(rows) {
  const ctl = {
    minVersionCode: 1, killSwitch: false, message: '', tgChannelUrl: 'https://t.me/qrewsolver',
    blockedVersions: []
  };
  for (const r of rows || []) {
    if (r.key === 'min_version_code') ctl.minVersionCode = parseInt(r.value || '1', 10) || 1;
    if (r.key === 'kill_switch') ctl.killSwitch = r.value === '1';
    if (r.key === 'gate_message') ctl.message = r.value || '';
    if (r.key === 'tg_channel_url') ctl.tgChannelUrl = r.value || ctl.tgChannelUrl;
    if (r.key === 'blocked_versions') ctl.blockedVersions = parseBlockedVersions(r.value);
  }
  return ctl;
}

let accessCache = { at: 0, value: null };

function invalidateAccessCache() {
  accessCache = { at: 0, value: null };
}

async function loadAccessControl(env, force) {
  if (!force && accessCache.value && Date.now() - accessCache.at < 5000) {
    return accessCache.value;
  }
  if (env.DB) {
    try {
      const ctlRows = await env.DB.prepare('SELECT key, value FROM control').all();
      const bans = await env.DB.prepare(
        'SELECT install_id, banned, reason, daily_limit, updated_at FROM user_access ORDER BY updated_at DESC LIMIT 500'
      ).all();
      const value = {
        control: controlFromRows(ctlRows.results || []),
        bans: (bans.results || []).map(r => ({
          installId: r.install_id, banned: !!r.banned, reason: r.reason || '',
          dailyLimit: r.daily_limit || 0, updatedAt: r.updated_at || 0
        }))
      };
      accessCache = { at: Date.now(), value };
      return value;
    } catch { /* tables may not exist yet (migration3 not run) */ }
  }
  const ctl = { ...memoryAccess.control, blockedVersions: (memoryAccess.control.blockedVersions || []).slice() };
  delete ctl.sitePassword;
  const value = {
    control: ctl,
    bans: Array.from(memoryAccess.bans.values()).sort((a, b) => b.updatedAt - a.updatedAt)
  };
  accessCache = { at: Date.now(), value };
  return value;
}

async function setControlValue(env, key, value) {
  invalidateAccessCache();
  if (env.DB) {
    try {
      await env.DB.prepare(
        'INSERT INTO control (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).bind(key, value).run();
      return;
    } catch { /* fall through to memory */ }
  }
  if (key === 'min_version_code') memoryAccess.control.minVersionCode = parseInt(value, 10) || 1;
  if (key === 'kill_switch') memoryAccess.control.killSwitch = value === '1';
  if (key === 'gate_message') memoryAccess.control.message = value;
  if (key === 'tg_channel_url') memoryAccess.control.tgChannelUrl = value;
  if (key === 'site_password') memoryAccess.control.sitePassword = value;
  if (key === 'blocked_versions') memoryAccess.control.blockedVersions = parseBlockedVersions(value);
}

// Site password lives in D1 control.site_password (editable from the dashboard)
// or in the optional SITE_PASSWORD secret. Empty = login falls back to
// ADMIN_TOKEN only. Never included in /api/summary or the dashboard HTML.
async function getSitePassword(env) {
  const fromEnv = (env.SITE_PASSWORD || '').trim();
  if (fromEnv) return fromEnv;
  if (env.DB) {
    try {
      const row = await env.DB.prepare("SELECT value FROM control WHERE key = 'site_password'").first();
      if (row && row.value) return String(row.value).trim();
    } catch { /* table may not exist yet */ }
  }
  return String(memoryAccess.control.sitePassword || '').trim();
}

async function upsertUserAccess(env, installId, patch) {
  invalidateAccessCache();
  const now = Date.now();
  if (env.DB) {
    try {
      const existing = await env.DB.prepare(
        'SELECT banned, reason, daily_limit FROM user_access WHERE install_id = ?'
      ).bind(installId).first();
      const row = {
        banned: patch.banned != null ? patch.banned : (existing?.banned || 0),
        reason: patch.reason != null ? patch.reason : (existing?.reason || ''),
        dailyLimit: patch.dailyLimit != null ? patch.dailyLimit : (existing?.daily_limit || 0)
      };
      await env.DB.prepare(
        'INSERT INTO user_access (install_id, banned, reason, daily_limit, updated_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT(install_id) DO UPDATE SET banned = excluded.banned, reason = excluded.reason, daily_limit = excluded.daily_limit, updated_at = excluded.updated_at'
      ).bind(installId, row.banned ? 1 : 0, row.reason, row.dailyLimit, now).run();
      return row;
    } catch { /* fall through to memory */ }
  }
  const prev = memoryAccess.bans.get(installId) || { installId, banned: false, reason: '', dailyLimit: 0, updatedAt: 0 };
  const row = {
    installId,
    banned: patch.banned != null ? patch.banned : prev.banned,
    reason: patch.reason != null ? patch.reason : prev.reason,
    dailyLimit: patch.dailyLimit != null ? patch.dailyLimit : prev.dailyLimit,
    updatedAt: now
  };
  memoryAccess.bans.set(installId, row);
  return row;
}

async function deleteUserAccess(env, installId) {
  invalidateAccessCache();
  memoryAccess.bans.delete(installId);
  if (env.DB) {
    try {
      await env.DB.prepare('DELETE FROM user_access WHERE install_id = ?').bind(installId).run();
    } catch { /* best effort */ }
  }
}

// Reinstalls keep the same stable install id; merge any older random id that
// the app reports once via migrateFrom so history/bans do not duplicate.
async function migrateInstallId(env, oldId, newId) {
  if (!oldId || !newId || oldId === newId || oldId.length < 6 || newId.length < 6) return;
  if (env.DB) {
    try {
      await env.DB.prepare('UPDATE events SET install_id = ? WHERE install_id = ?').bind(newId, oldId).run();
      const oldRow = await env.DB.prepare(
        'SELECT banned, reason, daily_limit FROM user_access WHERE install_id = ?'
      ).bind(oldId).first();
      if (oldRow) {
        const newRow = await env.DB.prepare(
          'SELECT banned, reason, daily_limit FROM user_access WHERE install_id = ?'
        ).bind(newId).first();
        if (newRow) {
          await env.DB.prepare(
            'UPDATE user_access SET banned = ?, reason = ?, daily_limit = ?, updated_at = ? WHERE install_id = ?'
          ).bind(
            (oldRow.banned || newRow.banned) ? 1 : 0,
            newRow.reason || oldRow.reason || '',
            newRow.daily_limit || oldRow.daily_limit || 0,
            Date.now(), newId
          ).run();
          await env.DB.prepare('DELETE FROM user_access WHERE install_id = ?').bind(oldId).run();
        } else {
          await env.DB.prepare('UPDATE user_access SET install_id = ? WHERE install_id = ?').bind(newId, oldId).run();
        }
      }
    } catch { /* migration is best effort; event still records under new id */ }
  } else {
    for (const e of memoryEvents) if (e.install_id === oldId) e.install_id = newId;
    const oldRow = memoryAccess.bans.get(oldId);
    if (oldRow) {
      if (!memoryAccess.bans.has(newId)) memoryAccess.bans.set(newId, { ...oldRow, installId: newId });
      memoryAccess.bans.delete(oldId);
    }
  }
}

async function resolveInstallId(env, token) {
  const wanted = String(token || '').trim();
  if (!wanted) return '';
  if (env.DB) {
    try {
      const exact = await env.DB.prepare('SELECT install_id FROM user_access WHERE install_id = ?')
        .bind(wanted).first();
      if (exact) return wanted;
      const rows = await env.DB.prepare(
        'SELECT DISTINCT install_id FROM events WHERE install_id LIKE ? LIMIT 3'
      ).bind(wanted + '%').all();
      const found = (rows.results || []).map(r => r.install_id);
      if (found.length === 1) return found[0];
      if (found.length > 1) return '';
      return wanted.length >= 36 ? wanted : '';
    } catch { /* fall through */ }
  }
  for (const id of memoryAccess.bans.keys()) if (id === wanted) return wanted;
  const fromEvents = [...new Set(memoryEvents.map(e => e.install_id).filter(id => id && id.startsWith(wanted)))];
  if (fromEvents.length === 1) return fromEvents[0];
  return wanted.length >= 36 ? wanted : '';
}

let orUsageCache = { at: 0, value: null };

async function loadProviderLimits(env) {
  const out = {};
  const key = (env.OPENROUTER_API_KEY || '').trim();
  if (!key) return out;
  if (orUsageCache.value && Date.now() - orUsageCache.at < 60000) {
    out.openrouter = orUsageCache.value;
    return out;
  }
  try {
    const resp = await fetch('https://openrouter.ai/api/v1/auth/key', {
      headers: { Authorization: 'Bearer ' + key, 'User-Agent': 'Solver Stats' }
    });
    if (resp.ok) {
      const j = await resp.json();
      const d = (j && j.data) || {};
      const value = {
        usageDaily: typeof d.usage_daily === 'number' ? d.usage_daily : 0,
        limitRemaining: d.limit_remaining == null ? null : d.limit_remaining
      };
      orUsageCache = { at: Date.now(), value };
      out.openrouter = value;
    }
  } catch { /* limits are best-effort */ }
  return out;
}

// ---------- Server-side LLM key pool + gateway (/api/llm, /api/search) ----------
// Keys live in D1 `llm_keys` and are managed from the /admin dashboard; the
// apps never bundle provider keys. Requests rotate across keys transparently:
// a key that is disabled, cooling down (quota/auth), or over its daily limit
// is skipped and the next key/provider answers without surfacing an error.
//
// High-load design:
// - the key list is cached in the isolate for a few seconds (single-flight),
//   so a burst of requests does not run SELECT * FROM llm_keys every time;
// - daily usage, cooldowns, RPM windows and in-flight reservations are kept in
//   memory and updated immediately, so parallel requests spread over keys and
//   never hammer a key that is already known to be exhausted;
// - usage/stat counters are flushed to D1 in small batches with atomic
//   increments instead of one UPDATE per model call.

const memoryKeys = [];
let memoryKeyNextId = 1;

const STRONG_MODEL = 'openai/gpt-6-luna-pro';
const KEY_PROVIDERS = {
  gemini: {
    label: 'Google Gemini', code: 96, hint: 'AQ....',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    dailyLimits: {
      'gemini-3.8-flash': 500,
      'gemini-3.6-flash': 500,
      'gemini-3.5-flash-lite': 500,
      'gemini-3.1-flash-lite': 500,
      'gemini-3-flash-preview': 20
    },
    rpmByModel: {
      'gemini-3.8-flash': 14,
      'gemini-3.6-flash': 14,
      'gemini-3.5-flash-lite': 14,
      'gemini-3.1-flash-lite': 14,
      'gemini-3-flash-preview': 5
    },
    quotaTz: 'America/Los_Angeles'
  },
  groq: {
    label: 'Groq', code: 97, hint: 'gsk_...',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    dailyLimits: { 'qwen/qwen3.8-27b': 80, 'openai/gpt-oss-120b': 100, 'openai/gpt-oss-20b': 100 },
    rpmByModel: { 'qwen/qwen3.8-27b': 25, 'openai/gpt-oss-120b': 25, 'openai/gpt-oss-20b': 25 }
  },
  dlnew: {
    label: 'DL.new', code: 95, hint: 'dl.new key',
    endpoint: 'https://api.dl.new/v1/chat/completions',
    dailyLimits: {},
    rpmByModel: { 'deepseek/deepseek-v4.1-flash-1017': 30 }
  },
  vaaya: {
    label: 'Vaaya', code: 91, hint: 'vaaya key',
    endpoint: 'https://vaaya.ai/api/llm/v1/chat/completions',
    dailyLimits: {},
    rpmByModel: {
      'google/gemma-4-26b-a4b-it:free': 15,
      'deepseek/deepseek-v4-flash:free': 15,
      'openai/gpt-oss-120b:free': 15
    }
  },
  nvidia: {
    label: 'NVIDIA NIM', code: 98, hint: 'nvapi-...',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    dailyLimits: {},
    rpmByModel: {
      'qwen/qwen4-35b-a3b': 25
    }
  },
  openrouter: {
    label: 'OpenRouter', code: 99, hint: 'sk-or-v1-...',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    dailyLimits: {},
    rpmByModel: {
      [STRONG_MODEL]: 25,
      'qwen/qwen4-35b-a3b': 25,
      'deepseek/deepseek-v4.1-flash-1214': 25
    }
  },
  zai: {
    label: 'Z.ai (GLM Flash)', code: 100, hint: 'z.ai key',
    endpoint: 'https://api.z.ai/api/paas/v4/chat/completions',
    dailyLimits: {},
    rpmByModel: { 'glm-4.7-flash': 30, 'glm-4.5-flash': 30, 'glm-4.6v-flash': 30 },
    testModel: 'glm-4.7-flash'
  },
  cloudflare: {
    label: 'Cloudflare Workers AI', code: 101, hint: 'API token (Workers AI)',
    endpoint: 'https://api.cloudflare.com/client/v4/accounts/9fed7e7fc453e18ee0320979d7f801aa/ai/v1/chat/completions',
    dailyLimits: {},
    rpmByModel: { '@cf/meta/llama-3.3-70b-instruct-fp8-fast': 30 },
    testModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
  },
  requesty: {
    label: 'Requesty (free router)', code: 102, hint: 'Requesty key',
    endpoint: 'https://router.requesty.ai/v1/chat/completions',
    dailyLimits: {},
    rpmByModel: {
      'nvidia/nemotron-3.5-lightning-30b-a3b': 20,
      'google/gemma-4-31b-it': 20
    },
    testModel: 'nvidia/nemotron-3.5-lightning-30b-a3b'
  },
  github: {
    label: 'GitHub Models', code: 103, hint: 'fine-grained PAT models:read',
    endpoint: 'https://models.github.ai/inference/chat/completions',
    dailyLimits: {},
    rpmByModel: { 'openai/gpt-4o': 10, 'openai/gpt-4.1': 10 },
    testModel: 'openai/gpt-4o'
  },
  exa: { label: 'Exa (веб-пошук)', code: 0, searchOnly: true, hint: 'exa key' }
};

// Order tried for a request. Every provider/model passes through its keys
// before the chain moves to the next entry.
const VISION_CHAIN = [
  ['openrouter', STRONG_MODEL],
  ['gemini', 'gemini-3.8-flash'],
  ['gemini', 'gemini-3.6-flash'],
  ['gemini', 'gemini-3.1-flash-lite'],
  ['gemini', 'gemini-3.5-flash-lite'],
  ['openrouter', 'qwen/qwen4-35b-a3b'],
  ['nvidia', 'qwen/qwen4-35b-a3b'],
  ['openrouter', 'deepseek/deepseek-v4.1-flash-1214'],
  ['zai', 'glm-4.6v-flash'],
  ['github', 'openai/gpt-4o'],
  ['requesty', 'google/gemma-4-31b-it'],
  ['groq', 'qwen/qwen3.8-27b'],
  ['gemini', 'gemini-3-flash-preview'],
  ['dlnew', 'deepseek/deepseek-v4.1-flash-1017'],
  ['vaaya', 'google/gemma-4-26b-a4b-it:free']
];
const TEXT_CHAIN = [
  ['openrouter', STRONG_MODEL],
  ['gemini', 'gemini-3.8-flash'],
  ['gemini', 'gemini-3.6-flash'],
  ['gemini', 'gemini-3.1-flash-lite'],
  ['gemini', 'gemini-3.5-flash-lite'],
  ['openrouter', 'qwen/qwen4-35b-a3b'],
  ['nvidia', 'qwen/qwen4-35b-a3b'],
  ['openrouter', 'deepseek/deepseek-v4.1-flash-1214'],
  ['zai', 'glm-4.7-flash'],
  ['github', 'openai/gpt-4o'],
  ['cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
  ['requesty', 'nvidia/nemotron-3.5-lightning-30b-a3b'],
  ['groq', 'openai/gpt-oss-120b'],
  ['groq', 'qwen/qwen3.8-27b'],
  ['groq', 'openai/gpt-oss-20b'],
  ['dlnew', 'deepseek/deepseek-v4.1-flash-1017'],
  ['vaaya', 'deepseek/deepseek-v4-flash:free'],
  ['gemini', 'gemini-3-flash-preview']
];
const MAX_GATEWAY_ATTEMPTS = 40;
const MAX_MODEL_ATTEMPTS = 4;
const GATEWAY_DEADLINE_MS = 32000;

// Solver is BYOK-only: the shared key pool must not be reachable through any
// public endpoint. Keys stay in D1 for the owner (admin panel), but the app
// and the iOS userscript answer with the user's own provider key. Flip this
// to true only for a deliberate, temporary server-side pool experiment.
const PUBLIC_MODEL_ENDPOINTS = false;
const OWN_KEY_REQUIRED_MESSAGE = 'Solver працює лише на власному API-ключі користувача. Додайте ключ у Налаштуваннях.';

const POOL_CACHE_TTL_MS = 6000;
const POOL_FLUSH_DELAY_MS = 700;

function todayUtcKey() { return new Date().toISOString().slice(0, 10); }

function quotaDayKey(provider) {
  const cfg = provider && KEY_PROVIDERS[provider];
  const tz = cfg && cfg.quotaTz;
  if (!tz) return todayUtcKey();
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const val = t => (parts.find(p => p.type === t) || {}).value || '';
    return val('year') + '-' + val('month') + '-' + val('day');
  } catch { return todayUtcKey(); }
}

function maskKey(k) {
  const s = String(k || '');
  if (s.length <= 12) return s.slice(0, 3) + '…' + s.slice(-2);
  return s.slice(0, 7) + '…' + s.slice(-4);
}

function parseModelUsage(json, provider) {
  try {
    const o = JSON.parse(json || '{}');
    const day = quotaDayKey(provider || '');
    if (o && o.date === day && o.models && typeof o.models === 'object') return o.models;
  } catch { /* ignore */ }
  return {};
}

function modelUsageJson(entry, models, provider) {
  return JSON.stringify({ date: quotaDayKey(provider || (entry && entry.provider) || ''), models: models || {} });
}

// In-memory runtime state per key id. It survives cache refreshes and holds
// counters not yet written to D1 plus reservations/RPM windows.
const keyRuntime = new Map();
const poolCache = { rows: [], loadedAt: 0, loading: null };
const poolFlushState = { inFlight: null, timer: null, lastAt: 0, dirty: false };

function newPending(provider) {
  return {
    provider: provider || '',
    ok: 0, err: 0, tokensIn: 0, tokensOut: 0,
    lastUsedTs: 0, lastOkTs: 0, lastErrorTs: 0, lastError: '',
    cooldownUntil: 0, cooldownReason: '',
    day: '', usage: 0, models: {}
  };
}

function getKeyRuntime(id) {
  let rt = keyRuntime.get(id);
  if (!rt) {
    rt = { pending: newPending(), inflight: 0, inflightModels: {}, windows: new Map() };
    keyRuntime.set(id, rt);
  }
  return rt;
}

function hasPending(rt) {
  const p = rt && rt.pending;
  if (!p) return false;
  return !!(p.ok || p.err || p.tokensIn || p.tokensOut || p.usage ||
    Object.keys(p.models || {}).length || p.cooldownUntil || p.lastOkTs || p.lastErrorTs || p.lastUsedTs);
}

function hasAnyPoolPending() {
  for (const rt of keyRuntime.values()) if (hasPending(rt)) return true;
  return false;
}

function ensurePendingDay(p, provider) {
  const day = quotaDayKey(provider);
  if (p.day !== day) {
    p.day = day;
    p.usage = 0;
    p.models = {};
  }
  if (!p.provider) p.provider = provider || '';
  return day;
}

function mergeModels(base, extra) {
  const out = Object.assign({}, base || {});
  for (const [m, c] of Object.entries(extra || {})) {
    if (!c) continue;
    out[m] = (out[m] || 0) + c;
  }
  return out;
}

function pendingModelsForDay(rt, provider) {
  const p = rt && rt.pending;
  if (!p || p.day !== quotaDayKey(provider)) return {};
  return p.models || {};
}

function rowModelCounts(row, provider) {
  const day = quotaDayKey(provider);
  const base = row.usage_date === day ? parseModelUsage(row.model_usage, provider) : {};
  const rt = keyRuntime.get(row.id);
  return mergeModels(base, pendingModelsForDay(rt, provider));
}

function rowUsageToday(row, provider) {
  const day = quotaDayKey(provider);
  const base = row.usage_date === day ? (row.usage_count || 0) : 0;
  const rt = keyRuntime.get(row.id);
  const pending = rt && rt.pending && rt.pending.day === day ? (rt.pending.usage || 0) : 0;
  return base + pending;
}

function rowCooldown(row) {
  let base = row.cooldown_until || 0;
  // Old worker versions treated a bare 403 Forbidden as a 24h auth failure,
  // which paused healthy keys for a whole day. Ignore that legacy marker;
  // the new route code retries such keys (with a short cooldown on failure).
  if (base > 0 && row.cooldown_reason === 'auth' &&
      /forbidden/i.test(row.last_error || '') &&
      !/invalid|revoked|api.?key|unauthor|permission|suspend|deactivat/i.test(row.last_error || '')) {
    base = 0;
  }
  const rt = keyRuntime.get(row.id);
  return Math.max(base, rt && rt.pending ? (rt.pending.cooldownUntil || 0) : 0);
}

function rowCooldownReason(row) {
  const rt = keyRuntime.get(row.id);
  if (rt && rt.pending && rt.pending.cooldownUntil >= (row.cooldown_until || 0) && rt.pending.cooldownReason) {
    return rt.pending.cooldownReason;
  }
  return row.cooldown_reason || '';
}

async function loadPoolRows(env, force) {
  const now = Date.now();
  if (!force && poolCache.rows.length && now - poolCache.loadedAt < POOL_CACHE_TTL_MS) {
    return poolCache.rows;
  }
  if (!force && poolCache.loading) return poolCache.loading;
  const task = (async () => {
    let rows = [];
    if (env.DB) {
      try {
        const { results } = await env.DB.prepare('SELECT * FROM llm_keys ORDER BY id').all();
        rows = results || [];
        poolCache.rows = rows;
        poolCache.loadedAt = Date.now();
        return rows;
      } catch {
        // Keep stale rows if we have them; retry soon.
        if (poolCache.rows.length) {
          poolCache.loadedAt = Date.now() - POOL_CACHE_TTL_MS + 1500;
          return poolCache.rows;
        }
        poolCache.loadedAt = Date.now() - POOL_CACHE_TTL_MS + 1500;
        return [];
      }
    }
    rows = memoryKeys.slice();
    poolCache.rows = rows;
    poolCache.loadedAt = Date.now();
    return rows;
  })();
  poolCache.loading = task;
  try { return await task; } finally { if (poolCache.loading === task) poolCache.loading = null; }
}

async function loadAllKeys(env) {
  return loadPoolRows(env);
}

function invalidatePoolCache() {
  poolCache.loadedAt = 0;
}

async function addKeyRow(env, provider, label, apiKey) {
  const now = Date.now();
  const cleanLabel = str(label, 60);
  if (env.DB) {
    await env.DB.prepare(
      'INSERT INTO llm_keys (provider, label, api_key, enabled, created_at) VALUES (?, ?, ?, 1, ?) ' +
      'ON CONFLICT(provider, api_key) DO UPDATE SET enabled = 1, label = excluded.label'
    ).bind(provider, cleanLabel, apiKey, now).run();
    invalidatePoolCache();
    return;
  }
  const existing = memoryKeys.find(k => k.provider === provider && k.api_key === apiKey);
  if (existing) { existing.enabled = 1; existing.label = cleanLabel; invalidatePoolCache(); return; }
  memoryKeys.push({
    id: memoryKeyNextId++, provider, label: cleanLabel, api_key: apiKey, enabled: 1, created_at: now,
    cooldown_until: 0, cooldown_reason: '', last_used_ts: 0, last_ok_ts: 0, last_error_ts: 0,
    last_error: '', success_count: 0, error_count: 0, usage_date: '', usage_count: 0,
    model_usage: '', tokens_in: 0, tokens_out: 0
  });
  invalidatePoolCache();
}

async function deleteKeyRow(env, id) {
  if (env.DB) {
    await env.DB.prepare('DELETE FROM llm_keys WHERE id = ?').bind(id).run();
  } else {
    const i = memoryKeys.findIndex(k => k.id === id);
    if (i >= 0) memoryKeys.splice(i, 1);
  }
  keyRuntime.delete(id);
  invalidatePoolCache();
}

async function patchKeyRow(env, id, patch) {
  if (env.DB) {
    const cols = Object.keys(patch);
    if (!cols.length) return;
    const sql = 'UPDATE llm_keys SET ' + cols.map(c => c + ' = ?').join(', ') + ' WHERE id = ?';
    await env.DB.prepare(sql).bind(...cols.map(c => patch[c]), id).run();
  } else {
    const row = memoryKeys.find(k => k.id === id);
    if (row) Object.assign(row, patch);
  }
  const cached = poolCache.rows.find(k => k.id === id);
  if (cached) Object.assign(cached, patch);
  invalidatePoolCache();
}

function resetKeyRuntime(id) {
  const rt = keyRuntime.get(id);
  if (!rt) return;
  rt.pending.cooldownUntil = 0;
  rt.pending.cooldownReason = '';
  const cached = poolCache.rows.find(k => k.id === id);
  if (cached) { cached.cooldown_until = 0; cached.cooldown_reason = ''; }
}

function recordKeySuccess(env, row, durationMs, usage, inputLen, model, ctx) {
  const now = Date.now();
  const rt = getKeyRuntime(row.id);
  const p = rt.pending;
  ensurePendingDay(p, row.provider);
  p.ok++;
  p.tokensIn += (usage && usage.prompt_tokens) || 0;
  p.tokensOut += (usage && usage.completion_tokens) || 0;
  p.lastUsedTs = Math.max(p.lastUsedTs, now);
  p.lastOkTs = Math.max(p.lastOkTs, now);
  p.usage++;
  if (model) p.models[model] = (p.models[model] || 0) + 1;
  schedulePoolFlush(env, ctx, false);
}

function recordKeyFailure(env, row, reason, cooldownMs, errorText, model, ctx) {
  const now = Date.now();
  const rt = getKeyRuntime(row.id);
  const p = rt.pending;
  ensurePendingDay(p, row.provider);
  p.err++;
  p.lastUsedTs = Math.max(p.lastUsedTs, now);
  p.lastErrorTs = now;
  p.lastError = str(errorText, 240);
  if (cooldownMs > 0) {
    const until = now + Math.max(0, cooldownMs);
    if (until > p.cooldownUntil) {
      p.cooldownUntil = until;
      p.cooldownReason = str(reason, 40);
    }
  }
  schedulePoolFlush(env, ctx, true);
}

function mergePendingInto(target, snap) {
  target.ok += snap.ok || 0;
  target.err += snap.err || 0;
  target.tokensIn += snap.tokensIn || 0;
  target.tokensOut += snap.tokensOut || 0;
  target.lastUsedTs = Math.max(target.lastUsedTs || 0, snap.lastUsedTs || 0);
  target.lastOkTs = Math.max(target.lastOkTs || 0, snap.lastOkTs || 0);
  if ((snap.lastErrorTs || 0) >= (target.lastErrorTs || 0)) {
    target.lastErrorTs = Math.max(target.lastErrorTs || 0, snap.lastErrorTs || 0);
    if (snap.lastError) target.lastError = snap.lastError;
  }
  if ((snap.cooldownUntil || 0) > (target.cooldownUntil || 0)) {
    target.cooldownUntil = snap.cooldownUntil;
    target.cooldownReason = snap.cooldownReason || '';
  }
  if (snap.day) {
    if (!target.day || target.day < snap.day) {
      target.day = snap.day;
      target.usage = snap.usage || 0;
      target.models = Object.assign({}, snap.models || {});
    } else if (target.day === snap.day) {
      target.usage += snap.usage || 0;
      target.models = mergeModels(target.models, snap.models || {});
    }
  }
}

function applySnapshotToRow(row, snap) {
  if (!row || !snap) return;
  row.success_count = (row.success_count || 0) + (snap.ok || 0);
  row.error_count = (row.error_count || 0) + (snap.err || 0);
  row.tokens_in = (row.tokens_in || 0) + (snap.tokensIn || 0);
  row.tokens_out = (row.tokens_out || 0) + (snap.tokensOut || 0);
  row.last_used_ts = Math.max(row.last_used_ts || 0, snap.lastUsedTs || 0);
  row.last_ok_ts = Math.max(row.last_ok_ts || 0, snap.lastOkTs || 0);
  const errLatest = (snap.err || 0) > 0 && (snap.lastErrorTs || 0) >= (snap.lastOkTs || 0);
  const okLatest = (snap.ok || 0) > 0 && (snap.lastOkTs || 0) >= (snap.lastErrorTs || 0);
  if (errLatest && (snap.lastErrorTs || 0) >= (row.last_error_ts || 0)) {
    row.last_error_ts = Math.max(row.last_error_ts || 0, snap.lastErrorTs || 0);
    row.last_error = snap.lastError || row.last_error || '';
  } else if (okLatest) {
    row.last_error = '';
  }
  if (snap.day) {
    const provider = row.provider;
    const baseModels = row.usage_date === snap.day ? parseModelUsage(row.model_usage, provider) : {};
    const baseCount = row.usage_date === snap.day ? (row.usage_count || 0) : 0;
    row.usage_date = snap.day;
    row.usage_count = baseCount + (snap.usage || 0);
    row.model_usage = JSON.stringify({ date: snap.day, models: mergeModels(baseModels, snap.models || {}) });
  }
  if ((snap.cooldownUntil || 0) > (row.cooldown_until || 0)) {
    row.cooldown_until = snap.cooldownUntil;
    row.cooldown_reason = snap.cooldownReason || row.cooldown_reason || '';
  }
}

function buildKeyUpdateStatement(env, id, snap, baseRow) {
  const cols = [
    'success_count = success_count + ?',
    'error_count = error_count + ?',
    'tokens_in = tokens_in + ?',
    'tokens_out = tokens_out + ?',
    'last_used_ts = MAX(last_used_ts, ?)',
    'last_ok_ts = MAX(last_ok_ts, ?)',
    'last_error_ts = MAX(last_error_ts, ?)',
    "last_error = CASE WHEN ? = 1 THEN ? WHEN ? = 1 THEN '' ELSE last_error END",
    'cooldown_reason = CASE WHEN ? > cooldown_until THEN ? ELSE cooldown_reason END',
    'cooldown_until = CASE WHEN ? > cooldown_until THEN ? ELSE cooldown_until END'
  ];
  const errLatest = (snap.err || 0) > 0 && (snap.lastErrorTs || 0) >= (snap.lastOkTs || 0);
  const okLatest = (snap.ok || 0) > 0 && (snap.lastOkTs || 0) >= (snap.lastErrorTs || 0);
  const binds = [
    snap.ok || 0, snap.err || 0, snap.tokensIn || 0, snap.tokensOut || 0,
    snap.lastUsedTs || 0, snap.lastOkTs || 0, snap.lastErrorTs || 0,
    errLatest ? 1 : 0, snap.lastError || '', okLatest ? 1 : 0,
    snap.cooldownUntil || 0, snap.cooldownReason || '',
    snap.cooldownUntil || 0, snap.cooldownUntil || 0
  ];
  if (snap.day) {
    const provider = baseRow ? baseRow.provider : (snap.provider || '');
    const baseModels = baseRow && baseRow.usage_date === snap.day
      ? parseModelUsage(baseRow.model_usage, provider) : {};
    const modelsJson = JSON.stringify({ date: snap.day, models: mergeModels(baseModels, snap.models || {}) });
    cols.push('usage_date = ?');
    cols.push('usage_count = CASE WHEN usage_date = ? THEN usage_count + ? ELSE ? END');
    cols.push('model_usage = ?');
    binds.push(snap.day, snap.day, snap.usage || 0, snap.usage || 0, modelsJson);
  }
  binds.push(id);
  return env.DB.prepare('UPDATE llm_keys SET ' + cols.join(', ') + ' WHERE id = ?').bind(...binds);
}

async function doFlushPoolStats(env) {
  const items = [];
  for (const [id, rt] of keyRuntime.entries()) {
    if (!hasPending(rt)) continue;
    const snap = rt.pending;
    rt.pending = newPending(rt.pending.provider);
    items.push({ id, rt, snap });
  }
  if (!items.length) return true;
  if (!env.DB) {
    for (const { id, snap } of items) {
      const row = memoryKeys.find(k => k.id === id);
      if (row) applySnapshotToRow(row, snap);
    }
    return true;
  }
  const cachedRows = poolCache.rows || [];
  let ok = false;
  try {
    const stmts = items.map(({ id, snap }) => {
      const baseRow = cachedRows.find(r => r.id === id) || memoryKeys.find(r => r.id === id) || null;
      return buildKeyUpdateStatement(env, id, snap, baseRow);
    });
    if (typeof env.DB.batch === 'function') {
      await env.DB.batch(stmts);
    } else {
      for (const st of stmts) await st.run();
    }
    ok = true;
  } catch (_) {
    ok = false;
  }
  if (ok) {
    for (const { id, snap } of items) {
      const row = poolCache.rows.find(r => r.id === id) || memoryKeys.find(r => r.id === id);
      if (row) applySnapshotToRow(row, snap);
    }
  } else {
    // Keep the deltas for the next flush; merge with anything new.
    for (const { id, snap } of items) {
      const rt = getKeyRuntime(id);
      mergePendingInto(rt.pending, snap);
    }
  }
  return ok;
}

function flushPoolStats(env) {
  if (poolFlushState.inFlight) return poolFlushState.inFlight;
  const task = (async () => {
    try {
      for (let i = 0; i < 4; i++) {
        poolFlushState.dirty = false;
        if (!hasAnyPoolPending() && !poolFlushState.dirty) break;
        const ok = await doFlushPoolStats(env);
        if (!ok) break;
        if (!hasAnyPoolPending() && !poolFlushState.dirty) break;
      }
    } catch { /* best effort */ }
    poolFlushState.lastAt = Date.now();
  })().finally(() => {
    if (poolFlushState.inFlight === task) poolFlushState.inFlight = null;
  });
  poolFlushState.inFlight = task;
  return task;
}

function schedulePoolFlush(env, ctx, urgent) {
  if (!hasAnyPoolPending()) return;
  if (poolFlushState.inFlight) {
    poolFlushState.dirty = true;
    return;
  }
  const now = Date.now();
  const due = urgent || (now - poolFlushState.lastAt >= POOL_FLUSH_DELAY_MS);
  if (due) {
    const p = flushPoolStats(env);
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p.catch(() => {}));
    else p.catch(() => {});
    return;
  }
  if (poolFlushState.timer) return;
  const delay = Math.max(50, POOL_FLUSH_DELAY_MS - (now - poolFlushState.lastAt));
  const wait = new Promise(resolve => {
    poolFlushState.timer = setTimeout(() => {
      poolFlushState.timer = null;
      flushPoolStats(env).catch(() => {}).finally(resolve);
    }, delay);
  });
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(wait);
  else wait.catch(() => {});
}

function parseRetryDelayMs(text, headers) {
  try {
    if (headers) {
      const ra = headers.get('retry-after') || headers.get('Retry-After');
      if (ra) {
        const n = parseFloat(ra);
        if (isFinite(n)) return n * 1000;
        const m = String(ra).match(/^[A-Za-z]{3}, (\d{2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/);
        if (m) {
          const t = Date.parse(ra);
          if (isFinite(t)) return Math.max(0, t - Date.now());
        }
      }
    }
  } catch { /* ignore */ }
  const s = String(text || '');
  // Gemini details: "retryDelay": "67131s"
  let m = s.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (m) return Math.round(parseFloat(m[1]) * 1000);
  // Gemini text: "Please retry in 18h38m51.44s"
  m = s.match(/retry in ([0-9dhms.]+)/i) || s.match(/try again in ([0-9dhms.]+)/i);
  if (m) {
    let ms = 0, matchedAny = false;
    for (const part of m[1].matchAll(/(\d+(?:\.\d+)?)(d|h|m|s)/gi)) {
      matchedAny = true;
      const v = parseFloat(part[1]);
      const unit = part[2].toLowerCase();
      ms += v * (unit === 'd' ? 86400000 : unit === 'h' ? 3600000 : unit === 'm' ? 60000 : 1000);
    }
    if (matchedAny && ms > 0) return Math.round(ms);
  }
  return 0;
}

function nextUtcMidnightMs() {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

function nextQuotaResetMs(provider) {
  const cfg = provider && KEY_PROVIDERS[provider];
  if (cfg && cfg.quotaTz === 'America/Los_Angeles') {
    // Midnight Pacific is 08:00 UTC (PST) / 07:00 UTC (PDT); use 08:00 UTC
    // conservatively so we never wake up before the reset.
    const d = new Date();
    const today8 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 0, 0);
    return Date.now() < today8 ? today8 : today8 + 24 * 3600 * 1000;
  }
  return nextUtcMidnightMs();
}

// Models (especially Gemini writing LaTeX like \cdot, \frac, \left) sometimes
// put a single backslash into a JSON string, which makes JSON.parse reject an
// otherwise correct answer. Double only invalid escapes (valid JSON escapes
// are preserved), then parse again.
function repairJsonEscapes(raw) {
  const s = String(raw || '');
  let out = '';
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (!inString) {
      out += c;
      if (c === '"') inString = true;
      continue;
    }
    if (c === '"') { out += c; inString = false; continue; }
    if (c === '\\') {
      const next = s[i + 1];
      if (next === undefined) { out += '\\\\'; continue; }
      if (next === '"' || next === '\\' || next === '/' || next === 'b' || next === 'f' || next === 'n' || next === 'r' || next === 't') {
        out += c + next;
        i++;
        continue;
      }
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
        out += '\\u';
        i++;
        continue;
      }
      out += '\\\\';
      continue;
    }
    out += c;
  }
  return out;
}

function extractJsonCandidates(raw) {
  const cleaned = String(raw || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const out = [];
  let from = 0;
  while (true) {
    const start = cleaned.indexOf('{', from);
    if (start < 0) break;
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < cleaned.length; i++) {
      const c = cleaned[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          const candidate = cleaned.slice(start, i + 1);
          try { out.push(JSON.parse(candidate)); } catch {
            try { out.push(JSON.parse(repairJsonEscapes(candidate))); } catch { /* keep scanning */ }
          }
          break;
        }
      }
    }
    from = start + 1;
  }
  return out;
}

function extractFirstJsonObject(raw) {
  const cleaned = String(raw || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  let from = 0;
  while (true) {
    const start = cleaned.indexOf('{', from);
    if (start < 0) return null;
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < cleaned.length; i++) {
      const c = cleaned[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          const candidate = cleaned.slice(start, i + 1);
          try { JSON.parse(candidate); return candidate; } catch {
            const repaired = repairJsonEscapes(candidate);
            try { JSON.parse(repaired); return repaired; } catch { /* keep scanning */ }
          }
          break;
        }
      }
    }
    from = start + 1;
  }
}

// ---------- Android /api/llm answer-safety rules ----------
// The Android app owns its local prompt and post-processes letters by option
// position (AiClient.parseResult). Old installed APKs cannot be edited, so the
// server injects label-alphabet + single-choice rules into the prompt and
// normalizes the model JSON before returning it. This fixes:
//  - Latin option labels (A/B/C) being turned into Cyrillic (А/Б/В);
//  - several/all answers returned for a single-choice test.
const ANDROID_SERVER_RULES = '\n\nCRITICAL SERVER CHECKS (highest priority; apply before answering): ' +
  'A) ACCURACY PROTOCOL: Read the screen carefully and transcribe the question and EVERY option exactly (numbers, signs, exponents, fractions, punctuation, NOT/EXCEPT/only/all words, units). Do not rely on typical textbook patterns — solve the exact question and options shown. Solve from first principles in "solution" with real step-by-step work, then run an independent verification pass: re-read the question, recheck the calculations/grammar/rules, compare EVERY option, and explicitly eliminate wrong distractors. If two options look plausible, re-read the exact wording for restrictions (NOT/EXCEPT/only/at least) and choose the one that satisfies ALL conditions. For math: show the actual computation and verify by substitution/back-check; for Ukrainian language: apply the exact rule to every word in every option; for English: check tense/time markers, agreement and the whole sentence; for facts/literature/history: verify exact names, dates and works; for matching/ordering: verify every pair/position independently. If the first answer fails verification, correct it before returning JSON. Never answer from a quick guess. ' +
  'B) OPTION LABELS & NO-LABEL TESTS: Look at the visible option labels on the screen. Tests may have MANY options (8, 10, 12 or more), and the list may extend beyond the visible screen/scroll. Transcribe EVERY visible option in order and use the exact labels as shown across the FULL alphabets: Latin A–Z and Cyrillic А, Б, В, Г, Д, Е, Є, Ж, З, И, І, Ї, Й, К, ... — never stop at А–Г or A–D and never invent a letter if the correct option label is cut off or not visible. If options have visible labels: set "labels_visible":true, put the exact visible label at the start of each options item ("A. text" ... "J. text" or "А. text" ...), use the same script everywhere (Latin labels A/B/C... or Cyrillic labels А/Б/В...; Cyrillic А looks like Latin A and Cyrillic В looks like Latin B — decide from the other labels and the language of the question/options, not the first glyph alone), and for an answer whose label cannot be determined set letter to "" and put the exact option text in text — do NOT invent a letter (the app will show the answer text in the card). If options have NO visible letter labels at all (for example Vseosvita shows only plain answer text without letters), DO NOT invent visible labels: copy the option texts exactly in order, set "labels_visible":false; the server will number the options by order for the app (Latin for English tests, Cyrillic for Ukrainian tests). Always add "label_script":"latin" or "label_script":"cyrillic". ' +
  'C) SINGLE CHOICE BY DEFAULT: Unless the task explicitly allows several answers (text like "кілька правильних відповідей", "оберіть усі", "select all", checkboxes/multiple-select), it is single-choice: return EXACTLY ONE answers entry — the single best option, placed FIRST — and set "selection_mode":"single". Never return all options or several alternative answers because several look plausible; pick the single most likely correct option. Use "selection_mode":"multiple" only for an explicitly multiple-answer question, and "selection_mode":"matching" for matching/ordering tasks (one entry per pair/position). ' +
  'D) HONEST CONFIDENCE & SEARCH: Set confidence only after verification: 0.98–1.0 only for a fully verified, unambiguous answer (never 0.90+ for a guess); 0.70–0.85 when there is any doubt, ambiguity or possible trap; 0.50–0.69 when guessing. Web search is available and encouraged for factual questions (literature, history, dates, names, geography, science facts, quotes, current events): if you are not 100% sure from memory, set needs_search:true with a precise short self-contained search_query — do not leave search_query empty (never for pure math/grammar calculations). If web search results are provided in the user message, use them to verify and correct the answer; do not ignore them. ' +
  'E) Keep all requested answer fields; label_script, labels_visible and selection_mode are required metadata fields (the server uses them and removes them before showing the answer).';

const OPTION_LATIN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const OPTION_CYRILLIC_ALPHABET = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Є', 'Ж', 'З', 'И', 'І', 'Ї', 'Й', 'К', 'Л', 'М', 'Н', 'О', 'П', 'Р', 'С', 'Т', 'У', 'Ф', 'Х', 'Ц', 'Ч', 'Ш', 'Щ', 'Ь', 'Ю', 'Я'];
// Alphabets hardcoded in the installed AiClient.kt letterForIndex(); used only
// to decide whether an old APK can recompute the same letter itself.
const APK_LATIN_ALPHABET = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const APK_CYRILLIC_ALPHABET = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З', 'Є', 'И', 'І'];

function hasMultipleChoiceCue(text) {
  return /(кілька\s+правильн|декілька\s+правильн|оберіть\s+(усі|всі|кілька)|виберіть\s+(усі|всі|кілька)|усі\s+правильн|всі\s+правильн|select\s+all|choose\s+all|all\s+that\s+apply|multiple\s+(answers?|choice|correct)|more\s+than\s+one|several\s+(correct|answers)|checkbox)/i.test(String(text || ''));
}

function normalizeScriptName(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (/^(lat|latin|english|en\b)/.test(s)) return 'latin';
  if (/^(cyr|cyrillic|ukr|ukrainian|uk\b|ua\b)/.test(s)) return 'cyrillic';
  return '';
}

function splitOptionLabel(raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (!t) return { label: '', script: '', text: '' };
  const c = t[0];
  let script = '';
  if (/[A-Za-z]/.test(c)) script = 'latin';
  else if (/[А-Яа-яІіЇїЄєҐґ]/.test(c)) script = 'cyrillic';
  if (!script) return { label: '', script: '', text: t };
  if (t.length > 1 && !/[\s\.\)\:\—\-–]/.test(t[1])) return { label: '', script: '', text: t };
  let rest = t.slice(1);
  if (rest) rest = rest.replace(/^[\s\.\)\:\—\-–]+/, '');
  return { label: c.toUpperCase(), script, text: rest.trim() };
}

function detectSequentialLabelScript(options) {
  if (!Array.isArray(options) || options.length < 2) return '';
  for (const script of ['latin', 'cyrillic']) {
    const alphabet = script === 'latin' ? OPTION_LATIN_ALPHABET : OPTION_CYRILLIC_ALPHABET;
    let matched = 0;
    let labeled = 0;
    let anyWrong = false;
    for (let i = 0; i < options.length; i++) {
      const sp = splitOptionLabel(options[i]);
      if (!sp.label) continue;
      labeled++;
      if (sp.script === script && sp.label === alphabet[i]) matched++;
      else anyWrong = true;
    }
    if (labeled >= 2 && matched >= 2 && !anyWrong) return script;
  }
  return '';
}

function countLettersInValue(value, out) {
  if (Array.isArray(value)) { value.forEach(v => countLettersInValue(v, out)); return; }
  if (typeof value !== 'string') return;
  for (const ch of value) {
    if (ch >= '\u0400' && ch <= '\u04FF') out.cyr++;
    else if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) out.lat++;
  }
}

function optionLabelStats(options) {
  const stats = { lat: 0, cyr: 0, latStrong: 0, cyrStrong: 0 };
  for (const o of (options || [])) {
    const sp = splitOptionLabel(o);
    if (!sp.label) continue;
    if (sp.script === 'latin') {
      stats.lat++;
      // A/B/E/C/H look like Cyrillic letters; these are unambiguously Latin.
      if (/[DFGJ-NP-Z]/.test(sp.label)) stats.latStrong++;
    } else if (sp.script === 'cyrillic') {
      stats.cyr++;
      // А/В/Е/К/М/Н/О/Р/С/Т/У/Х look like Latin; these are unambiguously Cyrillic.
      if (/[БГДЄЖЗИІЇЙЛФЦЧШЩЬЮЯ]/.test(sp.label)) stats.cyrStrong++;
    }
  }
  return stats;
}

function inferLabelScript(obj, options) {
  const meta = normalizeScriptName(obj && obj.label_script);
  const seq = detectSequentialLabelScript(options);
  if (seq) return seq;
  const stats = optionLabelStats(options);
  // Clear glyph evidence from the visible labels beats a wrong model guess
  // (models often transcribe Cyrillic "А" as Latin "A" because they look identical).
  if (stats.cyrStrong > 0 && stats.latStrong === 0) return 'cyrillic';
  if (stats.latStrong > 0 && stats.cyrStrong === 0) return 'latin';
  const metaLabelsRaw = obj && obj.labels_visible;
  const metaSaysNoLabels = metaLabelsRaw === false || metaLabelsRaw === 'false';
  const textCounts = { cyr: 0, lat: 0 };
  countLettersInValue(obj && obj.question, textCounts);
  countLettersInValue(options || [], textCounts);
  // When options have NO visible labels, the script follows the test language
  // (Vseosvita plain-text options): Ukrainian test -> Cyrillic, English -> Latin.
  if (metaSaysNoLabels && textCounts.cyr !== textCounts.lat && (textCounts.cyr > 0 || textCounts.lat > 0)) {
    return textCounts.cyr > textCounts.lat ? 'cyrillic' : 'latin';
  }
  if (meta) return meta;
  if (textCounts.cyr !== textCounts.lat && (textCounts.cyr > 0 || textCounts.lat > 0)) {
    return textCounts.cyr > textCounts.lat ? 'cyrillic' : 'latin';
  }
  const letterCounts = { cyr: 0, lat: 0 };
  countLettersInValue(obj && obj.letter, letterCounts);
  countLettersInValue(obj && obj.letters, letterCounts);
  if (Array.isArray(obj && obj.answers)) {
    for (const a of obj.answers) if (a) countLettersInValue(a.letter, letterCounts);
  }
  if (letterCounts.cyr > letterCounts.lat && letterCounts.cyr > 0) return 'cyrillic';
  if (letterCounts.lat > letterCounts.cyr && letterCounts.lat > 0) return 'latin';
  if (stats.cyr > stats.lat) return 'cyrillic';
  if (stats.lat > stats.cyr) return 'latin';
  return '';
}

function labelMatchesExpected(sp, expected, script) {
  if (!sp || !sp.label || !expected) return false;
  return sp.label === expected || convertLabelToken(sp.label, script) === expected;
}

function convertLabelToken(ch, target) {
  if (!target) return ch;
  if (target === 'latin') {
    const idx = OPTION_CYRILLIC_ALPHABET.indexOf(ch.toUpperCase());
    if (idx >= 0 && idx < OPTION_LATIN_ALPHABET.length) return OPTION_LATIN_ALPHABET[idx];
    if (/[A-Za-z]/.test(ch)) return ch.toUpperCase();
    return ch;
  }
  if (target === 'cyrillic') {
    const idx = OPTION_LATIN_ALPHABET.indexOf(ch.toUpperCase());
    if (idx >= 0 && idx < OPTION_CYRILLIC_ALPHABET.length) return OPTION_CYRILLIC_ALPHABET[idx];
    if (/[А-Яа-яІіЇїЄєҐґ]/.test(ch)) return ch.toUpperCase();
    return ch;
  }
  return ch;
}

function convertLetterField(value, target) {
  if (Array.isArray(value)) return value.map(v => convertLetterField(v, target));
  if (typeof value !== 'string' || !target) return value;
  return value.replace(/[A-Za-zА-Яа-яІіЇїЄєҐґ]/g, ch => convertLabelToken(ch, target));
}

function normalizeCompareText(s) {
  const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  const SUB = '₀₁₂₃₄₅₆₇₈₉';
  let t = String(s == null ? '' : s);
  t = t.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, c => String(SUP.indexOf(c)));
  t = t.replace(/[₀₁₂₃₄₅₆₇₈₉]/g, c => String(SUB.indexOf(c)));
  return t.replace(/[−–—]/g, '-').replace(/ /g, ' ').trim().toLowerCase().replace(/\s+/g, ' ');
}

function compactCompareText(s) {
  return normalizeCompareText(s).replace(/\s+/g, '');
}

function normAnswerText(s) {
  return normalizeCompareText(s).replace(/[“”„‟ʼ’`]/g, "'");
}

function findOptionIndexForText(text, cleanOptions) {
  if (!Array.isArray(cleanOptions) || !cleanOptions.length) return -1;
  const n = normAnswerText(text);
  if (!n) return -1;
  let idx = cleanOptions.findIndex(t => normAnswerText(t) === n);
  if (idx >= 0) return idx;
  const nc = compactCompareText(text);
  if (nc) {
    idx = cleanOptions.findIndex(t => compactCompareText(t) === nc);
    if (idx >= 0) return idx;
  }
  const sp = splitOptionLabel(String(text == null ? '' : text));
  if (sp.text) {
    const n2 = normAnswerText(sp.text);
    idx = cleanOptions.findIndex(t => normAnswerText(t) === n2);
    if (idx >= 0) return idx;
  }
  return cleanOptions.findIndex(t => {
    const nt = normAnswerText(t);
    if (!nt) return false;
    return (n.length >= 4 && n.includes(nt)) || (nt.length >= 4 && nt.includes(n));
  });
}

function stripLeadingOptionLabelText(s) {
  const sp = splitOptionLabel(String(s == null ? '' : s).trim());
  return sp.label && sp.text ? sp.text : '';
}

function matchOptionIndexesByText(text, options) {
  const parts = String(text == null ? '' : text).split(/\s*•\s*/).map(x => x.trim()).filter(Boolean);
  if (!parts.length || !Array.isArray(options) || !options.length) return [];
  const out = [];
  for (const part of parts) {
    const variants = [part];
    const stripped = stripLeadingOptionLabelText(part);
    if (stripped) variants.push(stripped);
    let found = -1;
    for (const v of variants) {
      const n = normalizeCompareText(v);
      const c = compactCompareText(v);
      if (!n) continue;
      found = options.findIndex(o => normalizeCompareText(o) === n);
      if (found < 0) found = options.findIndex(o => compactCompareText(o) === c);
      if (found >= 0) break;
    }
    if (found < 0) return [];
    out.push(found);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function optionLabelMatchesSequence(sp, idx) {
  if (!sp || !sp.label) return false;
  const lat = OPTION_LATIN_ALPHABET[idx] || '';
  const cyr = OPTION_CYRILLIC_ALPHABET[idx] || '';
  return sp.label === lat || sp.label === cyr;
}

function cleanGatewayOptions(options) {
  const list = Array.isArray(options) ? options.map(o => String(o == null ? '' : o).trim()) : [];
  const parsed = list.map(o => splitOptionLabel(o));
  let matching = 0;
  for (let i = 0; i < list.length; i++) {
    if (optionLabelMatchesSequence(parsed[i], i)) matching++;
  }
  const shouldStrip = matching >= 2 || (list.length === 1 && matching === 1);
  return list.map((o, i) => {
    const sp = parsed[i];
    if (shouldStrip && sp.label && sp.text && optionLabelMatchesSequence(sp, i)) return sp.text;
    return o;
  });
}

// iOS userscripts send the visible answer buttons verbatim, so an option may
// start with its on-page label ("A 24"). When junk entries from the page HUD
// shift the list (e.g. ["Дислексія", "Завершити", "A 24", "B 5"]), the letter
// by index no longer matches what the student sees. Count labels once and
// prefer the label printed in the chosen option; fall back to the position.
function gatewayLabeledOptions(options) {
  return (options || []).reduce((n, o) => n + (splitOptionLabel(o).label ? 1 : 0), 0);
}

function gatewayLettersForIndexes(options, indexes, labeledCount) {
  return (indexes || []).map(i => {
    if (labeledCount >= 2 && options && options[i]) {
      const sp = splitOptionLabel(options[i]);
      if (sp.label) return sp.label;
    }
    return OPTION_LATIN_ALPHABET[i] || '';
  }).filter(Boolean);
}

// The iOS client's fallback extractor can send page chrome and letter badges
// together with the real options: Naurok's runner has "Дислексія",
// "Завершити" and "50 : 50" buttons, and older scripts also sent the whole
// answers container. Clean the list the model sees while remembering original
// positions, so the client can still highlight the right element.
function gatewayPromptOptions(rawOptions) {
  const raw = Array.isArray(rawOptions) ? rawOptions : [];
  const identity = { map: raw.map((_, i) => i) };
  if (raw.length < 3) return identity;
  const normalized = raw.map(o => normalizeCompareText(o));
  const keep = [];
  for (let i = 0; i < raw.length; i++) {
    const text = String(raw[i] || '').trim();
    if (!text) continue;
    const n = normalized[i];
    if (!n || n.length > 300) continue;
    if (/^(дислексія|завершити|перевірити|далі|назад|toggle navigation|проверить|завершить|далее)$/.test(n)) continue;
    if (/^50\s*[:\-]\s*50(?:\s*\d+)?$/.test(n)) continue;
    if (/^[a-zа-яєіїґ]$/i.test(text)) continue;
    // Drop a container that holds several lettered options ("A 40… B 60…").
    const prefixes = (text.match(/(?:^|[\s;,.])[A-Za-zА-Яа-яЄєІіЇїҐ]\s*[.)]?\s+/g) || []);
    let contained = 0;
    if (prefixes.length >= 2) {
      for (let j = 0; j < raw.length; j++) {
        if (j === i) continue;
        const other = stripLeadingOptionLabelText(raw[j]) || String(raw[j] || '').trim();
        const on = normalizeCompareText(other);
        if (on.length >= 2 && n.includes(on)) contained++;
      }
    }
    if (contained >= 2) continue;
    keep.push(i);
  }
  if (keep.length < 2) return identity;
  return { map: keep };
}

function appendAndroidServerRules(body) {
  if (!body || !Array.isArray(body.messages) || !body.messages.length) return body;
  const messages = body.messages.map(m => (m && typeof m === 'object' ? { ...m } : m));
  const idx = messages.findIndex(m => m && m.role === 'system' && typeof m.content === 'string');
  if (idx >= 0) {
    if (!messages[idx].content.includes('CRITICAL SERVER CHECKS')) messages[idx].content += ANDROID_SERVER_RULES;
  } else {
    messages.unshift({ role: 'system', content: ANDROID_SERVER_RULES.trim() });
  }
  return { ...body, messages };
}

function normalizeAndroidLlmContent(rawContent) {
  if (typeof rawContent !== 'string' || rawContent.indexOf('{') < 0) return rawContent;
  let candidates;
  try { candidates = extractJsonCandidates(rawContent); } catch { return rawContent; }
  if (!candidates || !candidates.length) return rawContent;
  const obj = candidates.find(o => o && typeof o === 'object' && (
    Array.isArray(o.answers) || Array.isArray(o.options) || typeof o.letter === 'string' ||
    Array.isArray(o.letters) || typeof o.index === 'number' || typeof o.indexes !== 'undefined'
  )) || candidates[0];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return rawContent;

  const modeRaw = String(obj.selection_mode || '').trim().toLowerCase();
  let mode = '';
  if (/^(single|one|radio)/.test(modeRaw)) mode = 'single';
  else if (/^(multi|multiple|several|checkbox)/.test(modeRaw)) mode = 'multiple';
  else if (/^(match|matching|order|ordering|pairs)/.test(modeRaw)) mode = 'matching';
  else if (/^(input|text|short|open)/.test(modeRaw)) mode = 'input';

  const rawOptions = Array.isArray(obj.options)
    ? obj.options.map(o => String(o == null ? '' : o).trim()).filter(Boolean)
    : [];
  const seqScript = detectSequentialLabelScript(rawOptions);
  const metaLabelsRaw = obj.labels_visible;
  const metaLabels = (metaLabelsRaw === true || metaLabelsRaw === 'true') ? true
    : ((metaLabelsRaw === false || metaLabelsRaw === 'false') ? false : null);
  const rawLabelStats = optionLabelStats(rawOptions);
  const allOptionsLookLabeled = rawOptions.length >= 2 &&
    (rawLabelStats.lat + rawLabelStats.cyr) >= rawOptions.length;
  const labelsVisible = metaLabels !== null ? metaLabels : (!!seqScript || allOptionsLookLabeled);
  const script = inferLabelScript(obj, rawOptions);
  const answersIn = Array.isArray(obj.answers)
    ? obj.answers.filter(a => a && typeof a === 'object')
    : [];
  const answersMatching = answersIn.some(a => /(^|\s)\d+\s*[-–—]\s*[A-Za-zА-Яа-яІіЄє]/.test(String(a.letter || ''))) ||
    (typeof obj.letter === 'string' && /\d+\s*[-–—]/.test(obj.letter));
  const isMatching = mode === 'matching' || answersMatching;

  const alphabet = script === 'latin' ? OPTION_LATIN_ALPHABET : (script === 'cyrillic' ? OPTION_CYRILLIC_ALPHABET : []);
  const stripOptionLabels = labelsVisible || !!seqScript || (metaLabels === false && allOptionsLookLabeled);
  const rawOptionParts = rawOptions.map(o => splitOptionLabel(o));
  const cleanOptions = rawOptions.map((o, i) => {
    const sp = rawOptionParts[i];
    const expected = alphabet[i] || '';
    if (sp.label && expected && labelMatchesExpected(sp, expected, script) && (stripOptionLabels || labelsVisible)) return sp.text;
    return o;
  });
  if (rawOptions.length && script && labelsVisible && !isMatching && mode !== 'input') {
    obj.options = rawOptions.map((o, i) => {
      const label = alphabet[i];
      if (!label) return cleanOptions[i];
      return label + '. ' + cleanOptions[i];
    });
  } else if (rawOptions.length && !labelsVisible) {
    obj.options = cleanOptions;
  }

  if (answersIn.length) {
    const multiCue = hasMultipleChoiceCue(obj.question) || hasMultipleChoiceCue(obj.explanation);
    const allInput = answersIn.every(a => a.input === true);
    let kept = answersIn;
    if (kept.length > 1 && rawOptions.length >= 2 && !allInput && !multiCue && !answersMatching &&
        mode !== 'matching' && mode !== 'multiple' && mode !== 'input') {
      const allSelected = kept.length >= rawOptions.length;
      if (mode === 'single' || allSelected) kept = [kept[0]];
    }
    const annotateOrder = !labelsVisible && rawOptions.length >= 2 && !isMatching;
    obj.answers = kept.map(ans => {
      const a = { ...ans };
      const idx = rawOptions.length ? findOptionIndexForText(a.text, cleanOptions) : -1;
      const rawLetter = typeof a.letter === 'string' ? a.letter.trim() : '';
      const pairMatch = script ? rawLetter.match(/^(\d+)\s*[-–—]\s*([A-Za-zА-Яа-яІіЇїЄєҐґ])$/) : null;
      if (script && pairMatch) {
        a.letter = pairMatch[1] + '-' + convertLabelToken(pairMatch[2], script);
      } else if (script && annotateOrder && idx >= 0 && alphabet[idx]) {
        // Vseosvita/no-label tests: keep order-based letter and option number.
        a.letter = alphabet[idx] + ' (' + (idx + 1) + '-й)';
        a.input = true;
      } else if (script && labelsVisible && idx >= 0) {
        if (!rawLetter) {
          // Labeled test, but the model could not read the chosen option's
          // label (e.g. clipped/off-screen): show the answer text in the card
          // instead of inventing a letter.
          a.letter = '';
          a.input = true;
        } else {
          const desired = alphabet[idx] || convertLetterField(rawLetter, script);
          const apkCap = script === 'latin' ? APK_LATIN_ALPHABET : APK_CYRILLIC_ALPHABET;
          const apkOk = apkCap[idx] === desired;
          a.letter = desired;
          // Old APK only knows A-H / its 11 Cyrillic letters and would
          // recompute a wrong/numeric letter for 8+ options.
          a.input = !apkOk;
        }
      } else if (script && rawLetter) {
        const conv = convertLetterField(rawLetter, script);
        if (annotateOrder && conv.length === 1) {
          const li = alphabet.indexOf(conv.toUpperCase());
          if (li >= 0) {
            a.letter = conv.toUpperCase() + ' (' + (li + 1) + '-й)';
            a.input = true;
          } else {
            a.letter = conv;
          }
        } else {
          a.letter = conv;
          if (labelsVisible) a.input = true;
        }
      } else if (labelsVisible && !rawLetter) {
        a.letter = '';
        a.input = true;
      }
      // Strip a redundant visible label prefix from the displayed answer text
      // ("C. Are you going to" -> "Are you going to").
      if (idx >= 0 && cleanOptions[idx]) {
        const spText = splitOptionLabel(String(a.text == null ? '' : a.text));
        const expectedLetter = alphabet[idx] || '';
        if (spText.label && spText.text && expectedLetter &&
            labelMatchesExpected(spText, expectedLetter, script) &&
            normAnswerText(spText.text) === normAnswerText(cleanOptions[idx])) {
          a.text = cleanOptions[idx];
        }
      }
      return a;
    });
  }

  if (script) {
    if (typeof obj.letter === 'string') obj.letter = convertLetterField(obj.letter, script);
    if (Array.isArray(obj.letters)) obj.letters = obj.letters.map(v => convertLetterField(v, script));
  }
  delete obj.label_script;
  delete obj.labels_visible;
  delete obj.selection_mode;
  try { return JSON.stringify(obj); } catch { return rawContent; }
}

function upstreamBody(provider, model, incoming, hasImage) {
  const body = {
    model,
    messages: incoming.messages,
    stream: false,
    temperature: typeof incoming.temperature === 'number' ? incoming.temperature : 0.1
  };
  let maxTokens = parseInt(incoming.max_tokens, 10) || 0;
  body.thinking = { type: 'disabled' };
  if (provider === 'dlnew') {
    // DL.new ignores thinking:{type:'disabled'} for some prompts and burns
    // thousands of reasoning tokens; reasoning_effort:'none' actually turns
    // it off (2–6 s and JSON content instead of truncation).
    delete body.thinking;
    body.reasoning_effort = 'none';
    body.response_format = { type: 'json_object' };
    maxTokens = Math.max(maxTokens, 1600);
  } else if (provider === 'gemini') {
    delete body.thinking;
    body.response_format = { type: 'json_object' };
    // Gemini 3.5+ rejects the legacy reasoning_effort='none' argument
    // (400 INVALID_ARGUMENT); the solution-first prompt already makes it
    // reason in the visible JSON, so only older models need it.
    if (!/^gemini-3\.[5-9]/.test(model)) body.reasoning_effort = 'none';
    maxTokens = Math.max(maxTokens, hasImage ? 2000 : 1400);
  } else if (provider === 'groq') {
    delete body.thinking;
    body.response_format = { type: 'json_object' };
    if (model.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';
    maxTokens = Math.max(maxTokens, hasImage ? 2000 : 1300);
  } else if (provider === 'vaaya') {
    maxTokens = Math.max(maxTokens, hasImage ? 1500 : 1000);
  } else if (provider === 'nvidia') {
    delete body.thinking;
    // Qwen4 disables hidden thinking cleanly on NIM and returns JSON ~4x faster.
    if (model === 'qwen/qwen4-35b-a3b') body.chat_template_kwargs = { enable_thinking: false };
    // Reasoning models on NIM spend part of max_tokens on hidden reasoning
    // before emitting the final JSON, so keep a generous budget.
    maxTokens = Math.max(maxTokens, hasImage ? 3000 : 2400);
  } else if (provider === 'openrouter') {
    delete body.thinking;
    // Qwen4 on OpenRouter returns clean JSON ~4x faster with hidden thinking
    // disabled (tested on all 3 keys); DeepSeek Flash also accepts this.
    body.reasoning = { effort: 'none' };
    maxTokens = Math.max(maxTokens, hasImage ? 3600 : 3000);
  } else if (provider === 'zai' || provider === 'cloudflare' || provider === 'github' || provider === 'requesty') {
    // These OpenAI-compatible providers reject or ignore the legacy
    // thinking flag; send a plain chat-completions body.
    delete body.thinking;
    maxTokens = Math.max(maxTokens, hasImage ? 1800 : 1100);
  }
  body.max_tokens = maxTokens;
  return body;
}

function attemptTimeoutMs(provider, model) {
  if (provider === 'gemini') return 15000;
  if (provider === 'dlnew') return 20000;
  if (provider === 'nvidia' || provider === 'openrouter') return 22000;
  if (provider === 'zai' || provider === 'cloudflare' || provider === 'github' || provider === 'requesty') return 20000;
  if (provider === 'groq' && model === 'qwen/qwen3.8-27b') return 12000;
  return 10000;
}

function hasImageInMessages(messages) {
  if (!Array.isArray(messages)) return false;
  for (const m of messages) {
    const content = m && m.content;
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part && (part.type === 'image_url' || part.type === 'image')) return true;
      }
    }
  }
  return false;
}

function pruneWindows(rt, now) {
  if (!rt.windows || !rt.windows.size) return;
  for (const [model, arr] of rt.windows.entries()) {
    const fresh = (arr || []).filter(t => now - t < 60000);
    if (fresh.length) rt.windows.set(model, fresh);
    else rt.windows.delete(model);
  }
}

function rpmLimitFor(provider, model) {
  const cfg = KEY_PROVIDERS[provider];
  if (!cfg) return 0;
  if (cfg.rpmByModel && cfg.rpmByModel[model]) return cfg.rpmByModel[model];
  return cfg.rpm || 0;
}

function candidateKeys(allRows, provider, model, exclude, now) {
  const cfg = KEY_PROVIDERS[provider];
  const limit = cfg.dailyLimits && cfg.dailyLimits[model] ? cfg.dailyLimits[model] : 0;
  const rpm = rpmLimitFor(provider, model);
  const rows = allRows.filter(r => r.provider === provider && r.enabled && !exclude.has(r.id));
  const candidates = [];
  for (const row of rows) {
    if (rowCooldown(row) > now) continue;
    const rt = getKeyRuntime(row.id);
    pruneWindows(rt, now);
    const modelCounts = rowModelCounts(row, provider);
    const usedModel = modelCounts[model] || 0;
    const inflightModel = rt.inflightModels[model] || 0;
    if (limit && usedModel + inflightModel >= limit) continue;
    if (rpm) {
      const win = rt.windows.get(model) || [];
      if (win.length >= rpm) continue;
    }
    candidates.push({
      row, rt, usedModel, inflightModel,
      usageTotal: rowUsageToday(row, provider),
      lastUsed: Math.max(row.last_used_ts || 0, rt.pending.lastUsedTs || 0)
    });
  }
  candidates.sort((a, b) =>
    (a.usedModel + a.inflightModel) - (b.usedModel + b.inflightModel) ||
    (a.usageTotal + a.rt.inflight) - (b.usageTotal + b.rt.inflight) ||
    a.lastUsed - b.lastUsed);
  return candidates;
}

function nextRpmSlotMs(allRows, chain, exclude, now) {
  let best = Infinity;
  for (const [provider, model] of chain) {
    if (exclude.has(provider + ':' + model)) continue;
    const cfg = KEY_PROVIDERS[provider];
    if (!cfg) continue;
    const limit = cfg.dailyLimits && cfg.dailyLimits[model] ? cfg.dailyLimits[model] : 0;
    const rpm = rpmLimitFor(provider, model);
    for (const row of allRows) {
      if (row.provider !== provider || !row.enabled || exclude.has(row.id)) continue;
      if (rowCooldown(row) > now) continue;
      const rt = getKeyRuntime(row.id);
      pruneWindows(rt, now);
      const modelCounts = rowModelCounts(row, provider);
      const usedModel = modelCounts[model] || 0;
      if (limit && usedModel + (rt.inflightModels[model] || 0) >= limit) continue;
      const win = rpm ? (rt.windows.get(model) || []) : [];
      if (!rpm || win.length < rpm) return now;
      const oldest = win.length ? Math.min(...win) : now;
      const slot = oldest + 60000;
      if (slot < best) best = slot;
    }
  }
  return Number.isFinite(best) ? best : null;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

function candidateStillAvailable(cand, provider, model, now) {
  const row = cand.row;
  if (!row.enabled) return false;
  if (rowCooldown(row) > now) return false;
  const cfg = KEY_PROVIDERS[provider];
  const limit = cfg.dailyLimits && cfg.dailyLimits[model] ? cfg.dailyLimits[model] : 0;
  const rt = cand.rt;
  if (limit) {
    const usedModel = rowModelCounts(row, provider)[model] || 0;
    const inflightModel = rt.inflightModels[model] || 0;
    if (usedModel + inflightModel >= limit) return false;
  }
  const rpm = rpmLimitFor(provider, model);
  if (rpm) {
    pruneWindows(rt, now);
    const win = rt.windows.get(model) || [];
    if (win.length >= rpm) return false;
  }
  return true;
}

function reserveKey(cand, provider, model, now) {
  cand.rt.inflight++;
  cand.rt.inflightModels[model] = (cand.rt.inflightModels[model] || 0) + 1;
  const rpm = rpmLimitFor(provider, model);
  if (rpm) {
    let arr = cand.rt.windows.get(model);
    if (!arr) { arr = []; cand.rt.windows.set(model, arr); }
    arr.push(now);
  }
}

function releaseKey(cand, model) {
  cand.rt.inflight = Math.max(0, cand.rt.inflight - 1);
  const n = (cand.rt.inflightModels[model] || 1) - 1;
  if (n > 0) cand.rt.inflightModels[model] = n;
  else delete cand.rt.inflightModels[model];
}

/**
 * Sends the incoming OpenAI-style request through the provider/key chain.
 * Returns { provider, model, keyId, content, usage, finish } or { error }.
 */
async function routeLlm(env, incoming, excludeIds, ctx) {
  const hasImage = hasImageInMessages(incoming.messages);
  const chain = hasImage ? VISION_CHAIN : TEXT_CHAIN;
  const exclude = excludeIds instanceof Set ? excludeIds : new Set();
  const started = Date.now();
  let attempts = 0;
  let lastError = 'Сервіс тимчасово недоступний. Спробуйте ще раз.';

  const allRows = await loadPoolRows(env);
  for (let pass = 0; pass < 4; pass++) {
    for (const [provider, model] of chain) {
      const cfg = KEY_PROVIDERS[provider];
      if (!cfg) continue;
      if (exclude.has(provider + ':' + model)) continue;
      const now = Date.now();
      const candidates = candidateKeys(allRows, provider, model, exclude, now);
      let modelAttempts = 0;
      for (const cand of candidates) {
        if (attempts >= MAX_GATEWAY_ATTEMPTS) return { error: lastError };
        if (Date.now() - started > GATEWAY_DEADLINE_MS) return { error: lastError };
        if (modelAttempts >= MAX_MODEL_ATTEMPTS) break;
        // Other concurrent requests may have marked this key cooldown / full
        // since the candidate list was built; re-check before spending a call.
        if (!candidateStillAvailable(cand, provider, model, Date.now())) continue;
        attempts++;
        modelAttempts++;
        const row = cand.row;
        reserveKey(cand, provider, model, Date.now());
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), attemptTimeoutMs(provider, model));
        const t0 = Date.now();
        try {
          const reqHeaders = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + row.api_key };
          if (provider === 'openrouter') {
            reqHeaders['HTTP-Referer'] = 'https://solver.arewfast535.workers.dev';
            reqHeaders['X-Title'] = 'Solver';
          }
          const resp = await fetch(cfg.endpoint, {
            method: 'POST',
            headers: reqHeaders,
            body: JSON.stringify(upstreamBody(provider, model, incoming, hasImage)),
            signal: controller.signal
          });
          const text = await resp.text();
          const ms = Date.now() - t0;
          if (!resp.ok) {
            const detail = text.replace(/\s+/g, ' ').slice(0, 220);
            let cooldown = 5 * 60 * 1000;
            let reason = 'error';
            if (resp.status === 401 || resp.status === 403) {
              // A 401 is a real key problem. A 403 can be a transient regional
              // block or a provider-side permission hiccup; do not park a
              // perfectly valid key for 24h because of it (Groq did exactly
              // that once). Only clearly permanent 403s get an hour.
              const hardAuth = resp.status === 401 ||
                /invalid|revoked|api.?key|unauthor|suspend|deactivat|banned|expired/i.test(detail);
              if (hardAuth) {
                cooldown = resp.status === 401 ? 24 * 3600 * 1000 : 60 * 60 * 1000;
                reason = 'auth';
              }
              else { cooldown = 2 * 60 * 1000; reason = 'forbidden'; }
            }
            else if (resp.status === 404) { cooldown = 0; reason = 'model'; }
            else if (resp.status === 402) { cooldown = nextQuotaResetMs(provider) - Date.now(); reason = 'quota'; }
            else if (resp.status === 429) {
              reason = 'quota';
              const explicit = parseRetryDelayMs(text, resp.headers);
              if (explicit > 0) {
                cooldown = explicit;
              } else if (/per day|PerDay|daily|RPD|TPD/i.test(text)) {
                cooldown = Math.max(60 * 1000, nextQuotaResetMs(provider) - Date.now());
              } else {
                cooldown = 60 * 1000;
              }
              cooldown = Math.min(Math.max(cooldown, 20 * 1000), 26 * 3600 * 1000);
            } else if (resp.status === 400) { cooldown = 0; reason = 'bad_request'; }
            recordKeyFailure(env, row, reason, cooldown, `${resp.status} ${detail}`, model, ctx);
            lastError = 'Сервіс тимчасово недоступний. Спробуйте ще раз.';
            if (reason === 'model' || reason === 'bad_request') {
              exclude.add(provider + ':' + model);
              break;
            }
            continue;
          }
          let data;
          try { data = JSON.parse(text); } catch {
            recordKeyFailure(env, row, 'bad_json', 30 * 1000, 'invalid upstream JSON', model, ctx);
            continue;
          }
          const msg = data.choices && data.choices[0] && data.choices[0].message;
          const content = (msg && (msg.content || msg.reasoning_content)) || '';
          const finish = (data.choices && data.choices[0] && data.choices[0].finish_reason) || '';
          if (!content || !extractFirstJsonObject(content)) {
            // A malformed/truncated answer is usually a model/prompt issue, not
            // a dead key. Do not put the key on a long cooldown; skip the model
            // for this request and move to the next link of the chain.
            recordKeyFailure(env, row, 'unparseable', 0,
              `unparseable answer (${finish}): ` + String(content).replace(/\s+/g, ' ').slice(0, 120), model, ctx);
            exclude.add(provider + ':' + model);
            break;
          }
          const usage = data.usage || {};
          recordKeySuccess(env, row, ms, usage, 0, model, ctx);
          return {
            provider, model, keyId: row.id, content,
            usage, finish: finish || 'stop'
          };
        } catch (e) {
          const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
          recordKeyFailure(env, row, aborted ? 'timeout' : 'network', 2 * 60 * 1000,
            aborted ? 'timeout' : String((e && e.message) || e), model, ctx);
        } finally {
          clearTimeout(timer);
          releaseKey(cand, model);
        }
      }
    }
    if (attempts >= MAX_GATEWAY_ATTEMPTS) break;
    const remaining = GATEWAY_DEADLINE_MS - (Date.now() - started);
    if (remaining <= 0) break;
    const slot = nextRpmSlotMs(allRows, chain, exclude, Date.now());
    if (slot == null) break;
    const waitMs = slot - Date.now();
    if (waitMs > remaining) break;
    // All healthy keys are temporarily rate-limited by our local RPM windows:
    // wait for the earliest slot instead of returning an error immediately.
    await sleep(waitMs + 25);
  }
  return { error: lastError };
}

function publicKeyRow(r) {
  const cfg = KEY_PROVIDERS[r.provider] || { label: r.provider };
  const now = Date.now();
  const rt = keyRuntime.get(r.id);
  const p = rt && rt.pending;
  const models = rowModelCounts(r, r.provider);
  const usageToday = rowUsageToday(r, r.provider);
  const cooldownUntil = rowCooldown(r);
  let status = 'ready';
  if (!r.enabled) status = 'disabled';
  else if (cooldownUntil > now) status = 'cooldown';
  return {
    id: r.id, provider: r.provider, providerLabel: cfg.label || r.provider,
    label: r.label || '', masked: maskKey(r.api_key), status,
    cooldownUntil, cooldownReason: rowCooldownReason(r),
    usageToday, modelsText: Object.entries(models).map(([m, c]) => m.replace(/^.*\//, '') + ': ' + c).join(' · '),
    lastUsedTs: Math.max(r.last_used_ts || 0, p && p.lastUsedTs || 0),
    lastOkTs: Math.max(r.last_ok_ts || 0, p && p.lastOkTs || 0),
    lastErrorTs: Math.max(r.last_error_ts || 0, p && p.lastErrorTs || 0),
    lastError: (p && p.lastErrorTs >= (r.last_error_ts || 0) && p.lastError) ? p.lastError : (r.last_error || ''),
    successCount: (r.success_count || 0) + (p && p.ok || 0),
    errorCount: (r.error_count || 0) + (p && p.err || 0),
    tokensIn: (r.tokens_in || 0) + (p && p.tokensIn || 0),
    tokensOut: (r.tokens_out || 0) + (p && p.tokensOut || 0)
  };
}

async function publicKeyPool(env, force) {
  const rows = await loadPoolRows(env, !!force);
  return rows.map(publicKeyRow);
}

async function testKeyRow(env, row) {
  const t0 = Date.now();
  const cfg = KEY_PROVIDERS[row.provider];
  try {
    if (row.provider === 'gemini') {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(row.api_key),
        { signal: AbortSignal.timeout(12000) });
      const text = await r.text();
      const count = r.ok ? ((JSON.parse(text).models || []).length) : 0;
      return { ok: r.ok, status: r.status, ms: Date.now() - t0, detail: r.ok ? `доступно моделей: ${count}` : text.replace(/\s+/g, ' ').slice(0, 160) };
    }
    if (row.provider === 'groq') {
      const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer ' + row.api_key }, signal: AbortSignal.timeout(12000) });
      const text = await r.text();
      const count = r.ok ? ((JSON.parse(text).data || []).length) : 0;
      return { ok: r.ok, status: r.status, ms: Date.now() - t0, detail: r.ok ? `доступно моделей: ${count}` : text.replace(/\s+/g, ' ').slice(0, 160) };
    }
    if (row.provider === 'dlnew') {
      const r = await fetch('https://api.dl.new/v1/models', { headers: { Authorization: 'Bearer ' + row.api_key }, signal: AbortSignal.timeout(12000) });
      const text = await r.text();
      const count = r.ok ? ((JSON.parse(text).data || []).length) : 0;
      return { ok: r.ok, status: r.status, ms: Date.now() - t0, detail: r.ok ? `доступно моделей: ${count}` : text.replace(/\s+/g, ' ').slice(0, 160) };
    }
    if (row.provider === 'exa') {
      const r = await fetch('https://api.exa.ai/search', {
        method: 'POST', headers: { 'x-api-key': row.api_key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'test', numResults: 1 }), signal: AbortSignal.timeout(12000)
      });
      const text = await r.text();
      return { ok: r.ok, status: r.status, ms: Date.now() - t0, detail: r.ok ? 'пошук працює' : text.replace(/\s+/g, ' ').slice(0, 160) };
    }
    if (row.provider === 'vaaya') {
      const r = await fetch('https://vaaya.ai/api/llm/v1/chat/completions', {
        method: 'POST', headers: { Authorization: 'Bearer ' + row.api_key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'deepseek/deepseek-v4-flash:free',
          messages: [{ role: 'user', content: 'Reply OK' }],
          stream: false, max_tokens: 8, thinking: { type: 'disabled' }
        }),
        signal: AbortSignal.timeout(15000)
      });
      const text = await r.text();
      let detail = r.ok ? 'Vaaya працює' : text.replace(/\s+/g, ' ').slice(0, 160);
      if (!r.ok) {
        try {
          const j = JSON.parse(text);
          const msg = j && j.error && (j.error.message || j.error);
          if (msg) detail = String(msg).slice(0, 160);
        } catch { /* raw detail */ }
      }
      return { ok: r.ok, status: r.status, ms: Date.now() - t0, detail };
    }
    if (row.provider === 'nvidia') {
      const r = await fetch('https://integrate.api.nvidia.com/v1/models', {
        headers: { Authorization: 'Bearer ' + row.api_key }, signal: AbortSignal.timeout(12000)
      });
      const text = await r.text();
      const count = r.ok ? ((JSON.parse(text).data || []).length) : 0;
      return { ok: r.ok, status: r.status, ms: Date.now() - t0, detail: r.ok ? `NVIDIA NIM: доступно моделей ${count}` : text.replace(/\s+/g, ' ').slice(0, 160) };
    }
    if (row.provider === 'openrouter') {
      const r = await fetch('https://openrouter.ai/api/v1/key', {
        headers: { Authorization: 'Bearer ' + row.api_key }, signal: AbortSignal.timeout(12000)
      });
      const text = await r.text();
      let detail = r.ok ? 'OpenRouter: ключ активний' : text.replace(/\s+/g, ' ').slice(0, 160);
      if (r.ok) {
        try {
          const d = JSON.parse(text).data || {};
          const bits = [];
          if (d.limit_remaining != null) bits.push('залишок ключа $' + Number(d.limit_remaining).toFixed(2));
          else bits.push('без ліміту ключа');
          if (d.is_free_tier) bits.push('free tier');
          detail = 'OpenRouter: ключ активний (' + bits.join(', ') + ')';
        } catch { /* keep default detail */ }
      }
      return { ok: r.ok, status: r.status, ms: Date.now() - t0, detail };
    }
    if (cfg && cfg.modelsEndpoint) {
      const r = await fetch(cfg.modelsEndpoint, {
        headers: { Authorization: 'Bearer ' + row.api_key }, signal: AbortSignal.timeout(12000)
      });
      const text = await r.text();
      let count = 0;
      try { count = (JSON.parse(text).data || []).length; } catch { /* raw detail */ }
      return {
        ok: r.ok, status: r.status, ms: Date.now() - t0,
        detail: r.ok ? (cfg.label + ': ключ працює, моделей ' + count) : text.replace(/\s+/g, ' ').slice(0, 160)
      };
    }
    if (cfg && cfg.testModel) {
      const r = await fetch(cfg.endpoint, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + row.api_key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: cfg.testModel,
          messages: [{ role: 'user', content: 'Reply OK' }],
          max_tokens: 8, stream: false
        }),
        signal: AbortSignal.timeout(15000)
      });
      const text = await r.text();
      let ok = r.ok;
      let detail = text.replace(/\s+/g, ' ').slice(0, 160);
      if (ok) {
        try {
          const j = JSON.parse(text);
          const hasAnswer = !!(j && j.choices && j.choices[0] && j.choices[0].message);
          if (!hasAnswer) { ok = false; detail = 'не OpenAI-відповідь: ' + detail; }
        } catch {
          ok = false;
          detail = 'не JSON: ' + detail;
        }
      }
      return {
        ok, status: r.status, ms: Date.now() - t0,
        detail: ok ? (cfg.label + ': ключ працює') : detail
      };
    }
    return { ok: false, status: 0, ms: 0, detail: 'Невідомий провайдер' };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, detail: String((e && e.message) || e).slice(0, 160) };
  }
}

async function searchViaPool(env, query, numResults, ctx) {
  const now = Date.now();
  const allRows = await loadPoolRows(env);
  const rows = allRows.filter(r => r.provider === 'exa' && r.enabled && rowCooldown(r) <= now);
  if (!rows.length) return { error: 'Пошук тимчасово недоступний.' };
  rows.sort((a, b) => rowUsageToday(a, a.provider) - rowUsageToday(b, b.provider) || (a.last_used_ts || 0) - (b.last_used_ts || 0));
  let lastErr = 'Пошук тимчасово недоступний.';
  for (const row of rows.slice(0, 4)) {
    try {
      const resp = await fetch('https://api.exa.ai/search', {
        method: 'POST',
        headers: { 'x-api-key': row.api_key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, numResults: numResults || 2, type: 'auto', contents: { highlights: true } }),
        signal: AbortSignal.timeout(12000)
      });
      const text = await resp.text();
      if (resp.ok) {
        recordKeySuccess(env, row, 0, { prompt_tokens: 0, completion_tokens: 0 }, 0, 'exa/search', ctx);
        return { data: JSON.parse(text) };
      }
      if (resp.status === 429) {
        const cd = parseRetryDelayMs(text, resp.headers) || 5 * 60 * 1000;
        recordKeyFailure(env, row, 'quota', cd, '429 ' + text.replace(/\s+/g, ' ').slice(0, 160), 'exa/search', ctx);
        continue;
      }
      recordKeyFailure(env, row, 'error', 5 * 60 * 1000, resp.status + ' ' + text.replace(/\s+/g, ' ').slice(0, 160), 'exa/search', ctx);
      lastErr = 'Пошук тимчасово недоступний.';
    } catch (e) {
      recordKeyFailure(env, row, 'network', 2 * 60 * 1000, String((e && e.message) || e), 'exa/search', ctx);
    }
  }
  return { error: lastErr };
}

function hasProvidedSearchResults(body) {
  const messages = body && Array.isArray(body.messages) ? body.messages : [];
  for (const m of messages) {
    if (!m || m.role !== 'user') continue;
    const text = Array.isArray(m.content)
      ? m.content.map(p => (p && p.text) || '').join('\n')
      : String(m.content || '');
    if (/Web search results/i.test(text)) return true;
    if (/Additional search results:/i.test(text)) return true;
    const marker = 'Additional context (search results and/or a verification request):';
    const idx = text.indexOf(marker);
    if (idx >= 0) {
      const rest = text.slice(idx + marker.length).trimStart();
      if (rest.startsWith('- ') || /search results above/i.test(rest)) return true;
    }
  }
  return false;
}

function formatExaSearchResults(data) {
  const list = Array.isArray(data && data.results) ? data.results : [];
  const out = [];
  for (const r of list.slice(0, 4)) {
    if (!r) continue;
    const title = String(r.title || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const url = String(r.url || '').trim().slice(0, 220);
    let snippet = '';
    if (Array.isArray(r.highlights)) snippet = r.highlights.filter(Boolean).slice(0, 2).join(' ');
    if (!snippet) snippet = String(r.summary || r.text || r.snippet || '');
    snippet = snippet.replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!title && !snippet) continue;
    out.push((out.length + 1) + ') ' + [title, url].filter(Boolean).join(' — ') + (snippet ? '\n' + snippet : ''));
  }
  return out.join('\n\n').slice(0, 3000);
}

function buildSearchFollowupBody(baseBody, searchText, firstContent) {
  const messages = (baseBody.messages || []).map(m => (m && typeof m === 'object' ? { ...m } : m));
  messages.push({ role: 'assistant', content: String(firstContent || '').slice(0, 5000) });
  messages.push({
    role: 'user',
    content: 'Web search results (verify the answer against them; use only relevant reliable facts; if they contradict the previous answer, correct it):\n' +
      searchText +
      '\n\nRe-evaluate the question and every option carefully with these search results. Return the final JSON only in the same schema with the corrected answer. Set needs_search=false now. Set confidence honestly after verification.'
  });
  return { ...baseBody, messages };
}

function accUsage(a, b) {
  const u1 = a || {}, u2 = b || {};
  const p = (u1.prompt_tokens || 0) + (u2.prompt_tokens || 0);
  const c = (u1.completion_tokens || 0) + (u2.completion_tokens || 0);
  const t = (u1.total_tokens || ((u1.prompt_tokens || 0) + (u1.completion_tokens || 0))) +
    (u2.total_tokens || ((u2.prompt_tokens || 0) + (u2.completion_tokens || 0)));
  return { prompt_tokens: p, completion_tokens: c, total_tokens: t };
}

// Server-side Exa refinement: when the model flags uncertainty (needs_search)
// or returns a low-confidence factual answer, search with Exa and ask the model
// once more with the search results. Works for old Android APKs and iOS without
// waiting for the client's own search pass.
async function autoSearchRefine(env, baseBody, firstContent, ctx, opts = {}) {
  if (!env || hasProvidedSearchResults(baseBody)) return null;
  if (opts.disableSearch) return null;
  let cands;
  try { cands = extractJsonCandidates(firstContent); } catch { return null; }
  if (!cands || !cands.length) return null;
  const obj = cands.find(o => o && typeof o === 'object' && (
    o.needs_search !== undefined || Array.isArray(o.answers) || Array.isArray(o.indexes) ||
    typeof o.index === 'number' || typeof o.text === 'string' || typeof o.letter === 'string'
  )) || cands[0];
  if (!obj || typeof obj !== 'object') return null;
  const needs = obj.needs_search === true || obj.needs_search === 'true';
  const confidence = typeof obj.confidence === 'number' ? obj.confidence : (parseFloat(obj.confidence) || 0);
  const explicitQuery = String(obj.search_query || '').trim();
  let query = explicitQuery;
  if (!query) {
    const q = String(obj.question || opts.fallbackQuestion || '').trim();
    const answerBits = [];
    if (Array.isArray(obj.answers)) {
      for (const a of obj.answers) if (a && a.text) answerBits.push(String(a.text));
    }
    if (typeof obj.text === 'string' && obj.text) answerBits.push(obj.text);
    if (opts.fallbackAnswer && !answerBits.length) answerBits.push(String(opts.fallbackAnswer));
    const fallback = q.length >= 8 ? q : [q, answerBits.join(' ')].filter(Boolean).join(' ');
    query = fallback.replace(/\s+/g, ' ').trim();
  }
  const lowConf = confidence > 0 && confidence < 0.72;
  // A non-empty search_query means the model wanted a lookup even if it
  // mistakenly left needs_search=false (seen with stale factual knowledge).
  const wantsSearch = needs || explicitQuery.length >= 4;
  if (!wantsSearch && !(lowConf && query.length >= 8)) return null;
  query = query.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (query.length < 4) return null;
  let found;
  try { found = await searchViaPool(env, query, opts.numResults || 3, ctx); } catch { return null; }
  if (!found || found.error || !found.data) return null;
  const searchText = formatExaSearchResults(found.data);
  if (!searchText) return null;
  const followBody = buildSearchFollowupBody(baseBody, searchText, firstContent);
  let routed2;
  try { routed2 = await routeLlm(env, followBody, undefined, ctx); } catch { return null; }
  if (!routed2 || routed2.error || !routed2.content || !extractFirstJsonObject(routed2.content)) return null;
  return { content: routed2.content, routed: routed2, query, count: Array.isArray(found.data.results) ? found.data.results.length : 0 };
}

const KNOWN_VERSION_CODES = {
  '2.1.0': 10,
  '2.0.0': 9,
  '1.3.2': 8, '1.3.1': 7, '1.3.0': 6, '1.2.2': 5,
  '1.2.1': 4, '1.2': 3, '1.1': 2, '1.0': 1
};

const MEANINGFUL_EVENTS = new Set([
  'overlay_allowed', 'assistant_started', 'answer_success', 'answer_error',
  'prep_used', 'setting_change', 'icon_changed', 'bubble_color_changed', 'stealth_changed'
]);

// Model code -> marketing device name (subset generated from the Apache-2.0
// bsthen/device-models dataset, sourced from Google Play supported devices).
const DEVICE_NAMES = {
  "21121119SC": "Redmi Note 11 4G",
  "21121119SG": "Redmi 10 2022",
  "2201117PG": "POCO M4 Pro",
  "2201117SY": "Redmi Note 11S",
  "2201117TY": "Redmi Note 11",
  "2201123G": "Xiaomi 12",
  "220233L2G": "Redmi 9A",
  "220333QNY": "Redmi 10C",
  "22071219CG": "POCO M5",
  "2209116AG": "Redmi Note 12 Pro",
  "22101316G": "Redmi Note 12 Pro 5G",
  "22101320G": "POCO X5 Pro 5G",
  "22120RN86G": "Redmi 12C",
  "22126RN91Y": "Redmi 12C",
  "2212ARNC4L": "Redmi 12C",
  "23021RAA2Y": "Redmi Note 12",
  "23030RAC7Y": "Redmi Note 12S",
  "23043RP34G": "Xiaomi pad 6",
  "23053RN02Y": "Redmi 12",
  "2306EPN60G": "Xiaomi 13T",
  "23090RA98G": "Redmi Note 13 Pro+ 5G",
  "23108RN04Y": "Redmi 13C",
  "2310FPCA4G": "POCO C65",
  "23113RKC6G": "POCO F6 Pro",
  "23117RA68G": "Redmi Note 13 Pro",
  "2311DRK48G": "POCO X6 Pro 5G",
  "23122PCD1G": "POCO X6 5G",
  "23124RA7EO": "Redmi Note 13",
  "23129RN51X": "Redmi A3",
  "2312DRA50G": "Redmi Note 13 Pro 5G",
  "2312DRAABG": "Redmi Note 13 5G",
  "2312FPCA6G": "POCO M6 Pro",
  "24040RN64Y": "Redmi 13x",
  "2405CRPFDG": "Redmi Pad Pro",
  "2406APNFAG": "Xiaomi 14T",
  "24090RA29G": "Redmi Note 14 Pro 5G",
  "24095PCADG": "POCO X7",
  "2409BRN2CA": "Redmi 14C",
  "2409BRN2CY": "Redmi 14C",
  "2409FPCC4G": "Poco M7 Pro 5G",
  "2410FPCC5G": "POCO C75",
  "24115RA8EG": "Redmi Note 14 Pro+ 5G",
  "24117RN76E": "Redmi Note 14",
  "24117RN76O": "Redmi Note 14",
  "24129PN74G": "Xiaomi 15",
  "2412DPC0AG": "POCO X7 Pro",
  "25028RN03Y": "Redmi A5",
  "2502FRA65G": "Redmi Note 14S",
  "25040RP0AE": "Redmi Pad 2",
  "25040RP0AG": "Redmi Pad 2",
  "25053PC47G": "Poco F7",
  "25057RN09E": "Redmi 15 5G",
  "25062PC34G": "POCO M7",
  "25062RN2DE": "Redmi 15",
  "25062RN2DY": "Redmi 15",
  "25069PTEBG": "Xiaomi 15T",
  "2506BPN68G": "Xiaomi 15T Pro",
  "25078PC3EE": "POCO C85",
  "25078PC3EG": "POCO C85",
  "25078RA3EE": "Redmi 15C",
  "25078RA3EY": "Redmi 15C",
  "25080RABDG": "REDMI Note 15 Pro 5G",
  "25099RP13G": "Redmi Pad 2 Pro",
  "25100RA69G": "REDMI Note 15 Pro",
  "2510DRA23E": "REDMI Note 15",
  "2510EPC8BG": "POCO M8 Pro 5G",
  "25118PC98G": "POCO M8 5G",
  "2511FPC34G": "POCO X8 Pro",
  "25128RN17Y": "REDMI A7 Pro",
  "26012RN62Y": "REDMI Note 17",
  "2602DPT53G": "Xiaomi 17T",
  "2606FRN72Y": "REDMI 17",
  "2607DPC18G": "POCO X8",
  "ARMOR 24": "Armor 24",
  "BRP-NX1M": "HONOR Magic7 Lite",
  "C80": "C80",
  "CPH2179": "CPH2179",
  "CPH2197": "OPPO A74 5G",
  "CPH2239": "CPH2239",
  "CPH2411": "OnePlus 10R 5G",
  "CPH2481": "OPPO Reno8 T",
  "CPH2557": "A79 5G",
  "CPH2565": "A78",
  "CPH2577": "A58",
  "CPH2581": "OnePlus 12",
  "CPH2631": "A60",
  "CPH2637": "Reno12 F/FS 5G",
  "CPH2669": "A40/A40m",
  "CPH2687": "Reno12 F",
  "CPH2689": "Reno13 5G",
  "CPH2701": "Reno13 F",
  "CPH2727": "A5/A5m",
  "CPH2743": "Reno14 F 5G/Reno14 FS 5G",
  "CPH2799": "A6 Pro",
  "CPH2801": "Reno15 FS 5G/Reno15 F 5G",
  "CPH2817": "A6",
  "CPH2819": "A6x",
  "G1": "G1",
  "HMD PULSE PRO": "HMD Pulse Pro",
  "INFINIX X6525": "Infinix SMART 8 HD",
  "INFINIX X6526": "SMART 8 Plus",
  "INFINIX X669D": "Infinix HOT 30i",
  "INFINIX X6725": "SMART Series",
  "INFINIX X6728": "Infinix HOT 60i",
  "INFINIX X6840B": "SMART 20",
  "INFINIX X6881": "Infinix HOT 50 Pro",
  "INFINIX X6882": "Infinix HOT 50",
  "INFINIX X6885": "Infinix HOT 60 Pro",
  "KINGKONG 8": "KINGKONG 8",
  "LENOVO TB128XU": "Lenovo Tab M10 Plus 3rd Gen",
  "M2003J15SC": "Redmi Note 9",
  "M2004J19C": "Redmi 9 Prime",
  "M2006C3LG": "Redmi 9A",
  "M2006C3MNG": "Redmi 9C NFC",
  "M2101K6G": "Redmi Note 10 Pro",
  "M2101K7BG": "Redmi Note 10S",
  "M2101K7BNY": "Redmi Note 10S",
  "M2102J20SG": "POCO X3 Pro",
  "M2103K19G": "Redmi Note 10 5G",
  "M50 PRO": "M50Pro_ROW",
  "M50_ROW": "M50_ROW",
  "MEGA 2": "MEGA 2",
  "MI 9T": "Mi 9T",
  "MODERN 8": "MODERN 8",
  "MOTO E13": "moto e13",
  "MOTO G05": "moto g06 power",
  "MOTO G06": "moto g06",
  "MOTO G06 POWER": "moto g06 power",
  "MOTO G14": "moto g14",
  "MOTO G23": "moto g23",
  "MOTO G24": "moto g24",
  "MOTO G24 POWER": "moto g24 power",
  "MOTO G32": "moto g32",
  "MOTO G54 5G": "moto g66j 5G",
  "MOTO G55 5G": "moto g55 5G",
  "MOTO G72": "moto g72",
  "MOTO G84 5G": "moto g84 5G",
  "MOTO G86 5G": "moto g86 5G",
  "MOTOROLA EDGE (2021)": "motorola edge (2021)",
  "MOTOROLA EDGE 50 FUSION": "Motorola Edge 50 Fusion",
  "MOTOROLA EDGE 50 NEO": "motorola edge 60 neo",
  "NOKIA G22": "Nokia G22",
  "NUBIA 8150N": "nubia Neo 5G",
  "ONEPLUS A6013": "OnePlus6T",
  "ONEPLUS8PRO": "OnePlus 8 Pro",
  "PIXEL 6 PRO": "Pixel 6 Pro",
  "PIXEL 7 PRO": "Pixel 7 Pro",
  "PIXEL 8 PRO": "Pixel 8 Pro",
  "PJX110": "Oneplus Ace 3 Pro",
  "REDMI 5 PLUS": "Redmi 5 Plus",
  "REDMI NOTE 8 PRO": "Redmi Note 8 Pro",
  "REDMI NOTE 8T": "Redmi Note 8T",
  "REDMI NOTE 9 PRO": "Redmi Note 9 Pro",
  "REDMI NOTE 9S": "Redmi Note 9S",
  "RMX3231": "realme C11 2021",
  "RMX3263": "realme C21-Y",
  "RMX3430": "realme narzo 50A",
  "RMX3493": "realme 9i",
  "RMX3709": "realme GT3 240W",
  "RMX3710": "realme C55",
  "RMX3760": "realme C53",
  "RMX3871": "realme 12",
  "RMX3930": "realme C61",
  "RMX3938": "realme Note 60x",
  "RMX3941": "realme C75",
  "RMX5111": "realme 15T",
  "RMX5303": "realme C71",
  "RMX5313": "realme Note 70T",
  "RMX5566": "realme C85",
  "SM-A032F": "Galaxy A03 Core",
  "SM-A037F": "Galaxy A03s",
  "SM-A045F": "Galaxy A04",
  "SM-A055F": "Galaxy A05",
  "SM-A057G": "Galaxy A05s",
  "SM-A065F": "Galaxy A06",
  "SM-A075F": "Galaxy A07",
  "SM-A127F": "Galaxy A12",
  "SM-A135F": "Galaxy A13",
  "SM-A145F": "Galaxy A14",
  "SM-A155F": "Galaxy A15",
  "SM-A165F": "Galaxy A16",
  "SM-A175F": "Galaxy A17",
  "SM-A176B": "Galaxy A17 5G",
  "SM-A225F": "Galaxy A22",
  "SM-A235F": "Galaxy A23",
  "SM-A245F": "Galaxy A24",
  "SM-A256B": "Galaxy A25 5G",
  "SM-A266B": "Galaxy A26 5G",
  "SM-A266M": "Galaxy A26 5G",
  "SM-A276B": "Galaxy A27 5G",
  "SM-A325F": "Galaxy A32",
  "SM-A346E": "Galaxy A34 5G",
  "SM-A356B": "Galaxy A35 5G",
  "SM-A366B": "Galaxy A36 5G",
  "SM-A515F": "Galaxy A51",
  "SM-A546E": "Galaxy A54 5G",
  "SM-A556B": "Galaxy A55 5G",
  "SM-A566B": "Galaxy A56 5G",
  "SM-A576B": "Galaxy A57 5G",
  "SM-A6060": "Galaxy A60",
  "SM-A715F": "Galaxy A71",
  "SM-A736B": "Galaxy A73 5G",
  "SM-G780G": "Galaxy S20 FE",
  "SM-G975F": "Galaxy S10+",
  "SM-G998B": "Galaxy S21 Ultra 5G",
  "SM-M127F": "Galaxy M12",
  "SM-M135F": "Galaxy M13",
  "SM-M325FV": "Galaxy M32",
  "SM-M336B": "Galaxy M33 5G",
  "SM-M356B": "Galaxy M35 5G",
  "SM-S721B": "Galaxy S24 FE",
  "SM-S731B": "Galaxy S25 FE",
  "SM-S741B": "Galaxy S26 FE",
  "SM-S901E": "Galaxy S22",
  "SM-S911B": "Galaxy S23",
  "SM-S911W": "Galaxy S23",
  "SM-S921B": "Galaxy S24",
  "SM-S928N": "Galaxy S24 Ultra",
  "SM-S938B": "Galaxy S25 Ultra",
  "SM-S942B": "Galaxy S26",
  "SM-T220": "Galaxy Tab A7 Lite",
  "SM-X200": "Galaxy Tab A8",
  "SM-X230": "Galaxy Tab A11+",
  "TAB 90": "Tab 90",
  "TAB A11 PRO": "Tab A11 Pro",
  "TB330XU": "Lenovo Tab M11",
  "TB336FU": "联想平板电脑 昭阳K11",
  "TB351FU": "Lenovo Tab Plus",
  "TECNO BD4I": "POP 5 LTE",
  "TECNO BG6": "TECNO SPARK Go 2024",
  "TECNO CK7N": "CAMON 20 Pro",
  "TECNO KG5K": "TECNO SPARK 8C",
  "TECNO KI7": "TECNO SPARK 10 Pro",
  "TECNO KJ6": "TECNO SPARK 20 Pro",
  "TECNO KL4": "TECNO SPARK Go 1",
  "TECNO KL5N": "TECNO SPARK 30C",
  "TECNO KL6": "TECNO SPARK 30",
  "TECNO KL7": "TECNO SPARK 30 Pro",
  "V2352A": "iQOO Z9 Turbo",
  "V2514": "X300 Pro",
  "Z2352N": "nubia Neo 2 5G",
  "Z2356": "nubia V60",
  "Z2450": "Z2450",
  "Z2459": "Z2459",
  "Z2464N": "nubia Neo 3 5G",
  "Z2465N": "nubia Neo 3 GT 5G",
  "Z2474": "nubia A76",
  "Z2570N": "Z2570N",
  "ZTE 2050": "ZTE 2050",
  "ZTE A7050": "ZTE Blade V41 Smart"
};

function prettyManufacturer(mf) {
  const s = String(mf || '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  const map = {
    'samsung': 'Samsung', 'xiaomi': 'Xiaomi', 'oppo': 'OPPO', 'vivo': 'vivo',
    'realme': 'realme', 'oneplus': 'OnePlus', 'google': 'Google', 'motorola': 'Motorola',
    'infinix': 'Infinix', 'tecno': 'TECNO', 'tecno mobile limited': 'TECNO',
    'hmd global': 'HMD Global', 'lenovo': 'Lenovo', 'zte': 'ZTE', 'nubia': 'nubia',
    'honor': 'HONOR', 'oscal': 'OSCAL', 'ulefone': 'Ulefone', 'oukitel': 'OUKITEL',
    'cubot': 'CUBOT', 'blackview': 'Blackview', 'teclast': 'Teclast', 'apple': 'Apple'
  };
  return map[low] || (s.charAt(0).toUpperCase() + s.slice(1));
}

function friendlyDeviceName(manufacturer, model) {
  const mf = String(manufacturer || '').trim();
  const md = String(model || '').replace(/\s+/g, ' ').trim();
  if (/sdk_gphone|emulator|android sdk/i.test(md)) return 'Емулятор Android';
  if (!mf && /^iPhone/i.test(md)) return 'Apple iPhone (Safari)';
  if (!mf && /^iPad/i.test(md)) return 'Apple iPad (Safari)';
  if (mf.toLowerCase() === 'apple') return md ? 'Apple ' + md : 'Apple iPhone';
  const prettyMf = prettyManufacturer(mf);
  if (!md) return prettyMf || 'Невідомий пристрій';
  if (/^Web \(Safari\)$|^Android \(browser\)$/i.test(md)) return md;
  const mapped = DEVICE_NAMES[md.toUpperCase()] || DEVICE_NAMES[md] || '';
  if (!mapped) return [prettyMf, md].filter(Boolean).join(' ');
  const lowMapped = mapped.toLowerCase();
  const lowMf = mf.toLowerCase();
  const brandInName = lowMf && lowMapped.includes(lowMf);
  if (brandInName) return mapped;
  if (lowMf === 'xiaomi' && /^(redmi|poco)/i.test(mapped)) return mapped;
  if (lowMf === 'samsung' && /^galaxy/i.test(mapped)) return 'Samsung ' + mapped;
  if (lowMf === 'google' && /^pixel/i.test(mapped)) return 'Google ' + mapped;
  if (lowMf === 'oppo' && /^[a-z0-9]/i.test(mapped)) return 'OPPO ' + mapped;
  if (lowMf === 'vivo' && /^[a-z0-9]/i.test(mapped)) return 'vivo ' + mapped;
  if (lowMf === 'motorola' && /^moto/i.test(mapped)) return 'Motorola ' + mapped;
  if (lowMf === 'oneplus' && /^oneplus/i.test(mapped)) return mapped;
  if (lowMf === 'realme' && /^realme/i.test(mapped)) return mapped;
  if (lowMf === 'infinix' && /^infinix/i.test(mapped)) return mapped;
  if (lowMf === 'tecno' && /^tecno/i.test(mapped)) return mapped;
  if (lowMf === 'honor' && /^honor/i.test(mapped)) return mapped;
  if (lowMf === 'lenovo' && /^lenovo/i.test(mapped)) return mapped;
  return prettyMf ? prettyMf + ' ' + mapped : mapped;
}

function normalizeDevice(manufacturer, model) {
  return friendlyDeviceName(manufacturer, model);
}

const INTERNAL_DEVICE_RE = /24116RACCG|sdk_gphone|emulator|Android SDK built for|Android-x86_64|generic_x86|vbox86|goldfish|ranchu|AOSP on IA|Web \(Safari\)|Android \(browser\)/i;

function isInternalDevice(manufacturer, model) {
  const text = String(manufacturer || '') + ' ' + String(model || '');
  return INTERNAL_DEVICE_RE.test(text);
}

function internalInstallIds(events) {
  const ids = new Set();
  for (const e of events || []) {
    if (e.install_id && isInternalDevice(e.manufacturer, e.model)) ids.add(e.install_id);
  }
  return ids;
}

const KYIV_TZ = 'Europe/Kyiv';
let kyivFormatter = null;
try {
  kyivFormatter = new Intl.DateTimeFormat('uk-UA', {
    timeZone: KYIV_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, hourCycle: 'h23'
  });
} catch { kyivFormatter = null; }

function fmtKyiv(ms) {
  if (!ms) return '—';
  try {
    if (kyivFormatter) return kyivFormatter.format(new Date(ms)).replace(',', '');
  } catch { /* fallback below */ }
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return p(d.getUTCDate()) + '.' + p(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear() + ' ' +
    p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds()) + ' UTC';
}

const kyivOffsetCache = new Map();
function kyivOffsetMinutes(ms) {
  const d = new Date(ms);
  const key = d.toISOString().slice(0, 10);
  if (kyivOffsetCache.has(key)) return kyivOffsetCache.get(key);
  let off = 120;
  try {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: KYIV_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, hourCycle: 'h23'
    });
    const parts = {};
    for (const p of f.formatToParts(d)) parts[p.type] = p.value;
    const localAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, (+parts.hour) % 24, +parts.minute, +parts.second);
    off = Math.round((localAsUtc - d.getTime()) / 60000);
  } catch { /* use +02:00 fallback */ }
  if (kyivOffsetCache.size > 400) kyivOffsetCache.clear();
  kyivOffsetCache.set(key, off);
  return off;
}

function kyivDate(ms) {
  return new Date(ms + kyivOffsetMinutes(ms) * 60000);
}

function kyivDayKey(ms) {
  return kyivDate(ms).toISOString().slice(0, 10);
}

function kyivHour(ms) {
  return kyivDate(ms).getUTCHours();
}

function fmtKyivBucket(ts, bucketMs) {
  const d = kyivDate(ts);
  const p = n => String(n).padStart(2, '0');
  const date = p(d.getUTCDate()) + '.' + p(d.getUTCMonth() + 1);
  const time = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  if (bucketMs <= 60000) return date + ' ' + time + ':' + p(d.getUTCSeconds());
  if (bucketMs <= 3600000) return date + ' ' + time;
  return date + '.' + d.getUTCFullYear();
}

function versionCodeOf(version) {
  return KNOWN_VERSION_CODES[String(version || '').trim()] || 0;
}

function accessDecision(access, installId, versionCode, versionName, platform) {
  const ctl = access.control || {};
  const row = (access.bans || []).find(b => b.installId === installId) || null;
  const tg = ctl.tgChannelUrl || 'https://t.me/qrewsolver';
  if (ctl.killSwitch) {
    return {
      blocked: true, code: 'kill_switch', tgChannelUrl: tg,
      message: ctl.message || 'Сервіс тимчасово зупинено власником. Спробуйте пізніше або слідкуйте за каналом.'
    };
  }
  const plat = normalizeBlockPlatform(platform) || '';
  let vn = String(versionName || '').trim();
  if (plat === 'ios' && vn) vn = normalizeIosVersion(vn);
  let vc = parseInt(versionCode || '0', 10) || 0;
  if (!vc && vn && plat !== 'ios') vc = versionCodeOf(vn);
  const blockedList = Array.isArray(ctl.blockedVersions) ? ctl.blockedVersions : [];
  const hit = blockedList.find(b => {
    const bv = String(b.version || '').trim();
    const bp = normalizeBlockPlatform(b.platform);
    if (plat === 'ios') {
      if (bp === 'android') return false;
      return !!vn && normalizeIosVersion(bv) === normalizeIosVersion(vn);
    }
    if (bp === 'ios' || isIosVersionValue(bv)) return false;
    if (vn && bv.toLowerCase() === vn.toLowerCase()) return true;
    const bc = versionCodeOf(bv);
    return vc > 0 && bc > 0 && bc === vc;
  });
  if (hit) {
    // The admin-entered text is the full user-facing message. If it is empty,
    // fall back to the default text. The old separate "Причина: ..." line is
    // gone so both Android and iOS windows show exactly the owner's wording.
    const custom = String(hit.reason || '').trim();
    const iosBlock = plat === 'ios' || normalizeBlockPlatform(hit.platform) === 'ios' || isIosVersionValue(hit.version);
    if (iosBlock) {
      const ver = iosVersionDisplay(hit.version);
      const fallback = ver
        ? 'Скрипт Solver ' + ver + ' заблоковано. Перевстановіть актуальну версію скрипта в Userscripts.'
        : 'Стара версія скрипта Solver заблокована. Перевстановіть актуальну версію скрипта в Userscripts.';
      return {
        blocked: true, code: 'version_blocked', version: hit.version, reason: '', tgChannelUrl: tg,
        message: custom || fallback
      };
    }
    return {
      blocked: true, code: 'version_blocked', version: hit.version, reason: '', tgChannelUrl: tg,
      message: custom || ('Версію Solver ' + hit.version + ' заблоковано адміністратором. Оновіть застосунок, щоб продовжити користуватися.')
    };
  }
  if (row && row.banned) {
    return {
      blocked: true, code: 'banned', tgChannelUrl: tg, reason: row.reason || '',
      message: row.reason
        ? 'Доступ до Solver для цього встановлення заблоковано. Причина: ' + row.reason
        : 'Доступ до Solver для цього встановлення заблоковано адміністратором.'
    };
  }
  const minVc = ctl.minVersionCode || 1;
  if (vc > 0 && vc < minVc) {
    return {
      blocked: true, code: 'outdated', minVersionCode: minVc, tgChannelUrl: tg,
      message: ctl.message || 'Ви користуєтеся застарілою версією Solver. Оновіть застосунок, щоб продовжити користуватися.'
    };
  }
  return {
    blocked: false, code: 'ok', minVersionCode: minVc, tgChannelUrl: tg,
    dailyLimit: row ? (row.dailyLimit || 0) : 0
  };
}

function serverAccessBlock(access, installId, versionCode, versionName, platform) {
  const d = accessDecision(access, installId, versionCode, versionName, platform);
  if (!d.blocked) return null;
  let message = d.message || 'Доступ обмежено адміністратором.';
  if (d.code === 'version_blocked' && d.reason && !message.includes(d.reason)) {
    message += ' Причина: ' + d.reason + '.';
  }
  return { code: d.code, message };
}

function parseTimeParam(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d{10,}$/.test(s)) {
    let n = parseInt(s, 10);
    if (n < 1e12) n *= 1000;
    return isFinite(n) ? n : null;
  }
  const t = Date.parse(s);
  return isFinite(t) ? t : null;
}

function resolveRange(opts, minTs, now) {
  let fromMs = opts && opts.fromMs != null ? opts.fromMs : null;
  let toMs = opts && opts.toMs != null ? opts.toMs : null;
  const allTime = fromMs == null && toMs == null;
  if (toMs == null) toMs = now;
  if (fromMs == null) fromMs = (minTs != null && minTs < toMs) ? minTs : toMs - 86400000;
  if (fromMs > toMs) { const tmp = fromMs; fromMs = toMs; toMs = tmp; }
  const durationMs = Math.max(1, toMs - fromMs);
  const unitMs = { second: 1000, minute: 60000, hour: 3600000, day: 86400000 };
  let requested = opts && opts.bucket ? String(opts.bucket) : 'auto';
  if (!['auto', 'second', 'minute', 'hour', 'day'].includes(requested)) requested = 'auto';
  let bucket = requested;
  if (bucket === 'auto') {
    if (durationMs <= 3 * 60000) bucket = 'second';
    else if (durationMs <= 6 * 3600000) bucket = 'minute';
    else if (durationMs <= 14 * 86400000) bucket = 'hour';
    else bucket = 'day';
  }
  const order = ['second', 'minute', 'hour', 'day'];
  let bucketMs = unitMs[bucket];
  let coerced = false;
  while (durationMs / bucketMs > 2880 && bucket !== 'day') {
    bucket = order[order.indexOf(bucket) + 1];
    bucketMs = unitMs[bucket];
    coerced = true;
  }
  return {
    fromMs, toMs, durationMs, bucket, bucketMs, bucketCoerced: coerced, allTime,
    fromIso: new Date(fromMs).toISOString(), toIso: new Date(toMs).toISOString(),
    label: fmtKyiv(fromMs) + ' — ' + fmtKyiv(toMs)
  };
}

function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function dayDiff(aMs, bMs) {
  const a = Date.parse(dayKey(aMs));
  const b = Date.parse(dayKey(bMs));
  return Math.round((b - a) / 86400000);
}

function median(nums) {
  if (!nums.length) return 0;
  const s = nums.slice().sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

function percentile(nums, p) {
  if (!nums.length) return 0;
  const s = nums.slice().sort((x, y) => x - y);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1));
  return s[idx];
}

function providerGroup(k) {
  if (k === 70) return { id: 'own_gemini', label: 'Gemini (свій ключ)' };
  if (k === 71) return { id: 'own_groq', label: 'Groq (свій ключ)' };
  if (k === 72) return { id: 'own_openrouter', label: 'OpenRouter (свій ключ)' };
  if (k === 73) return { id: 'own_deepseek', label: 'DeepSeek (свій ключ)' };
  if (k === 74) return { id: 'own_custom', label: 'Свій API (інший)' };
  if (k === 90) return { id: 'packet', label: 'Packet (free)' };
  if (k === 91) return { id: 'vaaya', label: 'Vaaya (free)' };
  if (k === 92) return { id: 'kado', label: 'Kado (free)' };
  if (k === 93) return { id: 'openrouter_muse', label: 'OpenRouter Muse (free)' };
  if (k === 94) return { id: 'gptoss', label: 'Vaaya GPT-OSS (free)' };
  if (k === 95) return { id: 'dlnew', label: 'DL.new DeepSeek (free)' };
  if (k === 96) return { id: 'gemini', label: 'Google Gemini (free)' };
  if (k === 97) return { id: 'groq', label: 'Groq (free)' };
  if (k === 98) return { id: 'nvidia', label: 'NVIDIA NIM' };
  if (k === 99) return { id: 'openrouter', label: 'OpenRouter' };
  if (k === 100) return { id: 'zai', label: 'Z.ai (GLM Flash)' };
  if (k === 101) return { id: 'cloudflare', label: 'Cloudflare Workers AI' };
  if (k === 102) return { id: 'requesty', label: 'Requesty (free router)' };
  if (k === 103) return { id: 'github', label: 'GitHub Models' };
  if (typeof k === 'number' && k >= 0 && k <= 15) return { id: 'legacy', label: 'Старий основний шлюз' };
  return { id: 'service', label: 'Службові та старі записи' };
}

function keyLabel(k) {
  return providerGroup(k).label;
}

function summarize(allEventsInput, rangeOpts, blockedVersions) {
  const now = Date.now();
  const today = kyivDayKey(now);
  const allEventsRaw = Array.isArray(allEventsInput) ? allEventsInput : [];
  const internalIds = internalInstallIds(allEventsRaw);
  const filteredEvents = allEventsRaw.filter(e =>
    e && e.install_id && !internalIds.has(e.install_id) && !isInternalDevice(e.manufacturer, e.model));
  const installs = new Map();

  for (const e of filteredEvents) {
    const id = e.install_id;
    let u = installs.get(id);
    if (!u) {
      u = {
        id, firstTs: e.ts, lastTs: e.ts, country: '', manufacturer: '', model: '',
        android: '', appVersion: '', launches: 0, answers: 0, errors: 0,
        activeDays: new Set(), modes: {}, lastMode: '', durations: [], confs: [],
        hasOverlay: false, hasStarted: false, hasAnswer: false, hasPrep: false, meaningful: false,
        keys: {}, tokens: 0, lastQuestion: '', settings: {}, settingsTs: {},
        lastProvider: '', lastAnswer: ''
      };
      installs.set(id, u);
    }
    u.firstTs = Math.min(u.firstTs, e.ts);
    if (e.ts >= u.lastTs) {
      u.lastTs = e.ts;
      if (e.model) u.model = e.model;
      if (e.manufacturer) u.manufacturer = e.manufacturer;
      if (e.android) u.android = e.android;
      if (e.app_version) u.appVersion = e.app_version;
      if (e.mode && e.event === 'answer_success') u.lastMode = e.mode;
    }
    if (!u.country && e.country) u.country = e.country;
    u.activeDays.add(kyivDayKey(e.ts));
    if (MEANINGFUL_EVENTS.has(e.event)) u.meaningful = true;
    if (e.event === 'app_open' || e.event === 'install') u.launches++;
    if (e.event === 'overlay_allowed') u.hasOverlay = true;
    if (e.event === 'assistant_started') u.hasStarted = true;
    if (e.event === 'prep_used') u.hasPrep = true;
    if (e.event === 'answer_success') {
      u.answers++;
      u.hasAnswer = true;
      if (e.mode) { u.modes[e.mode] = (u.modes[e.mode] || 0) + 1; u.lastMode = e.mode; }
      if (e.duration_ms > 0) u.durations.push(e.duration_ms);
      if (typeof e.confidence === 'number') u.confs.push(e.confidence);
      if (typeof e.key_index === 'number' && e.key_index >= 0) u.keys[e.key_index] = (u.keys[e.key_index] || 0) + 1;
      u.tokens += num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens));
      if (e.question) u.lastQuestion = e.question;
      u.lastProvider = keyLabel(typeof e.key_index === 'number' ? e.key_index : -1);
      if (e.answer_text) u.lastAnswer = e.answer_text;
    }
    if (e.event === 'setting_change' && e.setting_key) {
      if (e.ts >= (u.settingsTs[e.setting_key] || 0)) {
        u.settings[e.setting_key] = e.setting_value || '';
        u.settingsTs[e.setting_key] = e.ts;
      }
    }
    if (e.event === 'settings_snapshot' && e.setting_value) {
      try {
        const snap = JSON.parse(e.setting_value);
        for (const [k, v] of Object.entries(snap || {})) {
          if (e.ts >= (u.settingsTs[k] || 0)) {
            u.settings[k] = String(v);
            u.settingsTs[k] = e.ts;
          }
        }
      } catch { /* ignore malformed snapshot */ }
    }
    if (e.event === 'answer_error') u.errors++;
  }

  const allUsers = Array.from(installs.values());
  const users = allUsers.filter(u => u.meaningful);
  const activeIds = new Set(users.map(u => u.id));
  const events = filteredEvents.filter(e => activeIds.has(e.install_id));
  const totalInstalls = users.length;
  const activeToday = users.filter(u => u.activeDays.has(today)).length;
  const since7 = new Set();
  const since30 = new Set();
  for (const u of users) {
    for (const d of u.activeDays) {
      const age = dayDiff(Date.parse(d), now);
      if (age >= 0 && age < 7) since7.add(u.id);
      if (age >= 0 && age < 30) since30.add(u.id);
    }
  }

  let answersTotal = 0, errorsTotal = 0, tokensTotal = 0, searchUsedTotal = 0;
  const modeCounts = {}, errorCounts = {}, deviceCounts = {}, androidCounts = {}, versionCounts = {}, countryCounts = {};
  const platformCounts = { android: 0, ios: 0, other: 0 };
  const allDurations = [];
  const allConfs = [];
  const keyStats = new Map();
  function keyStat(k) {
    const group = providerGroup(typeof k === 'number' ? k : -1);
    if (!keyStats.has(group.id)) {
      keyStats.set(group.id, {
        key: group.id, label: group.label, success: 0, errors: 0,
        tokens: 0, promptTokens: 0, completionTokens: 0,
        durationSum: 0, durationN: 0, confSum: 0, confN: 0, searchUsed: 0,
        lastSuccessTs: 0, lastErrorTs: 0, lastError: ''
      });
    }
    return keyStats.get(group.id);
  }

  const versionStats = new Map();
  for (const e of filteredEvents) {
    if (!activeIds.has(e.install_id)) continue;
    const v = String(e.app_version || '').trim() || '(невідома)';
    const evPlatform = isIosVersionValue(e.app_version) ||
      String(e.mode || '').toUpperCase() === 'IOS' ||
      String(e.manufacturer || '').toLowerCase() === 'apple' ? 'ios' : 'android';
    let vs = versionStats.get(v);
    if (!vs) {
      vs = { version: v, installs: new Set(), answers: 0, errors: 0, launches: 0, firstTs: e.ts, lastTs: e.ts, platforms: new Set() };
      versionStats.set(v, vs);
    }
    vs.installs.add(e.install_id);
    vs.platforms.add(evPlatform);
    vs.firstTs = Math.min(vs.firstTs, e.ts);
    vs.lastTs = Math.max(vs.lastTs, e.ts);
    if (e.event === 'answer_success') vs.answers++;
    if (e.event === 'answer_error') vs.errors++;
    if (e.event === 'app_open' || e.event === 'install') vs.launches++;
  }
  for (const b of (blockedVersions || [])) {
    const v = String(b.version || '').trim(); if (!v) continue;
    if (!versionStats.has(v)) {
      const bp = normalizeBlockPlatform(b.platform) || (isIosVersionValue(v) ? 'ios' : 'android');
      versionStats.set(v, { version: v, installs: new Set(), answers: 0, errors: 0, launches: 0, firstTs: 0, lastTs: 0, platforms: new Set([bp]) });
    }
  }
  const blockedMap = new Map((blockedVersions || []).map(b => [String(b.version || '').toLowerCase(), b]));
  const versions = Array.from(versionStats.values()).map(v => {
    const b = blockedMap.get(v.version.toLowerCase());
    const plats = Array.from(v.platforms || []);
    let platform = 'android';
    if (isIosVersionValue(v.version)) platform = 'ios';
    else if (plats.length === 1 && plats[0] === 'ios') platform = 'ios';
    else if (plats.includes('ios') && plats.includes('android')) platform = 'mixed';
    return {
      version: v.version, platform, code: versionCodeOf(v.version),
      installs: v.installs.size, answers: v.answers, errors: v.errors, launches: v.launches,
      firstTs: v.firstTs, lastTs: v.lastTs,
      firstSeen: v.firstTs ? fmtKyiv(v.firstTs) : '—', lastSeen: v.lastTs ? fmtKyiv(v.lastTs) : '—',
      blocked: !!b, reason: b ? (b.reason || '') : '', blockedAt: b ? (b.blockedAt || 0) : 0
    };
  }).sort((a, b) => (b.code || 0) - (a.code || 0) || (b.lastTs || 0) - (a.lastTs || 0) || a.version.localeCompare(b.version));

  for (const e of events) {
    if (e.event === 'answer_success') {
      answersTotal++;
      if (e.mode) modeCounts[e.mode] = (modeCounts[e.mode] || 0) + 1;
      if (e.duration_ms > 0) allDurations.push(e.duration_ms);
      if (typeof e.confidence === 'number') allConfs.push(e.confidence);
      if (e.search_used) searchUsedTotal++;
      const toks = num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens));
      tokensTotal += toks;
      const ks = keyStat(typeof e.key_index === 'number' ? e.key_index : -1);
      ks.success++;
      ks.tokens += toks;
      ks.promptTokens += num(e.prompt_tokens);
      ks.completionTokens += num(e.completion_tokens);
      ks.lastSuccessTs = Math.max(ks.lastSuccessTs, e.ts);
      if (e.duration_ms > 0) { ks.durationSum += e.duration_ms; ks.durationN++; }
      if (typeof e.confidence === 'number') { ks.confSum += e.confidence; ks.confN++; }
      if (e.search_used) ks.searchUsed++;
    }
    if (e.event === 'answer_error') {
      errorsTotal++;
      const k = e.error || 'error';
      errorCounts[k] = (errorCounts[k] || 0) + 1;
      const ks = keyStat(typeof e.key_index === 'number' ? e.key_index : -1);
      ks.errors++;
      ks.lastErrorTs = Math.max(ks.lastErrorTs, e.ts);
      ks.lastError = k;
    }
  }
  for (const u of users) {
    const devKey = friendlyDeviceName(u.manufacturer, u.model);
    deviceCounts[devKey] = (deviceCounts[devKey] || 0) + 1;
    if (u.android) androidCounts[u.android] = (androidCounts[u.android] || 0) + 1;
    if (u.appVersion) versionCounts[u.appVersion] = (versionCounts[u.appVersion] || 0) + 1;
    if (u.manufacturer === 'Apple') platformCounts.ios++;
    else if (u.manufacturer) platformCounts.android++;
    else platformCounts.other++;
    if (u.country) countryCounts[u.country] = (countryCounts[u.country] || 0) + 1;
  }

  const providerOrder = ['gemini', 'groq', 'nvidia', 'openrouter', 'zai', 'cloudflare', 'requesty', 'github', 'dlnew', 'vaaya', 'gptoss', 'openrouter_muse', 'kado', 'packet', 'legacy', 'service'];
  const keysHealth = Array.from(keyStats.values()).map(ks => {
    let status = 'unknown';
    if (ks.key === 'legacy') status = 'closed';
    else if (ks.key === 'service') status = 'service';
    else if (ks.success > 0 && ks.lastSuccessTs >= ks.lastErrorTs) status = 'healthy';
    else if (ks.errors > 0 && ks.lastErrorTs > ks.lastSuccessTs) {
      status = String(ks.lastError).includes('402') || String(ks.lastError).includes('ліміт') ||
        String(ks.lastError).includes('коштів') ? 'exhausted' : 'failing';
    }
    return {
      ...ks, status,
      avgDurationMs: ks.durationN ? Math.round(ks.durationSum / ks.durationN) : 0,
      avgConfidence: ks.confN ? Math.round(ks.confSum / ks.confN * 100) / 100 : 0,
      searchPct: ks.success ? Math.round(ks.searchUsed * 1000 / ks.success) / 10 : 0
    };
  }).sort((a, b) => {
    const oa = providerOrder.indexOf(a.key);
    const ob = providerOrder.indexOf(b.key);
    if (oa !== ob) return (oa < 0 ? 99 : oa) - (ob < 0 ? 99 : ob);
    return b.success - a.success;
  });

  const pct = (n, d) => d > 0 ? Math.round(n * 1000 / d) / 10 : 0;
  const round2 = n => Math.round(n * 100) / 100;
  const round4 = n => Math.round(n * 10000) / 10000;
  const funnel = {
    installs: totalInstalls,
    overlay: users.filter(u => u.hasOverlay).length,
    started: users.filter(u => u.hasStarted).length,
    answered: users.filter(u => u.hasAnswer).length
  };
  let eligible1 = 0, retained1 = 0, eligible7 = 0, retained7 = 0;
  for (const u of users) {
    const d1 = dayDiff(u.firstTs, now);
    if (d1 >= 1) {
      eligible1++;
      if (u.activeDays.has(kyivDayKey(u.firstTs + 86400000))) retained1++;
    }
    if (d1 >= 7) {
      eligible7++;
      if (u.activeDays.has(kyivDayKey(u.firstTs + 7 * 86400000))) retained7++;
    }
  }

  const series = [];
  const eventByDay = new Map();
  for (const e of events) {
    const k = kyivDayKey(e.ts);
    let d = eventByDay.get(k);
    if (!d) { d = { ans: 0, opens: 0, errs: 0, toks: 0 }; eventByDay.set(k, d); }
    if (e.event === 'answer_success') { d.ans++; d.toks += num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)); }
    if (e.event === 'app_open' || e.event === 'install') d.opens++;
    if (e.event === 'answer_error') d.errs++;
  }
  for (let i = 13; i >= 0; i--) {
    const day = kyivDayKey(now - i * 86400000);
    const d = eventByDay.get(day) || { ans: 0, opens: 0, errs: 0, toks: 0 };
    series.push({ day, answers: d.ans, opens: d.opens, errors: d.errs, tokens: d.toks });
  }

  const buckets = [
    { label: '< 2 c', n: 0 }, { label: '2–5 c', n: 0 }, { label: '5–15 c', n: 0 },
    { label: '15–30 c', n: 0 }, { label: '30+ c', n: 0 }
  ];
  for (const d of allDurations) {
    if (d < 2000) buckets[0].n++;
    else if (d < 5000) buckets[1].n++;
    else if (d < 15000) buckets[2].n++;
    else if (d < 30000) buckets[3].n++;
    else buckets[4].n++;
  }

  const answerEvents = events.filter(e => e.event === 'answer_success');
  const answerView = e => ({
    ts: e.ts, question: e.question || '', answerText: e.answer_text || '',
    answerLetter: e.answer_letter || '', options: parseOptions(e),
    explanation: e.explanation || '',
    mode: e.mode || '', key: keyLabel(e.key_index),
    durationMs: e.duration_ms || 0, confidence: e.confidence || 0,
    tokens: num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)),
    promptTokens: num(e.prompt_tokens), completionTokens: num(e.completion_tokens),
    optionsCount: e.options_count || 0, searchUsed: !!e.search_used,
    installShort: (e.install_id || '').slice(0, 8),
    device: friendlyDeviceName(e.manufacturer, e.model) || 'unknown',
    rawDevice: [e.manufacturer, e.model].filter(Boolean).join(' ') || 'unknown'
  });
  const slowAnswers = answerEvents.slice().sort((a, b) => (b.duration_ms || 0) - (a.duration_ms || 0)).slice(0, 20).map(answerView);
  const recentQuestions = answerEvents.filter(e => e.mode !== 'VIDEO_SCRIPT').slice().sort((a, b) => b.ts - a.ts).slice(0, 100).map(answerView);
  const lowConfidence = answerEvents.filter(e => typeof e.confidence === 'number' && e.confidence < 0.6 && e.mode !== 'VIDEO_SCRIPT').slice().sort((a, b) => b.ts - a.ts).slice(0, 30).map(answerView);

  const settingsDistribution = {};
  for (const u of users) {
    for (const [k, v] of Object.entries(u.settings || {})) {
      if (!settingsDistribution[k]) settingsDistribution[k] = {};
      settingsDistribution[k][v] = (settingsDistribution[k][v] || 0) + 1;
    }
  }

  const recentSettingChanges = events
    .filter(e => e.event === 'setting_change').slice().sort((a, b) => b.ts - a.ts).slice(0, 100)
    .map(e => ({
      ts: e.ts, userShort: (e.install_id || '').slice(0, 8),
      key: e.setting_key || '', value: e.setting_value || '',
      device: friendlyDeviceName(e.manufacturer, e.model) || 'unknown'
    }));

  const minTs = events.length ? Math.min(...events.map(e => e.ts)) : now;
  const range = resolveRange(rangeOpts || {}, minTs, now);
  const periodEvents = events.filter(e => e.ts >= range.fromMs && e.ts <= range.toMs);
  const periodUsers = new Set();
  const periodModes = {}, periodErrors = {}, periodEventCounts = {};
  const periodDurations = [], periodConfs = [];
  let pLaunches = 0, pAnswers = 0, pErrors = 0, pTokens = 0, pSearchUsed = 0;
  const reqEvents = [];
  const periodByUser = new Map();
  const hourAgg = Array.from({ length: 24 }, (_, h) => ({ hour: h, requests: 0, success: 0, errors: 0, tokens: 0, users: new Set() }));
  const weekLabels = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
  const weekAgg = weekLabels.map((label, i) => ({ day: i, label, requests: 0, success: 0, errors: 0, tokens: 0, users: new Set() }));
  const peakMaps = { second: new Map(), minute: new Map(), hour: new Map(), day: new Map() };

  for (const e of periodEvents) {
    periodUsers.add(e.install_id);
    periodEventCounts[e.event] = (periodEventCounts[e.event] || 0) + 1;
    const ts = e.ts;
    const dt = kyivDate(ts);
    const h = dt.getUTCHours();
    const wd = (dt.getUTCDay() + 6) % 7;
    hourAgg[h].users.add(e.install_id);
    weekAgg[wd].users.add(e.install_id);
    if (e.event === 'app_open' || e.event === 'install') pLaunches++;
    if (e.event === 'answer_success' || e.event === 'answer_error') {
      reqEvents.push(e);
      const isOk = e.event === 'answer_success';
      const toks = isOk ? (num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens))) : 0;
      if (isOk) {
        pAnswers++;
        if (e.mode) periodModes[e.mode] = (periodModes[e.mode] || 0) + 1;
        if (e.duration_ms > 0) periodDurations.push(e.duration_ms);
        if (typeof e.confidence === 'number') periodConfs.push(e.confidence);
        if (e.search_used) pSearchUsed++;
        pTokens += toks;
      } else {
        pErrors++;
        const k = e.error || 'error';
        periodErrors[k] = (periodErrors[k] || 0) + 1;
      }
      hourAgg[h].requests++; hourAgg[h].success += isOk ? 1 : 0; hourAgg[h].errors += isOk ? 0 : 1; hourAgg[h].tokens += toks;
      weekAgg[wd].requests++; weekAgg[wd].success += isOk ? 1 : 0; weekAgg[wd].errors += isOk ? 0 : 1; weekAgg[wd].tokens += toks;
      let pu = periodByUser.get(e.install_id);
      if (!pu) { pu = { id: e.install_id, requests: 0, answers: 0, errors: 0, tokens: 0, hours: {}, lastTs: 0 }; periodByUser.set(e.install_id, pu); }
      pu.requests++;
      if (isOk) { pu.answers++; pu.tokens += toks; } else pu.errors++;
      pu.hours[h] = (pu.hours[h] || 0) + 1;
      if (ts > pu.lastTs) pu.lastTs = ts;
      const pSec = Math.floor(ts / 1000) * 1000;
      const pMin = Math.floor(ts / 60000) * 60000;
      const pHour = Math.floor(ts / 3600000) * 3600000;
      const pDay = kyivDayKey(ts);
      peakMaps.second.set(pSec, (peakMaps.second.get(pSec) || 0) + 1);
      peakMaps.minute.set(pMin, (peakMaps.minute.get(pMin) || 0) + 1);
      peakMaps.hour.set(pHour, (peakMaps.hour.get(pHour) || 0) + 1);
      if (!peakMaps.day.has(pDay)) peakMaps.day.set(pDay, { count: 0, ts });
      const pd = peakMaps.day.get(pDay); pd.count++;
    }
  }
  const topPeak = map => {
    let best = { count: 0, ts: 0 };
    for (const [k, v] of map.entries()) {
      const count = typeof v === 'number' ? v : v.count;
      const ts = typeof v === 'number' ? k : v.ts;
      if (count > best.count) best = { count, ts };
    }
    return best;
  };
  const dayPeak = topPeak(peakMaps.day);
  const peaks = {
    second: topPeak(peakMaps.second),
    minute: topPeak(peakMaps.minute),
    hour: topPeak(peakMaps.hour),
    day: dayPeak
  };

  const bucketStart = Math.floor(range.fromMs / range.bucketMs) * range.bucketMs;
  const bucketCount = Math.max(1, Math.min(2880, Math.floor((range.toMs - bucketStart) / range.bucketMs) + 1));
  const rateBuckets = Array.from({ length: bucketCount }, (_, i) => ({
    ts: bucketStart + i * range.bucketMs, requests: 0, success: 0, errors: 0, tokens: 0, users: new Set()
  }));
  for (const e of periodEvents) {
    const idx = Math.floor((e.ts - bucketStart) / range.bucketMs);
    if (idx < 0 || idx >= bucketCount) continue;
    const b = rateBuckets[idx];
    b.users.add(e.install_id);
    if (e.event === 'answer_success') { b.requests++; b.success++; b.tokens += num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)); }
    else if (e.event === 'answer_error') { b.requests++; b.errors++; }
  }
  const rateSeries = rateBuckets.map(b => ({
    ts: b.ts, label: fmtKyivBucket(b.ts, range.bucketMs),
    requests: b.requests, success: b.success, errors: b.errors, tokens: b.tokens, users: b.users.size
  }));
  const byHour = hourAgg.map(x => ({ hour: x.hour, requests: x.requests, success: x.success, errors: x.errors, tokens: x.tokens, users: x.users.size }));
  const byWeekday = weekAgg.map(x => ({ day: x.day, label: x.label, requests: x.requests, success: x.success, errors: x.errors, tokens: x.tokens, users: x.users.size }));

  const rangeDurationSec = Math.max(1, range.durationMs / 1000);
  const rates = {
    perSecond: round4(reqEvents.length / rangeDurationSec),
    perMinute: round2(reqEvents.length / (rangeDurationSec / 60)),
    perHour: round2(reqEvents.length / (rangeDurationSec / 3600)),
    perDay: round2(reqEvents.length / (rangeDurationSec / 86400)),
    durationSeconds: Math.round(range.durationMs / 1000)
  };

  const topUsers = Array.from(periodByUser.values()).map(pu => {
    const u = installs.get(pu.id);
    let peakHour = null, peakHourCount = 0;
    for (const [h, c] of Object.entries(pu.hours)) if (c > peakHourCount) { peakHourCount = c; peakHour = parseInt(h, 10); }
    return {
      installId: pu.id, idShort: pu.id.slice(0, 8),
      device: u ? friendlyDeviceName(u.manufacturer, u.model) : 'unknown',
      rawDevice: u ? [u.manufacturer, u.model].filter(Boolean).join(' ') : 'unknown',
      country: u ? u.country : '', appVersion: u ? u.appVersion : '',
      requests: pu.requests, answers: pu.answers, errors: pu.errors, tokens: pu.tokens,
      lastTs: pu.lastTs, lastSeen: pu.lastTs ? fmtKyiv(pu.lastTs) : '—',
      peakHour, peakHourLabel: peakHour != null ? String(peakHour).padStart(2, '0') + ':00–' + String(peakHour).padStart(2, '0') + ':59' : '—',
      peakHourCount
    };
  }).sort((a, b) => b.requests - a.requests || b.answers - a.answers || b.lastTs - a.lastTs).slice(0, 30);

  const newUsersInRange = users.filter(u => u.firstTs >= range.fromMs && u.firstTs <= range.toMs).length;
  const period = {
    range,
    totals: {
      installsNew: newUsersInRange,
      activeUsers: periodUsers.size,
      launches: pLaunches,
      requests: reqEvents.length,
      answers: pAnswers,
      errors: pErrors,
      errorRatePct: (pAnswers + pErrors) > 0 ? pct(pErrors, pAnswers + pErrors) : 0,
      tokensTotal: pTokens,
      avgTokensPerRequest: pAnswers ? Math.round(pTokens / pAnswers) : 0,
      medianDurationMs: median(periodDurations),
      avgDurationMs: periodDurations.length ? Math.round(periodDurations.reduce((a, b) => a + b, 0) / periodDurations.length) : 0,
      p95DurationMs: percentile(periodDurations, 0.95),
      avgConfidence: periodConfs.length ? Math.round(periodConfs.reduce((a, b) => a + b, 0) / periodConfs.length * 100) / 100 : 0,
      searchUsedTotal: pSearchUsed,
      searchPct: pAnswers ? pct(pSearchUsed, pAnswers) : 0,
      avgRequestsPerActiveUser: periodUsers.size ? Math.round(reqEvents.length / periodUsers.size * 10) / 10 : 0,
      avgAnswersPerUser: periodUsers.size ? Math.round(pAnswers / periodUsers.size * 10) / 10 : 0
    },
    rates,
    peaks,
    byMode: periodModes,
    byError: periodErrors,
    eventCounts: periodEventCounts,
    byHour,
    byWeekday,
    rateSeries
  };

  const perUser = users
    .map(u => ({
      idShort: u.id.slice(0, 8), idFull: u.id,
      country: u.country, manufacturer: u.manufacturer,
      device: friendlyDeviceName(u.manufacturer, u.model),
      rawDevice: [u.manufacturer, u.model].filter(Boolean).join(' ') || '',
      android: u.android, appVersion: u.appVersion,
      firstTs: u.firstTs, lastTs: u.lastTs,
      firstSeen: fmtKyiv(u.firstTs), lastSeen: fmtKyiv(u.lastTs),
      activeDays: u.activeDays.size,
      launches: u.launches, answers: u.answers, errors: u.errors, requests: u.answers + u.errors,
      tokens: u.tokens,
      avgConfidence: u.confs.length ? Math.round(u.confs.reduce((a, b) => a + b, 0) / u.confs.length * 100) / 100 : 0,
      lastMode: u.lastMode, lastProvider: u.lastProvider, lastAnswer: u.lastAnswer,
      settings: u.settings || {}, lastQuestion: u.lastQuestion,
      avgDurationMs: u.durations.length ? Math.round(u.durations.reduce((a, b) => a + b, 0) / u.durations.length) : 0
    }))
    .sort((a, b) => b.lastTs - a.lastTs)
    .slice(0, 1000);

  const timelineItem = e => {
    const base = { ts: e.ts, kind: '', title: '', detail: '', provider: '', confidence: null, ansText: '', ansLetter: '' };
    if (e.event === 'settings_snapshot') return null;
    if (e.event === 'install') return { ...base, kind: 'Запуск', title: 'Перший запуск (встановлення)' };
    if (e.event === 'app_open') return { ...base, kind: 'Запуск', title: 'Запуск застосунку' };
    if (e.event === 'assistant_started') return { ...base, kind: 'Помічник', title: 'Помічника запущено' };
    if (e.event === 'overlay_allowed') return { ...base, kind: 'Дозвіл', title: 'Дозволено показ поверх вікон' };
    if (e.event === 'prep_used') return { ...base, kind: 'Перевірка себе', title: 'Використано «Перевір себе»' };
    if (e.event === 'setting_change') return { ...base, kind: 'Налаштування', title: e.setting_key || '', detail: e.setting_value || '' };
    if (e.event === 'answer_error') return { ...base, kind: 'Помилка', title: e.error || 'Помилка відповіді' };
    if (e.event === 'answer_success') {
      const opts = parseOptions(e);
      const detail = opts.length ? 'Варіанти: ' + opts.map((o, i) => ('ABCD'[i] || (i + 1)) + ') ' + o).join(' · ').slice(0, 280) : '';
      return {
        ...base, kind: 'Відповідь',
        title: e.question || '(питання без тексту)',
        detail, options: opts, explanation: e.explanation || '',
        provider: keyLabel(typeof e.key_index === 'number' ? e.key_index : -1),
        confidence: typeof e.confidence === 'number' ? e.confidence : null,
        ansText: e.answer_text || '', ansLetter: e.answer_letter || ''
      };
    }
    return { ...base, kind: e.event, title: e.event };
  };
  const timelineByInstall = new Map();
  for (const e of events) {
    const item = timelineItem(e);
    if (!item) continue;
    if (!timelineByInstall.has(e.install_id)) timelineByInstall.set(e.install_id, []);
    timelineByInstall.get(e.install_id).push(item);
  }

  const sortedUsers = users.slice().sort((a, b) => b.lastTs - a.lastTs);
  const detailSet = new Set(sortedUsers.slice(0, 40).map(u => u.id));
  for (const tu of topUsers.slice(0, 20)) detailSet.add(tu.installId);
  const detailUsers = sortedUsers.filter(u => detailSet.has(u.id));
  const deviceDetails = detailUsers.map(u => ({
    installId: u.id, idShort: u.id.slice(0, 8),
    manufacturer: u.manufacturer || '',
    device: friendlyDeviceName(u.manufacturer, u.model),
    rawDevice: [u.manufacturer, u.model].filter(Boolean).join(' ') || '',
    country: u.country, android: u.android, appVersion: u.appVersion,
    firstTs: u.firstTs, lastTs: u.lastTs,
    firstSeen: fmtKyiv(u.firstTs), lastSeen: fmtKyiv(u.lastTs),
    launches: u.launches, answers: u.answers, errors: u.errors, tokens: u.tokens,
    settings: u.settings || {},
    timeline: (timelineByInstall.get(u.id) || []).sort((a, b) => b.ts - a.ts).slice(0, 100)
  }));

  return {
    generatedAt: new Date(now).toISOString(),
    range,
    totals: {
      installs: totalInstalls,
      newToday: users.filter(u => kyivDayKey(u.firstTs) === today).length,
      activeToday, active7d: since7.size, active30d: since30.size,
      launches: events.filter(e => e.event === 'app_open' || e.event === 'install').length,
      answers: answersTotal,
      errors: errorsTotal,
      requests: answersTotal + errorsTotal,
      errorRatePct: (answersTotal + errorsTotal) > 0 ? pct(errorsTotal, answersTotal + errorsTotal) : 0,
      avgAnswersPerUser: totalInstalls ? Math.round(answersTotal * 10 / totalInstalls) / 10 : 0,
      medianDurationMs: median(allDurations),
      avgDurationMs: allDurations.length ? Math.round(allDurations.reduce((a, b) => a + b, 0) / allDurations.length) : 0,
      p95DurationMs: percentile(allDurations, 0.95),
      avgConfidence: allConfs.length ? Math.round(allConfs.reduce((a, b) => a + b, 0) / allConfs.length * 100) / 100 : 0,
      tokensTotal, searchUsedTotal,
      searchUsedPct: answersTotal ? pct(searchUsedTotal, answersTotal) : 0
    },
    funnel: { ...funnel, overlayPct: pct(funnel.overlay, funnel.installs), startedPct: pct(funnel.started, funnel.installs), answeredPct: pct(funnel.answered, funnel.installs) },
    retention: { d1Pct: pct(retained1, eligible1), d1Base: eligible1, d7Pct: pct(retained7, eligible7), d7Base: eligible7 },
    platform: platformCounts,
    byMode: modeCounts, byError: errorCounts, byDevice: deviceCounts, byAndroid: androidCounts, byVersion: versionCounts, byCountry: countryCounts,
    keys: keysHealth, durationBuckets: buckets, slowAnswers, recentQuestions, lowConfidence,
    settingsDistribution, recentSettingChanges, deviceDetails, series, perUser,
    versions, period, rateSeries, peaks, rates, byHour, byWeekday, topUsers
  };
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function topList(obj, limit) {
  return Object.entries(obj || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit || 12);
}

function fmtDur(ms) {
  if (!ms) return '—';
  return (Math.round(ms / 100) / 10) + ' c';
}

function fmtTime(ms) {
  return fmtKyiv(ms);
}

function activeInstallIdsForExport(allEvents) {
  const internal = internalInstallIds(allEvents);
  const meaningful = new Set();
  for (const e of allEvents || []) {
    if (!e || !e.install_id || internal.has(e.install_id)) continue;
    if (isInternalDevice(e.manufacturer, e.model)) continue;
    if (MEANINGFUL_EVENTS.has(e.event)) meaningful.add(e.install_id);
  }
  return meaningful;
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportPayload(allEvents, type, days) {
  const now = Date.now();
  const since = days > 0 ? now - days * 86400000 : 0;
  const activeIds = activeInstallIdsForExport(allEvents);
  const events = (allEvents || []).filter(e => activeIds.has(e.install_id));
  const inRange = e => !since || e.ts >= since;
  if (type === 'answers') {
    const rows = events
      .filter(e => e.event === 'answer_success' && inRange(e))
      .slice().sort((a, b) => a.ts - b.ts)
      .map(e => ({
        ts: new Date(e.ts).toISOString(),
        installId: e.install_id || '',
        question: e.question || '',
        options: parseOptions(e),
        answerLetter: e.answer_letter || '',
        answerText: e.answer_text || '',
        explanation: e.explanation || '',
        mode: e.mode || '',
        provider: keyLabel(typeof e.key_index === 'number' ? e.key_index : -1),
        keyIndex: e.key_index,
        confidence: typeof e.confidence === 'number' ? e.confidence : null,
        durationMs: e.duration_ms || 0,
        tokens: num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)),
        promptTokens: num(e.prompt_tokens),
        completionTokens: num(e.completion_tokens),
        searchUsed: !!e.search_used,
        device: friendlyDeviceName(e.manufacturer, e.model) || 'unknown',
        rawDevice: [e.manufacturer, e.model].filter(Boolean).join(' ') || 'unknown',
        android: e.android || '', appVersion: e.app_version || '', country: e.country || ''
      }));
    // Collapse consecutive duplicates (same user re-asking the same screen
    // within 2 minutes) so audits do not double-count one task.
    const deduped = [];
    for (const r of rows) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.installId === r.installId && prev.question === r.question &&
          prev.answerText === r.answerText &&
          Math.abs(Date.parse(r.ts) - Date.parse(prev.ts)) < 120000) {
        continue;
      }
      deduped.push(r);
    }
    return {
      kind: 'answers-audit',
      generatedAt: new Date(now).toISOString(),
      days: days || 'all',
      count: deduped.length,
      instruction: 'Audit file for Solver answers. For EACH item: read question and options, decide the correct answer yourself, then compare with answerText/answerLetter. Report per-item verdict (correct/wrong), overall accuracy by mode/provider/subject if detectable, and list every wrong answer with the right one.',
      answers: deduped
    };
  }
  if (type === 'settings') {
    const rows = events
      .filter(e => (e.event === 'setting_change' || e.event === 'settings_snapshot') && inRange(e))
      .slice().sort((a, b) => a.ts - b.ts)
      .map(e => ({
        ts: new Date(e.ts).toISOString(), event: e.event,
        installId: e.install_id || '',
        settingKey: e.setting_key || '', settingValue: e.setting_value || '',
        device: friendlyDeviceName(e.manufacturer, e.model) || 'unknown',
        appVersion: e.app_version || ''
      }));
    return { kind: 'settings-events', generatedAt: new Date(now).toISOString(), days: days || 'all', count: rows.length, events: rows };
  }
  const rows = events.filter(inRange).slice().sort((a, b) => a.ts - b.ts);
  return { kind: 'all-events', generatedAt: new Date(now).toISOString(), days: days || 'all', count: rows.length, events: rows };
}

function answersCsv(payload) {
  const head = ['ts', 'installId', 'question', 'options', 'answerLetter', 'answerText', 'explanation', 'mode', 'provider', 'confidence', 'durationMs', 'tokens', 'promptTokens', 'completionTokens', 'searchUsed', 'device', 'appVersion'];
  const lines = [head.join(',')];
  for (const a of payload.answers) {
    lines.push([
      a.ts, a.installId, a.question, a.options.join(' | '), a.answerLetter, a.answerText,
      a.explanation, a.mode, a.provider, a.confidence == null ? '' : a.confidence,
      a.durationMs, a.tokens, a.promptTokens, a.completionTokens, a.searchUsed ? 1 : 0,
      a.device, a.appVersion
    ].map(csvCell).join(','));
  }
  return lines.join('\n');
}

function renderDashboard(s, token, queryParams) {
  const t = s.totals;
  const p = s.period;
  const pt = p.totals;
  const range = s.range || p.range;
  const rates = p.rates || {};
  const peaks = p.peaks || { second: {}, minute: {}, hour: {}, day: {} };
  const f = s.funnel;
  const ac = s.accessControl || { control: {}, bans: [] };
  const ctl = ac.control || {};
  const blockedVersions = ctl.blockedVersions || [];
  const maxDay = Math.max(1, ...s.series.map(x => Math.max(x.opens, x.answers)));
  const bars = s.series.map(x => {
    const ho = Math.max(2, Math.round(x.opens * 100 / maxDay));
    const ha = Math.max(2, Math.round(x.answers * 100 / maxDay));
    return `<div class="col" title="${esc(x.day)}: запусків ${x.opens}, відповідей ${x.answers}, помилок ${x.errors}, токенів ${x.tokens}"><div class="bars"><div class="bar b-open" style="height:${ho}%"></div><div class="bar b-ans" style="height:${ha}%"></div></div><span>${esc(x.day.slice(5))}</span></div>`;
  }).join('');
  const funnelBar = (label, n, pctv) => `
    <div class="frow"><span class="flabel">${label}</span>
    <div class="ftrack"><div class="ffill" style="width:${Math.min(100, pctv)}%"></div></div>
    <span class="fnum">${n} (${pctv}%)</span></div>`;
  const listHtml = (items, empty) =>
    items.length
      ? items.map(([k, v]) => `<div class="lrow"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')
      : `<div class="muted">${empty}</div>`;

  const verLabel = v => {
    const s = String(v || '').trim();
    if (!s) return '—';
    if (s === 'ios-script') return 'iOS-скрипт (стара версія)';
    if (/^ios-/i.test(s)) return 'iOS-скрипт v' + s.slice(4);
    return 'v' + s;
  };

  const shortRateLabel = l => {
    const str = String(l || '');
    if (str.includes(' ')) return str.split(' ')[1].slice(0, 5);
    return str.slice(0, 5);
  };
  const rateSeries = p.rateSeries || [];
  const maxRate = Math.max(1, ...rateSeries.map(x => Math.max(x.requests, x.users || 0, x.errors || 0)));
  const labelEvery = Math.max(1, Math.ceil(rateSeries.length / 24));
  const rateBars = rateSeries.map((x, i) => {
    const hr = Math.max(0, Math.round(x.requests * 100 / maxRate));
    const hu = Math.max(0, Math.round((x.users || 0) * 100 / maxRate));
    const he = Math.max(0, Math.round((x.errors || 0) * 100 / maxRate));
    const showLabel = i % labelEvery === 0 || i === rateSeries.length - 1;
    return `<div class="col" title="${esc(x.label)} · запитів ${x.requests} (успішно ${x.success}, помилок ${x.errors}) · активних ${x.users} · токенів ${x.tokens}"><div class="bars"><div class="bar b-open" style="height:${hr}%"></div><div class="bar b-users" style="height:${hu}%"></div><div class="bar b-err" style="height:${he}%"></div></div><span>${showLabel ? esc(shortRateLabel(x.label)) : ''}</span></div>`;
  }).join('');

  const byHour = p.byHour || [];
  const maxHour = Math.max(1, ...byHour.map(x => Math.max(x.requests, x.users || 0, x.errors || 0)));
  const hourBars = byHour.map(x => {
    const hr = Math.max(0, Math.round(x.requests * 100 / maxHour));
    const hu = Math.max(0, Math.round(x.users * 100 / maxHour));
    const he = Math.max(0, Math.round(x.errors * 100 / maxHour));
    return `<div class="col" title="${String(x.hour).padStart(2, '0')}:00–${String(x.hour).padStart(2, '0')}:59 · запитів ${x.requests}, активних ${x.users}, помилок ${x.errors}"><div class="bars"><div class="bar b-open" style="height:${hr}%"></div><div class="bar b-users" style="height:${hu}%"></div><div class="bar b-err" style="height:${he}%"></div></div><span>${String(x.hour).padStart(2, '0')}</span></div>`;
  }).join('');
  const byWeekday = p.byWeekday || [];
  const maxWeek = Math.max(1, ...byWeekday.map(x => Math.max(x.requests, x.users || 0)));
  const weekBars = byWeekday.map(x => {
    const hr = Math.max(0, Math.round(x.requests * 100 / maxWeek));
    const hu = Math.max(0, Math.round((x.users || 0) * 100 / maxWeek));
    return `<div class="col" title="${esc(x.label)} · запитів ${x.requests}, активних ${x.users}, помилок ${x.errors}"><div class="bars"><div class="bar b-open" style="height:${hr}%"></div><div class="bar b-users" style="height:${hu}%"></div></div><span>${esc(x.label)}</span></div>`;
  }).join('');

  const statusBadge = st => {
    const map = {
      healthy: ['Працює', '#4ADE80', 'rgba(74,222,128,.13)'],
      exhausted: ['Вичерпано', '#F87171', 'rgba(248,113,113,.13)'],
      failing: ['Помилки', '#FBBF24', 'rgba(251,191,36,.13)'],
      unknown: ['Немає даних', '#94A3B8', 'rgba(148,163,184,.13)'],
      closed: ['Закритий', '#94A3B8', 'rgba(148,163,184,.13)'],
      service: ['Службове', '#94A3B8', 'rgba(148,163,184,.13)']
    };
    const [label, color, bg] = map[st] || map.unknown;
    return `<span class="badge" style="color:${color};background:${bg};border-color:${color}44">${label}</span>`;
  };

  const providerInfo = {
    'Groq (free)': 'Текст і картинки (Qwen 3.8 27B) + текст (GPT-OSS). Пул ключів на сервері, ротація автоматична; у кожної організації свій денний ліміт токенів.',
    'Google Gemini (free)': 'Текст і картинки. Gemini 3.5 Flash-Lite і 3.1 Flash-Lite (по 500 запитів/день на ключ) + Gemini 3 Flash Preview (20/день).',
    'NVIDIA NIM': 'Текст і картинки. Qwen4 35B A3B у швидкому non-thinking режимі — вибрана за живими тестами серед моделей NIM; ротація ключів і fallback автоматичні.',
    'OpenRouter': 'Текст і картинки. Qwen4 35B A3B (основна) і DeepSeek V4.1 Flash 1214 (резервна) — дешеві vision-моделі; пул із 3 ключів, ротація автоматична.',
    'OpenRouter Muse (free)': 'Текст і картинки. Колишній основний сервіс (акція завершилась).',
    'Kado (free)': 'Текст і картинки. Колишній запасний сервіс, денний ліміт на кожний ключ.',
    'Packet (free)': 'Тільки текст, колишній безкоштовний період завершився.',
    'Vaaya (free)': 'Запасний: Gemma — картинки, DeepSeek — текст. Денний ліміт 200k токенів на акаунт.',
    'DL.new DeepSeek (free)': 'Текст і картинки. DeepSeek v4.1 Flash, тижнева квота на ключ.',
    'Vaaya GPT-OSS (free)': 'Запасний текстовий, спрацьовує лише при відмові Vaaya.',
    'Старий основний шлюз': 'Колишній сервіс (zro), закритий, лишився для історії.',
    'Службові та старі записи': 'Сценарні відповіді відео та записи до розділення провайдерів у статистиці.'
  };
  const providerDesc = label => providerInfo[label] || 'Інші або службові записи.';

  const nowMs = Date.now();
  const PACKET_END_MS = Date.parse('2026-12-17T00:00:00Z');
  const visibleProviders = (s.keys || []).filter(k =>
    k.key !== 'legacy' && k.key !== 'service' && k.key !== 'openrouter_muse' &&
    !(k.key === 'packet' && nowMs > PACKET_END_MS));
  const limitText = k => {
    if (k.key === 'vaaya' || k.key === 'gptoss') return 'Ліміт 200k токенів/день на акаунт';
    if (k.key === 'gemini') return 'Пул ключів на сервері, ротація автоматична (500 + 500 + 20 запитів/день на ключ за моделями)';
    if (k.key === 'groq') return 'Пул ключів на сервері, ротація автоматична (100 запитів/день на ключ, спільний ліміт токенів організації)';
    if (k.key === 'dlnew') return 'Пул ключів на сервері, тижнева квота на ключ';
    if (k.key === 'nvidia') return 'Пул ключів NVIDIA NIM, ротація автоматична; ліміти акаунта NIM';
    if (k.key === 'openrouter') return 'Пул ключів OpenRouter, ротація автоматична; :free моделі мають денний ліміт';
    return '—';
  };

  const KEY_PROVIDERS_PUBLIC_JSON = Object.fromEntries(
    Object.entries(KEY_PROVIDERS).filter(([id, pr]) => !pr.searchOnly).map(([id, pr]) => [id, { label: pr.label, hint: pr.hint || '' }])
  );
  const pool = s.keyPool || [];
  const poolCounts = { ready: 0, cooldown: 0, disabled: 0 };
  for (const k of pool) if (poolCounts[k.status] != null) poolCounts[k.status]++;
  const cooldownLabels = {
    quota: 'вичерпано ліміт/квоту', auth: 'ключ недійсний або заблокований', forbidden: 'тимчасова заборона (403)',
    error: 'помилка провайдера', model: 'модель недоступна', bad_request: 'некоректний запит',
    timeout: 'тайм-аут відповіді', network: 'помилка мережі', unparseable: 'не розібрано відповідь', bad_json: 'некоректна відповідь'
  };
  const poolStatusBadge = k => {
    if (k.status === 'disabled') return '<span class="badge" style="color:#94A3B8;background:rgba(148,163,184,.13);border-color:#94A3B844">Вимкнено</span>';
    if (k.status === 'cooldown') return '<span class="badge" style="color:#FBBF24;background:rgba(251,191,36,.13);border-color:#FBBF2444">Пауза</span>';
    return '<span class="badge" style="color:#4ADE80;background:rgba(74,222,128,.13);border-color:#4ADE8044">Готовий</span>';
  };
  const poolRows = pool.map(k => `<tr>
    <td><b>${esc(k.providerLabel)}</b><br><span class="muted">${esc(k.label || '—')} · <span class="mono">${esc(k.masked)}</span></span></td>
    <td>${poolStatusBadge(k)}${k.status === 'cooldown' ? '<br><span class="muted">до ' + esc(fmtTime(k.cooldownUntil)) + (k.cooldownReason ? ' · ' + esc(cooldownLabels[k.cooldownReason] || k.cooldownReason) : '') + '</span>' : ''}</td>
    <td class="num">${k.usageToday}</td>
    <td class="muted">${esc(k.modelsText || '—')}</td>
    <td class="num">${k.successCount} / ${k.errorCount}</td>
    <td class="num">${(k.tokensIn + k.tokensOut).toLocaleString('uk-UA')}</td>
    <td>${esc(fmtTime(k.lastOkTs))}</td>
    <td class="muted">${esc(k.lastError || '—')}</td>
    <td class="acts">
      <button class="mini ghost" onclick="keyAction({action:'test_key',id:${k.id}})">Тест</button>
      <button class="mini ghost" onclick="keyAction({action:'toggle_key',id:${k.id},enabled:${k.status === 'disabled' ? 'true' : 'false'}})">${k.status === 'disabled' ? 'Увімкнути' : 'Вимкнути'}</button>
      <button class="mini ghost" onclick="keyAction({action:'reset_key',id:${k.id}})">Скинути паузу</button>
      <button class="mini danger" onclick="if(confirm('Видалити ключ?'))keyAction({action:'delete_key',id:${k.id}})">Видалити</button>
    </td>
  </tr>`).join('');
  const providerOptions = Object.entries(KEY_PROVIDERS_PUBLIC_JSON).map(([id, pr]) =>
    `<option value="${esc(id)}">${esc(pr.label)} (${esc(id)}) — ${esc(pr.hint || '')}</option>`).join('');
  const keyRows = visibleProviders.map(k => `<tr>
    <td><b>${esc(k.label)}</b> ${statusBadge(k.status)}<br><span class="muted">${esc(providerDesc(k.label))}</span></td>
    <td class="num">${k.success}</td><td class="num">${k.errors}</td>
    <td class="num">${k.searchPct ? k.searchPct + '%' : '—'}</td>
    <td class="num">${k.tokens.toLocaleString('uk-UA')}<br><span class="muted">${k.promptTokens.toLocaleString('uk-UA')} / ${k.completionTokens.toLocaleString('uk-UA')}</span></td>
    <td class="muted">${esc(limitText(k))}</td>
    <td>${esc(fmtTime(k.lastSuccessTs))}</td>
    <td class="muted">${esc(k.lastError || '—')}</td>
  </tr>`).join('');

  const settingLabels = {
    mode: 'Режим', bubble_dp: 'Розмір кнопки (dp)', bubble_alpha: 'Прозорість кнопки',
    show_explanation: 'Пояснення', vibration: 'Вібрація', use_search: 'Веб-пошук (Exa)',
    answer_display: 'Вивід відповіді', answer_hold_sec: 'Тримати відповідь (с)',
    theme_mode: 'Тема', answer_lang: 'Мова відповіді', stealth_mode: 'Стелс-режим',
    app_icon: 'Іконка застосунку', bubble_color: 'Колір кнопки', video_mode: 'Відеорежим'
  };
  const settingDistPanels = Object.entries(s.settingsDistribution || {})
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, vals]) => `<div><h3>${esc(settingLabels[k] || k)}</h3><div class="panel">${listHtml(topList(vals, 8), 'Немає даних')}</div></div>`)
    .join('');
  const settingChangeRows = (s.recentSettingChanges || []).map(c => `<tr>
    <td>${esc(fmtTime(c.ts))}</td><td>${esc(c.userShort)}</td>
    <td><b>${esc(settingLabels[c.key] || c.key)}</b></td><td>${esc(c.value)}</td>
    <td class="muted">${esc(c.device)}</td>
  </tr>`).join('');

  const accessById = new Map((ac.bans || []).map(b => [b.installId, b]));
  const bannedCount = (ac.bans || []).filter(b => b.banned).length;
  const limitedCount = (ac.bans || []).filter(b => !b.banned && b.dailyLimit > 0).length;
  const deviceRows = (s.perUser || []).map(u => {
    const acc = accessById.get(u.idFull);
    const isBanned = !!(acc && acc.banned);
    const limit = acc && !acc.banned && acc.dailyLimit > 0 ? acc.dailyLimit : 0;
    const status = isBanned
      ? '<span class="badge" style="color:#FCA5A5;background:rgba(248,113,113,.14);border-color:rgba(248,113,113,.45)">Забанено</span>' + (acc.reason ? '<br><span class="muted">' + esc(acc.reason) + '</span>' : '')
      : limit
        ? '<span class="badge" style="color:#FBBF24;background:rgba(251,191,36,.12);border-color:rgba(251,191,36,.4)">Ліміт ' + limit + '/день</span>'
        : '<span class="badge" style="color:#4ADE80;background:rgba(74,222,128,.12);border-color:rgba(74,222,128,.4)">Активна</span>';
    const searchHay = (u.idFull + ' ' + u.idShort + ' ' + u.device + ' ' + (u.rawDevice || '') + ' ' + u.manufacturer + ' ' + u.android + ' ' + u.country + ' ' + u.appVersion).toLowerCase();
    const platform = u.manufacturer === 'Apple' ? 'iOS' : 'Android';
    const banBtn = isBanned
      ? '<button class="mini ok" onclick="quickUnban(\'' + esc(u.idFull || '') + '\')">Зняти бан</button>'
      : '<button class="mini danger" onclick="openDevice(\'' + esc(u.idShort) + '\',\'ban\')">Забанити</button>';
    return `<tr data-status="${isBanned ? 'banned' : (limit ? 'limited' : 'active')}" data-answers="${u.answers}" data-search="${esc(searchHay)}">
      <td><b title="${esc(u.rawDevice || '')}">${esc(u.device)}</b><br><span class="muted">${esc(platform)} ${esc(u.android)} · ${esc(verLabel(u.appVersion))} · ${esc(u.country || '—')}</span></td>
      <td><span class="mono" title="${esc(u.idFull || '')}">${esc(u.idShort)}</span><br><button class="mini ghost" onclick="copyId('${esc(u.idFull || '')}')">копіювати ID</button></td>
      <td>${esc(u.lastSeen)}<br><span class="muted">перший візит: ${esc(u.firstSeen)}</span></td>
      <td class="num">${u.activeDays}</td>
      <td class="num">${u.launches}</td>
      <td class="num"><b>${u.answers}</b><br><span class="muted">запитів: ${u.requests || (u.answers + u.errors)}</span></td>
      <td class="num">${u.errors}</td>
      <td>${status}</td>
      <td class="acts">${banBtn} <button class="mini ghost" onclick="openDevice('${esc(u.idShort)}','limit')">Ліміт</button> <button class="mini ghost" onclick="openDevice('${esc(u.idShort)}')">Деталі</button></td>
    </tr>`;
  }).join('');

  const banRows = (ac.bans || []).map(b => `<tr>
    <td title="${esc(b.installId)}">${esc((b.installId || '').slice(0, 8))}</td>
    <td>${b.banned ? '<span class="badge" style="color:#FCA5A5;background:rgba(248,113,113,.14);border-color:rgba(248,113,113,.45)">Забанено</span>' : '<span class="badge" style="color:#FBBF24;background:rgba(251,191,36,.12);border-color:rgba(251,191,36,.4)">Ліміт</span>'}</td>
    <td>${esc(b.reason || '—')}</td>
    <td class="num">${b.dailyLimit ? b.dailyLimit + '/день' : '—'}</td>
    <td>${esc(fmtTime(b.updatedAt))}</td>
    <td>${b.banned ? '<button class="mini ok" onclick="quickUnban(\'' + esc(b.installId) + '\')">Зняти бан</button>' : ''} <button class="mini ghost" onclick="postAction({action:\'clear\',installId:\'' + esc(b.installId) + '\'})">Прибрати</button></td>
  </tr>`).join('');

  const versions = s.versions || [];
  const versionRows = versions.map((v, i) => {
    const ios = v.platform === 'ios' || v.version === 'ios-script' || /^ios-/i.test(v.version);
    const isLegacyIos = v.version === 'ios-script';
    const label = isLegacyIos
      ? '<b>iOS-скрипт (старі версії)</b><br><span class="muted">без номера версії · 0.5.x і старіші</span>'
      : ios
        ? '<b>iOS-скрипт v' + esc(String(v.version).replace(/^ios-/i, '')) + '</b><br><span class="muted">Safari Userscripts</span>'
        : '<b>Android v' + esc(v.version) + '</b><br><span class="muted">' + (v.code ? 'versionCode ' + v.code : 'versionCode невідомий') + '</span>';
    return `<tr>
    <td>${label} ${v.blocked ? '<span class="badge" style="color:#FCA5A5;background:rgba(248,113,113,.14);border-color:rgba(248,113,113,.45)">Заблоковано</span>' : '<span class="badge" style="color:#4ADE80;background:rgba(74,222,128,.12);border-color:rgba(74,222,128,.4)">Доступна</span>'}</td>
    <td class="num">${v.installs}</td><td class="num">${v.answers}</td><td class="num">${v.errors}</td>
    <td class="muted">${esc(v.lastSeen)}</td>
    <td>${v.blocked ? esc(fmtTime(v.blockedAt)) : '—'}</td>
    <td><textarea id="vreason_${i}" rows="2" placeholder="свій текст для вікна блокування (необов'язково)" style="min-width:240px;width:100%;resize:vertical">${esc(v.reason || '')}</textarea></td>
    <td class="acts"><button class="mini ${v.blocked ? 'ok' : 'danger'}" onclick="toggleVersion(${i}, ${v.blocked ? 'true' : 'false'})">${v.blocked ? 'Розблокувати' : 'Заблокувати'}</button></td>
  </tr>`;
  }).join('');

  const topUserRows = (s.topUsers || []).map(u => `<tr>
    <td><b title="${esc(u.rawDevice || '')}">${esc(u.device)}</b><br><span class="muted">${esc(u.country || '—')}</span></td>
    <td class="num">${u.requests}</td><td class="num">${u.answers}</td><td class="num">${u.errors}</td>
    <td class="num">${(u.tokens || 0).toLocaleString('uk-UA')}</td>
    <td>${esc(u.peakHourLabel || '—')}<br><span class="muted">${u.peakHourCount || 0} запитів</span></td>
    <td>${esc(u.lastSeen)}</td>
    <td class="muted">${esc(verLabel(u.appVersion))}</td>
    <td><button class="mini ghost" onclick="openDevice('${esc(u.idShort)}')">Деталі</button></td>
  </tr>`).join('');

  const eventLabels = {
    answer_success: ['Успішні відповіді', 'Модель дала відповідь на питання'],
    answer_error: ['Помилки відповідей', 'Запит не завершився відповіддю: збій, мережа або блокування'],
    assistant_started: ['Запуск помічника', 'Користувач натиснув кнопку помічника'],
    settings_snapshot: ['Знімок налаштувань', 'Технічний перелік усіх параметрів пристрою при старті'],
    setting_change: ['Зміна налаштувань', 'Змінено один параметр: тема, режим, звук тощо'],
    overlay_allowed: ['Дозвіл «Поверх вікон»', 'Дозволено показувати кнопку над іншими застосунками'],
    app_open: ['Відкриття застосунку', 'Звичайний запуск застосунку'],
    install: ['Встановлення', 'Перший запуск застосунку на пристрої'],
    bubble_color_changed: ['Колір кнопки', 'Зміна кольору плаваючої кнопки'],
    icon_changed: ['Іконка застосунку', 'Зміна іконки на робочому столі'],
    prep_used: ['«Перевір себе»', 'Використано вбудований режим підготовки'],
    stealth_changed: ['Стелс-режим', 'Увімкнення або вимкнення компактної кнопки']
  };
  const eventCountsSorted = Object.entries(p.eventCounts || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const eventTotal = eventCountsSorted.reduce((sum, [, n]) => sum + n, 0);
  const eventRows = eventCountsSorted.map(([key, count]) => {
    const meta = eventLabels[key] || [key, 'Інша подія'];
    const share = eventTotal ? Math.round(count * 1000 / eventTotal) / 10 : 0;
    return `<div class="evrow"><div><div class="evlabel">${esc(meta[0])} <span class="evkey">${esc(key)}</span></div><div class="evdesc">${esc(meta[1])}</div></div><div class="evnum">${count.toLocaleString('uk-UA')}</div><div class="evbar"><div class="evfill" style="width:${Math.min(100, share)}%"></div></div><div class="evpct">${share}%</div></div>`;
  }).join('');

  const distributionPanels = [
    ['Пристрої (за весь час)', s.byDevice || {}, 12, 'Немає даних'],
    ['Країни', s.byCountry || {}, 12, 'Немає даних'],
    ['Режими (за весь час)', s.byMode || {}, 8, 'Немає даних'],
    ['Версії Solver', s.byVersion || {}, 12, 'Немає даних'],
    ['Android', s.byAndroid || {}, 10, 'Немає даних'],
    ['Помилки (за весь час)', s.byError || {}, 12, 'Немає даних']
  ].map(([title, obj, lim, empty]) =>
    `<div class="panel"><h3>${esc(title)}</h3>${listHtml(topList(obj, lim), empty)}</div>`).join('');

  const devDataJson = JSON.stringify(s.deviceDetails || []).replace(/</g, '\\u003c');
  const usersJson = JSON.stringify((s.perUser || []).map(u => ({
    idShort: u.idShort, idFull: u.idFull, device: u.device, rawDevice: u.rawDevice, country: u.country,
    android: u.android, appVersion: u.appVersion, manufacturer: u.manufacturer,
    firstSeen: u.firstSeen, lastSeen: u.lastSeen, firstTs: u.firstTs, lastTs: u.lastTs,
    launches: u.launches, answers: u.answers, errors: u.errors, requests: u.requests, tokens: u.tokens, settings: u.settings || {}
  }))).replace(/</g, '\\u003c');
  const accessJson = JSON.stringify(ac.bans || []).replace(/</g, '\\u003c');
  const versionsJson = JSON.stringify(versions).replace(/</g, '\\u003c');
  const labelsJson = JSON.stringify(settingLabels).replace(/</g, '\\u003c');
  const rangeJson = JSON.stringify(range).replace(/</g, '\\u003c');
  const tokenParam = token ? `<input type="hidden" name="token" value="${esc(token)}">` : '';
  const rangeLabel = range.allTime ? 'За весь час' : 'Обраний період';
  const bucketLabels = { second: 'секунда', minute: 'хвилина', hour: 'година', day: 'день' };

  return `<!doctype html>
<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Solver — статистика</title>
<style>
*{box-sizing:border-box}
body{margin:0;color-scheme:dark;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#0B0E14;color:#E7ECF5;font-variant-numeric:tabular-nums}
.topbar{position:sticky;top:0;z-index:20;background:rgba(11,14,20,.94);backdrop-filter:blur(10px);border-bottom:1px solid #1E2A44}
.topin{max-width:1280px;margin:0 auto;padding:14px 22px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.mark{width:42px;height:42px;border-radius:13px;background:linear-gradient(145deg,#FF5A2E,#FF8A3D);color:#fff;display:flex;align-items:center;justify-content:center;font-size:21px;box-shadow:0 8px 20px rgba(255,90,46,.35)}
.brand-name{font-size:17px;font-weight:800;color:#fff;line-height:1.1}
.brand-sub{font-size:11px;color:#7C8DB0;letter-spacing:.14em;text-transform:uppercase}
.topright{margin-left:auto;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.chip{border:1px solid #22345A;background:#101828;border-radius:999px;padding:6px 12px;font-size:12px;color:#AFC3E4;text-decoration:none}
.chip b{color:#fff}
a.chip:hover{border-color:#22D3EE;color:#67E8F9}
.shell{max-width:1280px;margin:0 auto;padding:20px 22px 70px}
.nav{display:flex;gap:6px;flex-wrap:wrap;margin:2px 0 20px}
.nav a{color:#9FB2D4;text-decoration:none;border:1px solid #1C2A47;background:#101828;border-radius:999px;padding:7px 14px;font-size:12.5px;font-weight:700}
.nav a:hover{color:#67E8F9;border-color:#22D3EE}
h1{font-size:24px;margin:4px 0 4px}
.lede{color:#7C8DB0;font-size:13.5px;margin:0 0 18px;line-height:1.5}
h2{font-size:13px;margin:32px 0 12px;letter-spacing:.16em;text-transform:uppercase;color:#67E8F9}
h3{font-size:14px;margin:0 0 9px;color:#C7D5EE}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:10px}
.card{background:#121826;border:1px solid #1E2A44;border-radius:16px;padding:15px 16px;min-width:0}
.card .n{font-family:ui-monospace,Consolas,monospace;font-size:24px;font-weight:800;color:#fff;letter-spacing:-.5px;overflow-wrap:anywhere}
.card .l{color:#8FA3C4;font-size:11px;margin-top:4px;text-transform:uppercase;letter-spacing:.09em}
.card .s{color:#5F7396;font-size:11.5px;margin-top:4px;line-height:1.35}
.panel{background:#121826;border:1px solid #1E2A44;border-radius:16px;padding:18px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px}
.chart{display:flex;align-items:flex-end;gap:4px;height:150px;overflow-x:auto;padding-bottom:2px}
.chart.ratechart{gap:2px}
.chart.ratechart .col{flex:1 0 5px;min-width:5px}
.chart.compact{height:130px}
.col{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;min-width:0}
.col span{font-size:9px;color:#5F7396;margin-top:5px;font-family:ui-monospace,Consolas,monospace;white-space:nowrap}
.bars{display:flex;align-items:flex-end;gap:2px;height:118px;width:78%}
.bar{flex:1;border-radius:3px 3px 0 0;min-height:2px}
.b-open{background:linear-gradient(180deg,#67E8F9,#0891B2)}
.b-ans{background:linear-gradient(180deg,#86EFAC,#16A34A)}
.b-users{background:linear-gradient(180deg,#C4B5FD,#7C3AED)}
.b-err{background:linear-gradient(180deg,#FCA5A5,#DC2626)}
.frow{display:flex;align-items:center;gap:10px;margin:10px 0}
.flabel{width:190px;font-size:13px;flex-shrink:0;color:#C7D5EE}
.ftrack{flex:1;height:12px;background:#0D1526;border:1px solid #1C2A47;border-radius:7px;overflow:hidden}
.ffill{height:100%;background:linear-gradient(90deg,#22D3EE,#A3E635)}
.fnum{width:110px;font-size:12.5px;text-align:right;flex-shrink:0;font-family:ui-monospace,Consolas,monospace;color:#8FA3C4}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.toolbar input[type=text]{flex:1;min-width:220px}
select,input,textarea,button{font-family:inherit}
select{background:#0D1526;border:1px solid #26334D;border-radius:10px;color:#E7ECF5;padding:8px 10px;font-size:13px}
.tblwrap{overflow:auto;max-height:68vh;border:1px solid #1E2A44;border-radius:16px;background:#121826}
table{border-collapse:collapse;width:100%;font-size:12.5px}
th,td{padding:9px 10px;border-bottom:1px solid #1A2742;text-align:left;vertical-align:top}
th{position:sticky;top:0;background:#0D1526;color:#7C8DB0;font-weight:700;white-space:nowrap;font-size:11px;text-transform:uppercase;letter-spacing:.07em;z-index:1}
tbody tr:hover{background:rgba(34,211,238,.045)}
td.num{font-family:ui-monospace,Consolas,monospace}
td.acts{white-space:nowrap}
.mono{font-family:ui-monospace,Consolas,monospace;color:#C7D5EE}
.muted{color:#7286A8;font-size:12px}
.badge{display:inline-block;border:1px solid;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:700;vertical-align:middle;white-space:nowrap}
.mini{border-radius:999px;padding:4px 11px;font-size:11.5px;font-weight:700;cursor:pointer;margin:2px 2px 2px 0;font-family:inherit}
.mini.danger{background:rgba(248,113,113,.13);color:#FCA5A5;border:1px solid rgba(248,113,113,.45)}
.mini.ok{background:rgba(74,222,128,.12);color:#86EFAC;border:1px solid rgba(74,222,128,.4)}
.mini.ghost{background:rgba(255,255,255,.05);color:#C7D5EE;border:1px solid #2A3B5F}
.mini:hover{filter:brightness(1.25)}
input,textarea{background:#0D1526;border:1px solid #26334D;border-radius:10px;color:#E7ECF5;padding:8px 10px;font-size:13px;font-family:inherit}
input:focus,textarea:focus{outline:2px solid rgba(34,211,238,.5);border-color:#22D3EE}
.btn{background:#22D3EE;color:#04202B;border:none;border-radius:11px;padding:10px 16px;font-size:13px;font-weight:800;cursor:pointer;font-family:inherit}
.btn:hover{background:#67E8F9}
.btn.ghost{background:transparent;color:#C7D5EE;border:1px solid #2A3B5F}
.btn.danger{background:#DC2626;color:#fff}
.btn.danger:hover{background:#EF4444}
.acform{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}
.acform label{font-size:12px;color:#8FA3C4;font-weight:600}
.note{background:rgba(251,191,36,.07);border:1px solid rgba(251,191,36,.3);color:#FDE68A;border-radius:14px;padding:12px 16px;font-size:13px;line-height:1.55;margin-top:12px}
.alert{background:rgba(220,38,38,.14);border:1px solid rgba(248,113,113,.55);color:#FECACA;border-radius:14px;padding:14px 16px;font-size:13.5px;line-height:1.55;margin:0 0 12px}
.rangebar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 16px;padding:14px 16px}
.rangebar label{font-size:12px;color:#8FA3C4;font-weight:600}
.rangebar input[type=datetime-local]{color-scheme:dark}
.presets{display:flex;gap:4px;flex-wrap:wrap}
.lrow{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid #1A2742;font-size:13px}
.lrow b{font-family:ui-monospace,Consolas,monospace;color:#67E8F9;text-align:right}
.evrow{display:grid;grid-template-columns:minmax(0,1fr) auto 130px 58px;gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid #1A2742}
.evrow:last-child{border-bottom:none}
.evlabel{font-size:13.5px;font-weight:700;color:#E7ECF5}
.evkey{font-family:ui-monospace,Consolas,monospace;font-size:10.5px;font-weight:500;color:#5F7396;margin-left:6px}
.evdesc{font-size:11.5px;color:#7C8DB0;margin-top:2px;line-height:1.35}
.evnum{font-family:ui-monospace,Consolas,monospace;font-size:14px;font-weight:800;color:#67E8F9;text-align:right;white-space:nowrap}
.evbar{height:8px;background:#0D1526;border:1px solid #1C2A47;border-radius:999px;overflow:hidden}
.evfill{height:100%;background:linear-gradient(90deg,#22D3EE,#A3E635);border-radius:999px;min-width:2px}
.evpct{font-family:ui-monospace,Consolas,monospace;font-size:12px;color:#8FA3C4;text-align:right}
.modalback{position:fixed;inset:0;background:rgba(3,5,9,.68);z-index:50;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:26px 14px}
.modal{background:#121826;border:1px solid #2A3B5F;border-radius:20px;width:min(760px,100%);padding:20px;box-shadow:0 26px 70px rgba(0,0,0,.6)}
.modal-head{display:flex;align-items:flex-start;gap:12px;margin-bottom:6px}
.modal-title{font-size:19px;font-weight:800;color:#fff}
.iconbtn{margin-left:auto;width:34px;height:34px;border-radius:50%;border:1px solid #2A3B5F;background:#0D1526;color:#C7D5EE;font-size:15px;cursor:pointer;flex:0 0 34px}
.mactions{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
.mform{display:none;background:#0D1526;border:1px solid #26334D;border-radius:14px;padding:13px;margin:10px 0}
.mform.open{display:block}
.mform textarea,.mform input{width:100%;margin:8px 0}
.timeline{margin-top:14px;display:flex;flex-direction:column;gap:8px}
.tlev{display:flex;flex-direction:column;gap:5px;background:#0D1526;border:1px solid #1A2742;border-radius:13px;padding:11px 13px}
.tlev-head{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.tlev-time{font-size:11px;color:#7C8DB0;font-family:ui-monospace,Consolas,monospace}
.qa-q{font-weight:700;color:#E7ECF5;margin-bottom:5px}
.qa-opt{padding:5px 9px;border:1px solid #1C2A47;border-radius:9px;margin:4px 0;background:#0B1220;color:#AFC3E4}
.qa-opt.chosen{border-color:#22C55E;color:#BBF7D0;background:rgba(34,197,94,.10);font-weight:700}
.qa-letter{font-family:ui-monospace,Consolas,monospace;color:#67E8F9;font-weight:800}
.qa-opt.chosen .qa-letter{color:#4ADE80}
.qa-ans{margin-top:6px;font-weight:800;color:#4ADE80}
.setchip{display:inline-block;border:1px solid #22345A;background:#0D1526;border-radius:999px;padding:4px 10px;font-size:11.5px;color:#AFC3E4;margin:0 5px 6px 0}
.setchip b{color:#fff}
#toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);background:rgba(13,21,38,.96);border:1px solid #2A3B5F;color:#E7ECF5;border-radius:999px;padding:11px 20px;font-size:13.5px;font-weight:700;z-index:80;display:none;box-shadow:0 14px 36px rgba(0,0,0,.5)}
details>summary{cursor:pointer;color:#67E8F9;font-weight:700;font-size:13px;letter-spacing:.05em}
@media(max-width:760px){.shell,.topin{padding-left:14px;padding-right:14px}.flabel{width:120px}.evrow{grid-template-columns:minmax(0,1fr) auto 50px}.evbar{display:none}}
</style></head><body>
<header class="topbar"><div class="topin">
  <div class="mark">★</div>
  <div><div class="brand-name">Solver</div><div class="brand-sub">статистика власника</div></div>
  <div class="topright">
    <span class="chip">Android <b>${s.platform.android}</b></span>
    <span class="chip">iOS <b>${s.platform.ios}</b></span>
    <span class="chip">Оновлено <b>${esc(fmtTime(Date.parse(s.generatedAt)))}</b></span>
    <a class="chip" href="/api/export?token=${encodeURIComponent(token)}&amp;type=answers&amp;format=json">Експорт JSON</a>
    <a class="chip" href="/api/export?token=${encodeURIComponent(token)}&amp;type=answers&amp;format=csv">Експорт CSV</a>
  </div>
</div></header>

<div class="shell">
  <h1>Огляд</h1>
  <p class="lede">Статистика тільки реальних користувачів: службові/тестові пристрої (телефон власника, емулятори, браузерні тести) не записуються й не показуються. Пристрої, які лише відкрили застосунок і не зробили жодної дії, також приховані — щойно з'явиться дія (запуск помічника, відповідь, тощо), пристрій повернеться в статистику. Час — за Києвом.</p>

  <form class="panel rangebar" onsubmit="return applyRangeForm(event)">
    ${tokenParam}
    <label>Період</label>
    <div class="presets">
      <button type="button" class="mini ghost" onclick="setPreset(15*60*1000)">15 хв</button>
      <button type="button" class="mini ghost" onclick="setPreset(60*60*1000)">1 год</button>
      <button type="button" class="mini ghost" onclick="setPreset(6*3600*1000)">6 год</button>
      <button type="button" class="mini ghost" onclick="setPreset(24*3600*1000)">24 год</button>
      <button type="button" class="mini ghost" onclick="setPreset(7*86400000)">7 днів</button>
      <button type="button" class="mini ghost" onclick="setPreset(30*86400000)">30 днів</button>
      <button type="button" class="mini ghost" onclick="setPreset(0)">За весь час</button>
    </div>
    <label>Від</label><input id="rangeFromLocal" type="datetime-local" step="1">
    <label>До</label><input id="rangeToLocal" type="datetime-local" step="1">
    <label>Крок</label>
    <select id="rangeBucket">
      <option value="auto">Авто</option>
      <option value="second">Секунда</option>
      <option value="minute">Хвилина</option>
      <option value="hour">Година</option>
      <option value="day">День</option>
    </select>
    <button class="btn" type="submit">Показати</button>
    <span class="muted">${esc(range.label)} · крок: ${esc(bucketLabels[range.bucket] || range.bucket)}${range.bucketCoerced ? ' (авто-укрупнено)' : ''}</span>
  </form>

  <nav class="nav">
    <a href="#overview">Огляд</a>
    <a href="#events">Події</a>
    <a href="#speed">Швидкість</a>
    <a href="#activity">Активність</a>
    <a href="#devices">Пристрої</a>
    <a href="#access">Доступ</a>
    <a href="#versions">Версії</a>
    <a href="#keypool">Ключі</a>
    <a href="#providers">Сервіси</a>
    <a href="#details">Налаштування</a>
  </nav>

  <div class="cards" id="overview">
    <div class="card"><div class="n">${pt.requests.toLocaleString('uk-UA')}</div><div class="l">Запитів за період</div><div class="s">відповідей: ${pt.answers} · помилок: ${pt.errors} (${pt.errorRatePct}%)</div></div>
    <div class="card"><div class="n">${pt.activeUsers}</div><div class="l">Активних користувачів</div><div class="s">нових: ${pt.installsNew} · всього: ${t.installs} (сьогодні +${t.newToday})</div></div>
    <div class="card"><div class="n">${pt.tokensTotal.toLocaleString('uk-UA')}</div><div class="l">Токенів за період</div><div class="s">~${pt.avgTokensPerRequest}/відповідь · пошук: ${pt.searchPct}%</div></div>
    <div class="card"><div class="n">${fmtDur(pt.medianDurationMs)}</div><div class="l">Медіанна відповідь</div><div class="s">середня: ${fmtDur(pt.avgDurationMs)} · p95: ${fmtDur(pt.p95DurationMs)}</div></div>
    <div class="card"><div class="n">${rates.perMinute}/хв</div><div class="l">Середня швидкість</div><div class="s">${rates.perSecond}/с · ${rates.perHour}/год · ${rates.perDay}/день</div></div>
    <div class="card"><div class="n">${t.answers.toLocaleString('uk-UA')}</div><div class="l">Відповідей за весь час</div><div class="s">помилок: ${t.errors} · запусків: ${t.launches.toLocaleString('uk-UA')}</div></div>
    <div class="card"><div class="n">${bannedCount}</div><div class="l">Забанено установок</div><div class="s">з денним лімітом: ${limitedCount}</div></div>
  </div>

  <h2 id="speed">Швидкість і пікові навантаження</h2>
  <div class="grid2">
    <div class="panel">
      <h3>Середня інтенсивність за період</h3>
      <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))">
        <div class="card"><div class="n">${rates.perSecond}</div><div class="l">Запитів / секунду</div></div>
        <div class="card"><div class="n">${rates.perMinute}</div><div class="l">Запитів / хвилину</div></div>
        <div class="card"><div class="n">${rates.perHour}</div><div class="l">Запитів / годину</div></div>
        <div class="card"><div class="n">${rates.perDay}</div><div class="l">Запитів / день</div></div>
      </div>
      <div class="muted" style="margin-top:10px">Період: ${esc(range.label)} · тривалість: ${Math.round((range.toMs - range.fromMs) / 60000)} хв. У середньому на активного користувача: ${pt.avgRequestsPerActiveUser} запитів.</div>
    </div>
    <div class="panel">
      <h3>Пікові значення</h3>
      <div class="lrow"><span>Максимум за секунду</span><b>${peaks.second.count || 0}${peaks.second.count ? ' · ' + esc(fmtTime(peaks.second.ts)) : ''}</b></div>
      <div class="lrow"><span>Максимум за хвилину</span><b>${peaks.minute.count || 0}${peaks.minute.count ? ' · ' + esc(fmtTime(peaks.minute.ts)) : ''}</b></div>
      <div class="lrow"><span>Максимум за годину</span><b>${peaks.hour.count || 0}${peaks.hour.count ? ' · ' + esc(fmtTime(peaks.hour.ts)) : ''}</b></div>
      <div class="lrow"><span>Максимум за день</span><b>${peaks.day.count || 0}${peaks.day.count ? ' · ' + esc(fmtTime(peaks.day.ts)) : ''}</b></div>
      <div class="lrow"><span>Середній час відповіді (всі)</span><b>${fmtDur(t.avgDurationMs)} · p95 ${fmtDur(t.p95DurationMs)}</b></div>
      <div class="lrow"><span>Середня впевненість</span><b>${Math.round((t.avgConfidence || 0) * 100)}%</b></div>
      <div class="lrow"><span>Пошук Exa використано</span><b>${t.searchUsedTotal} (${t.searchUsedPct}%)</b></div>
    </div>
  </div>

  <div class="panel" style="margin-top:14px">
    <h3>Динаміка запитів за період (крок: ${esc(bucketLabels[range.bucket] || range.bucket)})</h3>
    <div class="chart ratechart">${rateBars || '<div class="muted">Немає даних за період</div>'}</div>
    <div class="muted" style="margin-top:6px"><span style="color:#67E8F9">■</span> запити · <span style="color:#C4B5FD">■</span> активні користувачі · <span style="color:#FCA5A5">■</span> помилки. Наведи курсор — точний час і цифри.</div>
  </div>

  <h2 id="activity">Активність за годинами та днями тижня</h2>
  <div class="grid2">
    <div class="panel">
      <h3>За годинами (Київ)</h3>
      <div class="chart compact">${hourBars}</div>
      <div class="muted" style="margin-top:6px">Сині — запити, фіолетові — активні користувачі, червоні — помилки.</div>
    </div>
    <div class="panel">
      <h3>За днями тижня</h3>
      <div class="chart compact">${weekBars}</div>
      <div class="muted" style="margin-top:6px">Кількість запитів і активних користувачів у вибраному періоді.</div>
    </div>
  </div>

  <h2 id="events">Події за період</h2>
  <div class="panel">
    <div class="muted" style="line-height:1.55;margin-bottom:8px">Що робили користувачі за вибраний період (${esc(range.label)}). Показано людські назви подій, кількість і частку від усіх ${eventTotal.toLocaleString('uk-UA')} подій періоду.</div>
    ${eventRows || '<div class="muted">За вибраний період подій немає</div>'}
  </div>

  <h2>Найактивніші користувачі за період</h2>
  <div class="tblwrap" style="max-height:42vh"><table>
    <thead><tr><th>Пристрій</th><th>Запити</th><th>Відповіді</th><th>Помилки</th><th>Токени</th><th>Піковий час</th><th>Остання активність</th><th>Версія</th><th></th></tr></thead>
    <tbody>${topUserRows || '<tr><td colspan="9" class="muted">За вибраний період запитів немає</td></tr>'}</tbody>
  </table></div>

  <h2>Інші розподіли</h2>
  <div class="grid2">${distributionPanels}</div>

  <h2>Загальна динаміка за 14 днів</h2>
  <div class="grid2">
    <div class="panel"><div class="chart">${bars}</div>
    <div class="muted" style="margin-top:8px"><span style="color:#67E8F9">■</span> запуски · <span style="color:#86EFAC">■</span> відповіді. Наведи курсор на стовпчик — цифри дня.</div></div>
    <div class="panel">
      <h3>Від встановлення до першої відповіді</h3>
      ${funnelBar('Встановили', f.installs, 100)}
      ${funnelBar('Дозволили поверх вікон (Android)', f.overlay, f.overlayPct)}
      ${funnelBar('Запустили помічника', f.started, f.startedPct)}
      ${funnelBar('Отримали відповідь', f.answered, f.answeredPct)}
      <div class="muted" style="margin-top:8px">Повернення: на 2-й день лишаються ${s.retention.d1Pct}% (з ${s.retention.d1Base}), на 7-й — ${s.retention.d7Pct}% (з ${s.retention.d7Base}).</div>
    </div>
  </div>

  <h2 id="devices">Пристрої</h2>
  <div class="toolbar">
    <input type="text" id="devSearch" placeholder="Пошук: модель, ID, країна, версія…">
    <select id="devFilter">
      <option value="all" selected>Усі активні пристрої</option>
      <option value="active">Активні</option>
      <option value="banned">Забанені</option>
      <option value="limited">З лімітом</option>
      <option value="noanswers">Без відповідей</option>
    </select>
    <span class="muted" id="devCount"></span>
  </div>
  <div class="tblwrap"><table id="devTable">
  <thead><tr><th>Пристрій</th><th>Установка</th><th>Останній візит / перший візит</th><th>Днів</th><th>Запусків</th><th>Відповідей</th><th>Помилок</th><th>Статус</th><th>Дії</th></tr></thead>
  <tbody>${deviceRows || '<tr data-empty="1"><td colspan="9" class="muted">Поки порожньо</td></tr>'}</tbody>
  </table></div>
  <div class="muted" style="margin-top:8px">Показані лише пристрої з реальною дією (запуск помічника, відповідь, «Перевір себе», зміна налаштувань тощо). Час у форматі ДД.ММ.РРРР ГГ:ХХ:СС за Києвом.</div>

  <h2 id="access">Керування доступом</h2>
  <div class="panel">
    ${ctl.killSwitch ? '<div class="alert"><b>АВАРІЙНА ЗУПИНКА УВІМКНЕНА.</b> Застосунок і iOS-скрипт отримують блокування через /api/config і не показують відповіді.</div>' : ''}
    <div class="muted" style="line-height:1.55;margin-bottom:6px">Поточний стан: мінімальна версія — <b style="color:#67E8F9">${esc(ctl.minVersionCode || 1)}</b> (versionCode), аварійна зупинка — <b style="color:${ctl.killSwitch ? '#FCA5A5' : '#4ADE80'}">${ctl.killSwitch ? 'УВІМКНЕНО (усі версії)' : 'вимкнено'}</b>, забанено установок: <b style="color:#67E8F9">${bannedCount}</b>.</div>
    <div class="acform">
      <label>Мін. versionCode</label>
      <input id="acMinVersion" type="number" min="1" value="${esc(ctl.minVersionCode || 1)}" style="width:110px">
      <button class="btn" onclick="postAction({action:'set_min_version', minVersionCode: parseInt(document.getElementById('acMinVersion').value,10)||1})">Зберегти мінімальну версію</button>
      <button class="btn ${ctl.killSwitch ? 'ghost' : 'danger'}" onclick="if(confirm('${ctl.killSwitch ? 'Вимкнути аварійну зупинку?' : 'УВІМКНУТИ аварійну зупинку для ВСІХ версій? Це миттєво заблокує відповіді на сервері.'}')) postAction({action:'set_kill_switch', enabled:${ctl.killSwitch ? 'false' : 'true'}})">${ctl.killSwitch ? 'Вимкнути аварійну зупинку' : 'УВІМКНУТИ аварійну зупинку для ВСІХ'}</button>
    </div>
    <div class="note" style="margin-top:4px">Solver працює лише на власних API-ключах користувачів. Публічні <span class="mono">/api/llm</span>, <span class="mono">/api/search</span> та iOS-шлюз вимкнені (410): ключі з пулу залишаються в D1 для майбутніх експериментів, але назовні не віддаються. Kill switch і блокування версій далі діють через <span class="mono">/api/config</span>.</div>
    <div class="acform">
      <label>Повідомлення користувачам</label>
      <input id="acMessage" type="text" placeholder="Необовʼязкове повідомлення при блокуванні/оновленні" value="${esc(ctl.message || '')}" style="flex:1;min-width:260px">
      <button class="btn ghost" onclick="postAction({action:'set_message', message: document.getElementById('acMessage').value})">Зберегти повідомлення</button>
    </div>
    <h3 style="margin-top:16px">Забанені та обмежені установки</h3>
    <div class="scroll" style="overflow-x:auto"><table>
    <thead><tr><th>Установка</th><th>Статус</th><th>Причина</th><th>Ліміт</th><th>Оновлено</th><th>Дії</th></tr></thead>
    <tbody>${banRows || '<tr><td colspan="6" class="muted">Немає забанених чи обмежених установок</td></tr>'}</tbody>
    </table></div>
  </div>

  <h2 id="versions">Версії застосунку</h2>
  <div class="panel">
    <div class="muted" style="line-height:1.55;margin-bottom:8px">Виберіть із наявних версій, яку саме заблокувати (не вводячи назву вручну). Заблокована версія отримує повідомлення; інші версії працюють далі. У полі <b>«Текст блокування»</b> можна написати власний текст (необов'язково) — тоді користувач побачить у вікні блокування саме його, без стандартного шаблону й без «Причина:». Порожнє поле — стандартне повідомлення. <b>Android:</b> версії 1.2.2+ блокуються через <span class="mono">/api/config</span> і сервер; дуже старі (1.2.1 і нижче) не звертаються до нашого API — сервер лише прибирає їхні події зі статистики, тож їх треба оновлювати або відкликати старі ключі. <b>iOS Safari:</b> рядок «iOS-скрипт (старі версії)» — це всі старі скрипти (0.5.x і раніше), які не передають свою версію; заблокуйте його (за бажанням зі своїм текстом), щоб змусити користувачів перевстановити актуальний скрипт. Нові скрипти 0.6.0+ передають версію й з'являються окремим рядком — його можна заблокувати так само.</div>
    <div style="overflow-x:auto"><table>
    <thead><tr><th>Версія</th><th>Пристроїв</th><th>Відповідей</th><th>Помилок</th><th>Остання активність</th><th>Заблоковано</th><th>Текст блокування</th><th></th></tr></thead>
    <tbody>${versionRows || '<tr><td colspan="8" class="muted">Версій поки немає</td></tr>'}</tbody>
    </table></div>
  </div>

  <h2 id="keypool">Ключі сервісів (архів, публічно не використовуються)</h2>
  <div class="panel">
    <div class="muted" style="line-height:1.55;margin-bottom:8px">Ключі зберігаються в базі Cloudflare і підставляються у відповіді без оновлення застосунку. <b>Пауза</b> — це автоматичний cooldown після ліміту/помилки, а не ручне вимкнення; після закінчення часу ключ знову доступний. Кнопка «Перевірити всі ключі» робить живий тест кожного ключа зараз. Якщо ключ вичерпав ліміт — запит автоматично переходить на наступний.</div>
    <div class="acform">
      <span class="chip">Готові: <b>${poolCounts.ready}</b></span>
      <span class="chip">На паузі: <b>${poolCounts.cooldown}</b></span>
      <span class="chip">Вимкнені: <b>${poolCounts.disabled}</b></span>
      <button class="btn" onclick="testAllKeys()">Перевірити всі ключі</button>
      <button class="btn ghost" onclick="if(confirm('Скинути паузи всіх ключів?')) keyAction({action:'reset_all_keys'})">Скинути всі паузи</button>
    </div>
    <div class="acform">
      <label>Провайдер</label>
      <select id="keyProvider">${providerOptions}</select>
      <label>Підпис</label>
      <input id="keyLabel" type="text" placeholder="напр. акаунт 3" style="width:150px">
      <label>Ключ</label>
      <input id="keyValue" type="text" placeholder="вставте ключ" style="flex:1;min-width:260px">
      <button class="btn" onclick="addKey()">Додати ключ</button>
    </div>
    <div id="keyTests" class="panel" style="display:none;margin:10px 0;background:#0D1526"></div>
    <div style="overflow-x:auto"><table>
    <thead><tr><th>Провайдер / ключ</th><th>Стан</th><th>Запитів сьогодні</th><th>Моделі</th><th>Успіх / помилки</th><th>Токени</th><th>Останній успіх</th><th>Остання помилка</th><th>Дії</th></tr></thead>
    <tbody>${poolRows || '<tr><td colspan="9" class="muted">Ключів ще немає — додайте перший ключ вище</td></tr>'}</tbody>
    </table></div>
    <div class="note"><b>Архів:</b> ключі можна додавати/перевіряти для майбутнього, але публічні endpoint-и відповідей вимкнені. «Тест» перевіряє один ключ зараз, «Перевірити всі ключі» — усі одразу. «Скинути паузу» прибирає cooldown, «Видалити» прибирає ключ із пулу. Ключі показуються замаскованими.</div>
  </div>

  <h2 id="password">Пароль для входу на сайт</h2>
  <div class="panel">
    <div class="muted" style="line-height:1.55;margin-bottom:8px">Сторінка <span class="mono">/admin</span> закрита паролем, щоб зайві люди не бачили статистику. Відомий адмін-токен із посилання <span class="mono">?token=…</span> завжди працює як майстер-ключ. Якщо пароль стерти (порожнє поле) — сайт знову відкриватиметься без пароля.</div>
    <div class="acform">
      <label>Пароль</label>
      <input id="sitePass" type="text" placeholder="новий пароль" value="" style="width:220px">
      <button class="btn" onclick="saveSitePass()">Зберегти пароль</button>
      <button class="btn ghost" onclick="clearSitePass()">Прибрати пароль (вхід без пароля)</button>
      <span class="muted">Стан: ${ctl.sitePasswordConfigured ? 'пароль увімкнено' : 'пароль вимкнено'}</span>
    </div>
  </div>

  <h2 id="providers">Сервіси відповідей</h2>
  <div class="panel" style="overflow-x:auto"><table>
  <thead><tr><th>Сервіс</th><th>Відповідей</th><th>Помилок</th><th>Пошук %</th><th>Токени (усього / запит / відповідь моделі)</th><th>Ліміт / залишок</th><th>Остання успішна</th><th>Остання помилка</th></tr></thead>
  <tbody>${keyRows || '<tr><td colspan="8" class="muted">Поки немає даних</td></tr>'}</tbody>
  </table>
  <div class="note"><b>Як це читати:</b> кожен рядок — один активний сервіс, у порядку ланцюжка. Закриті сервіси й службові записи прибрані. Колонка «Ліміт / залишок» показує все, що провайдер віддає через API; де API залишок не показує — так і написано, а стан видно за останніми успіхами та помилками.</div>
  </div>

  <h2 id="details">Налаштування та зміни</h2>
  <details class="panel">
    <summary>Показати розподіл налаштувань і останні зміни</summary>
    <div class="grid2" style="margin-top:14px">${settingDistPanels || '<div class="panel muted">Поки немає даних</div>'}</div>
    <h3 style="margin-top:18px">Останні зміни налаштувань</h3>
    <div class="scroll" style="overflow-x:auto"><table>
    <thead><tr><th>Час</th><th>Установка</th><th>Налаштування</th><th>Нове значення</th><th>Пристрій</th></tr></thead>
    <tbody>${settingChangeRows || '<tr><td colspan="5" class="muted">Змін поки не зафіксовано</td></tr>'}</tbody>
    </table></div>
  </details>
</div>

<div id="devModal" class="modalback" style="display:none">
  <div class="modal">
    <div class="modal-head">
      <div>
        <div id="mTitle" class="modal-title"></div>
        <div id="mSub" class="muted"></div>
      </div>
      <button class="iconbtn" onclick="closeModal()">✕</button>
    </div>
    <div id="mStatus"></div>
    <div class="mactions" id="mActions"></div>
    <div id="mBanForm" class="mform">
      <b>Причина бана</b> <span class="muted">(покажеться користувачу на екрані блокування)</span>
      <textarea id="banReason" rows="2" placeholder="наприклад: поширення ключа / спам запитами"></textarea>
      <div style="display:flex;gap:8px"><button class="btn danger" onclick="submitBan()">Забанити установку</button><button class="btn ghost" onclick="hideForms()">Скасувати</button></div>
    </div>
    <div id="mLimitForm" class="mform">
      <b>Ліміт відповідей на день</b> <span class="muted">(0 — без ліміту)</span>
      <input id="limitInput" type="number" min="0" placeholder="0">
      <div style="display:flex;gap:8px"><button class="btn" onclick="submitLimit()">Зберегти ліміт</button><button class="btn ghost" onclick="hideForms()">Скасувати</button></div>
    </div>
    <div id="mMeta" class="muted" style="line-height:1.6"></div>
    <div id="mSettings" style="margin-top:8px"></div>
    <h3 style="margin-top:16px">Хронологія пристрою</h3>
    <div id="mTimeline" class="timeline"></div>
  </div>
</div>
<div id="toast"></div>

<script type="application/json" id="devdata">${devDataJson}</script>
<script type="application/json" id="usersdata">${usersJson}</script>
<script type="application/json" id="accessdata">${accessJson}</script>
<script type="application/json" id="versionsdata">${versionsJson}</script>
<script type="application/json" id="rangedata">${rangeJson}</script>
<script>
const ADMIN_TOKEN = ${JSON.stringify(token)};
const KEY_PROVIDERS_PUBLIC = ${JSON.stringify(KEY_PROVIDERS_PUBLIC_JSON)};
const SETTING_LABELS = ${labelsJson};
const DEVICES = JSON.parse(document.getElementById('devdata').textContent || '[]');
const USERS = JSON.parse(document.getElementById('usersdata').textContent || '[]');
const ACCESS_LIST = JSON.parse(document.getElementById('accessdata').textContent || '[]');
const VERSIONS_LIST = JSON.parse(document.getElementById('versionsdata').textContent || '[]');
const RANGE = JSON.parse(document.getElementById('rangedata').textContent || '{}');
const ACCESS_MAP = {};
ACCESS_LIST.forEach(function (b) { ACCESS_MAP[b.installId] = b; });
const KIND_COLORS = { 'Запуск': '#22D3EE', 'Помічник': '#A3E635', 'Дозвіл': '#A78BFA', 'Відповідь': '#4ADE80', 'Помилка': '#F87171', 'Налаштування': '#FBBF24', 'Перевір себе': '#F472B6' };
let currentFullId = null;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
function norm(s) { return String(s || '').trim().toLowerCase(); }
function verLabel(v) {
  var s = String(v || '').trim();
  if (!s) return '—';
  if (s === 'ios-script') return 'iOS-скрипт (стара версія)';
  if (/^ios-/i.test(s)) return 'iOS-скрипт v' + s.slice(4);
  return 'v' + s;
}
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function fmtTs(ts) {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat('uk-UA', {
      timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, hourCycle: 'h23'
    }).format(new Date(ts)).replace(',', '');
  } catch (e) {
    var d = new Date(ts);
    return pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
}
function toLocalInput(ms) {
  var d = new Date(ms);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function initRange() {
  var f = document.getElementById('rangeFromLocal');
  var t = document.getElementById('rangeToLocal');
  if (f && RANGE.fromMs) f.value = toLocalInput(RANGE.fromMs);
  if (t && RANGE.toMs) t.value = toLocalInput(RANGE.toMs);
  var b = document.getElementById('rangeBucket');
  if (b && RANGE.bucket) b.value = RANGE.bucket;
}
function setPreset(ms) {
  var params = new URLSearchParams(location.search);
  if (ms === 0) { params.delete('from'); params.delete('to'); }
  else { var to = Date.now(); params.set('from', new Date(to - ms).toISOString()); params.set('to', new Date(to).toISOString()); }
  var b = document.getElementById('rangeBucket');
  if (b && b.value) params.set('bucket', b.value); else params.delete('bucket');
  location.search = params.toString();
}
function applyRangeForm(ev) {
  if (ev) ev.preventDefault();
  var params = new URLSearchParams(location.search);
  var f = document.getElementById('rangeFromLocal').value;
  var t = document.getElementById('rangeToLocal').value;
  if (f) params.set('from', new Date(f).toISOString()); else params.delete('from');
  if (t) params.set('to', new Date(t).toISOString()); else params.delete('to');
  var b = document.getElementById('rangeBucket').value;
  if (b) params.set('bucket', b); else params.delete('bucket');
  location.search = params.toString();
  return false;
}

let toastTimer = null;
function toast(msg) {
  var el = document.getElementById('toast');
  el.textContent = msg;
  el.style.display = 'block';
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.style.display = 'none'; }, 3200);
}
async function postAction(payload) {
  try {
    const resp = await fetch('/api/admin/control?token=' + encodeURIComponent(ADMIN_TOKEN), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json().catch(function () { return {}; });
    if (!resp.ok) { toast('Помилка: ' + (data.error || resp.status)); return; }
    toast('Збережено');
    setTimeout(function () { location.reload(); }, 650);
  } catch (e) { toast('Помилка мережі: ' + e); }
}
function copyId(id) {
  if (!id) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(id).then(function () { toast('ID скопійовано'); }, function () { toast(id); });
  } else { toast(id); }
}
function quickUnban(id) { postAction({ action: 'unban', installId: id }); }
async function adminPost(payload) {
  try {
    const resp = await fetch('/api/admin/control?token=' + encodeURIComponent(ADMIN_TOKEN), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json().catch(function () { return {}; });
    return { ok: resp.ok, data: data };
  } catch (e) { return { ok: false, data: { error: 'Помилка мережі: ' + e } }; }
}
function renderKeyTests(tests) {
  var box = document.getElementById('keyTests');
  if (!box) return;
  box.style.display = 'block';
  if (!tests || !tests.length) { box.innerHTML = '<div class="muted">Немає ключів для перевірки</div>'; return; }
  var rows = tests.map(function (t) {
    var tr = t.test || {};
    var ok = !!tr.ok;
    return '<tr><td><b>' + esc(t.providerLabel || t.provider) + '</b><br><span class="muted">' + esc(t.label || '') + ' · <span class="mono">' + esc(t.masked || '') + '</span></span></td>' +
      '<td><span class="badge" style="color:' + (ok ? '#4ADE80' : '#FCA5A5') + ';background:' + (ok ? 'rgba(74,222,128,.13)' : 'rgba(248,113,113,.13)') + ';border-color:' + (ok ? '#4ADE8044' : '#FCA5A544') + '">' + (ok ? 'Працює' : 'Не працює') + '</span></td>' +
      '<td class="num">' + esc(tr.status || 0) + ' · ' + esc(tr.ms || 0) + ' мс</td><td class="muted">' + esc(tr.detail || '') + '</td></tr>';
  }).join('');
  box.innerHTML = '<h3>Результат живої перевірки ключів (' + new Date().toLocaleTimeString('uk-UA') + ')</h3><div style="overflow-x:auto"><table><thead><tr><th>Ключ</th><th>Результат</th><th>Відповідь</th><th>Деталі</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}
async function testAllKeys() {
  var box = document.getElementById('keyTests');
  if (box) { box.style.display = 'block'; box.innerHTML = '<div class="muted">Перевіряю всі ключі…</div>'; }
  const res = await adminPost({ action: 'test_all_keys' });
  if (!res.ok) { toast('Помилка: ' + (res.data.error || 'невідомо')); return; }
  renderKeyTests(res.data.tests || []);
  toast('Перевірка завершена');
}
async function keyAction(payload) {
  const res = await adminPost(payload);
  if (!res.ok) { toast('Помилка: ' + (res.data.error || 'невідомо')); return; }
  if (payload.action === 'test_key' && res.data.test) {
    toast((res.data.test.ok ? 'Ключ працює: ' : 'Ключ не працює: ') + res.data.test.detail);
    renderKeyTests([{ providerLabel: 'Ключ #' + payload.id, label: '', masked: '', test: res.data.test }]);
    return;
  }
  toast('Збережено');
  setTimeout(function () { location.reload(); }, 650);
}
function addKey() {
  var provider = document.getElementById('keyProvider').value;
  var label = document.getElementById('keyLabel').value;
  var apiKey = document.getElementById('keyValue').value.trim();
  if (!apiKey) { toast('Вставте ключ'); return; }
  keyAction({ action: 'add_key', provider: provider, label: label, apiKey: apiKey });
}
async function toggleVersion(idx, isBlocked) {
  var v = VERSIONS_LIST[idx];
  if (!v) return;
  var reasonInput = document.getElementById('vreason_' + idx);
  var reason = reasonInput ? reasonInput.value.trim() : '';
  if (!isBlocked && !confirm('Заблокувати версію ' + v.version + '?')) return;
  const res = await adminPost({ action: isBlocked ? 'unblock_version' : 'block_version', version: v.version, platform: v.platform || '', reason: reason });
  if (!res.ok) { toast('Помилка: ' + (res.data.error || 'невідомо')); return; }
  toast('Збережено');
  setTimeout(function () { location.reload(); }, 500);
}
async function saveSitePass() {
  var v = document.getElementById('sitePass').value;
  if (!v) { toast('Введіть пароль'); return; }
  const res = await adminPost({ action: 'set_site_password', password: v });
  if (!res.ok) { toast('Помилка: ' + (res.data.error || 'невідомо')); return; }
  toast('Пароль збережено');
  setTimeout(function () { location.reload(); }, 650);
}
async function clearSitePass() {
  if (!confirm('Прибрати пароль? Сайт відкриватиметься без нього.')) return;
  const res = await adminPost({ action: 'set_site_password', password: '' });
  if (!res.ok) { toast('Помилка: ' + (res.data.error || 'невідомо')); return; }
  toast('Пароль прибрано');
  setTimeout(function () { location.reload(); }, 650);
}

function applyFilter() {
  var q = (document.getElementById('devSearch').value || '').trim().toLowerCase();
  var f = document.getElementById('devFilter').value;
  var shown = 0, total = 0;
  var rows = document.querySelectorAll('#devTable tbody tr');
  rows.forEach(function (r) {
    if (r.getAttribute('data-empty') === '1') { r.style.display = 'none'; return; }
    total++;
    var okQ = !q || (r.getAttribute('data-search') || '').includes(q);
    var st = r.getAttribute('data-status');
    var okF = f === 'all' ? true : (f === 'active' ? st === 'active' : (f === 'banned' ? st === 'banned' : (f === 'limited' ? st === 'limited' : r.getAttribute('data-answers') === '0')));
    var show = okQ && okF;
    r.style.display = show ? '' : 'none';
    if (show) shown++;
  });
  document.getElementById('devCount').textContent = 'Показано ' + shown + ' з ' + total;
}
document.getElementById('devSearch').addEventListener('input', applyFilter);
document.getElementById('devFilter').addEventListener('change', applyFilter);

function hideForms() {
  document.getElementById('mBanForm').classList.remove('open');
  document.getElementById('mLimitForm').classList.remove('open');
}
function evCell(ev) {
  var html = '';
  if (ev.kind === 'Відповідь') {
    html += '<div class="qa-q">' + esc(ev.title || '(без тексту)') + '</div>';
    var opts = ev.options || [];
    for (var i = 0; i < opts.length; i++) {
      var chosen = norm(opts[i]) === norm(ev.ansText);
      html += '<div class="qa-opt' + (chosen ? ' chosen' : '') + '"><span class="qa-letter">' + ('ABCD'[i] || String(i + 1)) + ')</span> ' + esc(opts[i]) + (chosen ? ' ✓' : '') + '</div>';
    }
    if (ev.ansText) html += '<div class="qa-ans">→ ' + esc(ev.ansLetter ? ev.ansLetter + ' · ' : '') + esc(ev.ansText) + '</div>';
    if (ev.explanation) html += '<div class="muted" style="margin-top:4px">' + esc(ev.explanation) + '</div>';
  } else if (ev.kind === 'Налаштування') {
    html = '<b>' + esc(SETTING_LABELS[ev.title] || ev.title) + '</b> → ' + esc(ev.detail);
  } else {
    html = '<b>' + esc(ev.title) + '</b>' + (ev.detail ? '<br><span class="muted">' + esc(ev.detail) + '</span>' : '');
  }
  var meta = [];
  if (ev.provider) meta.push('сервіс: ' + ev.provider);
  if (ev.confidence != null) meta.push('впевненість: ' + Math.round(ev.confidence * 100) + '%');
  if (meta.length) html += '<br><span class="muted">' + esc(meta.join(' · ')) + '</span>';
  return html;
}

function openDevice(short, mode) {
  var d = null;
  for (var i = 0; i < DEVICES.length; i++) { if (DEVICES[i].idShort === short) { d = DEVICES[i]; break; } }
  var u = null;
  for (var j = 0; j < USERS.length; j++) { if (USERS[j].idShort === short) { u = USERS[j]; break; } }
  if (!d && !u) return;
  var fullId = d ? d.installId : u.idFull;
  currentFullId = fullId;
  var deviceName = d ? d.device : u.device;
  var country = d ? d.country : u.country;
  var android = d ? d.android : u.android;
  var ver = d ? d.appVersion : u.appVersion;
  var platform = (d ? d.manufacturer : u.manufacturer) === 'Apple' ? 'iOS' : 'Android';
  document.getElementById('mTitle').textContent = deviceName || 'Пристрій';
  document.getElementById('mSub').textContent = short + ' · ' + (country || '—') + ' · ' + platform + ' ' + (android || '—') + ' · ' + verLabel(ver);
  var acc = ACCESS_MAP[fullId] || null;
  var statusHtml = '';
  var actions = '';
  if (acc && acc.banned) {
    statusHtml = '<div class="note" style="margin:10px 0">Забанено' + (acc.reason ? ': ' + esc(acc.reason) : '') + '</div>';
    actions = '<button class="btn" onclick="quickUnban(currentFullId)">Зняти бан</button>'
      + '<button class="btn ghost" onclick="postAction({action:\\'clear\\',installId:currentFullId})">Прибрати запис повністю</button>';
  } else {
    if (acc && acc.dailyLimit > 0) statusHtml = '<div class="muted" style="margin:10px 0">Денний ліміт: <b style="color:#FBBF24">' + acc.dailyLimit + '</b> відповідей</div>';
    actions = '<button class="btn danger" onclick="showForm(\\'ban\\')">Забанити…</button>'
      + '<button class="btn ghost" onclick="showForm(\\'limit\\')">Ліміт на день…</button>'
      + (acc ? '<button class="btn ghost" onclick="postAction({action:\\'clear\\',installId:currentFullId})">Прибрати обмеження</button>' : '');
  }
  document.getElementById('mStatus').innerHTML = statusHtml;
  document.getElementById('mActions').innerHTML = actions;
  hideForms();
  document.getElementById('banReason').value = acc && acc.banned ? (acc.reason || '') : '';
  document.getElementById('limitInput').value = acc && acc.dailyLimit ? acc.dailyLimit : '';
  var meta = d
    ? 'Перший візит: ' + esc(d.firstSeen) + ' · Останній: ' + esc(d.lastSeen) + ' · Запусків: ' + d.launches + ' · Відповідей: ' + d.answers + ' · Помилок: ' + d.errors + ' · Токенів: ' + (d.tokens ? Number(d.tokens).toLocaleString('uk-UA') : '—')
    : 'Перший візит: ' + esc(u.firstSeen) + ' · Останній: ' + esc(u.lastSeen) + ' · Запусків: ' + u.launches + ' · Відповідей: ' + u.answers + ' · Помилок: ' + u.errors;
  var rawDev = d && d.rawDevice ? d.rawDevice : (u && u.rawDevice ? u.rawDevice : '');
  document.getElementById('mMeta').innerHTML = meta
    + (rawDev ? '<br>Модель (код): <span class="mono">' + esc(rawDev) + '</span>' : '')
    + '<br>Установка: <span class="mono">' + esc(fullId || '') + '</span> <button class="mini ghost" onclick="copyId(currentFullId)">копіювати повний ID</button>';
  var settings = (d ? d.settings : u.settings) || {};
  var chips = Object.keys(settings).sort().map(function (k) {
    return '<span class="setchip">' + esc(SETTING_LABELS[k] || k) + ': <b>' + esc(settings[k]) + '</b></span>';
  }).join('');
  document.getElementById('mSettings').innerHTML = chips || '<span class="muted">налаштувань ще немає</span>';
  var tl = document.getElementById('mTimeline');
  if (d && d.timeline && d.timeline.length) {
    tl.innerHTML = d.timeline.map(function (ev) {
      var color = KIND_COLORS[ev.kind] || '#94A3B8';
      return '<div class="tlev"><div class="tlev-head"><span class="badge" style="color:' + color + ';background:' + color + '1F;border-color:' + color + '44">' + esc(ev.kind) + '</span><span class="tlev-time">' + esc(fmtTs(ev.ts)) + '</span></div><div>' + evCell(ev) + '</div></div>';
    }).join('');
  } else {
    tl.innerHTML = '<div class="muted">Хронологія доступна для останніх активних пристроїв і топ-користувачів. Цей пристрій — у списку вище з базовою інформацією.</div>';
  }
  var modal = document.getElementById('devModal');
  modal.style.display = 'flex';
  if (mode === 'ban') showForm('ban');
  if (mode === 'limit') showForm('limit');
}
function showForm(which) {
  document.getElementById('mBanForm').classList.toggle('open', which === 'ban');
  document.getElementById('mLimitForm').classList.toggle('open', which === 'limit');
  if (which === 'ban') document.getElementById('banReason').focus();
  if (which === 'limit') document.getElementById('limitInput').focus();
}
function submitBan() {
  postAction({ action: 'ban', installId: currentFullId, reason: document.getElementById('banReason').value });
}
function submitLimit() {
  postAction({ action: 'set_limit', installId: currentFullId, dailyLimit: parseInt(document.getElementById('limitInput').value, 10) || 0 });
}
function closeModal() { document.getElementById('devModal').style.display = 'none'; }
document.getElementById('devModal').addEventListener('click', function (e) {
  if (e.target === e.currentTarget) closeModal();
});
document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });
initRange();
applyFilter();
</script>
</body></html>`;
}

async function sendTelegram(env, text) {
  if (!env.TG_BOT_TOKEN || !env.TG_CHAT_ID) return;
  try {
    await fetch('https://api.telegram.org/bot' + env.TG_BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TG_CHAT_ID, text, disable_web_page_preview: true })
    });
  } catch { /* digest is best-effort */ }
}

function checkToken(request, env, header, queryParam) {
  const expected = header === 'x-admin-token' ? env.ADMIN_TOKEN : env.STATS_TOKEN;
  if (!expected) return header === 'x-admin-token' ? 'not-configured' : 'ok';
  const given = request.headers.get(header) ||
    new URL(request.url).searchParams.get(queryParam) || '';
  return given === expected ? 'ok' : 'denied';
}

function cookieName() { return 'solver_admin'; }

function getCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(String(secret || 'solver-admin')),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(message || '')));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sessionCookieValue(env, password) {
  const master = (env.ADMIN_TOKEN || 'solver-admin').trim() || 'solver-admin';
  return hmacHex(master, 'solver-site-session:' + password);
}

async function adminGate(request, env) {
  const gate = checkToken(request, env, 'x-admin-token', 'token');
  if (gate === 'ok') return 'ok';
  const sitePass = await getSitePassword(env);
  if (!sitePass) return 'ok';
  const cookie = getCookie(request, cookieName());
  if (cookie && cookie === await sessionCookieValue(env, sitePass)) return 'ok';
  return 'denied';
}

function renderLogin(error) {
  return `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Solver — вхід</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0B0E14;color:#E7ECF5;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.box{width:min(380px,92vw);background:#121826;border:1px solid #1E2A44;border-radius:20px;padding:26px;box-shadow:0 24px 70px rgba(0,0,0,.5)}
.mark{width:46px;height:46px;border-radius:14px;background:linear-gradient(145deg,#FF5A2E,#FF8A3D);display:flex;align-items:center;justify-content:center;font-size:22px;margin-bottom:14px}
h1{font-size:20px;margin:0 0 6px}p{color:#7C8DB0;font-size:13px;margin:0 0 16px;line-height:1.5}
input{width:100%;background:#0D1526;border:1px solid #26334D;border-radius:11px;color:#E7ECF5;padding:11px 12px;font-size:14px;margin-bottom:10px}
input:focus{outline:2px solid rgba(34,211,238,.5);border-color:#22D3EE}
button{width:100%;background:#22D3EE;color:#04202B;border:none;border-radius:11px;padding:11px 14px;font-size:14px;font-weight:800;cursor:pointer}
button:hover{background:#67E8F9}.err{color:#FCA5A5;font-size:12.5px;margin-bottom:10px}
</style></head><body><form class="box" method="post" action="/login">
<div class="mark">★</div><h1>Solver — вхід власника</h1>
<p>Введіть пароль сайту. Це проста перевірка, щоб сторонні не потрапили в панель.</p>
${error ? '<div class="err">Невірний пароль. Спробуйте ще раз.</div>' : ''}
<input type="password" name="password" placeholder="Пароль" autofocus autocomplete="current-password">
<button type="submit">Увійти</button>
</form></body></html>`;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Stats-Token, X-Admin-Token'
        }
      });
    }

    if (path === '/health') return json({ ok: true });

    if (path === '/login' && request.method === 'POST') {
      let form = '';
      try { form = await request.text(); } catch { form = ''; }
      let given = '';
      try { given = new URLSearchParams(form).get('password') || ''; } catch { given = ''; }
      const sitePass = await getSitePassword(env);
      if (!sitePass || given === sitePass) {
        const headers = { Location: '/admin', 'Cache-Control': 'no-store' };
        if (sitePass) {
          const token = await sessionCookieValue(env, sitePass);
          headers['Set-Cookie'] = cookieName() + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000';
        }
        return new Response(null, { status: 303, headers });
      }
      return new Response(renderLogin(true), { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }

    if (path === '/api/llm' && request.method === 'POST') {
      if (!PUBLIC_MODEL_ENDPOINTS) {
        return json({ error: { message: OWN_KEY_REQUIRED_MESSAGE, code: 'own_key_required' } }, 410);
      }
      if (checkToken(request, env, 'x-stats-token', 'token') !== 'ok') {
        return json({ error: { message: 'unauthorized' } }, 401);
      }
      const access = await loadAccessControl(env);
      const gateBlock = serverAccessBlock(
        access,
        str(request.headers.get('X-Solver-Install-Id'), 80),
        request.headers.get('X-Solver-Version-Code') || '',
        request.headers.get('X-Solver-App-Version') || '',
        'android'
      );
      if (gateBlock) return json({ error: { message: gateBlock.message, code: gateBlock.code } }, 403, { 'X-Solver-Blocked': gateBlock.code });
      let body;
      try { body = await request.json(); } catch { return json({ error: { message: 'invalid json' } }, 400); }
      if (!body || !Array.isArray(body.messages) || !body.messages.length) {
        return json({ error: { message: 'messages required' } }, 400);
      }
      const promptBody = appendAndroidServerRules(body);
      const routed = await routeLlm(env, promptBody, undefined, ctx);
      if (!routed || routed.error || !routed.content) {
        return json({ error: { message: (routed && routed.error) || 'Сервіс тимчасово недоступний. Спробуйте ще раз.' } }, 502, {
          'X-Solver-Provider': 'none', 'X-Solver-Provider-Code': '-1'
        });
      }
      let finalRouted = routed;
      let rawContent = routed.content;
      let usage = routed.usage || {};
      let searched = false;
      try {
        const refined = await autoSearchRefine(env, promptBody, routed.content, ctx, {});
        if (refined && refined.routed) {
          finalRouted = refined.routed;
          rawContent = refined.content;
          usage = accUsage(usage, refined.routed.usage);
          searched = true;
        }
      } catch { /* search refinement must never break solving */ }
      let contentOut = normalizeAndroidLlmContent(rawContent);
      if (searched) {
        try {
          const o = JSON.parse(contentOut);
          if (o && typeof o === 'object') {
            o.needs_search = false;
            if (typeof o.search_query === 'string') o.search_query = '';
            contentOut = JSON.stringify(o);
          }
        } catch { /* keep normalized content as is */ }
      }
      const u = usage || {};
      const promptTokens = u.prompt_tokens || 0;
      const completionTokens = u.completion_tokens || 0;
      const totalTokens = u.total_tokens || (promptTokens + completionTokens);
      const out = {
        id: 'solver-' + Date.now().toString(36),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: finalRouted.model,
        choices: [{ index: 0, message: { role: 'assistant', content: contentOut }, finish_reason: finalRouted.finish || 'stop' }],
        usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens }
      };
      const code = (KEY_PROVIDERS[finalRouted.provider] && KEY_PROVIDERS[finalRouted.provider].code) || -1;
      return json(out, 200, {
        'X-Solver-Provider': finalRouted.provider,
        'X-Solver-Provider-Code': String(code),
        'X-Solver-Key-Id': String(finalRouted.keyId || '')
      });
    }

    if (path === '/api/search' && request.method === 'POST') {
      if (!PUBLIC_MODEL_ENDPOINTS) {
        return json({ error: OWN_KEY_REQUIRED_MESSAGE, code: 'own_key_required', results: [] }, 410);
      }
      if (checkToken(request, env, 'x-stats-token', 'token') !== 'ok') {
        return json({ error: 'unauthorized' }, 401);
      }
      const access = await loadAccessControl(env);
      const gateBlock = serverAccessBlock(
        access,
        str(request.headers.get('X-Solver-Install-Id'), 80),
        request.headers.get('X-Solver-Version-Code') || '',
        request.headers.get('X-Solver-App-Version') || '',
        'android'
      );
      if (gateBlock) return json({ error: gateBlock.message, code: gateBlock.code }, 403, { 'X-Solver-Blocked': gateBlock.code });
      let body;
      try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
      const found = await searchViaPool(env, str(body && body.query, 300), Math.min(5, Math.max(1, parseInt(body && body.numResults, 10) || 2)), ctx);
      if (found.error) return json({ error: found.error, results: [] }, 200);
      return json(found.data || { results: [] });
    }

    // iOS userscript gateway (worker/worker.js forwards /solve here). The
    // scoring prompt lives here so the iOS worker only forwards the payload.
    if ((path === '/api/gateway/solve' || path === '/api/gateway/search') && request.method === 'POST') {
      if (!PUBLIC_MODEL_ENDPOINTS) {
        return json({ error: OWN_KEY_REQUIRED_MESSAGE, code: 'own_key_required' }, 410);
      }
      const expected = (env.GATEWAY_TOKEN || env.STATS_TOKEN || '').trim();
      const given = (request.headers.get('X-Gateway-Token') || '').trim();
      if (expected && given !== expected) return json({ error: 'unauthorized' }, 401);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
      {
        const access = await loadAccessControl(env);
        const rawVersion = str(body && (body.version || body.appVersion), 30);
        const gateBlock = serverAccessBlock(
          access,
          str(body && (body.installId || body.install_id), 80),
          0,
          normalizeIosVersion(rawVersion),
          'ios'
        );
        if (gateBlock) return json({ error: gateBlock.message, code: gateBlock.code }, 403, { 'X-Solver-Blocked': gateBlock.code });
      }
      if (path === '/api/gateway/search') {
        const query = str(body && body.query, 300);
        if (!query) return json({ error: 'query required' }, 400);
        const found = await searchViaPool(env, query, Math.min(5, Math.max(1, parseInt(body && body.numResults, 10) || 2)), ctx);
        if (found.error) return json({ error: found.error, results: [] }, 200);
        return json(found.data || { results: [] });
      }
      const rawOptions = Array.isArray(body && body.options) ? body.options.map(o => String(o).slice(0, 300)).slice(0, 26) : [];
      const options = cleanGatewayOptions(rawOptions);
      const labeledOptions = gatewayLabeledOptions(rawOptions);
      const promptMap = gatewayPromptOptions(rawOptions).map;
      const promptOptions = promptMap.map(i => options[i]);
      const question = str(body && body.question, 4000);
      const pageText = str(body && body.text, 4000);
      const searchText = str(body && body.searchText, 2500);
      const thinking = str(body && body.thinking, 20);
      if (!question && !pageText) return json({ error: 'question required' }, 400);
      const stepHint = thinking === 'fast'
        ? ' Keep the solution to 1–2 short steps for easy questions, but never skip the calculation.'
        : thinking === 'deep'
          ? ' Be especially thorough: verify the result, domain and every option before answering.'
          : '';
      const system =
        'You are an expert Ukrainian school tutor and a precise quiz solver. The user sends a question extracted from a test web page, ' +
        'plus all visible options in order (there may be MANY options: 8, 10, 12 or more — use indexes up to the full list and letters A–Z for positions 0..25; never stop at A–H or А–Г). Reply with ONE valid JSON object only, no markdown, no text outside JSON. Put "solution" FIRST: ' +
        '{"solution":"step-by-step solution","index":0,"indexes":[0],"letters":["A"],"letter":"A","text":"exact correct answer text","confidence":0.9,"needs_search":false,"search_query":"","explanation":"one short sentence in Ukrainian"}. ' +
        'STEP 1 — Read the question and EVERY option carefully, including signs, exponents, fractions, parentheses, negative numbers, decimal commas and Ukrainian letters. ' +
        'STEP 2 — Write a real solution in "solution" (2–6 short numbered steps; in Ukrainian if the test is Ukrainian; never guess).' + stepHint + ' ' +
        'For math: show the actual calculation — common denominators, exponent rules (aᵐ·aⁿ=aᵐ⁺ⁿ, (aᵐ)ⁿ=aᵐⁿ, a⁻ⁿ=1/aⁿ, (a/b)⁻ⁿ=(b/a)ⁿ), simplification, solving the equation, checking the domain (denominator ≠ 0; reject extraneous roots), then substitute back and verify. Compare every option with your computed result. Checks: 5⁰=1; (−a) even power is positive; (x²−4)/(x−2)=0 has only ONE root x=−2; 0,00072=7,2·10⁻⁴; 45 600=4,56·10⁴. ' +
        'For Ukrainian language: apply the exact rule and check EVERY word in EVERY option. Apostrophe after б, п, в, м, ф, р before я, ю, є, ї (об\'єм, подвір\'я, в\'ялий, бур\'як, комп\'ютер, черв\'як, з\'їсти, під\'їхати, роз\'яснення; NO apostrophe in бюджет, дебют, рюкзак, свято, Святослав, цвях, тьмяний, морквяний, духмяний, різдвяний, дзвякнути). Soft sign ь (більярд, сільський, близько, льон, сьогодні; NOT after ш: дивишся; NOT in шістсот, корінчик, балкончик). Doubled letters (Голландія, імміграція, Аллах, обличчя, стаття, життя, ніччю; NOT in новела, професор, піца, вето, маса, шосе, Одіссей). Watch straight-quote traps: осв"ячений, рив"єра, прем"єра are wrong; check each word separately. ' +
        'For literature/history/facts: identify the exact work/event and verify that similar options are not traps. ' +
        'For English: check tense/time markers, agreement and the whole sentence. Re-read the question and verify EVERY option before finalizing; if the first answer fails verification, correct it before returning JSON. ' +
        'STEP 3 — Choose the final answer. In a multiple-choice test there is always at least one correct option: never answer that none of the options is correct or return empty indexes for an option-based question. index is the 0-based position of the first correct option (-1 only if there are no options / a typed answer is needed); indexes lists ALL correct positions (multiple-select asks for several); letters/letter are A,B,C,D... for positions 0,1,2,3...; text copies the exact correct option text(s), or the typed answer for open questions, joined by " • " if several. For matching tasks use pairs like "1-В. Листя • 2-А. Море" and letters like ["1-В","2-А"]. ' +
        'DEFAULT TO SINGLE CHOICE: unless the question/options explicitly say several answers are correct (e.g. "кілька правильних відповідей", "оберіть усі", "select all", multiple-select/checkboxes), return exactly ONE index (the single best option) in index/indexes — never several/all options just because several look plausible. ' +
        'confidence: 0.98–1.0 only for a fully verified unambiguous answer (never 0.90+ for a guess); 0.70–0.85 when there is any doubt, ambiguity or possible trap; 0.50–0.69 when guessing. Web search is available and encouraged for factual questions (literature, history, dates, names, geography, science facts, quotes, current events): if you are not 100% sure from memory, set needs_search: true with a precise short self-contained search_query — do not leave it empty (never for pure math/grammar calculations). If web search results are provided, use them to verify and correct the answer. ' +
        'For any other task type do your best instead of refusing. Use the page text only to identify the current question.';
      const lines = [];
      if (question) lines.push('Question: ' + question);
      if (promptOptions.length) { lines.push('Options in order:'); promptOptions.forEach((o, i) => lines.push((i + 1) + ') ' + o)); }
      if (searchText) lines.push('\nWeb search results:\n' + searchText);
      else if (pageText) lines.push('\nPage text (context):\n' + pageText);
      lines.push('\nReturn the final JSON only.' + (searchText ? ' needs_search=false now.' : ''));
      const maxTokens = Math.max(900, Math.min(2600, parseInt(body && body.maxTokens, 10) || 1200));
      const gwBody = { messages: [{ role: 'system', content: system }, { role: 'user', content: lines.join('\n') }], max_tokens: maxTokens };
      const routed = await routeLlm(env, gwBody, undefined, ctx);
      if (!routed || routed.error || !routed.content) {
        return json({ error: (routed && routed.error) || 'Сервіс тимчасово недоступний. Спробуйте ще раз.' }, 502, {
          'X-Solver-Provider': 'none', 'X-Solver-Provider-Code': '-1'
        });
      }
      let finalRouted = routed;
      let rawContent = routed.content;
      let gwUsage = routed.usage || {};
      let searched = false;
      try {
        const refined = await autoSearchRefine(env, gwBody, routed.content, ctx, { fallbackQuestion: question, numResults: 3 });
        if (refined && refined.routed) {
          finalRouted = refined.routed;
          rawContent = refined.content;
          gwUsage = accUsage(gwUsage, refined.routed.usage);
          searched = true;
        }
      } catch { /* search refinement must never break solving */ }
      const cands = extractJsonCandidates(rawContent);
      const answer = cands.find(o => o && (o.indexes !== undefined || o.index !== undefined || o.text || o.letter)) || cands[0];
      if (!answer) return json({ error: 'Не вдалося розібрати відповідь. Спробуйте ще раз.' }, 502);
      const letterList = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      const parseIndex = v => (typeof v === 'string' && /^\d+$/.test(v.trim())) ? Number(v.trim()) : v;
      let modelIndexes = [];
      if (Array.isArray(answer.indexes)) {
        modelIndexes = answer.indexes.map(parseIndex).filter(i => Number.isInteger(i) && i >= 0 && i < promptOptions.length);
      }
      if (!modelIndexes.length && answer.index !== undefined) {
        const one = parseIndex(answer.index);
        if (Number.isInteger(one) && one >= 0 && one < promptOptions.length) modelIndexes = [one];
      }
      // Prefer the exact option text if the model copied it (fixes the
      // "letter D but text says B formula" mismatch when model confuses the
      // leading "D =" in a formula with the option label).
      let indexes = [];
      if (promptOptions.length && answer.text) {
        const byText = matchOptionIndexesByText(answer.text, promptOptions);
        if (byText.length) indexes = byText;
      }
      if (!indexes.length && modelIndexes.length) indexes = modelIndexes;
      if (!indexes.length && promptOptions.length) {
        const rawLetters = [];
        if (Array.isArray(answer.letters)) rawLetters.push(...answer.letters);
        if (typeof answer.letter === 'string') rawLetters.push(...answer.letter.split(/[\s,;]+/));
        const fromLetters = [];
        for (const l of rawLetters) {
          const t = String(l || '').trim().toUpperCase();
          if (t.length === 1 && letterList.includes(t)) {
            const li = letterList.indexOf(t);
            if (li >= 0 && li < promptOptions.length) fromLetters.push(li);
          }
        }
        if (fromLetters.length) indexes = [...new Set(fromLetters)].sort((a, b) => a - b);
      }
      indexes = [...new Set(indexes)].sort((a, b) => a - b);
      const multiCue = hasMultipleChoiceCue(question) || hasMultipleChoiceCue(pageText);
      if (indexes.length > 1 && promptOptions.length >= 2 && !multiCue && indexes.length >= promptOptions.length) {
        indexes = [indexes[0]];
      }
      const rawIndexes = indexes.map(i => promptMap[i]).filter(i => Number.isInteger(i));
      const lettersOut = rawIndexes.length ? gatewayLettersForIndexes(rawOptions, rawIndexes, labeledOptions) : [];
      const textOut = rawIndexes.length ? rawIndexes.map(i => options[i]).join(' • ') : (answer.text || '');
      const u = gwUsage || {};
      const code = (KEY_PROVIDERS[finalRouted.provider] && KEY_PROVIDERS[finalRouted.provider].code) || -1;
      return json({
        index: rawIndexes.length ? rawIndexes[0] : -1,
        indexes: rawIndexes,
        letters: lettersOut.length ? lettersOut : ((!rawOptions.length && Array.isArray(answer.letters)) ? answer.letters : []),
        letter: lettersOut.length ? lettersOut.join(', ') : ((!rawOptions.length && answer.letter) ? answer.letter : ''),
        text: textOut,
        confidence: typeof answer.confidence === 'number' ? answer.confidence : 0,
        needs_search: searched ? false : !!answer.needs_search,
        search_query: searched ? '' : (answer.search_query || ''),
        explanation: answer.explanation || '',
        usage: { prompt_tokens: u.prompt_tokens || 0, completion_tokens: u.completion_tokens || 0, total_tokens: u.total_tokens || 0 }
      }, 200, { 'X-Solver-Provider': finalRouted.provider, 'X-Solver-Provider-Code': String(code) });
    }

    if (path === '/event' && request.method === 'POST') {
      if (checkToken(request, env, 'x-stats-token', 'token') !== 'ok') {
        return json({ error: 'unauthorized' }, 401);
      }
      let body;
      try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
      const event = str(body.event, 40);
      const installId = str(body.installId || body.install_id, 80);
      if (!ALLOWED_EVENTS.has(event) || installId.length < 6) {
        return json({ error: 'invalid event' }, 400);
      }
      const device = body.device || {};
      const data = body.data || {};
      const cfCountry = request.headers.get('cf-ipcountry') || (request.cf && request.cf.country) || '';
      const entry = {
        install_id: installId,
        event,
        ts: Date.now(),
        country: str(body.country || cfCountry, 4).toUpperCase(),
        manufacturer: str(device.manufacturer, 40),
        model: str(device.model, 60),
        android: str(device.android, 20),
        app_version: str(device.appVersion || device.app_version, 20),
        mode: str(data.mode, 30),
        duration_ms: typeof data.durationMs === 'number' ? Math.round(data.durationMs) : 0,
        confidence: typeof data.confidence === 'number' ? data.confidence : null,
        search_used: data.searchUsed ? 1 : 0,
        error: str(data.error, 120),
        key_index: typeof data.keyIndex === 'number' ? data.keyIndex : -1,
        question: str(data.question, 400),
        answer_text: str(data.answerText, 300),
        options_json: sanitizeOptions(data.options),
        answer_letter: str(data.answerLetter, 40),
        explanation: str(data.explanation, 240),
        setting_key: str(data.settingKey, 40),
        setting_value: (data.settingKey
          ? str(data.settingValue, 200)
          : JSON.stringify(data.settings || {}).slice(0, 2000)),
        tokens: num(data.tokens),
        prompt_tokens: num(data.promptTokens),
        completion_tokens: num(data.completionTokens),
        options_count: num(data.optionsCount)
      };
      // Test/owner/emulator/browser devices must never enter the public
      // statistics database at all (future events are dropped silently; the
      // app still gets {ok:true} so telemetry stays fire-and-forget).
      if (isInternalDevice(entry.manufacturer, entry.model)) {
        return json({ ok: true, ignored: 'internal' });
      }
      {
        const access = await loadAccessControl(env);
        const evVer = String(entry.app_version || '').trim().toLowerCase();
        const blockedV = (access.control.blockedVersions || []).find(b => {
          const bv = String(b.version || '').trim();
          const bp = normalizeBlockPlatform(b.platform);
          if (isIosVersionValue(evVer)) {
            return bp !== 'android' && normalizeIosVersion(bv) === normalizeIosVersion(evVer);
          }
          if (bp === 'ios' || isIosVersionValue(bv)) return false;
          return bv.toLowerCase() === evVer;
        });
        if (blockedV) return json({ ok: true, ignored: 'version_blocked' });
      }
      const migrateFrom = str(body.migrateFrom || body.migrate_from, 80);
      if (migrateFrom.length >= 6 && migrateFrom !== installId) {
        await migrateInstallId(env, migrateFrom, installId);
      }
      queueEvent(env, entry, ctx);
      if (event === 'install' && !isInternalDevice(entry.manufacturer, entry.model)) {
        await sendTelegram(env,
          'Новая установка Solver\ninstall: ' + installId.slice(0, 6) + '\n' +
          [entry.manufacturer, entry.model].filter(Boolean).join(' ') +
          ' · Android ' + entry.android + ' · v' + entry.app_version);
      }
      return json({ ok: true });
    }

    if (path === '/api/config') {
      const installId = str(url.searchParams.get('installId') || url.searchParams.get('install_id'), 80);
      const vc = url.searchParams.get('vc') || url.searchParams.get('versionCode') || '';
      const vn = url.searchParams.get('vn') || url.searchParams.get('versionName') || url.searchParams.get('appVersion') || '';
      const access = await loadAccessControl(env);
      const platform = normalizeBlockPlatform(url.searchParams.get('platform')) || 'android';
      const decision = accessDecision(access, installId, vc, vn, platform);
      const keys = PUBLIC_MODEL_ENDPOINTS ? await loadAllKeys(env) : [];
      decision.llmGateway = PUBLIC_MODEL_ENDPOINTS && keys.some(k => k.enabled && k.provider !== 'exa');
      decision.searchGateway = PUBLIC_MODEL_ENDPOINTS && keys.some(k => k.enabled && k.provider === 'exa');
      return json(decision);
    }

    if (path === '/api/admin/control' && request.method === 'POST') {
      const gate = await adminGate(request, env);
      if (gate !== 'ok') return json({ error: 'unauthorized' }, 401);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
      const action = str(body.action, 40);
      let keyTestResult = null;
      let keyTests = null;
      try {
        if (action === 'set_min_version') {
          const v = Math.max(1, parseInt(body.minVersionCode, 10) || 1);
          await setControlValue(env, 'min_version_code', String(v));
        } else if (action === 'set_kill_switch') {
          await setControlValue(env, 'kill_switch', body.enabled ? '1' : '0');
        } else if (action === 'set_message') {
          await setControlValue(env, 'gate_message', str(body.message, 500));
        } else if (action === 'set_channel') {
          await setControlValue(env, 'tg_channel_url', str(body.tgChannelUrl, 200));
        } else if (action === 'set_site_password') {
          const pass = str(body.password, 100);
          await setControlValue(env, 'site_password', pass);
          return json({ ok: true, sitePasswordConfigured: !!pass });
        } else if (action === 'block_version' || action === 'unblock_version') {
          const version = str(body.version, 30).trim();
          if (!version) return json({ error: 'version required' }, 400);
          const accessNow = await loadAccessControl(env, true);
          let list = (accessNow.control.blockedVersions || []).slice();
          if (action === 'block_version') {
            const reason = str(body.message != null ? body.message : body.reason, 500).trim();
            let platform = normalizeBlockPlatform(body.platform);
            if (!platform) platform = isIosVersionValue(version) ? 'ios' : 'android';
            list = list.filter(x => String(x.version || '').toLowerCase() !== version.toLowerCase());
            list.push({ version, platform, reason, blockedAt: Date.now() });
          } else {
            list = list.filter(x => String(x.version || '').toLowerCase() !== version.toLowerCase());
          }
          await setControlValue(env, 'blocked_versions', JSON.stringify(list));
        } else if (action === 'test_all_keys') {
          const rows = await loadPoolRows(env, true);
          const tests = [];
          for (let i = 0; i < rows.length; i += 4) {
            const chunk = rows.slice(i, i + 4);
            const res = await Promise.all(chunk.map(async r => ({
              id: r.id, provider: r.provider,
              providerLabel: (KEY_PROVIDERS[r.provider] || {}).label || r.provider,
              label: r.label || '', masked: maskKey(r.api_key),
              test: await testKeyRow(env, r)
            })));
            tests.push(...res);
          }
          keyTests = tests;
        } else if (action === 'reset_all_keys') {
          const rows = await loadPoolRows(env, true);
          for (const r of rows) {
            await patchKeyRow(env, r.id, { cooldown_until: 0, cooldown_reason: '' });
            resetKeyRuntime(r.id);
          }
        } else if (action === 'add_key') {
          const provider = str(body.provider, 20);
          if (!KEY_PROVIDERS[provider]) return json({ error: 'unknown provider' }, 400);
          const raw = String(body.apiKey || '').trim();
          if (!raw) return json({ error: 'apiKey required' }, 400);
          const keys = raw.split(/[\s,]+/).map(s => s.trim()).filter(Boolean).slice(0, 50);
          let added = 0;
          for (const one of keys) {
            if (one.length < 8) continue;
            await addKeyRow(env, provider, str(body.label, 60), one);
            added++;
          }
          if (!added) return json({ error: 'key is too short' }, 400);
          return json({ ok: true, added: added, keyPool: await publicKeyPool(env) });
        } else if (['delete_key', 'toggle_key', 'reset_key', 'test_key'].includes(action)) {
          const id = parseInt(body.id, 10) || 0;
          const rows = await loadAllKeys(env);
          const row = rows.find(r => r.id === id);
          if (!row) return json({ error: 'key not found' }, 404);
          if (action === 'delete_key') {
            await deleteKeyRow(env, id);
          } else if (action === 'toggle_key') {
            await patchKeyRow(env, id, { enabled: body.enabled ? 1 : 0 });
          } else if (action === 'reset_key') {
            await patchKeyRow(env, id, { cooldown_until: 0, cooldown_reason: '' });
            resetKeyRuntime(id);
          } else if (action === 'test_key') {
            keyTestResult = await testKeyRow(env, row);
          }
        } else if (['ban', 'unban', 'set_limit', 'clear'].includes(action)) {
          const installId = await resolveInstallId(env, body.installId);
          if (!installId) return json({ error: 'install not found (use full ID or unique prefix)' }, 400);
          if (action === 'ban') {
            await upsertUserAccess(env, installId, { banned: true, reason: str(body.reason, 300) });
          } else if (action === 'unban') {
            await upsertUserAccess(env, installId, { banned: false, reason: '' });
          } else if (action === 'set_limit') {
            const lim = Math.max(0, parseInt(body.dailyLimit, 10) || 0);
            await upsertUserAccess(env, installId, { dailyLimit: lim });
          } else {
            await deleteUserAccess(env, installId);
          }
        } else {
          return json({ error: 'unknown action' }, 400);
        }
      } catch (e) {
        return json({ error: 'storage unavailable' }, 503);
      }
      return json({
        ok: true, test: keyTestResult, tests: keyTests,
        accessControl: await loadAccessControl(env, true),
        keyPool: await publicKeyPool(env, true)
      });
    }

    if (path === '/api/export') {
      const gate = await adminGate(request, env);
      if (gate !== 'ok') return json({ error: 'unauthorized' }, 401);
      const typeParam = url.searchParams.get('type');
      const type = ['answers', 'events', 'settings'].includes(typeParam) ? typeParam : 'answers';
      const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';
      const days = Math.min(3650, Math.max(0, parseInt(url.searchParams.get('days') || '0', 10) || 0));
      const payload = exportPayload(await loadEvents(env), type, days);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      const fname = 'solver-' + type + '-' + stamp + '.' + format;
      if (format === 'csv' && type === 'answers') {
        return new Response(answersCsv(payload), {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + fname + '"'
          }
        });
      }
      return new Response(JSON.stringify(payload, null, 1), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + fname + '"'
        }
      });
    }

    if (path === '/admin' || path === '/' || path === '/api/summary') {
      const gate = await adminGate(request, env);
      if (gate !== 'ok') {
        if (path === '/api/summary') return json({ error: 'unauthorized' }, 401);
        return new Response(renderLogin(url.searchParams.get('e') === '1'), {
          status: 401,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
        });
      }
      await flushPoolStats(env).catch(() => {});
      const accessControl = await loadAccessControl(env, true);
      const rangeOpts = {
        fromMs: parseTimeParam(url.searchParams.get('from') || url.searchParams.get('fromMs')),
        toMs: parseTimeParam(url.searchParams.get('to') || url.searchParams.get('toMs')),
        bucket: url.searchParams.get('bucket') || 'auto'
      };
      const summary = summarize(await loadEvents(env), rangeOpts, accessControl.control.blockedVersions || []);
      summary.accessControl = accessControl;
      const sitePass = await getSitePassword(env);
      summary.accessControl.control.sitePasswordConfigured = !!sitePass;
      delete summary.accessControl.control.sitePassword;
      summary.providerLimits = await loadProviderLimits(env);
      summary.keyPool = await publicKeyPool(env, true);
      if (path === '/api/summary') return json(summary);
      return new Response(renderDashboard(summary, url.searchParams.get('token') || '', url.searchParams), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
      });
    }

    return json({ error: 'not found' }, 404);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      if (!env.TG_BOT_TOKEN || !env.TG_CHAT_ID) return;
      const events = await loadEvents(env);
      const s = summarize(events, {}, []);
      const y = s.series[s.series.length - 2] || { answers: 0, opens: 0, errors: 0, day: '' };
      await sendTelegram(env,
        'Solver — статистика за вчора (' + y.day + ')\n' +
        'Відповідей: ' + y.answers + ' · запусків: ' + y.opens + ' · помилок: ' + y.errors + '\n' +
        'Усього встановлень: ' + s.totals.installs + ' · активних сьогодні: ' + s.totals.activeToday +
        ' · активних за 7 днів: ' + s.totals.active7d + '\n' +
        'Воронка до першої відповіді: ' + s.funnel.answeredPct + '%');
    })());
  }
};
