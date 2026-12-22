// Solver backend v2 (Cloudflare Worker + D1, free tier).
//
// Routes:
//   POST /event                    collect one analytics event from the app
//   GET  /api/config               gate decision (kill switch, bans, version blocks, premium)
//   POST /api/promo/redeem         activate a one-time premium promo code for an install
//   POST /api/premium/solve        premium server-pool solve (active entitlement only)
//   GET  /api/update               in-app update check (latest active APK release)
//   GET  /api/update/apk/:id       APK download for the in-app installer
//   GET  /admin                    owner dashboard (new SPA)
//   GET  /api/summary              dashboard JSON (alias: /api/admin/overview)
//   GET  /api/export               answers/events/settings export (json/csv)
//   GET  /api/admin/*              dashboard data + owner actions (incl. promo codes)
//   GET  /health
//   POST /api/llm, /api/search, /api/gateway/* -> 410 (BYOK-only)
//
// Deploy: paste this file into a Cloudflare Worker, bind D1 as DB,
// run schema.sql (fresh) or migrations/migration.sql..migration10.sql (existing DB).
// Secrets: ADMIN_TOKEN, STATS_TOKEN, SITE_PASSWORD (optional),
//          TG_BOT_TOKEN / TG_CHAT_ID (optional), GITHUB_TOKEN (optional mirror).
// Without a DB binding it falls back to in-memory storage (local testing only).

const ALLOWED_EVENTS = new Set([
  'install', 'app_open', 'overlay_allowed', 'assistant_started',
  'answer_success', 'answer_error', 'prep_used', 'icon_changed',
  'bubble_color_changed', 'stealth_changed',
  'setting_change', 'settings_snapshot'
]);
const PUBLIC_MODEL_ENDPOINTS = false;
const OWN_KEY_REQUIRED_MESSAGE = 'Solver працює лише на власному API-ключі користувача. Додайте ключ у Налаштуваннях.';
const MAX_APK_BYTES = 80 * 1024 * 1024;
const APK_CHUNK_BYTES = 512 * 1024;
const ARCHIVE_CHUNK_CHARS = 400 * 1024;
const SUMMARY_EVENT_LIMIT = 300000;

function json(obj, status, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }, extraHeaders || {})
  });
}

function htmlResponse(body, status, extraHeaders) {
  return new Response(body, {
    status: status || 200,
    headers: Object.assign({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer'
    }, extraHeaders || {})
  });
}

function str(v, max) {
  return String(v == null ? '' : v).slice(0, max || 120);
}
function num(v) {
  return typeof v === 'number' && isFinite(v) ? v : 0;
}
function boolParam(v, def) {
  if (v === undefined || v === null || v === '') return def;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(s)) return false;
  if (['1', 'true', 'on', 'yes'].includes(s)) return true;
  return def;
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
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ---------- binary helpers (APK chunks, archive snapshots) ----------
function bytesToBase64(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + step));
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}
function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function sha256Hex(bytes) {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------- in-memory storage (no DB binding: local tests only) ----------
function defaultPresets() {
  const t = 1766000000000;
  return [
    { id: 1, kind: 'release', name: 'Що нового', title: 'Solver {version} — що нового', body: 'Що нового у версії {version}:\n• \n\nОновлення вже доступне в застосунку.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 2, kind: 'release', name: 'Багфікс', title: 'Solver {version} — виправлення', body: 'Виправлено:\n• \n\nРекомендуємо оновитися до нової версії.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 3, kind: 'release', name: 'Критичне оновлення', title: 'Важливе оновлення Solver {version}', body: 'Потрібно оновити застосунок:\n• \n\nПісля оновлення Solver працюватиме стабільно.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 4, kind: 'release', name: 'Тільки зміни', title: '', body: '• ', builtin: 1, createdAt: t, updatedAt: t },
    { id: 5, kind: 'block', name: 'Застаріла версія', title: 'Потрібне оновлення', body: 'Ця версія Solver ({version}) застаріла й більше не підтримується. Оновіть застосунок до актуальної версії.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 6, kind: 'block', name: 'Версію заблоковано', title: 'Версію заблоковано', body: 'Версія Solver {version} заблокована адміністратором. Оновіть застосунок, щоб продовжити користуватися.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 7, kind: 'block', name: 'Критична помилка', title: 'Потрібне оновлення', body: 'У версії {version} знайдено критичну помилку. Будь ласка, оновіться до останньої версії.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 8, kind: 'block', name: 'Перехід на нову версію', title: 'Доступне оновлення', body: 'Вийшла нова версія Solver. Оновіть застосунок, щоб отримати виправлення й покращення.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 9, kind: 'gate', name: 'Технічні роботи', title: 'Сервіс тимчасово недоступний', body: 'На Solver зараз проводяться технічні роботи. Спробуйте пізніше.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 10, kind: 'gate', name: 'Сервіс зупинено', title: 'Сервіс тимчасово зупинено', body: 'Сервіс тимчасово зупинено власником. Спробуйте пізніше або слідкуйте за Telegram-каналом.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 11, kind: 'gate', name: 'Застаріла версія', title: 'Потрібне оновлення', body: 'Ви користуєтеся застарілою версією Solver. Оновіть застосунок, щоб продовжити користуватися.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 12, kind: 'ban', name: 'Порушення правил', title: '', body: 'Порушення правил використання Solver.', builtin: 1, createdAt: t, updatedAt: t },
    { id: 13, kind: 'ban', name: 'Підозріла активність', title: '', body: 'Підозріла активність. Зверніться до власника.', builtin: 1, createdAt: t, updatedAt: t }
  ];
}

const memoryStore = {
  events: [],
  control: {
    minVersionCode: 1, killSwitch: false, message: '', killMessage: '', outdatedMessage: '',
    gateTitle: '', showTg: true, allowOutdatedLater: false,
    tgChannelUrl: 'https://t.me/qrewsolver', sitePassword: '', blockedVersions: []
  },
  bans: new Map(),
  presets: defaultPresets(),
  nextPresetId: 100,
  releases: [],
  releaseChunks: new Map(),
  nextReleaseId: 1,
  archiveSnapshots: [],
  archiveChunks: new Map(),
  nextSnapshotId: 1,
  audit: [],
  nextAuditId: 1,
  promoCodes: [],
  nextPromoId: 1,
  premiumEntitlements: new Map(),
  premiumProviders: [],
  nextPremiumProviderId: 1,
  premiumSettings: { globalDailyLimit: 0, legacyFallback: true, updatedAt: 0 },
  premiumUsage: new Map(),
  premiumGlobalDaily: new Map()
};

// ---------- event ingestion (buffered batch writes) ----------
const EVENT_COLUMNS = 'install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index,question,answer_text,tokens,prompt_tokens,completion_tokens,options_count,options_json,answer_letter,explanation,setting_key,setting_value';
const EVENT_LEGACY_COLUMNS = 'install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index,question,answer_text,tokens,prompt_tokens,completion_tokens,options_count';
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
function eventDedupeKey(e) {
  return [e.install_id, e.event, e.ts, e.question || '', e.answer_text || '',
    e.setting_key || '', e.setting_value || '', e.duration_ms || 0, e.tokens || 0].join('\u0001');
}
function dedupeEventBatch(items) {
  const seen = new Set();
  const out = [];
  for (const e of items) {
    const k = eventDedupeKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out;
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
  if (!env.DB) { memoryStore.events.push(e); return; }
  try {
    await env.DB.prepare(
      'INSERT INTO events (' + EVENT_COLUMNS + ') VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(...eventBaseBinds(e),
      e.options_json || '', e.answer_letter || '', e.explanation || '',
      e.setting_key || '', e.setting_value || '').run();
  } catch (_) {
    await env.DB.prepare(
      'INSERT INTO events (' + EVENT_LEGACY_COLUMNS + ') VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(...eventBaseBinds(e)).run();
  }
}
function scheduleEventFlush(env, ctx) {
  if (!env.DB || !eventQueue.length) return;
  if (eventFlushState.inFlight) { eventFlushState.dirty = true; return; }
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
      const rawItems = eventQueue.splice(0, Math.min(eventQueue.length, EVENT_BATCH_MAX));
      const items = dedupeEventBatch(rawItems);
      if (!items.length) continue;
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
        } catch (_) { ok = false; }
      }
      if (!ok) {
        const requeue = items.concat(eventQueue);
        eventQueue.length = 0;
        for (const e of requeue.slice(-EVENT_QUEUE_MAX)) eventQueue.push(e);
        break;
      }
      if (eventQueue.length > EVENT_QUEUE_MAX) eventQueue.splice(0, eventQueue.length - EVENT_QUEUE_MAX);
    }
    eventFlushState.lastAt = Date.now();
  })().finally(() => { if (eventFlushState.inFlight === task) eventFlushState.inFlight = null; });
  eventFlushState.inFlight = task;
  return task;
}
function queueEvent(env, e, ctx) {
  if (!env.DB) { memoryStore.events.push(e); if (memoryStore.events.length > 200000) memoryStore.events.splice(0, memoryStore.events.length - 200000); return; }
  eventQueue.push(e);
  if (eventQueue.length > EVENT_QUEUE_MAX) eventQueue.splice(0, eventQueue.length - EVENT_QUEUE_MAX);
  scheduleEventFlush(env, ctx);
}

async function flushPendingEvents(env) {
  if (!env.DB) return;
  for (let i = 0; i < 3 && (eventQueue.length || eventFlushState.inFlight); i++) {
    if (eventFlushState.inFlight) await eventFlushState.inFlight.catch(() => {});
    if (eventQueue.length) await flushEventQueue(env).catch(() => {});
  }
}

async function loadSummaryEvents(env) {
  if (env.DB) {
    await flushPendingEvents(env);
    const cols = 'install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,tokens,prompt_tokens,completion_tokens,options_count,setting_key,setting_value';
    const { results } = await env.DB.prepare(
      'SELECT ' + cols + ' FROM events ORDER BY ts DESC LIMIT ' + SUMMARY_EVENT_LIMIT
    ).all();
    return results || [];
  }
  return memoryStore.events.slice();
}

async function loadEventsForExport(env) {
  if (env.DB) {
    const { results } = await env.DB.prepare('SELECT * FROM events ORDER BY ts DESC LIMIT 200000').all();
    return results || [];
  }
  return memoryStore.events.slice();
}

// ---------- access control (bans, limits, kill switch, blocked versions) ----------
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
    return arr.map(x => {
      const version = str(x && (x.version || x.v), 30).trim();
      const platform = normalizeBlockPlatform(x && (x.platform || x.os)) || (isIosVersionValue(version) ? 'ios' : 'android');
      const hasAllow = x && Object.prototype.hasOwnProperty.call(x, 'allowLater');
      const blockedAt = num(x && x.blockedAt) || 0;
      return {
        version,
        platform,
        reason: str(x && (x.reason || x.message), 1000),
        title: str(x && x.title, 120),
        showTelegram: x && x.showTelegram === undefined ? true : !!(x && x.showTelegram),
        allowLater: hasAllow ? !!x.allowLater : (platform === 'ios'),
        telegramUrl: str(x && x.telegramUrl, 300),
        enabled: x && x.enabled === undefined ? true : !!(x && x.enabled),
        blockedAt,
        updatedAt: num(x && x.updatedAt) || blockedAt
      };
    }).filter(x => x.version);
  } catch { return []; }
}
function serializeBlockedVersion(b) {
  return {
    version: b.version,
    platform: b.platform,
    reason: b.reason || '',
    title: b.title || '',
    showTelegram: b.showTelegram !== false,
    allowLater: !!b.allowLater,
    telegramUrl: b.telegramUrl || '',
    enabled: b.enabled !== false,
    blockedAt: b.blockedAt || 0,
    updatedAt: b.updatedAt || b.blockedAt || 0
  };
}
function controlFromRows(rows) {
  const ctl = {
    minVersionCode: 1, killSwitch: false, message: '', killMessage: '', outdatedMessage: '',
    gateTitle: '', showTg: true, allowOutdatedLater: false,
    tgChannelUrl: 'https://t.me/qrewsolver', blockedVersions: []
  };
  for (const r of rows || []) {
    if (r.key === 'min_version_code') ctl.minVersionCode = parseInt(r.value || '1', 10) || 1;
    if (r.key === 'kill_switch') ctl.killSwitch = r.value === '1';
    if (r.key === 'gate_message') ctl.message = r.value || '';
    if (r.key === 'kill_message') ctl.killMessage = r.value || '';
    if (r.key === 'outdated_message') ctl.outdatedMessage = r.value || '';
    if (r.key === 'gate_title') ctl.gateTitle = r.value || '';
    if (r.key === 'gate_show_tg') ctl.showTg = r.value !== '0';
    if (r.key === 'gate_allow_later') ctl.allowOutdatedLater = r.value === '1';
    if (r.key === 'tg_channel_url') ctl.tgChannelUrl = r.value || ctl.tgChannelUrl;
    if (r.key === 'blocked_versions') ctl.blockedVersions = parseBlockedVersions(r.value);
  }
  return ctl;
}
let accessCache = { at: 0, value: null };
function invalidateAccessCache() { accessCache = { at: 0, value: null }; }
async function loadAccessControl(env, force) {
  if (!force && accessCache.value && Date.now() - accessCache.at < 5000) return accessCache.value;
  if (env.DB) {
    try {
      const ctlRows = await env.DB.prepare('SELECT key, value FROM control').all();
      const bans = await env.DB.prepare(
        'SELECT install_id, banned, reason, daily_limit, updated_at FROM user_access ORDER BY updated_at DESC LIMIT 2000'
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
    } catch { /* tables may not exist yet */ }
  }
  const ctl = {
    ...memoryStore.control,
    blockedVersions: (memoryStore.control.blockedVersions || []).map(b => ({ ...b }))
  };
  delete ctl.sitePassword;
  const value = {
    control: ctl,
    bans: Array.from(memoryStore.bans.values()).sort((a, b) => b.updatedAt - a.updatedAt)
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
  if (key === 'min_version_code') memoryStore.control.minVersionCode = parseInt(value, 10) || 1;
  if (key === 'kill_switch') memoryStore.control.killSwitch = value === '1';
  if (key === 'gate_message') memoryStore.control.message = value;
  if (key === 'kill_message') memoryStore.control.killMessage = value;
  if (key === 'outdated_message') memoryStore.control.outdatedMessage = value;
  if (key === 'gate_title') memoryStore.control.gateTitle = value;
  if (key === 'gate_show_tg') memoryStore.control.showTg = value !== '0';
  if (key === 'gate_allow_later') memoryStore.control.allowOutdatedLater = value === '1';
  if (key === 'tg_channel_url') memoryStore.control.tgChannelUrl = value;
  if (key === 'site_password') memoryStore.control.sitePassword = value;
  if (key === 'blocked_versions') memoryStore.control.blockedVersions = parseBlockedVersions(value);
}
async function getSitePassword(env) {
  const fromEnv = (env.SITE_PASSWORD || '').trim();
  if (fromEnv) return fromEnv;
  if (env.DB) {
    try {
      const row = await env.DB.prepare("SELECT value FROM control WHERE key = 'site_password'").first();
      if (row && row.value) return String(row.value).trim();
    } catch { /* ignore */ }
  }
  return String(memoryStore.control.sitePassword || '').trim();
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
        banned: patch.banned != null ? patch.banned : !!(existing && existing.banned),
        reason: patch.reason != null ? patch.reason : ((existing && existing.reason) || ''),
        dailyLimit: patch.dailyLimit != null ? patch.dailyLimit : ((existing && existing.daily_limit) || 0)
      };
      await env.DB.prepare(
        'INSERT INTO user_access (install_id, banned, reason, daily_limit, updated_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT(install_id) DO UPDATE SET banned = excluded.banned, reason = excluded.reason, daily_limit = excluded.daily_limit, updated_at = excluded.updated_at'
      ).bind(installId, row.banned ? 1 : 0, row.reason, row.dailyLimit, now).run();
      return row;
    } catch { /* fall through */ }
  }
  const prev = memoryStore.bans.get(installId) || { installId, banned: false, reason: '', dailyLimit: 0, updatedAt: 0 };
  const row = {
    installId,
    banned: patch.banned != null ? patch.banned : prev.banned,
    reason: patch.reason != null ? patch.reason : prev.reason,
    dailyLimit: patch.dailyLimit != null ? patch.dailyLimit : prev.dailyLimit,
    updatedAt: now
  };
  memoryStore.bans.set(installId, row);
  return row;
}
async function deleteUserAccess(env, installId) {
  invalidateAccessCache();
  memoryStore.bans.delete(installId);
  if (env.DB) {
    try { await env.DB.prepare('DELETE FROM user_access WHERE install_id = ?').bind(installId).run(); } catch { /* ignore */ }
  }
}
async function rebuildInstallAggregates(env, ids) {
  if (!env.DB || !ids || !ids.length) return;
  const idsJson = JSON.stringify(ids);
  const idFilter = ' IN (SELECT value FROM json_each(?))';
  const day = expr => sqlLocalDay(sqlKyivLocalMs(expr));
  const stmts = [];
  for (const t of ['install_settings','install_errors','install_versions','install_modes','install_days','install_stats']) {
    stmts.push(env.DB.prepare('DELETE FROM ' + t + ' WHERE install_id' + idFilter).bind(idsJson));
  }
  stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO install_days (
    install_id, day, launches, answers, errors, tokens, tokens_in, tokens_out, tokens_unsplit,
    search_used, duration_sum, duration_count, conf_sum, conf_count
  )
  SELECT e.install_id, ${day('e.ts')} AS day,
    SUM(CASE WHEN e.event IN ('app_open','install') THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTok('e')} ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTokIn('e')} ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTokOut('e')} ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTokUnsplit('e')} ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' AND e.search_used THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN e.duration_ms ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' AND e.confidence IS NOT NULL THEN e.confidence ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' AND e.confidence IS NOT NULL THEN 1 ELSE 0 END)
  FROM events e WHERE e.install_id${idFilter} GROUP BY e.install_id, day`).bind(idsJson));
  stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO install_stats (
    install_id, first_ts, last_ts, first_day, last_day, launches, answers, errors, tokens,
    tokens_in, tokens_out, tokens_unsplit, search_used, duration_sum, duration_count,
    conf_sum, conf_count, has_overlay, has_started, has_answer, meaningful, internal, active_days,
    latest_event_ts, latest_event_id, latest_country, latest_country_ts, latest_manufacturer,
    latest_model, latest_android, latest_app_version, latest_last_mode, latest_last_mode_ts, event_count
  )
  SELECT s.install_id, s.first_ts, s.last_ts, ${day('s.first_ts')}, ${day('s.last_ts')},
    s.launches, s.answers, s.errors, s.tokens, s.tokens_in, s.tokens_out, s.tokens_unsplit,
    s.search_used, s.duration_sum, s.duration_count, s.conf_sum, s.conf_count,
    s.has_overlay, s.has_started, s.has_answer, s.meaningful, s.internal,
    (SELECT COUNT(*) FROM install_days d WHERE d.install_id = s.install_id),
    le.ts, le.id, COALESCE(s.latest_country,''), COALESCE(s.latest_country_ts,0),
    COALESCE(le.manufacturer,''), COALESCE(le.model,''), COALESCE(le.android,''), COALESCE(le.app_version,''),
    COALESCE(s.latest_last_mode,''), COALESCE(s.latest_last_mode_ts,0),
    (SELECT COUNT(*) FROM events e WHERE e.install_id = s.install_id)
  FROM (
    SELECT e.install_id, MIN(e.ts) AS first_ts, MAX(e.ts) AS last_ts,
      SUM(CASE WHEN e.event IN ('app_open','install') THEN 1 ELSE 0 END) AS launches,
      SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END) AS answers,
      SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END) AS errors,
      SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTok('e')} ELSE 0 END) AS tokens,
      SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTokIn('e')} ELSE 0 END) AS tokens_in,
      SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTokOut('e')} ELSE 0 END) AS tokens_out,
      SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTokUnsplit('e')} ELSE 0 END) AS tokens_unsplit,
      SUM(CASE WHEN e.event = 'answer_success' AND e.search_used THEN 1 ELSE 0 END) AS search_used,
      SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN e.duration_ms ELSE 0 END) AS duration_sum,
      SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN 1 ELSE 0 END) AS duration_count,
      SUM(CASE WHEN e.event = 'answer_success' AND e.confidence IS NOT NULL THEN e.confidence ELSE 0 END) AS conf_sum,
      SUM(CASE WHEN e.event = 'answer_success' AND e.confidence IS NOT NULL THEN 1 ELSE 0 END) AS conf_count,
      MAX(CASE WHEN e.event = 'overlay_allowed' THEN 1 ELSE 0 END) AS has_overlay,
      MAX(CASE WHEN e.event = 'assistant_started' THEN 1 ELSE 0 END) AS has_started,
      MAX(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END) AS has_answer,
      MAX(CASE WHEN e.event IN ${sqlMeaningfulIn()} THEN 1 ELSE 0 END) AS meaningful,
      MAX(CASE WHEN ${sqlInternalCondition('e')} THEN 1 ELSE 0 END) AS internal,
      SUBSTR(MAX(CASE WHEN COALESCE(e.country,'') != '' THEN printf('%015d', e.ts) || e.country END), 16) AS latest_country,
      MAX(CASE WHEN COALESCE(e.country,'') != '' THEN e.ts ELSE 0 END) AS latest_country_ts,
      SUBSTR(MAX(CASE WHEN e.event = 'answer_success' AND COALESCE(e.mode,'') != '' THEN printf('%015d', e.ts) || e.mode END), 16) AS latest_last_mode,
      MAX(CASE WHEN e.event = 'answer_success' AND COALESCE(e.mode,'') != '' THEN e.ts ELSE 0 END) AS latest_last_mode_ts
    FROM events e WHERE e.install_id${idFilter} GROUP BY e.install_id
  ) s
  JOIN (
    SELECT install_id, id, ts, manufacturer, model, android, app_version FROM (
      SELECT e.install_id, e.id, e.ts, e.manufacturer, e.model, e.android, e.app_version,
        ROW_NUMBER() OVER (PARTITION BY e.install_id ORDER BY e.ts DESC, e.id DESC) AS rn
      FROM events e WHERE e.install_id${idFilter}
    ) WHERE rn = 1
  ) le ON le.install_id = s.install_id`).bind(idsJson, idsJson));
  stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO install_modes (install_id, mode, answers, errors, duration_sum, duration_count)
  SELECT e.install_id, COALESCE(e.mode,''),
    SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN e.duration_ms ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN 1 ELSE 0 END)
  FROM events e WHERE e.install_id${idFilter} AND e.event IN ('answer_success','answer_error')
  GROUP BY e.install_id, COALESCE(e.mode,'')`).bind(idsJson));
  stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO install_versions (install_id, version, answers, errors, launches, first_ts, last_ts, has_ios, has_android)
  SELECT e.install_id, COALESCE(NULLIF(TRIM(e.app_version),''),'(невідома)'),
    SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END),
    SUM(CASE WHEN e.event IN ('app_open','install') THEN 1 ELSE 0 END),
    MIN(e.ts), MAX(e.ts),
    MAX(CASE WHEN ${sqlIsIosRecord('e')} THEN 1 ELSE 0 END),
    MAX(CASE WHEN ${sqlIsIosRecord('e')} THEN 0 ELSE 1 END)
  FROM events e WHERE e.install_id${idFilter}
  GROUP BY e.install_id, COALESCE(NULLIF(TRIM(e.app_version),''),'(невідома)')`).bind(idsJson));
  stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO install_errors (install_id, error, c)
  SELECT e.install_id, COALESCE(e.error,''), COUNT(*)
  FROM events e WHERE e.install_id${idFilter} AND e.event = 'answer_error'
  GROUP BY e.install_id, COALESCE(e.error,'')`).bind(idsJson));
  stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO install_settings (install_id, setting_key, setting_value, ts)
  SELECT install_id, k, v, ts FROM (
    SELECT install_id, k, v, ts, ROW_NUMBER() OVER (PARTITION BY install_id, k ORDER BY ts DESC, rid DESC) AS rn
    FROM (
      SELECT e.install_id, e.setting_key AS k, COALESCE(e.setting_value,'') AS v, e.ts, e.id AS rid
      FROM events e
      WHERE e.install_id${idFilter} AND e.event = 'setting_change' AND COALESCE(e.setting_key,'') != ''
        AND ${sqlPublicSetting('e.setting_key')}
      UNION ALL
      SELECT e.install_id, j.key AS k,
        CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' WHEN 'null' THEN 'null' ELSE CAST(j.value AS TEXT) END AS v,
        e.ts, e.id AS rid
      FROM events e, json_each(CASE WHEN json_valid(e.setting_value) THEN e.setting_value ELSE '{}' END) j
      WHERE e.install_id${idFilter} AND e.event = 'settings_snapshot' AND COALESCE(e.setting_value,'') != ''
        AND j.key != '' AND ${sqlPublicSetting('j.key')}
    )
  ) WHERE rn = 1`).bind(idsJson, idsJson));
  if (typeof env.DB.batch === 'function') await env.DB.batch(stmts);
  else for (const st of stmts) await st.run();
}

async function migrateInstallId(env, oldId, newId) {
  if (!oldId || !newId || oldId === newId || oldId.length < 6 || newId.length < 6) return;
  if (env.DB) {
    try {
      await flushPendingEvents(env);
      await env.DB.prepare('UPDATE events SET install_id = ? WHERE install_id = ?').bind(newId, oldId).run();
      try { await rebuildInstallAggregates(env, [oldId, newId]); } catch { /* aggregate rebuild is best effort */ }
      const oldRow = await env.DB.prepare('SELECT banned, reason, daily_limit FROM user_access WHERE install_id = ?').bind(oldId).first();
      if (oldRow) {
        const newRow = await env.DB.prepare('SELECT banned, reason, daily_limit FROM user_access WHERE install_id = ?').bind(newId).first();
        if (newRow) {
          await env.DB.prepare('UPDATE user_access SET banned = ?, reason = ?, daily_limit = ?, updated_at = ? WHERE install_id = ?')
            .bind((oldRow.banned || newRow.banned) ? 1 : 0, newRow.reason || oldRow.reason || '', newRow.daily_limit || oldRow.daily_limit || 0, Date.now(), newId).run();
          await env.DB.prepare('DELETE FROM user_access WHERE install_id = ?').bind(oldId).run();
        } else {
          await env.DB.prepare('UPDATE user_access SET install_id = ? WHERE install_id = ?').bind(newId, oldId).run();
        }
      }
    } catch { /* best effort */ }
  } else {
    for (const e of memoryStore.events) if (e.install_id === oldId) e.install_id = newId;
    const oldRow = memoryStore.bans.get(oldId);
    if (oldRow) {
      if (!memoryStore.bans.has(newId)) memoryStore.bans.set(newId, { ...oldRow, installId: newId });
      memoryStore.bans.delete(oldId);
    }
  }
}
async function resolveInstallId(env, token) {
  const wanted = String(token || '').trim();
  if (!wanted) return '';
  if (env.DB) {
    try {
      const exact = await env.DB.prepare('SELECT install_id FROM user_access WHERE install_id = ?').bind(wanted).first();
      if (exact) return wanted;
      const rows = await env.DB.prepare('SELECT DISTINCT install_id FROM events WHERE install_id LIKE ? LIMIT 3').bind(wanted + '%').all();
      const found = (rows.results || []).map(r => r.install_id);
      if (found.length === 1) return found[0];
      if (found.length > 1) return '';
      return wanted.length >= 36 ? wanted : '';
    } catch { /* fall through */ }
  }
  if (memoryStore.bans.has(wanted)) return wanted;
  const fromEvents = [...new Set(memoryStore.events.map(e => e.install_id).filter(id => id && id.startsWith(wanted)))];
  if (fromEvents.length === 1) return fromEvents[0];
  return wanted.length >= 36 ? wanted : '';
}

// ---------- promo codes & premium entitlements ----------
// Codes are one-time, personal and grant `duration_days` of premium access
// (server-pool answers) to the redeeming install_id. App input treats any
// SOLVER-… string as a promo code; provider keys are never sent here.
const PROMO_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const PROMO_PREFIX = 'SOLVER';
const PROMO_DEFAULT_DAYS = 30;
const PROMO_MAX_GENERATE = 100;
const PROMO_MAX_IMPORT = 300;

function normalizePromoCode(raw) {
  return String(raw == null ? '' : raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
}
function formatPromoCode(raw) {
  const norm = normalizePromoCode(raw);
  if (!norm) return '';
  if (norm.startsWith(PROMO_PREFIX)) {
    const body = norm.slice(PROMO_PREFIX.length);
    const groups = body.match(/.{1,4}/g) || [];
    return PROMO_PREFIX + (groups.length ? '-' + groups.join('-') : '');
  }
  return (norm.match(/.{1,4}/g) || []).join('-');
}
function canonicalPromoNorm(raw) {
  let norm = normalizePromoCode(raw);
  if (!norm) return '';
  if (!norm.startsWith(PROMO_PREFIX)) norm = PROMO_PREFIX + norm;
  if (!/^SOLVER[A-Z0-9]{4,32}$/.test(norm)) return '';
  return norm;
}
function randomPromoCodeNorm() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let body = '';
  for (let i = 0; i < bytes.length; i++) body += PROMO_ALPHABET[bytes[i] & 31];
  return PROMO_PREFIX + body;
}
function promoDays(v) {
  const n = parseInt(v, 10);
  if (!isFinite(n) || n <= 0) return PROMO_DEFAULT_DAYS;
  return Math.min(3650, Math.max(1, n));
}
function promoDailyLimit(v) {
  const n = parseInt(v, 10);
  if (!isFinite(n) || n <= 0) return 0;
  return Math.min(100000, n);
}
function promoTotalLimit(v) {
  const n = parseInt(v, 10);
  if (!isFinite(n) || n <= 0) return 0;
  return Math.min(1000000, n);
}
function parsePromoDailySchedule(raw) {
  let items = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return [];
    if (s.charAt(0) === '[') {
      try { items = JSON.parse(s); } catch { return []; }
    } else {
      for (const part of s.split(/[,\s;]+/)) {
        if (!part) continue;
        const m = /^(\d+)\s*[xх*:]\s*(\d+)$/i.exec(part);
        if (!m) return [];
        items.push({ limit: parseInt(m[1], 10), days: parseInt(m[2], 10) });
      }
    }
  }
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const limit = promoDailyLimit(it.limit !== undefined ? it.limit : it.dailyLimit);
    const days = Math.min(3650, Math.max(0, parseInt(it.days, 10) || 0));
    if (limit > 0 && days > 0) out.push({ days, limit });
  }
  return out;
}
function formatPromoDailySchedule(raw) {
  return parsePromoDailySchedule(raw).map(t => t.limit + 'x' + t.days).join(',');
}
function kyivDayIndex(fromMs, toMs) {
  const a = Date.parse(kyivDayKey(fromMs) + 'T00:00:00Z');
  const b = Date.parse(kyivDayKey(toMs) + 'T00:00:00Z');
  if (!isFinite(a) || !isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 86400000));
}
function promoDailyLimitForDay(promo, now, activatedAt) {
  const schedule = parsePromoDailySchedule(promo && promo.dailyLimitSchedule);
  if (!schedule.length) return promoDailyLimit(promo && promo.dailyLimit);
  const start = Number(activatedAt || (promo && promo.usedAt) || 0) || now;
  const dayIdx = kyivDayIndex(start, now);
  let acc = 0;
  for (const tier of schedule) {
    acc += tier.days;
    if (dayIdx < acc) return tier.limit;
  }
  return schedule[schedule.length - 1].limit;
}
function mapPromoRow(r) {
  return {
    id: r.id,
    code: r.code || formatPromoCode(r.code_norm),
    codeNorm: r.code_norm || normalizePromoCode(r.code),
    label: r.label || '',
    source: r.source || '',
    durationDays: r.duration_days || PROMO_DEFAULT_DAYS,
    dailyLimit: r.daily_limit || 0,
    dailyLimitSchedule: formatPromoDailySchedule(r.daily_limit_schedule),
    totalLimit: promoTotalLimit(r.total_limit),
    createdAt: r.created_at || 0,
    usedBy: r.used_by || '',
    usedAt: r.used_at || 0,
    revoked: !!r.revoked
  };
}
function mapEntitlementRow(r) {
  return {
    installId: r.install_id,
    premiumUntil: r.premium_until || 0,
    source: r.source || '',
    codeNorm: r.code_norm || '',
    dailyLimit: r.daily_limit || 0,
    usedTotal: r.used_total || 0,
    updatedAt: r.updated_at || 0
  };
}
async function listPromoCodes(env) {
  if (env.DB) {
    try {
      const { results } = await env.DB.prepare('SELECT * FROM promo_codes ORDER BY id DESC LIMIT 1000').all();
      return (results || []).map(mapPromoRow);
    } catch { /* table may not be migrated yet */ }
  }
  return memoryStore.promoCodes.slice().sort((a, b) => b.id - a.id).map(c => ({ ...c }));
}
async function getPromoByNorm(env, norm) {
  if (!norm) return null;
  if (env.DB) {
    try {
      const row = await env.DB.prepare('SELECT * FROM promo_codes WHERE code_norm = ?').bind(norm).first();
      if (row) return mapPromoRow(row);
      return memoryStore.promoCodes.find(c => c.codeNorm === norm) ? { ...memoryStore.promoCodes.find(c => c.codeNorm === norm) } : null;
    } catch { /* fall through */ }
  }
  const row = memoryStore.promoCodes.find(c => c.codeNorm === norm);
  return row ? { ...row } : null;
}
async function insertPromoCode(env, item) {
  const now = item.createdAt || Date.now();
  const row = {
    code: formatPromoCode(item.norm),
    codeNorm: item.norm,
    label: str(item.label, 80),
    source: str(item.source, 40) || 'admin',
    durationDays: promoDays(item.durationDays),
    dailyLimit: promoDailyLimit(item.dailyLimit),
    dailyLimitSchedule: formatPromoDailySchedule(item.dailyLimitSchedule),
    totalLimit: promoTotalLimit(item.totalLimit),
    createdAt: now,
    usedBy: '',
    usedAt: 0,
    revoked: false
  };
  if (env.DB) {
    try {
      const res = await env.DB.prepare(
        'INSERT INTO promo_codes (code, code_norm, label, source, duration_days, daily_limit, daily_limit_schedule, total_limit, created_at, used_by, used_at, revoked) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, \'\', 0, 0)'
      ).bind(row.code, row.codeNorm, row.label, row.source, row.durationDays, row.dailyLimit, row.dailyLimitSchedule, row.totalLimit, row.createdAt).run();
      const newId = (res && res.meta && res.meta.last_row_id) || 0;
      if (newId) row.id = newId;
      return { row };
    } catch (e) {
      if (/UNIQUE|constraint/i.test(String((e && e.message) || e))) return { duplicate: true };
      // Fall through to memory only if the table is missing (local/not migrated).
      if (!/no such table/i.test(String((e && e.message) || e))) return { error: 'db_error' };
    }
  }
  if (memoryStore.promoCodes.some(c => c.codeNorm === row.codeNorm)) return { duplicate: true };
  const stored = { id: memoryStore.nextPromoId++, ...row };
  memoryStore.promoCodes.push(stored);
  return { row: { ...stored } };
}
async function claimPromoCode(env, norm, installId, now) {
  if (env.DB) {
    try {
      const res = await env.DB.prepare(
        'UPDATE promo_codes SET used_by = ?, used_at = ? WHERE code_norm = ? AND revoked = 0 AND (used_by IS NULL OR used_by = \'\')'
      ).bind(installId, now, norm).run();
      const changes = (res && res.meta && typeof res.meta.changes === 'number') ? res.meta.changes : 0;
      if (changes > 0) return true;
      // If the DB has the row but the update made no changes, it's used/revoked.
      const existing = await env.DB.prepare('SELECT id FROM promo_codes WHERE code_norm = ?').bind(norm).first();
      if (existing) return false;
    } catch { /* fall through to memory if table is absent */ }
  }
  const row = memoryStore.promoCodes.find(c => c.codeNorm === norm);
  if (!row || row.revoked || row.usedBy) return false;
  row.usedBy = installId;
  row.usedAt = now;
  return true;
}
async function getPromoById(env, id) {
  const pid = parseInt(id, 10) || 0;
  if (!pid) return null;
  if (env.DB) {
    try {
      const row = await env.DB.prepare('SELECT * FROM promo_codes WHERE id = ?').bind(pid).first();
      if (row) return mapPromoRow(row);
      const mem = memoryStore.promoCodes.find(c => c.id === pid);
      return mem ? { ...mem } : null;
    } catch { /* fall through */ }
  }
  const mem = memoryStore.promoCodes.find(c => c.id === pid);
  return mem ? { ...mem } : null;
}
async function setPromoRevoked(env, id, revoked) {
  const pid = parseInt(id, 10) || 0;
  if (!pid) return false;
  const flag = revoked ? 1 : 0;
  if (env.DB) {
    try {
      const res = await env.DB.prepare('UPDATE promo_codes SET revoked = ? WHERE id = ?').bind(flag, pid).run();
      const changes = (res && res.meta && typeof res.meta.changes === 'number') ? res.meta.changes : 0;
      const mem = memoryStore.promoCodes.find(c => c.id === pid);
      if (mem) mem.revoked = !!revoked;
      return changes > 0;
    } catch { /* fall through */ }
  }
  const mem = memoryStore.promoCodes.find(c => c.id === pid);
  if (!mem) return false;
  mem.revoked = !!revoked;
  return true;
}
async function setPromoDailyLimit(env, id, dailyLimit, dailyLimitSchedule, totalLimit) {
  const pid = parseInt(id, 10) || 0;
  if (!pid) return false;
  const limit = promoDailyLimit(dailyLimit);
  const schedule = formatPromoDailySchedule(dailyLimitSchedule);
  const total = promoTotalLimit(totalLimit);
  if (env.DB) {
    try {
      const res = await env.DB.prepare(
        'UPDATE promo_codes SET daily_limit = ?, daily_limit_schedule = ?, total_limit = ? WHERE id = ?'
      ).bind(limit, schedule, total, pid).run();
      const changes = (res && res.meta && typeof res.meta.changes === 'number') ? res.meta.changes : 0;
      const mem = memoryStore.promoCodes.find(c => c.id === pid);
      if (mem) { mem.dailyLimit = limit; mem.dailyLimitSchedule = schedule; mem.totalLimit = total; }
      return changes > 0;
    } catch { /* fall through */ }
  }
  const mem = memoryStore.promoCodes.find(c => c.id === pid);
  if (!mem) return false;
  mem.dailyLimit = limit;
  mem.dailyLimitSchedule = schedule;
  mem.totalLimit = total;
  return true;
}
async function getPremiumEntitlement(env, installId) {
  const id = str(installId, 80);
  if (!id) return null;
  if (env.DB) {
    try {
      const row = await env.DB.prepare(
        'SELECT install_id, premium_until, source, code_norm, daily_limit, used_total, updated_at FROM premium_entitlements WHERE install_id = ?'
      ).bind(id).first();
      if (row) return mapEntitlementRow(row);
      const mem = memoryStore.premiumEntitlements.get(id);
      return mem ? { ...mem } : null;
    } catch { /* fall through */ }
  }
  const mem = memoryStore.premiumEntitlements.get(id);
  return mem ? { ...mem } : null;
}
async function grantPremiumDays(env, installId, days, codeNorm, now, dailyLimit, source) {
  const id = str(installId, 80);
  const addDays = promoDays(days);
  const existing = await getPremiumEntitlement(env, id);
  const prevUntil = existing ? (existing.premiumUntil || 0) : 0;
  const base = Math.max(now, prevUntil);
  const premiumUntil = base + addDays * 24 * 60 * 60 * 1000;
  const row = {
    installId: id,
    premiumUntil,
    source: source || 'promo',
    codeNorm: codeNorm || '',
    dailyLimit: promoDailyLimit(dailyLimit),
    usedTotal: 0,
    updatedAt: now
  };
  if (env.DB) {
    try {
      await env.DB.prepare(
        'INSERT INTO premium_entitlements (install_id, premium_until, source, code_norm, daily_limit, used_total, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?) ' +
        'ON CONFLICT(install_id) DO UPDATE SET premium_until = excluded.premium_until, source = excluded.source, code_norm = excluded.code_norm, daily_limit = excluded.daily_limit, used_total = 0, updated_at = excluded.updated_at'
      ).bind(row.installId, row.premiumUntil, row.source, row.codeNorm, row.dailyLimit, row.updatedAt).run();
      memoryStore.premiumEntitlements.set(id, { ...row });
      return { premiumUntil, extended: prevUntil > now, previousUntil: prevUntil };
    } catch { /* fall through */ }
  }
  memoryStore.premiumEntitlements.set(id, { ...row });
  return { premiumUntil, extended: prevUntil > now, previousUntil: prevUntil };
}
async function endPremiumEntitlement(env, installId, now) {
  const id = str(installId, 80);
  if (!id) return false;
  if (env.DB) {
    try {
      const res = await env.DB.prepare('UPDATE premium_entitlements SET premium_until = ?, updated_at = ? WHERE install_id = ?')
        .bind(now, now, id).run();
      const changes = (res && res.meta && typeof res.meta.changes === 'number') ? res.meta.changes : 0;
      memoryStore.premiumEntitlements.delete(id);
      return changes > 0;
    } catch { /* fall through */ }
  }
  return memoryStore.premiumEntitlements.delete(id);
}
async function listPremiumEntitlements(env) {
  if (env.DB) {
    try {
      const { results } = await env.DB.prepare(
        'SELECT install_id, premium_until, source, code_norm, daily_limit, used_total, updated_at FROM premium_entitlements ORDER BY premium_until DESC LIMIT 1000'
      ).all();
      return (results || []).map(mapEntitlementRow);
    } catch { /* fall through */ }
  }
  return Array.from(memoryStore.premiumEntitlements.values()).map(x => ({ ...x })).sort((a, b) => b.premiumUntil - a.premiumUntil);
}
async function isPremiumActiveFor(env, installId, now) {
  const ent = await getPremiumEntitlement(env, installId);
  return !!(ent && ent.premiumUntil > (now || Date.now()));
}

// ---------- premium providers, limits and usage tracking ----------
function maskSecretKey(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  if (k.length <= 8) return '•'.repeat(Math.max(4, k.length));
  return k.slice(0, 4) + '…' + k.slice(-4);
}
function normalizePremiumBaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!/^https:\/\//i.test(s)) return '';
  let p;
  try { p = new URL(s); } catch { return ''; }
  if (p.protocol !== 'https:') return '';
  const host = p.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return '';
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return '';
  const m172 = /^172\.(\d+)\./.exec(host);
  if (m172) {
    const oct = parseInt(m172[1], 10);
    if (oct >= 16 && oct <= 31) return '';
  }
  if (/^\[(::1|fe80:|fc|fd)/i.test(host)) return '';
  let base = (p.origin + p.pathname).replace(/\/+$/g, '');
  base = base.replace(/\/chat\/completions$/i, '').replace(/\/+$/g, '');
  try {
    const bp = new URL(base);
    if (!bp.pathname || bp.pathname === '/') base += '/v1';
  } catch { return ''; }
  return base;
}
function premiumProviderEndpoint(baseUrl) {
  return String(baseUrl || '').replace(/\/+$/g, '') + '/chat/completions';
}
function mapPremiumProviderRow(r) {
  return {
    id: r.id,
    name: r.name || '',
    baseUrl: r.base_url || '',
    model: r.model || '',
    apiKeyMasked: maskSecretKey(r.api_key || ''),
    hasKey: !!(r.api_key || ''),
    vision: r.vision === undefined ? true : !!r.vision,
    enabled: r.enabled === undefined ? true : !!r.enabled,
    priority: r.priority === undefined ? 100 : (r.priority || 0),
    createdAt: r.created_at || 0,
    updatedAt: r.updated_at || 0,
    lastUsedTs: r.last_used_ts || 0,
    lastOkTs: r.last_ok_ts || 0,
    lastErrorTs: r.last_error_ts || 0,
    lastError: r.last_error || '',
    successCount: r.success_count || 0,
    errorCount: r.error_count || 0,
    tokensIn: r.tokens_in || 0,
    tokensOut: r.tokens_out || 0,
    cooldownUntil: r.cooldown_until || 0,
    cooldownReason: r.cooldown_reason || ''
  };
}
async function loadPremiumProviderRows(env) {
  if (env.DB) {
    try {
      const { results } = await env.DB.prepare('SELECT * FROM premium_providers ORDER BY priority ASC, id ASC LIMIT 200').all();
      return (results || []).map(r => ({ ...r }));
    } catch { /* table may not be migrated yet */ }
  }
  return memoryStore.premiumProviders
    .slice()
    .sort((a, b) => (a.priority || 0) - (b.priority || 0) || (a.id || 0) - (b.id || 0))
    .map(r => ({ ...r }));
}
async function listPremiumProviders(env) {
  const rows = await loadPremiumProviderRows(env);
  return rows.map(mapPremiumProviderRow);
}
async function getPremiumProviderRow(env, id) {
  const pid = parseInt(id, 10) || 0;
  if (!pid) return null;
  if (env.DB) {
    try {
      const row = await env.DB.prepare('SELECT * FROM premium_providers WHERE id = ?').bind(pid).first();
      if (row) return { ...row };
      const mem = memoryStore.premiumProviders.find(p => p.id === pid);
      return mem ? { ...mem } : null;
    } catch { /* fall through */ }
  }
  const mem = memoryStore.premiumProviders.find(p => p.id === pid);
  return mem ? { ...mem } : null;
}
async function savePremiumProvider(env, input) {
  const src = input && typeof input === 'object' ? input : {};
  const id = parseInt(src.id, 10) || 0;
  const existing = id ? await getPremiumProviderRow(env, id) : null;
  if (id && !existing) return { error: 'Провайдера не знайдено' };
  const pick = (key, cur) => (Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined ? src[key] : cur);
  const now = Date.now();
  const name = str(pick('name', existing ? existing.name : ''), 80).trim();
  const baseUrl = normalizePremiumBaseUrl(pick('baseUrl', existing ? existing.base_url : ''));
  if (!baseUrl) return { error: 'Вкажіть коректний Base URL, що починається з https://' };
  const model = str(pick('model', existing ? existing.model : ''), 160).trim();
  if (!model) return { error: 'Вкажіть ID моделі' };
  const newKey = str(pick('apiKey', ''), 500).trim();
  if (!existing && !newKey) return { error: 'Вкажіть API-ключ' };
  const apiKey = newKey || (existing ? existing.api_key : '');
  const vision = boolParam(pick('vision', existing ? existing.vision : 1), true) ? 1 : 0;
  const enabled = boolParam(pick('enabled', existing ? existing.enabled : 1), true) ? 1 : 0;
  const prioNum = parseInt(pick('priority', existing ? existing.priority : 100), 10);
  const priority = isFinite(prioNum) ? Math.min(10000, Math.max(0, prioNum)) : 100;
  const row = {
    id,
    name,
    base_url: baseUrl,
    model,
    api_key: apiKey,
    vision,
    enabled,
    priority,
    created_at: existing ? (existing.created_at || now) : now,
    updated_at: now,
    last_used_ts: existing ? (existing.last_used_ts || 0) : 0,
    last_ok_ts: existing ? (existing.last_ok_ts || 0) : 0,
    last_error_ts: existing ? (existing.last_error_ts || 0) : 0,
    last_error: existing ? (existing.last_error || '') : '',
    success_count: existing ? (existing.success_count || 0) : 0,
    error_count: existing ? (existing.error_count || 0) : 0,
    tokens_in: existing ? (existing.tokens_in || 0) : 0,
    tokens_out: existing ? (existing.tokens_out || 0) : 0,
    cooldown_until: 0,
    cooldown_reason: ''
  };
  if (env.DB) {
    try {
      if (existing) {
        await env.DB.prepare(
          'UPDATE premium_providers SET name = ?, base_url = ?, model = ?, api_key = ?, vision = ?, enabled = ?, priority = ?, updated_at = ?, cooldown_until = 0, cooldown_reason = \'\' WHERE id = ?'
        ).bind(name, baseUrl, model, apiKey, vision, enabled, priority, now, existing.id).run();
        row.id = existing.id;
      } else {
        const res = await env.DB.prepare(
          'INSERT INTO premium_providers (name, base_url, model, api_key, vision, enabled, priority, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(name, baseUrl, model, apiKey, vision, enabled, priority, now, now).run();
        row.id = (res && res.meta && res.meta.last_row_id) || 0;
        if (!row.id) {
          const found = await env.DB.prepare('SELECT id FROM premium_providers ORDER BY id DESC LIMIT 1').first();
          row.id = found ? found.id : 0;
        }
      }
      memoryStore.premiumProviders = memoryStore.premiumProviders.filter(p => p.id !== row.id);
      memoryStore.premiumProviders.push({ ...row });
      return { provider: mapPremiumProviderRow(row) };
    } catch (e) {
      return { error: 'Не вдалося зберегти провайдера' };
    }
  }
  if (existing) {
    const idx = memoryStore.premiumProviders.findIndex(p => p.id === existing.id);
    if (idx >= 0) memoryStore.premiumProviders[idx] = { ...row };
  } else {
    row.id = memoryStore.nextPremiumProviderId++;
    memoryStore.premiumProviders.push({ ...row });
  }
  return { provider: mapPremiumProviderRow(row) };
}
async function deletePremiumProvider(env, id) {
  const pid = parseInt(id, 10) || 0;
  if (!pid) return false;
  if (env.DB) {
    try {
      const res = await env.DB.prepare('DELETE FROM premium_providers WHERE id = ?').bind(pid).run();
      const changes = (res && res.meta && typeof res.meta.changes === 'number') ? res.meta.changes : 0;
      memoryStore.premiumProviders = memoryStore.premiumProviders.filter(p => p.id !== pid);
      return changes > 0;
    } catch { /* fall through */ }
  }
  const before = memoryStore.premiumProviders.length;
  memoryStore.premiumProviders = memoryStore.premiumProviders.filter(p => p.id !== pid);
  return memoryStore.premiumProviders.length < before;
}
async function recordPremiumProviderSuccess(env, id, durationMs, usage, now) {
  const pid = parseInt(id, 10) || 0;
  if (!pid) return;
  const tin = (usage && (usage.prompt_tokens || usage.input_tokens)) || 0;
  const tout = (usage && (usage.completion_tokens || usage.output_tokens)) || 0;
  if (env.DB) {
    try {
      await env.DB.prepare(
        'UPDATE premium_providers SET success_count = success_count + 1, last_used_ts = ?, last_ok_ts = ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, cooldown_until = 0, cooldown_reason = \'\' WHERE id = ?'
      ).bind(now, now, tin, tout, pid).run();
    } catch { /* ignore stats errors */ }
  }
  const mem = memoryStore.premiumProviders.find(p => p.id === pid);
  if (mem) {
    mem.success_count = (mem.success_count || 0) + 1;
    mem.last_used_ts = now;
    mem.last_ok_ts = now;
    mem.tokens_in = (mem.tokens_in || 0) + tin;
    mem.tokens_out = (mem.tokens_out || 0) + tout;
    mem.cooldown_until = 0;
    mem.cooldown_reason = '';
  }
}
async function recordPremiumProviderFailure(env, id, reason, cooldownMs, errorText, now) {
  const pid = parseInt(id, 10) || 0;
  if (!pid) return;
  const cdUntil = cooldownMs > 0 ? now + cooldownMs : 0;
  const msg = str(errorText, 240);
  const rsn = str(reason, 40);
  if (env.DB) {
    try {
      await env.DB.prepare(
        'UPDATE premium_providers SET error_count = error_count + 1, last_used_ts = ?, last_error_ts = ?, last_error = ?, ' +
        'cooldown_reason = CASE WHEN ? > cooldown_until THEN ? ELSE cooldown_reason END, ' +
        'cooldown_until = CASE WHEN ? > cooldown_until THEN ? ELSE cooldown_until END WHERE id = ?'
      ).bind(now, now, msg, cdUntil, rsn, cdUntil, cdUntil, pid).run();
    } catch { /* ignore stats errors */ }
  }
  const mem = memoryStore.premiumProviders.find(p => p.id === pid);
  if (mem) {
    mem.error_count = (mem.error_count || 0) + 1;
    mem.last_used_ts = now;
    mem.last_error_ts = now;
    mem.last_error = msg;
    if (cdUntil > (mem.cooldown_until || 0)) {
      mem.cooldown_until = cdUntil;
      mem.cooldown_reason = rsn;
    }
  }
}
function mapPremiumSettings(r) {
  const row = r || {};
  return {
    globalDailyLimit: promoDailyLimit(row.global_daily_limit),
    legacyFallback: row.legacy_fallback === undefined ? true : !!row.legacy_fallback,
    updatedAt: row.updated_at || 0
  };
}
async function getPremiumSettings(env) {
  if (env.DB) {
    try {
      const row = await env.DB.prepare('SELECT global_daily_limit, legacy_fallback, updated_at FROM premium_settings WHERE id = 1').first();
      if (row) return mapPremiumSettings(row);
      return { globalDailyLimit: 0, legacyFallback: true, updatedAt: 0 };
    } catch { /* table may not be migrated yet */ }
  }
  return { ...memoryStore.premiumSettings };
}
async function savePremiumSettings(env, patch) {
  const cur = await getPremiumSettings(env);
  const src = patch && typeof patch === 'object' ? patch : {};
  const next = {
    globalDailyLimit: src.globalDailyLimit !== undefined ? promoDailyLimit(src.globalDailyLimit) : cur.globalDailyLimit,
    legacyFallback: src.legacyFallback !== undefined ? boolParam(src.legacyFallback, cur.legacyFallback) : cur.legacyFallback,
    updatedAt: Date.now()
  };
  if (env.DB) {
    try {
      await env.DB.prepare(
        'INSERT INTO premium_settings (id, global_daily_limit, legacy_fallback, updated_at) VALUES (1, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET global_daily_limit = excluded.global_daily_limit, legacy_fallback = excluded.legacy_fallback, updated_at = excluded.updated_at'
      ).bind(next.globalDailyLimit, next.legacyFallback ? 1 : 0, next.updatedAt).run();
      memoryStore.premiumSettings = { ...next };
      return next;
    } catch { /* fall through */ }
  }
  memoryStore.premiumSettings = { ...next };
  return next;
}
function premiumUsageKey(installId, day) { return installId + '|' + day; }
async function reservePremiumUsage(env, opts) {
  const installId = str(opts && opts.installId, 80);
  const codeNorm = str(opts && opts.codeNorm, 80);
  const day = str(opts && opts.day, 20) || kyivDayKey(Date.now());
  const now = (opts && opts.now) || Date.now();
  const limit = promoDailyLimit(opts && opts.limit);
  const globalLimit = promoDailyLimit(opts && opts.globalLimit);
  const totalLimit = promoTotalLimit(opts && opts.totalLimit);
  if (env.DB) {
    try {
      await env.DB.prepare(
        'INSERT INTO premium_global_daily (day, requests, updated_at) VALUES (?, 0, ?) ON CONFLICT(day) DO NOTHING'
      ).bind(day, now).run();
      if (globalLimit > 0) {
        const gres = await env.DB.prepare(
          'UPDATE premium_global_daily SET requests = requests + 1, updated_at = ? WHERE day = ? AND requests < ?'
        ).bind(now, day, globalLimit).run();
        const gchanges = (gres && gres.meta && typeof gres.meta.changes === 'number') ? gres.meta.changes : 0;
        if (gchanges <= 0) return { ok: false, reason: 'global_limit', limit: globalLimit };
      } else {
        await env.DB.prepare('UPDATE premium_global_daily SET requests = requests + 1, updated_at = ? WHERE day = ?')
          .bind(now, day).run();
      }
      let ires;
      if (limit > 0) {
        ires = await env.DB.prepare(
          'INSERT INTO premium_usage (install_id, day, code_norm, requests, last_ts) VALUES (?, ?, ?, 1, ?) ' +
          'ON CONFLICT(install_id, day) DO UPDATE SET requests = requests + 1, code_norm = excluded.code_norm, last_ts = excluded.last_ts ' +
          'WHERE premium_usage.requests < ?'
        ).bind(installId, day, codeNorm, now, limit).run();
      } else {
        ires = await env.DB.prepare(
          'INSERT INTO premium_usage (install_id, day, code_norm, requests, last_ts) VALUES (?, ?, ?, 1, ?) ' +
          'ON CONFLICT(install_id, day) DO UPDATE SET requests = requests + 1, code_norm = excluded.code_norm, last_ts = excluded.last_ts'
        ).bind(installId, day, codeNorm, now).run();
      }
      const ichanges = (ires && ires.meta && typeof ires.meta.changes === 'number') ? ires.meta.changes : 0;
      if (ichanges <= 0) {
        try {
          await env.DB.prepare(
            'UPDATE premium_global_daily SET requests = CASE WHEN requests > 0 THEN requests - 1 ELSE 0 END, updated_at = ? WHERE day = ?'
          ).bind(now, day).run();
        } catch { /* ignore rollback error */ }
        return { ok: false, reason: 'daily_limit', limit };
      }
      if (totalLimit > 0) {
        const tres = await env.DB.prepare(
          'UPDATE premium_entitlements SET used_total = used_total + 1 WHERE install_id = ? AND used_total < ?'
        ).bind(installId, totalLimit).run();
        const tchanges = (tres && tres.meta && typeof tres.meta.changes === 'number') ? tres.meta.changes : 0;
        if (tchanges <= 0) {
          try {
            await env.DB.prepare(
              'UPDATE premium_usage SET requests = CASE WHEN requests > 0 THEN requests - 1 ELSE 0 END WHERE install_id = ? AND day = ?'
            ).bind(installId, day).run();
          } catch { /* ignore rollback error */ }
          try {
            await env.DB.prepare(
              'UPDATE premium_global_daily SET requests = CASE WHEN requests > 0 THEN requests - 1 ELSE 0 END, updated_at = ? WHERE day = ?'
            ).bind(now, day).run();
          } catch { /* ignore rollback error */ }
          return { ok: false, reason: 'total_limit', limit: totalLimit };
        }
      }
      return { ok: true, limit, totalLimit };
    } catch {
      // Never break premium answers because usage bookkeeping failed.
      return { ok: true, skipped: true, limit, totalLimit };
    }
  }
  const g = memoryStore.premiumGlobalDaily.get(day) || 0;
  if (globalLimit > 0 && g >= globalLimit) return { ok: false, reason: 'global_limit', limit: globalLimit };
  const key = premiumUsageKey(installId, day);
  let u = memoryStore.premiumUsage.get(key);
  const used = u ? (u.requests || 0) : 0;
  if (limit > 0 && used >= limit) return { ok: false, reason: 'daily_limit', limit };
  const ent = memoryStore.premiumEntitlements.get(installId);
  const usedTotal = ent ? (ent.usedTotal || 0) : 0;
  if (totalLimit > 0 && usedTotal >= totalLimit) return { ok: false, reason: 'total_limit', limit: totalLimit };
  if (!u) {
    u = {
      installId, day, codeNorm,
      requests: 0, success: 0, errors: 0,
      tokensIn: 0, tokensOut: 0, durationSum: 0, durationCount: 0,
      lastTs: 0, lastProvider: '', lastModel: ''
    };
    memoryStore.premiumUsage.set(key, u);
  }
  u.requests++;
  u.codeNorm = codeNorm;
  u.lastTs = now;
  memoryStore.premiumGlobalDaily.set(day, g + 1);
  if (totalLimit > 0 && ent) ent.usedTotal = usedTotal + 1;
  return { ok: true, limit, totalLimit };
}
async function recordPremiumUsageResult(env, opts) {
  const installId = str(opts && opts.installId, 80);
  const day = str(opts && opts.day, 20);
  if (!installId || !day) return;
  const now = (opts && opts.now) || Date.now();
  const ok = !!(opts && opts.ok);
  const tin = Math.max(0, parseInt(opts && opts.tokensIn, 10) || 0);
  const tout = Math.max(0, parseInt(opts && opts.tokensOut, 10) || 0);
  const dur = Math.max(0, parseInt(opts && opts.durationMs, 10) || 0);
  const provider = str(opts && opts.provider, 80);
  const model = str(opts && opts.model, 120);
  if (env.DB) {
    try {
      await env.DB.prepare(
        'UPDATE premium_usage SET success = success + ?, errors = errors + ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, duration_sum = duration_sum + ?, duration_count = duration_count + 1, ' +
        'last_provider = CASE WHEN ? != \'\' THEN ? ELSE last_provider END, ' +
        'last_model = CASE WHEN ? != \'\' THEN ? ELSE last_model END, last_ts = ? WHERE install_id = ? AND day = ?'
      ).bind(ok ? 1 : 0, ok ? 0 : 1, tin, tout, dur, provider, provider, model, model, now, installId, day).run();
    } catch { /* ignore stats errors */ }
  }
  const u = memoryStore.premiumUsage.get(premiumUsageKey(installId, day));
  if (!u) return;
  if (ok) u.success++; else u.errors++;
  u.tokensIn += tin;
  u.tokensOut += tout;
  u.durationSum += dur;
  u.durationCount += 1;
  if (provider) u.lastProvider = provider;
  if (model) u.lastModel = model;
  u.lastTs = now;
}
async function loadPremiumUsageSummary(env, day) {
  const today = day || kyivDayKey(Date.now());
  if (env.DB) {
    try {
      const dailyRes = await env.DB.prepare(
        'SELECT day, SUM(requests) AS requests, SUM(success) AS success, SUM(errors) AS errors, SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, COUNT(DISTINCT install_id) AS users FROM premium_usage GROUP BY day ORDER BY day DESC LIMIT 30'
      ).all();
      const daily = (dailyRes.results || []).map(r => ({
        day: r.day,
        requests: r.requests || 0,
        success: r.success || 0,
        errors: r.errors || 0,
        tokens: (r.tokens_in || 0) + (r.tokens_out || 0),
        users: r.users || 0
      }));
      const totRes = await env.DB.prepare(
        'SELECT COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(success),0) AS success, COALESCE(SUM(errors),0) AS errors, COALESCE(SUM(tokens_in),0) AS tokens_in, COALESCE(SUM(tokens_out),0) AS tokens_out FROM premium_usage'
      ).first();
      const todayRes = await env.DB.prepare(
        'SELECT COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(success),0) AS success, COALESCE(SUM(errors),0) AS errors, COALESCE(SUM(tokens_in),0) AS tokens_in, COALESCE(SUM(tokens_out),0) AS tokens_out, COUNT(DISTINCT install_id) AS users FROM premium_usage WHERE day = ?'
      ).bind(today).first();
      const codeRes = await env.DB.prepare(
        'SELECT code_norm, SUM(requests) AS requests, COUNT(DISTINCT install_id) AS users FROM premium_usage WHERE day = ? GROUP BY code_norm'
      ).bind(today).all();
      const instRes = await env.DB.prepare(
        'SELECT p.install_id AS install_id, SUM(p.requests) AS requests, SUM(p.success) AS success, SUM(p.errors) AS errors, ' +
        'SUM(p.tokens_in) AS tokens_in, SUM(p.tokens_out) AS tokens_out, SUM(p.duration_sum) AS duration_sum, SUM(p.duration_count) AS duration_count, ' +
        'MAX(p.last_ts) AS last_ts, SUM(CASE WHEN p.day = ? THEN p.requests ELSE 0 END) AS requests_today, ' +
        '(SELECT code_norm FROM premium_usage x WHERE x.install_id = p.install_id ORDER BY x.day DESC LIMIT 1) AS code_norm, ' +
        '(SELECT last_provider FROM premium_usage x WHERE x.install_id = p.install_id ORDER BY x.day DESC LIMIT 1) AS last_provider, ' +
        '(SELECT last_model FROM premium_usage x WHERE x.install_id = p.install_id ORDER BY x.day DESC LIMIT 1) AS last_model ' +
        'FROM premium_usage p GROUP BY p.install_id ORDER BY last_ts DESC LIMIT 300'
      ).bind(today).all();
      let globalToday = 0;
      try {
        const gr = await env.DB.prepare('SELECT requests FROM premium_global_daily WHERE day = ?').bind(today).first();
        globalToday = gr ? (gr.requests || 0) : 0;
      } catch { globalToday = 0; }
      const installs = (instRes.results || []).map(r => ({
        installId: r.install_id,
        codeNorm: r.code_norm || '',
        requestsToday: r.requests_today || 0,
        requests: r.requests || 0,
        success: r.success || 0,
        errors: r.errors || 0,
        tokens: (r.tokens_in || 0) + (r.tokens_out || 0),
        avgMs: (r.duration_count || 0) > 0 ? Math.round((r.duration_sum || 0) / r.duration_count) : 0,
        lastTs: r.last_ts || 0,
        lastProvider: r.last_provider || '',
        lastModel: r.last_model || ''
      }));
      const codeToday = (codeRes.results || []).map(r => ({
        codeNorm: r.code_norm || '',
        requests: r.requests || 0,
        users: r.users || 0
      }));
      return {
        day: today,
        daily,
        installs,
        codeToday,
        totals: {
          requests: totRes ? (totRes.requests || 0) : 0,
          success: totRes ? (totRes.success || 0) : 0,
          errors: totRes ? (totRes.errors || 0) : 0,
          tokens: totRes ? ((totRes.tokens_in || 0) + (totRes.tokens_out || 0)) : 0,
          requestsToday: todayRes ? (todayRes.requests || 0) : 0,
          usersToday: todayRes ? (todayRes.users || 0) : 0,
          globalToday: Math.max(globalToday, todayRes ? (todayRes.requests || 0) : 0)
        }
      };
    } catch { /* fall through to memory */ }
  }
  const usageRows = Array.from(memoryStore.premiumUsage.values());
  const dailyMap = new Map();
  const codeMap = new Map();
  const instMap = new Map();
  let totRequests = 0, totSuccess = 0, totErrors = 0, totTokens = 0;
  let todayRequests = 0, todayUsersSet = new Set();
  for (const row of usageRows) {
    const tokens = (row.tokensIn || 0) + (row.tokensOut || 0);
    totRequests += row.requests || 0;
    totSuccess += row.success || 0;
    totErrors += row.errors || 0;
    totTokens += tokens;
    const d = dailyMap.get(row.day) || { day: row.day, requests: 0, success: 0, errors: 0, tokens: 0, users: new Set() };
    d.requests += row.requests || 0;
    d.success += row.success || 0;
    d.errors += row.errors || 0;
    d.tokens += tokens;
    d.users.add(row.installId);
    dailyMap.set(row.day, d);
    if (row.day === today) {
      todayRequests += row.requests || 0;
      todayUsersSet.add(row.installId);
      const c = codeMap.get(row.codeNorm || '') || { codeNorm: row.codeNorm || '', requests: 0, usersSet: new Set() };
      c.requests += row.requests || 0;
      c.usersSet.add(row.installId);
      codeMap.set(row.codeNorm || '', c);
    }
    let inst = instMap.get(row.installId);
    if (!inst) {
      inst = {
        installId: row.installId, codeNorm: row.codeNorm || '', requestsToday: 0, requests: 0,
        success: 0, errors: 0, tokens: 0, durationSum: 0, durationCount: 0,
        lastTs: 0, lastProvider: row.lastProvider || '', lastModel: row.lastModel || '', lastDay: ''
      };
      instMap.set(row.installId, inst);
    }
    inst.requests += row.requests || 0;
    inst.success += row.success || 0;
    inst.errors += row.errors || 0;
    inst.tokens += tokens;
    inst.durationSum += row.durationSum || 0;
    inst.durationCount += row.durationCount || 0;
    inst.lastTs = Math.max(inst.lastTs || 0, row.lastTs || 0);
    if ((row.day || '') >= (inst.lastDay || '')) {
      inst.lastDay = row.day || '';
      inst.codeNorm = row.codeNorm || inst.codeNorm;
      inst.lastProvider = row.lastProvider || inst.lastProvider;
      inst.lastModel = row.lastModel || inst.lastModel;
    }
    if (row.day === today) inst.requestsToday += row.requests || 0;
  }
  const daily = Array.from(dailyMap.values())
    .map(d => ({ day: d.day, requests: d.requests, success: d.success, errors: d.errors, tokens: d.tokens, users: d.users.size }))
    .sort((a, b) => (a.day < b.day ? 1 : -1))
    .slice(0, 30);
  const installs = Array.from(instMap.values())
    .sort((a, b) => (b.lastTs || 0) - (a.lastTs || 0))
    .slice(0, 300)
    .map(i => ({
      installId: i.installId,
      codeNorm: i.codeNorm,
      requestsToday: i.requestsToday,
      requests: i.requests,
      success: i.success,
      errors: i.errors,
      tokens: i.tokens,
      avgMs: i.durationCount > 0 ? Math.round(i.durationSum / i.durationCount) : 0,
      lastTs: i.lastTs,
      lastProvider: i.lastProvider,
      lastModel: i.lastModel
    }));
  const globalToday = Math.max(memoryStore.premiumGlobalDaily.get(today) || 0, todayRequests);
  return {
    day: today,
    daily,
    installs,
    codeToday: Array.from(codeMap.values()).map(c => ({ codeNorm: c.codeNorm, requests: c.requests, users: c.usersSet.size })),
    totals: {
      requests: totRequests, success: totSuccess, errors: totErrors, tokens: totTokens,
      requestsToday: todayRequests, usersToday: todayUsersSet.size, globalToday
    }
  };
}

// ---------- presets ----------
function mapPresetRow(r) {
  return {
    id: r.id, kind: r.kind, name: r.name, title: r.title || '', body: r.body || '',
    builtin: !!r.builtin, createdAt: r.created_at || 0, updatedAt: r.updated_at || 0
  };
}
async function loadPresets(env, kind) {
  if (env.DB) {
    try {
      const sql = kind
        ? 'SELECT * FROM presets WHERE kind = ? ORDER BY builtin DESC, name COLLATE NOCASE'
        : 'SELECT * FROM presets ORDER BY kind, builtin DESC, name COLLATE NOCASE';
      const stmt = kind ? env.DB.prepare(sql).bind(kind) : env.DB.prepare(sql);
      const { results } = await stmt.all();
      if (results && results.length) return results.map(mapPresetRow);
      if (results && results.length === 0) {
        // Table exists but was emptied: keep the dashboard usable with built-ins.
        const defs = defaultPresets();
        return kind ? defs.filter(p => p.kind === kind) : defs;
      }
    } catch { /* table not migrated yet */ }
  }
  let list = memoryStore.presets.slice();
  if (kind) list = list.filter(p => p.kind === kind);
  return list.slice().sort((a, b) => (b.builtin ? 1 : 0) - (a.builtin ? 1 : 0) || a.name.localeCompare(b.name, 'uk'));
}
async function savePreset(env, input) {
  const kind = str(input.kind, 20);
  if (!['release', 'block', 'gate', 'ban'].includes(kind)) return { error: 'invalid preset kind' };
  const name = str(input.name, 80).trim();
  if (!name) return { error: 'preset name required' };
  const title = str(input.title, 200);
  const body = str(input.body, 4000);
  const now = Date.now();
  if (env.DB) {
    try {
      const existing = await env.DB.prepare('SELECT id FROM presets WHERE kind = ? AND name = ?').bind(kind, name).first();
      if (existing) {
        await env.DB.prepare('UPDATE presets SET title = ?, body = ?, updated_at = ? WHERE id = ?').bind(title, body, now, existing.id).run();
        const row = await env.DB.prepare('SELECT * FROM presets WHERE id = ?').bind(existing.id).first();
        return { preset: mapPresetRow(row) };
      }
      const res = await env.DB.prepare(
        'INSERT INTO presets (kind, name, title, body, builtin, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)'
      ).bind(kind, name, title, body, now, now).run();
      const id = (res.meta && res.meta.last_row_id) || 0;
      return { preset: { id, kind, name, title, body, builtin: false, createdAt: now, updatedAt: now } };
    } catch { /* fall through */ }
  }
  const existing = memoryStore.presets.find(p => p.kind === kind && p.name === name);
  if (existing) {
    existing.title = title; existing.body = body; existing.updatedAt = now;
    return { preset: { ...existing } };
  }
  const preset = { id: memoryStore.nextPresetId++, kind, name, title, body, builtin: 0, createdAt: now, updatedAt: now };
  memoryStore.presets.push(preset);
  return { preset: { ...preset } };
}
async function deletePreset(env, id) {
  const pid = parseInt(id, 10) || 0;
  if (!pid) return false;
  if (env.DB) {
    try { await env.DB.prepare('DELETE FROM presets WHERE id = ?').bind(pid).run(); return true; } catch { /* fall through */ }
  }
  const i = memoryStore.presets.findIndex(p => p.id === pid);
  if (i >= 0) { memoryStore.presets.splice(i, 1); return true; }
  return false;
}

// ---------- audit log ----------
async function logAction(env, action, target, summary) {
  const entry = { ts: Date.now(), action: str(action, 60), target: str(target, 120), summary: str(summary, 400) };
  if (env.DB) {
    try {
      await env.DB.prepare('INSERT INTO admin_actions (ts, action, target, summary) VALUES (?, ?, ?, ?)')
        .bind(entry.ts, entry.action, entry.target, entry.summary).run();
      return;
    } catch { /* table may not exist yet */ }
  }
  memoryStore.audit.unshift({ id: memoryStore.nextAuditId++, ...entry });
  if (memoryStore.audit.length > 300) memoryStore.audit.length = 300;
}
async function loadAudit(env, limit) {
  const lim = Math.min(200, Math.max(1, limit || 60));
  if (env.DB) {
    try {
      const { results } = await env.DB.prepare('SELECT * FROM admin_actions ORDER BY ts DESC LIMIT ?').bind(lim).all();
      return (results || []).map(r => ({ id: r.id, ts: r.ts, action: r.action, target: r.target || '', summary: r.summary || '' }));
    } catch { /* ignore */ }
  }
  return memoryStore.audit.slice(0, lim).map(x => ({ ...x }));
}

// ---------- devices / Kyiv time ----------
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
const INTERNAL_LIKE_PATTERNS = [
  '%24116raccg%', '%sdk_gphone%', '%emulator%', '%android sdk built for%', '%android-x86_64%',
  '%generic_x86%', '%vbox86%', '%goldfish%', '%ranchu%', '%aosp on ia%', '%web (safari)%', '%android (browser)%'
];
function isInternalDevice(manufacturer, model) {
  return INTERNAL_DEVICE_RE.test(String(manufacturer || '') + ' ' + String(model || ''));
}
// Placeholder ids are not real devices: the iOS userscript falls back to
// 'ios-unknown' when localStorage is unavailable, and a few clients send an
// empty/undefined id. Counting them as one user inflates every user metric.
const PLACEHOLDER_INSTALL_IDS = ['ios-unknown', 'unknown', 'null', 'undefined', 'ios-null', 'ios-undefined'];
function isPlaceholderInstallId(id) {
  const s = String(id == null ? '' : id).trim().toLowerCase();
  return !s || PLACEHOLDER_INSTALL_IDS.includes(s);
}
function sqlPlaceholderInstallIds() {
  return PLACEHOLDER_INSTALL_IDS.map(v => sqlQuote(v)).join(',');
}
function internalInstallIds(events) {
  const ids = new Set();
  for (const e of events || []) {
    if (!e.install_id) continue;
    if (isPlaceholderInstallId(e.install_id) || isInternalDevice(e.manufacturer, e.model)) ids.add(e.install_id);
  }
  return ids;
}
function sqlNotInternal(alias) {
  const expr = "LOWER(COALESCE(" + alias + ".manufacturer,'') || ' ' || COALESCE(" + alias + ".model,''))";
  return INTERNAL_LIKE_PATTERNS.map(p => " AND " + expr + " NOT LIKE '" + p + "'").join('') +
    " AND LOWER(COALESCE(" + alias + ".install_id,'')) NOT IN (" + sqlPlaceholderInstallIds() + ")";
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
  } catch { /* fallback */ }
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return p(d.getUTCDate()) + '.' + p(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear() + ' ' +
    p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds()) + ' UTC';
}
// Europe/Kyiv is UTC+2 in winter and UTC+3 during DST: last Sunday of March
// 01:00 UTC .. last Sunday of October 01:00 UTC (same rule as the SQL helpers).
function kyivOffsetMinutes(ms) {
  const y = new Date(ms).getUTCFullYear();
  const mar31 = Date.UTC(y, 2, 31), oct31 = Date.UTC(y, 9, 31);
  const start = mar31 - new Date(mar31).getUTCDay() * 86400000 + 3600000;
  const end = oct31 - new Date(oct31).getUTCDay() * 86400000 + 3600000;
  return ms >= start && ms < end ? 180 : 120;
}
function kyivDate(ms) { return new Date(ms + kyivOffsetMinutes(ms) * 60000); }
function kyivDayKey(ms) { return kyivDate(ms).toISOString().slice(0, 10); }
function kyivHour(ms) { return kyivDate(ms).getUTCHours(); }
function fmtKyivBucket(ts, bucketMs) {
  const d = kyivDate(ts);
  const p = n => String(n).padStart(2, '0');
  const date = p(d.getUTCDate()) + '.' + p(d.getUTCMonth() + 1);
  const time = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  if (bucketMs <= 60000) return date + ' ' + time + ':' + p(d.getUTCSeconds());
  if (bucketMs <= 3600000) return date + ' ' + time;
  return date + '.' + d.getUTCFullYear();
}
function platformOfRecord(r) {
  const v = String(r.app_version || '').trim().toLowerCase();
  if (isIosVersionValue(v) || String(r.mode || '').toUpperCase() === 'IOS' || String(r.manufacturer || '').toLowerCase() === 'apple') return 'ios';
  return 'android';
}
function platformOfUser(u) {
  if (!u) return 'android';
  if (String(u.manufacturer || '').toLowerCase() === 'apple' || isIosVersionValue(u.appVersion) || String(u.lastMode || '').toUpperCase() === 'IOS') return 'ios';
  return 'android';
}

// ---------- version compare / APK metadata ----------
function parseVersionParts(raw) {
  return String(raw || '').trim().replace(/^[vV]/, '').split(/[._-]/)
    .map(p => parseInt(p.replace(/[^0-9].*$/, ''), 10) || 0);
}
function compareVersions(a, b) {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const av = pa[i] || 0;
    const bv = pb[i] || 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  return 0;
}
async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('no DecompressionStream');
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}
function readZipEntry(apk, wantedName) {
  const dv = new DataView(apk.buffer, apk.byteOffset, apk.byteLength);
  let eocd = -1;
  for (let i = apk.length - 22; i >= Math.max(0, apk.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const total = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  for (let i = 0; i < total; i++) {
    if (off + 46 > apk.length || dv.getUint32(off, true) !== 0x02014b50) return null;
    const method = dv.getUint16(off + 10, true);
    const csize = dv.getUint32(off + 20, true);
    const nlen = dv.getUint16(off + 28, true);
    const elen = dv.getUint16(off + 30, true);
    const clen = dv.getUint16(off + 32, true);
    const lho = dv.getUint32(off + 42, true);
    const name = new TextDecoder().decode(apk.subarray(off + 46, off + 46 + nlen));
    if (name === wantedName) {
      if (lho + 30 > apk.length) return null;
      const lnlen = dv.getUint16(lho + 26, true);
      const lelen = dv.getUint16(lho + 28, true);
      const start = lho + 30 + lnlen + lelen;
      if (start + csize > apk.length) return null;
      const comp = apk.subarray(start, start + csize);
      if (method === 0) return { data: comp, method };
      if (method === 8) return { data: comp, method };
      return null;
    }
    off += 46 + nlen + elen + clen;
  }
  return null;
}
function parseAxmlManifest(xml) {
  try {
    const dv = new DataView(xml.buffer, xml.byteOffset, xml.byteLength);
    const td = new TextDecoder();
    let off = 0;
    const strings = [];
    let resIds = [];
    while (off + 8 <= xml.length) {
      const type = dv.getUint16(off, true);
      const hsize = dv.getUint16(off + 2, true);
      const size = dv.getUint32(off + 4, true);
      if (size < 8 || off + size > xml.length) break;
      if (type === 0x0003) { off += hsize || 8; continue; }
      if (type === 0x0001) {
        const sc = dv.getUint32(off + 8, true);
        const flags = dv.getUint32(off + 16, true);
        const stringsStart = dv.getUint32(off + 20, true);
        const isUtf8 = !!(flags & 0x100);
        const offsets = [];
        for (let i = 0; i < sc; i++) offsets.push(dv.getUint32(off + hsize + i * 4, true));
        for (const o of offsets) {
          let p = off + stringsStart + o;
          if (isUtf8) {
            let len1 = xml[p++];
            if (len1 & 0x80) len1 = ((len1 & 0x7f) << 8) | xml[p++];
            let len2 = xml[p++];
            if (len2 & 0x80) len2 = ((len2 & 0x7f) << 8) | xml[p++];
            strings.push(td.decode(xml.subarray(p, p + len2)));
          } else {
            let l = dv.getUint16(p, true); p += 2;
            if (l & 0x8000) { l = ((l & 0x7fff) << 16) | dv.getUint16(p, true); p += 2; }
            let s = '';
            for (let i = 0; i < l; i++) { s += String.fromCharCode(dv.getUint16(p, true)); p += 2; }
            strings.push(s);
          }
        }
      } else if (type === 0x0180) {
        const n = Math.floor((size - hsize) / 4);
        resIds = [];
        for (let i = 0; i < n; i++) resIds.push(dv.getUint32(off + hsize + i * 4, true));
      } else if (type === 0x0102) {
        const nameIdx = dv.getUint32(off + 20, true);
        const attrStart = dv.getUint16(off + 24, true);
        const attrSize = dv.getUint16(off + 26, true);
        const attrCount = dv.getUint16(off + 28, true);
        const tag = strings[nameIdx];
        if (tag === 'manifest') {
          const attrs = {};
          for (let i = 0; i < attrCount; i++) {
            const a = off + 16 + attrStart + i * attrSize;
            if (a + 20 > xml.length) break;
            const nameStr = strings[dv.getUint32(a + 4, true)] || '';
            const rawVal = dv.getUint32(a + 8, true);
            const valType = xml[a + 15];
            const data = dv.getUint32(a + 16, true);
            const resId = resIds[dv.getUint32(a + 4, true)] || 0;
            let val = null;
            if (valType === 3) val = strings[data] != null ? strings[data] : '';
            else if (valType === 0x10 || valType === 0x11) val = data;
            else if (rawVal !== 0xffffffff) val = strings[rawVal];
            if (nameStr) attrs[nameStr] = val;
            if (resId === 0x0101021b) attrs.versionCode = val;
            if (resId === 0x0101021c) attrs.versionName = val;
          }
          return {
            packageName: String(attrs.package || ''),
            versionName: String(attrs.versionName || '').trim(),
            versionCode: parseInt(attrs.versionCode, 10) || 0
          };
        }
      }
      off += size;
    }
  } catch { /* malformed manifest */ }
  return { packageName: '', versionName: '', versionCode: 0 };
}
export async function parseApkMetadata(apkBytes) {
  const out = { packageName: '', versionName: '', versionCode: 0, parsed: false };
  try {
    const entry = readZipEntry(apkBytes, 'AndroidManifest.xml');
    if (!entry) return out;
    const xml = entry.method === 8 ? await inflateRawBytes(entry.data) : entry.data;
    const parsed = parseAxmlManifest(xml);
    out.packageName = parsed.packageName || '';
    out.versionName = parsed.versionName || '';
    out.versionCode = parsed.versionCode || 0;
    out.parsed = !!(out.packageName || out.versionName || out.versionCode);
  } catch { /* keep empty */ }
  return out;
}

// ---------- releases (in-app APK distribution) ----------
function parseReleaseOptions(raw) {
  let o = {};
  if (typeof raw === 'string') { try { o = JSON.parse(raw) || {}; } catch { o = {}; } }
  else if (raw && typeof raw === 'object') o = raw;
  return {
    showLater: o.showLater !== false,
    showTelegram: o.showTelegram !== false,
    telegramUrl: str(o.telegramUrl || '', 300),
    showBanner: o.showBanner !== false
  };
}
function mapReleaseRow(r) {
  const options = parseReleaseOptions(r.options_json);
  return {
    id: r.id,
    platform: r.platform || 'android',
    version: r.version || '',
    versionCode: r.version_code || 0,
    title: r.title || '',
    notes: r.notes || '',
    apkName: r.apk_name || 'Solver.apk',
    size: r.apk_size || 0,
    sha256: r.apk_sha256 || '',
    packageName: r.package_name || '',
    active: !!r.active,
    publishedAt: r.published_at || 0,
    createdAt: r.created_at || 0,
    updatedAt: r.updated_at || 0,
    downloads: r.downloads || 0,
    options,
    presetName: r.preset_name || '',
    mirrorGithub: !!r.mirror_github,
    githubReleaseUrl: r.github_release_url || ''
  };
}
async function listReleases(env) {
  if (env.DB) {
    try {
      const { results } = await env.DB.prepare('SELECT * FROM releases ORDER BY created_at DESC, id DESC').all();
      return (results || []).map(mapReleaseRow);
    } catch { /* table not migrated */ }
  }
  return memoryStore.releases.slice().sort((a, b) => b.createdAt - a.createdAt || b.id - a.id).map(r => ({ ...r, options: { ...r.options } }));
}
async function getRelease(env, id) {
  const rid = parseInt(id, 10) || 0;
  if (!rid) return null;
  if (env.DB) {
    try {
      const row = await env.DB.prepare('SELECT * FROM releases WHERE id = ?').bind(rid).first();
      return row ? mapReleaseRow(row) : null;
    } catch { /* fall through */ }
  }
  const found = memoryStore.releases.find(r => r.id === rid);
  return found ? { ...found, options: { ...found.options } } : null;
}
async function storeReleaseChunks(env, releaseId, bytes) {
  const chunks = [];
  for (let i = 0; i < bytes.length; i += APK_CHUNK_BYTES) {
    chunks.push(bytesToBase64(bytes.subarray(i, Math.min(bytes.length, i + APK_CHUNK_BYTES))));
  }
  if (env.DB) {
    await env.DB.prepare('DELETE FROM release_apk_chunks WHERE release_id = ?').bind(releaseId).run();
    for (let i = 0; i < chunks.length; i++) {
      await env.DB.prepare('INSERT INTO release_apk_chunks (release_id, idx, data) VALUES (?, ?, ?)')
        .bind(releaseId, i, chunks[i]).run();
    }
    return;
  }
  memoryStore.releaseChunks.set(releaseId, chunks);
}
async function loadReleaseBytes(env, releaseId) {
  if (env.DB) {
    const { results } = await env.DB.prepare('SELECT data FROM release_apk_chunks WHERE release_id = ? ORDER BY idx ASC').bind(releaseId).all();
    if (!results || !results.length) return new Uint8Array(0);
    const parts = results.map(r => base64ToBytes(r.data));
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }
  const chunks = memoryStore.releaseChunks.get(releaseId) || [];
  const parts = chunks.map(base64ToBytes);
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
async function updateReleaseFields(env, id, fields) {
  const now = Date.now();
  if (env.DB) {
    const keys = Object.keys(fields);
    if (keys.length) {
      const sets = keys.map(k => k + ' = ?').join(', ');
      const binds = keys.map(k => fields[k]);
      await env.DB.prepare('UPDATE releases SET ' + sets + ', updated_at = ? WHERE id = ?')
        .bind(...binds, now, id).run();
    }
    return;
  }
  const rel = memoryStore.releases.find(r => r.id === id);
  if (!rel) return;
  const map = {
    platform: 'platform', version: 'version', version_code: 'versionCode', title: 'title', notes: 'notes',
    apk_name: 'apkName', apk_size: 'size', apk_sha256: 'sha256', package_name: 'packageName',
    active: 'active', published_at: 'publishedAt', options_json: 'options', preset_name: 'presetName',
    mirror_github: 'mirrorGithub', github_release_url: 'githubReleaseUrl', downloads: 'downloads'
  };
  for (const [k, v] of Object.entries(fields)) {
    const prop = map[k] || k;
    if (prop === 'options' && typeof v === 'string') {
      try { rel.options = parseReleaseOptions(v); } catch { /* ignore */ }
    } else if (prop === 'active' || prop === 'mirrorGithub') {
      rel[prop] = !!v;
    } else {
      rel[prop] = v;
    }
  }
  rel.updatedAt = now;
}
async function activateRelease(env, release, active) {
  const now = Date.now();
  if (active && env.DB) {
    try {
      await env.DB.prepare('UPDATE releases SET active = 0, updated_at = ? WHERE platform = ? AND id != ?')
        .bind(now, release.platform, release.id).run();
    } catch { /* ignore */ }
  }
  if (active && !env.DB) {
    for (const r of memoryStore.releases) if (r.platform === release.platform && r.id !== release.id) r.active = false;
  }
  const patch = { active: active ? 1 : 0, published_at: active ? (release.publishedAt || now) : release.publishedAt };
  await updateReleaseFields(env, release.id, patch);
}
async function deleteRelease(env, id) {
  const rid = parseInt(id, 10) || 0;
  if (!rid) return false;
  if (env.DB) {
    await env.DB.prepare('DELETE FROM release_apk_chunks WHERE release_id = ?').bind(rid).run();
    await env.DB.prepare('DELETE FROM releases WHERE id = ?').bind(rid).run();
    return true;
  }
  memoryStore.releaseChunks.delete(rid);
  const i = memoryStore.releases.findIndex(r => r.id === rid);
  if (i >= 0) { memoryStore.releases.splice(i, 1); return true; }
  return false;
}
function serializeClientRelease(origin, release, defaultTgUrl) {
  const tg = release.options.telegramUrl || defaultTgUrl || '';
  return {
    id: release.id,
    platform: release.platform,
    version: release.version,
    versionCode: release.versionCode,
    title: release.title,
    notes: release.notes,
    size: release.size,
    sha256: release.sha256,
    packageName: release.packageName,
    apkUrl: origin + '/api/update/apk/' + release.id + (release.sha256 ? '?v=' + encodeURIComponent(release.sha256.slice(0, 12)) : ''),
    showLater: release.options.showLater,
    showTelegram: release.options.showTelegram,
    telegramUrl: tg,
    showBanner: release.options.showBanner,
    publishedAt: release.publishedAt
  };
}
function isReleaseNewer(release, vc, vn) {
  const relCode = release.versionCode || 0;
  const clientCode = parseInt(vc, 10) || 0;
  if (relCode > 0 && clientCode > 0) {
    if (relCode !== clientCode) return relCode > clientCode;
    return compareVersions(release.version, vn) > 0;
  }
  if (!vn) return true;
  return compareVersions(release.version, vn) > 0;
}
async function mirrorReleaseToGithub(env, release, bytes) {
  if (!env.GITHUB_TOKEN) return { ok: false, skipped: true, message: 'GITHUB_TOKEN не налаштовано на сервері' };
  const repo = (env.GITHUB_REPO || 'arewfast535-wq/Solver').trim();
  const tag = 'v' + String(release.version).replace(/^[vV]/, '');
  const headers = {
    'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'Solver-Stats',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  try {
    let gh = null;
    const existingResp = await fetch('https://api.github.com/repos/' + repo + '/releases/tags/' + encodeURIComponent(tag), { headers });
    if (existingResp.ok) {
      gh = await existingResp.json();
      const patchResp = await fetch('https://api.github.com/repos/' + repo + '/releases/' + gh.id, {
        method: 'PATCH', headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
        body: JSON.stringify({ name: release.title || ('Solver ' + release.version), body: release.notes || '', prerelease: false, draft: false })
      });
      if (patchResp.ok) gh = await patchResp.json();
      if (gh && gh.id) {
        try {
          const assetsResp = await fetch('https://api.github.com/repos/' + repo + '/releases/' + gh.id + '/assets', { headers });
          if (assetsResp.ok) {
            const assets = await assetsResp.json();
            for (const asset of assets || []) {
              if (asset && asset.name === 'Solver.apk') {
                await fetch('https://api.github.com/repos/' + repo + '/releases/assets/' + asset.id, { method: 'DELETE', headers });
              }
            }
          }
        } catch { /* asset cleanup is best effort */ }
      }
    } else {
      const createResp = await fetch('https://api.github.com/repos/' + repo + '/releases', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
        body: JSON.stringify({ tag_name: tag, name: release.title || ('Solver ' + release.version), body: release.notes || '', draft: false, prerelease: false })
      });
      if (!createResp.ok) {
        const text = await createResp.text().catch(() => '');
        return { ok: false, message: 'GitHub API ' + createResp.status + ' ' + text.slice(0, 160) };
      }
      gh = await createResp.json();
    }
    if (!gh || !gh.id) return { ok: false, message: 'GitHub release not created' };
    const uploadUrl = 'https://uploads.github.com/repos/' + repo + '/releases/' + gh.id + '/assets?name=Solver.apk';
    const upResp = await fetch(uploadUrl, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/vnd.android.package-archive' }, headers),
      body: bytes
    });
    if (!upResp.ok) {
      const text = await upResp.text().catch(() => '');
      return { ok: false, message: 'GitHub upload ' + upResp.status + ' ' + text.slice(0, 160), releaseUrl: gh.html_url || '' };
    }
    return { ok: true, releaseUrl: gh.html_url || '' };
  } catch (e) {
    return { ok: false, message: 'GitHub error: ' + String(e && e.message || e).slice(0, 160) };
  }
}

// ---------- archive (preserve all legacy data, hidden from main UI) ----------
async function tryD1All(env, sql, binds) {
  if (!env.DB) return [];
  try {
    const stmt = env.DB.prepare(sql);
    const { results } = binds && binds.length ? await stmt.bind(...binds).all() : await stmt.all();
    return results || [];
  } catch { return []; }
}
async function loadArchiveInfo(env) {
  let legacy = { keys: 0, requests: 0, success: 0, errors: 0, tokensIn: 0, tokensOut: 0 };
  let archivedControlRows = 0;
  let archivedAccessRows = 0;
  let eventsCount = 0;
  let eventsRange = { minTs: 0, maxTs: 0 };
  if (env.DB) {
    try {
      let row = await env.DB.prepare(
        'SELECT COUNT(*) AS c, COALESCE(SUM(success_count),0) AS s, COALESCE(SUM(error_count),0) AS e, COALESCE(SUM(tokens_in),0) AS ti, COALESCE(SUM(tokens_out),0) AS to_ FROM archived_llm_keys'
      ).first();
      if (!row || !row.c) {
        row = await env.DB.prepare(
          'SELECT COUNT(*) AS c, COALESCE(SUM(success_count),0) AS s, COALESCE(SUM(error_count),0) AS e, COALESCE(SUM(tokens_in),0) AS ti, COALESCE(SUM(tokens_out),0) AS to_ FROM llm_keys'
        ).first();
      }
      if (row) {
        legacy = {
          keys: row.c || 0, success: row.s || 0, errors: row.e || 0,
          requests: (row.s || 0) + (row.e || 0), tokensIn: row.ti || 0, tokensOut: row.to_ || 0
        };
      }
    } catch { /* ignore */ }
    try {
      const r = await env.DB.prepare('SELECT COUNT(*) AS c FROM archived_control').first();
      archivedControlRows = (r && r.c) || 0;
    } catch { /* ignore */ }
    try {
      const r = await env.DB.prepare('SELECT COUNT(*) AS c FROM archived_user_access').first();
      archivedAccessRows = (r && r.c) || 0;
    } catch { /* ignore */ }
    try {
      const r = await env.DB.prepare(
        `SELECT COALESCE(SUM(event_count),0) + (SELECT COUNT(*) FROM events WHERE install_id = '') AS c,
          (SELECT MIN(ts) FROM events) AS mn, (SELECT MAX(ts) FROM events) AS mx
         FROM install_stats`
      ).first();
      eventsCount = (r && r.c) || 0;
      eventsRange = { minTs: (r && r.mn) || 0, maxTs: (r && r.mx) || 0 };
    } catch { /* ignore */ }
  } else {
    eventsCount = memoryStore.events.length;
    if (eventsCount) {
      eventsRange.minTs = Math.min(...memoryStore.events.map(e => e.ts));
      eventsRange.maxTs = Math.max(...memoryStore.events.map(e => e.ts));
    }
  }
  return {
    legacy,
    tokensTotal: legacy.tokensIn + legacy.tokensOut,
    archivedControlRows,
    archivedAccessRows,
    eventsCount,
    eventsMinTs: eventsRange.minTs,
    eventsMaxTs: eventsRange.maxTs,
    snapshots: await listArchiveSnapshots(env)
  };
}
async function listArchiveSnapshots(env) {
  if (env.DB) {
    try {
      const { results } = await env.DB.prepare('SELECT * FROM archive_snapshots ORDER BY created_at DESC').all();
      return (results || []).map(r => ({
        id: r.id, createdAt: r.created_at, kind: r.kind, title: r.title || '', note: r.note || '',
        meta: (() => { try { return JSON.parse(r.meta_json || '{}'); } catch { return {}; } })(),
        sha256: r.sha256 || '', sizeBytes: r.size_bytes || 0, chunkCount: r.chunk_count || 0
      }));
    } catch { /* ignore */ }
  }
  return memoryStore.archiveSnapshots.slice().reverse().map(s => ({ ...s }));
}
async function buildArchivePayload(env, scope) {
  const includeEvents = scope === 'all' || scope === 'events';
  let legacyKeys = await tryD1All(env, 'SELECT * FROM archived_llm_keys ORDER BY id');
  if (!legacyKeys.length) legacyKeys = await tryD1All(env, 'SELECT * FROM llm_keys ORDER BY id');
  let archivedControl = await tryD1All(env, 'SELECT * FROM archived_control ORDER BY key');
  if (!archivedControl.length) archivedControl = await tryD1All(env, 'SELECT * FROM control ORDER BY key');
  const control = await tryD1All(env, 'SELECT * FROM control ORDER BY key');
  let archivedAccess = await tryD1All(env, 'SELECT * FROM archived_user_access ORDER BY install_id');
  const userAccess = await tryD1All(env, 'SELECT * FROM user_access ORDER BY install_id');
  const presets = await tryD1All(env, 'SELECT * FROM presets ORDER BY id');
  const releases = await tryD1All(env, 'SELECT * FROM releases ORDER BY id');
  const payload = {
    kind: scope === 'legacy' ? 'solver-legacy-archive' : (scope === 'events' ? 'solver-events-archive' : 'solver-full-archive'),
    generatedAt: new Date().toISOString(),
    source: 'solver-stats',
    note: 'Full archive of Solver statistics. Legacy keys/providers are preserved here only for restore on request; they are hidden from the dashboard.',
    legacyKeys,
    legacyControl: archivedControl,
    control: scope === 'events' ? [] : control,
    archivedUserAccess: archivedAccess,
    userAccess: scope === 'events' ? [] : userAccess,
    presets: scope === 'events' ? [] : presets,
    releases: scope === 'events' ? [] : releases,
    events: []
  };
  if (!env.DB) {
    payload.legacyKeys = [];
    payload.legacyControl = [{ key: 'site_password', value: memoryStore.control.sitePassword, archived_at: 0 }];
    payload.control = Object.entries(memoryStore.control).map(([key, value]) => ({ key, value: Array.isArray(value) ? JSON.stringify(value) : String(value) }));
    payload.archivedUserAccess = Array.from(memoryStore.bans.values());
    payload.userAccess = Array.from(memoryStore.bans.values());
    payload.presets = memoryStore.presets;
    payload.releases = memoryStore.releases.map(r => ({ ...r, options_json: JSON.stringify(r.options) }));
    if (includeEvents) payload.events = memoryStore.events.slice();
    return payload;
  }
  if (includeEvents) payload.events = await tryD1All(env, 'SELECT * FROM events ORDER BY id ASC LIMIT 300000');
  return payload;
}
async function createArchiveSnapshot(env, input) {
  const scope = input && input.scope === 'all' ? 'all' : 'legacy';
  const payload = await buildArchivePayload(env, scope);
  const text = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(text);
  const sha = await sha256Hex(bytes);
  const chunks = [];
  for (let i = 0; i < text.length; i += ARCHIVE_CHUNK_CHARS) chunks.push(text.slice(i, i + ARCHIVE_CHUNK_CHARS));
  const now = Date.now();
  const title = str(input && input.title, 120) || (scope === 'all' ? 'Повний архів' : 'Архів старих даних');
  const note = str(input && input.note, 300);
  const meta = {
    legacyKeys: (payload.legacyKeys || []).length,
    events: (payload.events || []).length,
    presets: (payload.presets || []).length,
    releases: (payload.releases || []).length
  };
  if (env.DB) {
    const res = await env.DB.prepare(
      'INSERT INTO archive_snapshots (created_at, kind, title, note, meta_json, sha256, size_bytes, chunk_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(now, scope, title, note, JSON.stringify(meta), sha, bytes.length, chunks.length).run();
    const id = (res.meta && res.meta.last_row_id) || 0;
    for (let i = 0; i < chunks.length; i++) {
      await env.DB.prepare('INSERT INTO archive_chunks (snapshot_id, idx, data) VALUES (?, ?, ?)').bind(id, i, chunks[i]).run();
    }
    return { id, createdAt: now, kind: scope, title, note, meta, sha256: sha, sizeBytes: bytes.length, chunkCount: chunks.length };
  }
  const id = memoryStore.nextSnapshotId++;
  memoryStore.archiveChunks.set(id, chunks);
  const snap = { id, createdAt: now, kind: scope, title, note, meta, sha256: sha, sizeBytes: bytes.length, chunkCount: chunks.length };
  memoryStore.archiveSnapshots.push(snap);
  return { ...snap };
}
async function loadArchiveSnapshotText(env, id) {
  const sid = parseInt(id, 10) || 0;
  if (!sid) return null;
  if (env.DB) {
    const { results } = await env.DB.prepare('SELECT data FROM archive_chunks WHERE snapshot_id = ? ORDER BY idx ASC').bind(sid).all();
    if (!results || !results.length) return null;
    return results.map(r => r.data).join('');
  }
  const chunks = memoryStore.archiveChunks.get(sid);
  return chunks ? chunks.join('') : null;
}
async function deleteArchiveSnapshot(env, id) {
  const sid = parseInt(id, 10) || 0;
  if (!sid) return false;
  if (env.DB) {
    try {
      await env.DB.prepare('DELETE FROM archive_chunks WHERE snapshot_id = ?').bind(sid).run();
      await env.DB.prepare('DELETE FROM archive_snapshots WHERE id = ?').bind(sid).run();
      return true;
    } catch { return false; }
  }
  memoryStore.archiveChunks.delete(sid);
  const i = memoryStore.archiveSnapshots.findIndex(s => s.id === sid);
  if (i >= 0) { memoryStore.archiveSnapshots.splice(i, 1); return true; }
  return false;
}

// ---------- premium server pool (active promo entitlement only) ----------
// Restored from the pre-v2 pool (worker-before-redesign.js) but reachable
// ONLY through POST /api/premium/solve after an active entitlement check.
// Keys live in D1 llm_keys; provider/key details are never returned to clients.
const memoryPoolKeys = [];
const STRONG_MODEL = 'openai/gpt-6-luna-pro';
const KEY_PROVIDERS = {
  gemini: {
    label: 'Google Gemini', code: 96, hint: 'AQ....',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    dailyLimits: {
      'gemini-3.5-flash-lite': 500,
      'gemini-3.1-flash-lite': 500,
      'gemini-3-flash-preview': 20
    },
    rpmByModel: {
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
    rpmByModel: { 'qwen/qwen4-35b-a3b': 25 }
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
    rpmByModel: { 'glm-4.7-flash': 30, 'glm-4.5-flash': 30, 'glm-4.6v-flash': 30 }
  },
  cloudflare: {
    label: 'Cloudflare Workers AI', code: 101, hint: 'API token (Workers AI)',
    endpoint: 'https://api.cloudflare.com/client/v4/accounts/9fed7e7fc453e18ee0320979d7f801aa/ai/v1/chat/completions',
    dailyLimits: {},
    rpmByModel: { '@cf/meta/llama-3.3-70b-instruct-fp8-fast': 30 }
  },
  requesty: {
    label: 'Requesty (free router)', code: 102, hint: 'Requesty key',
    endpoint: 'https://router.requesty.ai/v1/chat/completions',
    dailyLimits: {},
    rpmByModel: {
      'nvidia/nemotron-3.5-lightning-30b-a3b': 20,
      'google/gemma-4-31b-it': 20
    }
  },
  github: {
    label: 'GitHub Models', code: 103, hint: 'fine-grained PAT models:read',
    endpoint: 'https://models.github.ai/inference/chat/completions',
    dailyLimits: {},
    rpmByModel: { 'openai/gpt-4o': 10, 'openai/gpt-4.1': 10 }
  },
  exa: { label: 'Exa (веб-пошук)', code: 0, searchOnly: true, hint: 'exa key' }
};

// Premium entitlement promises DeepSeek V4.1 Flash 1214 first; the rest is a
// silent fallback chain so one exhausted free provider does not break solving.
const VISION_CHAIN = [
  ['openrouter', 'deepseek/deepseek-v4.1-flash-1214'],
  ['dlnew', 'deepseek/deepseek-v4.1-flash-1017'],
  ['gemini', 'gemini-3.5-flash-lite'],
  ['gemini', 'gemini-3.1-flash-lite'],
  ['openrouter', 'qwen/qwen4-35b-a3b'],
  ['nvidia', 'qwen/qwen4-35b-a3b'],
  ['zai', 'glm-4.6v-flash'],
  ['github', 'openai/gpt-4o'],
  ['requesty', 'google/gemma-4-31b-it'],
  ['groq', 'qwen/qwen3.8-27b'],
  ['gemini', 'gemini-3-flash-preview'],
  ['vaaya', 'google/gemma-4-26b-a4b-it:free']
];
const TEXT_CHAIN = [
  ['openrouter', 'deepseek/deepseek-v4.1-flash-1214'],
  ['dlnew', 'deepseek/deepseek-v4.1-flash-1017'],
  ['gemini', 'gemini-3.5-flash-lite'],
  ['gemini', 'gemini-3.1-flash-lite'],
  ['openrouter', 'qwen/qwen4-35b-a3b'],
  ['nvidia', 'qwen/qwen4-35b-a3b'],
  ['zai', 'glm-4.7-flash'],
  ['github', 'openai/gpt-4o'],
  ['cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
  ['requesty', 'nvidia/nemotron-3.5-lightning-30b-a3b'],
  ['groq', 'openai/gpt-oss-120b'],
  ['groq', 'qwen/qwen3.8-27b'],
  ['groq', 'openai/gpt-oss-20b'],
  ['vaaya', 'deepseek/deepseek-v4-flash:free'],
  ['gemini', 'gemini-3-flash-preview']
];
const MAX_GATEWAY_ATTEMPTS = 40;
const MAX_MODEL_ATTEMPTS = 4;
const GATEWAY_DEADLINE_MS = 32000;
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

function parseModelUsage(json, provider) {
  try {
    const o = JSON.parse(json || '{}');
    const day = quotaDayKey(provider || '');
    if (o && o.date === day && o.models && typeof o.models === 'object') return o.models;
  } catch { /* ignore */ }
  return {};
}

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
    if (env.DB) {
      try {
        const { results } = await env.DB.prepare('SELECT * FROM llm_keys ORDER BY id').all();
        const rows = results || [];
        poolCache.rows = rows;
        poolCache.loadedAt = Date.now();
        return rows;
      } catch {
        if (poolCache.rows.length) {
          poolCache.loadedAt = Date.now() - POOL_CACHE_TTL_MS + 1500;
          return poolCache.rows;
        }
        poolCache.loadedAt = Date.now() - POOL_CACHE_TTL_MS + 1500;
        return [];
      }
    }
    const rows = memoryPoolKeys.slice();
    poolCache.rows = rows;
    poolCache.loadedAt = Date.now();
    return rows;
  })();
  poolCache.loading = task;
  try { return await task; } finally { if (poolCache.loading === task) poolCache.loading = null; }
}

function invalidatePoolCache() { poolCache.loadedAt = 0; }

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
      const row = memoryPoolKeys.find(k => k.id === id);
      if (row) applySnapshotToRow(row, snap);
    }
    return true;
  }
  const cachedRows = poolCache.rows || [];
  let ok = false;
  try {
    const stmts = items.map(({ id, snap }) => {
      const baseRow = cachedRows.find(r => r.id === id) || memoryPoolKeys.find(r => r.id === id) || null;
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
      const row = poolCache.rows.find(r => r.id === id) || memoryPoolKeys.find(r => r.id === id);
      if (row) applySnapshotToRow(row, snap);
    }
  } else {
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
  let m = s.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (m) return Math.round(parseFloat(m[1]) * 1000);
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
    const d = new Date();
    const today8 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 0, 0);
    return Date.now() < today8 ? today8 : today8 + 24 * 3600 * 1000;
  }
  return nextUtcMidnightMs();
}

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

const ANDROID_SERVER_RULES = '\n\nCRITICAL SERVER CHECKS (highest priority; apply before answering): ' +
  'A) ACCURACY PROTOCOL: Read the screen carefully and transcribe the question and EVERY option exactly (numbers, signs, exponents, fractions, punctuation, NOT/EXCEPT/only/all words, units). Do not rely on typical textbook patterns — solve the exact question and options shown. Solve from first principles in "solution" with real step-by-step work, then run an independent verification pass: re-read the question, recheck the calculations/grammar/rules, compare EVERY option, and explicitly eliminate wrong distractors. If two options look plausible, re-read the exact wording for restrictions (NOT/EXCEPT/only/at least) and choose the one that satisfies ALL conditions. For math: show the actual computation and verify by substitution/back-check; for Ukrainian language: apply the exact rule to every word in every option; for English: check tense/time markers, agreement and the whole sentence; for facts/literature/history: verify exact names, dates and works; for matching/ordering: verify every pair/position independently. If the first answer fails verification, correct it before returning JSON. Never answer from a quick guess. ' +
  'B) OPTION LABELS & NO-LABEL TESTS: Look at the visible option labels on the screen. Tests may have MANY options (8, 10, 12 or more), and the list may extend beyond the visible screen/scroll. Transcribe EVERY visible option in order and use the exact labels as shown across the FULL alphabets: Latin A–Z and Cyrillic А, Б, В, Г, Д, Е, Є, Ж, З, И, І, Ї, Й, К, ... — never stop at А–Г or A–D and never invent a letter if the correct option label is cut off or not visible. If options have visible labels: set "labels_visible":true, put the exact visible label at the start of each options item ("A. text" ... "J. text" or "А. text" ...), use the same script everywhere (Latin labels A/B/C... or Cyrillic labels А/Б/В...; Cyrillic А looks like Latin A and Cyrillic В looks like Latin B — decide from the other labels and the language of the question/options, not the first glyph alone), and for an answer whose label cannot be determined set letter to "" and put the exact option text in text — do NOT invent a letter (the app will show the answer text in the card). If options have NO visible letter labels at all (for example Vseosvita shows only plain answer text without letters), DO NOT invent visible labels: copy the option texts exactly in order, set "labels_visible":false; the server will number the options by order for the app (Latin for English tests, Cyrillic for Ukrainian tests). Always add "label_script":"latin" or "label_script":"cyrillic". ' +
  'C) SINGLE CHOICE BY DEFAULT: Unless the task explicitly allows several answers (text like "кілька правильних відповідей", "оберіть усі", "select all", checkboxes/multiple-select), it is single-choice: return EXACTLY ONE answers entry — the single best option, placed FIRST — and set "selection_mode":"single". Never return all options or several alternative answers because several look plausible; pick the single most likely correct option. Use "selection_mode":"multiple" only for an explicitly multiple-answer question, and "selection_mode":"matching" for matching/ordering tasks (one entry per pair/position). ' +
  'D) HONEST CONFIDENCE & SEARCH: Set confidence only after verification: 0.98–1.0 only for a fully verified, unambiguous answer (never 0.90+ for a guess); 0.70–0.85 when there is any doubt, ambiguity or possible trap; 0.50–0.69 when guessing. Web search is available and encouraged for factual questions (literature, history, dates, names, geography, science facts, quotes, current events): if you are not 100% sure from memory, set needs_search:true with a precise short self-contained search_query — do not leave search_query empty (never for pure math/grammar calculations). If web search results are provided in the user message, use them to verify and correct the answer; do not ignore them. ' +
  'E) Keep all requested answer fields; label_script, labels_visible and selection_mode are required metadata fields (the server uses them and removes them before showing the answer).';

const OPTION_LATIN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const OPTION_CYRILLIC_ALPHABET = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Є', 'Ж', 'З', 'И', 'І', 'Ї', 'Й', 'К', 'Л', 'М', 'Н', 'О', 'П', 'Р', 'С', 'Т', 'У', 'Ф', 'Х', 'Ц', 'Ч', 'Ш', 'Щ', 'Ь', 'Ю', 'Я'];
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
      if (/[DFGJ-NP-Z]/.test(sp.label)) stats.latStrong++;
    } else if (sp.script === 'cyrillic') {
      stats.cyr++;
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
  if (stats.cyrStrong > 0 && stats.latStrong === 0) return 'cyrillic';
  if (stats.latStrong > 0 && stats.cyrStrong === 0) return 'latin';
  const metaLabelsRaw = obj && obj.labels_visible;
  const metaSaysNoLabels = metaLabelsRaw === false || metaLabelsRaw === 'false';
  const textCounts = { cyr: 0, lat: 0 };
  countLettersInValue(obj && obj.question, textCounts);
  countLettersInValue(options || [], textCounts);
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
  return t.replace(/[−–—]/g, '-').replace(/ /g, ' ').trim().toLowerCase().replace(/\s+/g, ' ');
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
        a.letter = alphabet[idx] + ' (' + (idx + 1) + '-й)';
        a.input = true;
      } else if (script && labelsVisible && idx >= 0) {
        if (!rawLetter) {
          a.letter = '';
          a.input = true;
        } else {
          const desired = alphabet[idx] || convertLetterField(rawLetter, script);
          const apkCap = script === 'latin' ? APK_LATIN_ALPHABET : APK_CYRILLIC_ALPHABET;
          const apkOk = apkCap[idx] === desired;
          a.letter = desired;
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
    delete body.thinking;
    body.reasoning_effort = 'none';
    body.response_format = { type: 'json_object' };
    maxTokens = Math.max(maxTokens, 1600);
  } else if (provider === 'gemini') {
    delete body.thinking;
    body.response_format = { type: 'json_object' };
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
    if (model === 'qwen/qwen4-35b-a3b') body.chat_template_kwargs = { enable_thinking: false };
    maxTokens = Math.max(maxTokens, hasImage ? 3000 : 2400);
  } else if (provider === 'openrouter') {
    delete body.thinking;
    body.reasoning = { effort: 'none' };
    maxTokens = Math.max(maxTokens, hasImage ? 3600 : 3000);
  } else if (provider === 'zai' || provider === 'cloudflare' || provider === 'github' || provider === 'requesty') {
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
              const hardAuth = resp.status === 401 ||
                /invalid|revoked|api.?key|unauthor|suspend|deactivat|banned|expired/i.test(detail);
              if (hardAuth) {
                cooldown = resp.status === 401 ? 24 * 3600 * 1000 : 60 * 60 * 1000;
                reason = 'auth';
              } else {
                cooldown = 2 * 60 * 1000;
                reason = 'forbidden';
              }
            } else if (resp.status === 404) {
              cooldown = 0; reason = 'model';
            } else if (resp.status === 402) {
              cooldown = nextQuotaResetMs(provider) - Date.now(); reason = 'quota';
            } else if (resp.status === 429) {
              reason = 'quota';
              const explicit = parseRetryDelayMs(text, resp.headers);
              if (explicit > 0) cooldown = explicit;
              else if (/per day|PerDay|daily|RPD|TPD/i.test(text)) cooldown = Math.max(60 * 1000, nextQuotaResetMs(provider) - Date.now());
              else cooldown = 60 * 1000;
              cooldown = Math.min(Math.max(cooldown, 20 * 1000), 26 * 3600 * 1000);
            } else if (resp.status === 400) {
              cooldown = 0; reason = 'bad_request';
            }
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
    await sleep(waitMs + 25);
  }
  return { error: lastError };
}

// ---------- custom OpenAI-compatible premium providers ----------
const PREMIUM_PROVIDER_TIMEOUT_MS = 18000;
const PREMIUM_CUSTOM_DEADLINE_MS = 25000;

function sanitizeProviderErrorText(text, apiKey) {
  let s = String(text || '').replace(/\s+/g, ' ').trim();
  const key = String(apiKey || '').trim();
  if (key) s = s.split(key).join('[ключ]');
  return s.slice(0, 220);
}
function extractOpenAiMessageContent(data) {
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const msg = (choice && choice.message) || {};
  let content = msg.content;
  if (Array.isArray(content)) {
    content = content.map(p => (p && typeof p === 'object' ? (p.text || '') : String(p || ''))).join('');
  }
  if (!content && typeof msg.reasoning_content === 'string') content = msg.reasoning_content;
  if (!content && typeof msg.reasoning === 'string') content = msg.reasoning;
  if (content && typeof content === 'object') {
    try { content = JSON.stringify(content); } catch { content = ''; }
  }
  return {
    content: typeof content === 'string' ? content : '',
    finish: (choice && choice.finish_reason) || ''
  };
}
function usageFromOpenAiData(data) {
  const u = (data && data.usage) || {};
  const p = parseInt(u.prompt_tokens !== undefined ? u.prompt_tokens : u.input_tokens, 10) || 0;
  const c = parseInt(u.completion_tokens !== undefined ? u.completion_tokens : u.output_tokens, 10) || 0;
  const t = parseInt(u.total_tokens, 10) || (p + c);
  return { prompt_tokens: p, completion_tokens: c, total_tokens: t };
}
function premiumProviderCooldown(status, text, headers) {
  if (status === 401) return { ms: 24 * 3600 * 1000, reason: 'auth' };
  if (status === 403) return { ms: 60 * 60 * 1000, reason: 'forbidden' };
  if (status === 402) return { ms: 60 * 60 * 1000, reason: 'quota' };
  if (status === 429) {
    const explicit = parseRetryDelayMs(text, headers);
    let ms = explicit > 0 ? explicit : 60 * 1000;
    ms = Math.min(Math.max(ms, 20 * 1000), 26 * 3600 * 1000);
    return { ms, reason: 'quota' };
  }
  if (status === 400 || status === 404) return { ms: 5 * 60 * 1000, reason: 'model' };
  if (status >= 500) return { ms: 60 * 1000, reason: 'error' };
  return { ms: 60 * 1000, reason: 'error' };
}
async function callPremiumProviderOnce(env, row, incoming, hasImage, timeoutMs) {
  const endpoint = premiumProviderEndpoint(row.base_url);
  const payload = {
    model: row.model,
    messages: incoming.messages,
    stream: false,
    temperature: typeof incoming.temperature === 'number' ? incoming.temperature : 0.1
  };
  const maxTokens = parseInt(incoming.max_tokens, 10) || 0;
  if (maxTokens > 0) payload.max_tokens = maxTokens;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  const t0 = Date.now();
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + row.api_key,
        'User-Agent': 'Solver-Premium/1.0'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await resp.text();
    const ms = Date.now() - t0;
    if (!resp.ok) {
      const errText = sanitizeProviderErrorText(text, row.api_key);
      const cd = premiumProviderCooldown(resp.status, text, resp.headers);
      return {
        ok: false, status: resp.status, ms, reason: cd.reason, cooldownMs: cd.ms,
        error: 'HTTP ' + resp.status + (errText ? ': ' + errText : '')
      };
    }
    let data;
    try { data = JSON.parse(text); } catch {
      return { ok: false, status: resp.status, ms, reason: 'bad_json', cooldownMs: 30000, error: 'Некоректний JSON від провайдера' };
    }
    const parsed = extractOpenAiMessageContent(data);
    const content = parsed.content || '';
    if (!content || !extractFirstJsonObject(content)) {
      return {
        ok: false, status: resp.status, ms, reason: 'unparseable', cooldownMs: 60000,
        error: 'Відповідь не схожа на очікуваний JSON' + (content ? ': ' + sanitizeProviderErrorText(content, row.api_key).slice(0, 120) : ' (порожньо)')
      };
    }
    return { ok: true, status: resp.status, ms, content, finish: parsed.finish || 'stop', usage: usageFromOpenAiData(data) };
  } catch (e) {
    const ms = Date.now() - t0;
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
    return {
      ok: false, status: 0, ms, reason: aborted ? 'timeout' : 'network', cooldownMs: 60 * 1000,
      error: aborted ? 'Таймаут запиту до провайдера' : sanitizeProviderErrorText((e && e.message) || 'Помилка мережі', row.api_key)
    };
  } finally {
    clearTimeout(timer);
  }
}
async function routePremiumLlm(env, incoming, ctx, settings) {
  const cfg = settings || await getPremiumSettings(env);
  const hasImage = hasImageInMessages(incoming.messages);
  const rows = await loadPremiumProviderRows(env);
  const deadline = Date.now() + PREMIUM_CUSTOM_DEADLINE_MS;
  for (const row of rows) {
    if (!row.enabled) continue;
    if (hasImage && !row.vision) continue;
    if ((row.cooldown_until || 0) > Date.now()) continue;
    const remaining = deadline - Date.now();
    if (remaining < 1500) break;
    const timeoutMs = Math.min(PREMIUM_PROVIDER_TIMEOUT_MS, remaining);
    const res = await callPremiumProviderOnce(env, row, incoming, hasImage, timeoutMs);
    const now = Date.now();
    if (res.ok) {
      await recordPremiumProviderSuccess(env, row.id, res.ms, res.usage, now);
      return {
        provider: 'custom',
        providerLabel: row.name ? row.name : ('custom#' + row.id),
        providerId: row.id,
        model: row.model,
        content: res.content,
        usage: res.usage,
        finish: res.finish || 'stop'
      };
    }
    await recordPremiumProviderFailure(env, row.id, res.reason, res.cooldownMs, res.error, now);
  }
  if (cfg.legacyFallback !== false) {
    const routed = await routeLlm(env, incoming, undefined, ctx);
    if (routed && !routed.error && routed.content) {
      routed.providerLabel = routed.provider || 'pool';
      return routed;
    }
    return routed;
  }
  return { error: 'Сервіс тимчасово недоступний. Спробуйте ще раз.' };
}
async function testPremiumProvider(env, row) {
  const endpoint = premiumProviderEndpoint(row.base_url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  const t0 = Date.now();
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + row.api_key,
        'User-Agent': 'Solver-Premium/1.0'
      },
      body: JSON.stringify({
        model: row.model,
        messages: [
          { role: 'system', content: 'Reply with one JSON object only.' },
          { role: 'user', content: 'Return exactly {"ok":true}' }
        ],
        stream: false,
        temperature: 0,
        max_tokens: 512
      }),
      signal: controller.signal
    });
    const text = await resp.text();
    const ms = Date.now() - t0;
    if (!resp.ok) {
      return {
        ok: false, status: resp.status, ms,
        error: 'HTTP ' + resp.status + (text ? ': ' + sanitizeProviderErrorText(text, row.api_key) : '')
      };
    }
    let data = null;
    try { data = JSON.parse(text); } catch { /* ignore */ }
    const parsed = data ? extractOpenAiMessageContent(data) : { content: '', finish: '' };
    const content = parsed.content || '';
    return {
      ok: !!content, status: resp.status, ms,
      sample: sanitizeProviderErrorText(content, row.api_key).slice(0, 200),
      error: content ? '' : 'Порожня відповідь моделі'
    };
  } catch (e) {
    const ms = Date.now() - t0;
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
    return {
      ok: false, status: 0, ms,
      error: aborted ? 'Таймаут 20 с' : sanitizeProviderErrorText((e && e.message) || 'Помилка мережі', row.api_key)
    };
  } finally {
    clearTimeout(timer);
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
  try {
    const routeFn = typeof opts.route === 'function'
      ? opts.route
      : ((e, b) => routeLlm(e, b, undefined, ctx));
    routed2 = await routeFn(env, followBody);
  } catch { return null; }
  if (!routed2 || routed2.error || !routed2.content || !extractFirstJsonObject(routed2.content)) return null;
  return { content: routed2.content, routed: routed2, query, count: Array.isArray(found.data.results) ? found.data.results.length : 0 };
}

// ---------- access decision ----------
function accessDecision(access, installId, versionCode, versionName, platform) {
  const ctl = access.control || {};
  const row = (access.bans || []).find(b => b.installId === installId) || null;
  const tg = ctl.tgChannelUrl || 'https://t.me/qrewsolver';
  const showTelegram = ctl.showTg !== false;
  if (ctl.killSwitch) {
    return {
      blocked: true, code: 'kill_switch', title: ctl.gateTitle || '', reason: '', tgChannelUrl: tg,
      showTelegram, allowLater: false,
      message: ctl.killMessage || ctl.message || 'Сервіс тимчасово зупинено власником. Спробуйте пізніше або слідкуйте за каналом.'
    };
  }
  const plat = normalizeBlockPlatform(platform) || '';
  let vn = String(versionName || '').trim();
  if (plat === 'ios' && vn) vn = normalizeIosVersion(vn);
  let vc = parseInt(versionCode || '0', 10) || 0;
  const blockedList = (Array.isArray(ctl.blockedVersions) ? ctl.blockedVersions : []).filter(b => b && b.enabled !== false);
  const hit = blockedList.find(b => {
    const bv = String(b.version || '').trim();
    const bp = normalizeBlockPlatform(b.platform);
    if (plat === 'ios') {
      if (bp === 'android') return false;
      return !!vn && normalizeIosVersion(bv) === normalizeIosVersion(vn);
    }
    if (bp === 'ios' || isIosVersionValue(bv)) return false;
    if (vn && bv.toLowerCase() === vn.toLowerCase()) return true;
    const bc = compareVersions(bv, vn) === 0 && vn ? true : false;
    return bc;
  });
  if (hit) {
    const custom = String(hit.reason || '').trim();
    const iosBlock = plat === 'ios' || normalizeBlockPlatform(hit.platform) === 'ios' || isIosVersionValue(hit.version);
    const allowLater = hit.allowLater !== undefined ? !!hit.allowLater : iosBlock;
    const entryTg = hit.telegramUrl || tg;
    if (iosBlock) {
      const ver = iosVersionDisplay(hit.version);
      const fallback = ver
        ? 'Скрипт Solver ' + ver + ' заблоковано. Перевстановіть актуальну версію скрипта в Userscripts.'
        : 'Стара версія скрипта Solver заблокована. Перевстановіть актуальну версію скрипта в Userscripts.';
      return {
        blocked: true, code: 'version_blocked', version: hit.version, title: hit.title || '', reason: '',
        tgChannelUrl: entryTg, showTelegram: hit.showTelegram !== false, allowLater,
        message: custom || fallback
      };
    }
    return {
      blocked: true, code: 'version_blocked', version: hit.version, title: hit.title || '', reason: '',
      tgChannelUrl: entryTg, showTelegram: hit.showTelegram !== false, allowLater,
      message: custom || ('Версію Solver ' + hit.version + ' заблоковано адміністратором. Оновіть застосунок, щоб продовжити користуватися.')
    };
  }
  if (row && row.banned) {
    return {
      blocked: true, code: 'banned', title: '', tgChannelUrl: tg, reason: row.reason || '',
      showTelegram, allowLater: false,
      message: row.reason
        ? 'Доступ до Solver для цього встановлення заблоковано. Причина: ' + row.reason
        : 'Доступ до Solver для цього встановлення заблоковано адміністратором.'
    };
  }
  const minVc = ctl.minVersionCode || 1;
  if (vc > 0 && vc < minVc) {
    return {
      blocked: true, code: 'outdated', minVersionCode: minVc, title: ctl.gateTitle || '',
      tgChannelUrl: tg, showTelegram, allowLater: !!ctl.allowOutdatedLater, reason: '',
      message: ctl.outdatedMessage || ctl.message || 'Ви користуєтеся застарілою версією Solver. Оновіть застосунок, щоб продовжити користуватися.'
    };
  }
  return {
    blocked: false, code: 'ok', minVersionCode: minVc, tgChannelUrl: tg, showTelegram,
    dailyLimit: row ? (row.dailyLimit || 0) : 0
  };
}

function serverAccessBlock(access, installId, versionCode, versionName, platform) {
  const d = accessDecision(access, installId, versionCode, versionName, platform);
  if (!d.blocked) return null;
  return { code: d.code, message: d.message || 'Доступ обмежено адміністратором.' };
}

// ---------- stats helpers ----------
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
function dayDiff(aMs, bMs) {
  const a = Date.parse(new Date(aMs).toISOString().slice(0, 10));
  const b = Date.parse(new Date(bMs).toISOString().slice(0, 10));
  return Math.round((b - a) / 86400000);
}
function addDayKey(dayKey, n) {
  return new Date(Date.parse(dayKey + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
function dayKeyNumber(dayKey) {
  return Math.round(Date.parse(dayKey + 'T00:00:00Z') / 86400000);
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
function pct(n, d) { return d > 0 ? Math.round(n * 1000 / d) / 10 : 0; }
function round2(n) { return Math.round(n * 100) / 100; }
function round4(n) { return Math.round(n * 10000) / 10000; }
function changePct(cur, prev) {
  if (prev === 0) return cur === 0 ? 0 : null;
  return Math.round((cur - prev) * 1000 / prev) / 10;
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
const MEANINGFUL_EVENTS = new Set([
  'overlay_allowed', 'assistant_started', 'answer_success', 'answer_error',
  'prep_used', 'setting_change', 'icon_changed', 'bubble_color_changed', 'stealth_changed'
]);
// Provider/model/key/URL-like settings never enter public stats payloads;
// raw events stay available only through the owner-only archive/export.
const PRIVATE_SETTING_KEY_RE = /(provider|model|api[_-]?key|own[_-]?key|token|secret|password|passwd|email|base[_-]?url|endpoint|authorization)/i;
function isPrivateSettingKey(key) {
  return PRIVATE_SETTING_KEY_RE.test(String(key || ''));
}
// Stats UI is provider-neutral: provider names, URLs and key-like tokens that
// leak into error text are redacted here. Raw details stay in owner archive/export.
const STATS_PROVIDER_RE = /\b(gemini|groq|openrouter|deepseek|kado|openai|anthropic|claude|mistral|cerebras|perplexity|fireworks|xai|google ai)\b/gi;
const STATS_URL_RE = /https?:\/\/[^\s)\]"']+/gi;
const STATS_KEY_RE = /\b(?:sk|gsk|AIza|or|hf)[-_][A-Za-z0-9_-]{10,}\b/g;
function sanitizeStatsError(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  s = s.replace(STATS_URL_RE, '[посилання]').replace(STATS_KEY_RE, '[ключ]').replace(STATS_PROVIDER_RE, 'сервіс');
  return s.length > 240 ? s.slice(0, 239) + '…' : s;
}

function analyzeEvents(allEventsInput) {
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
        activeDays: new Set(), modes: {}, lastMode: '', lastModeTs: 0, durations: [], confs: [],
        hasOverlay: false, hasStarted: false, hasAnswer: false, hasPrep: false, meaningful: false,
        tokens: 0, settings: {}, settingsTs: {}, lastAnswer: '', lastQuestion: ''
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
      if (e.mode) {
        u.modes[e.mode] = (u.modes[e.mode] || 0) + 1;
        if (e.ts >= (u.lastModeTs || 0)) { u.lastMode = e.mode; u.lastModeTs = e.ts; }
      }
      if (e.duration_ms > 0) u.durations.push(e.duration_ms);
      if (typeof e.confidence === 'number') u.confs.push(e.confidence);
      u.tokens += num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens));
      if (e.answer_text) u.lastAnswer = e.answer_text;
    }
    if (e.event === 'setting_change' && e.setting_key && !isPrivateSettingKey(e.setting_key)) {
      if (e.ts >= (u.settingsTs[e.setting_key] || 0)) {
        u.settings[e.setting_key] = e.setting_value || '';
        u.settingsTs[e.setting_key] = e.ts;
      }
    }
    if (e.event === 'settings_snapshot' && e.setting_value) {
      try {
        const snap = JSON.parse(e.setting_value);
        for (const [k, v] of Object.entries(snap || {})) {
          if (isPrivateSettingKey(k)) continue;
          if (e.ts >= (u.settingsTs[k] || 0)) {
            u.settings[k] = String(v);
            u.settingsTs[k] = e.ts;
          }
        }
      } catch { /* ignore */ }
    }
    if (e.event === 'answer_error') u.errors++;
  }
  const allUsers = Array.from(installs.values());
  const users = allUsers.filter(u => u.meaningful);
  const activeIds = new Set(users.map(u => u.id));
  const events = filteredEvents.filter(e => activeIds.has(e.install_id));
  return { allEventsRaw, filteredEvents, events, installs, users, activeIds };
}

function summarize(allEventsInput, rangeOpts, blockedVersions, archiveInfo) {
  const now = Date.now();
  const today = kyivDayKey(now);
  const analyzed = analyzeEvents(allEventsInput);
  const { installs, users, events } = analyzed;
  const totalInstalls = users.length;
  const activeToday = users.filter(u => u.activeDays.has(today)).length;
  const todayNum = dayKeyNumber(today);
  const since7 = new Set();
  const since30 = new Set();
  for (const u of users) {
    for (const d of u.activeDays) {
      const age = todayNum - dayKeyNumber(d);
      if (age >= 0 && age < 7) since7.add(u.id);
      if (age >= 0 && age < 30) since30.add(u.id);
    }
  }

  let answersTotal = 0, errorsTotal = 0, tokensTotal = 0, searchUsedTotal = 0;
  let tokensInTotal = 0, tokensOutTotal = 0, tokensUnsplitTotal = 0;
  const deviceCounts = {}, androidCounts = {}, versionCounts = {}, countryCounts = {};
  const platformCounts = { android: 0, ios: 0, other: 0 };
  const allDurations = [];
  const allConfs = [];

  const versionStats = new Map();
  for (const e of analyzed.filteredEvents) {
    if (!analyzed.activeIds.has(e.install_id)) continue;
    const v = String(e.app_version || '').trim() || '(невідома)';
    const evPlatform = platformOfRecord(e);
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
      version: v.version, platform, code: parseVersionParts(v.version).reduce((acc, n) => acc * 1000 + n, 0),
      installs: v.installs.size, answers: v.answers, errors: v.errors, launches: v.launches,
      firstTs: v.firstTs, lastTs: v.lastTs,
      firstSeen: v.firstTs ? fmtKyiv(v.firstTs) : '—', lastSeen: v.lastTs ? fmtKyiv(v.lastTs) : '—',
      blocked: !!(b && b.enabled !== false), reason: b ? (b.reason || '') : '', blockedAt: b ? (b.blockedAt || 0) : 0,
      blockTitle: b ? (b.title || '') : '', blockEnabled: b ? b.enabled !== false : false
    };
  }).sort((a, b) => compareVersions(b.version, a.version) || (b.lastTs || 0) - (a.lastTs || 0));

  const allTimeModes = {};
  const allTimeErrors = {};
  const allTimeModeDetail = {};
  for (const e of events) {
    if (e.event === 'answer_success') {
      answersTotal++;
      if (e.mode) allTimeModes[e.mode] = (allTimeModes[e.mode] || 0) + 1;
      if (e.duration_ms > 0) allDurations.push(e.duration_ms);
      if (typeof e.confidence === 'number') allConfs.push(e.confidence);
      if (e.search_used) searchUsedTotal++;
      const tok = num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens));
      tokensTotal += tok;
      const pin = num(e.prompt_tokens), pout = num(e.completion_tokens);
      if (pin || pout) { tokensInTotal += pin; tokensOutTotal += pout; }
      else tokensUnsplitTotal += tok;
      const mk = e.mode || '(без режиму)';
      let md = allTimeModeDetail[mk];
      if (!md) { md = { answers: 0, errors: 0, durations: [], durationSum: 0 }; allTimeModeDetail[mk] = md; }
      md.answers++;
      if (e.duration_ms > 0) { md.durations.push(e.duration_ms); md.durationSum += e.duration_ms; }
    }
    if (e.event === 'answer_error') {
      errorsTotal++;
      const k = sanitizeStatsError(e.error) || 'error';
      allTimeErrors[k] = (allTimeErrors[k] || 0) + 1;
      const mk = e.mode || '(без режиму)';
      let md = allTimeModeDetail[mk];
      if (!md) { md = { answers: 0, errors: 0, durations: [], durationSum: 0 }; allTimeModeDetail[mk] = md; }
      md.errors++;
    }
  }
  const byModeDetail = Object.entries(allTimeModeDetail).map(([mode, md]) => ({
    mode, answers: md.answers, errors: md.errors, requests: md.answers + md.errors,
    errorRatePct: pct(md.errors, md.answers + md.errors),
    avgDurationMs: md.durations.length ? Math.round(md.durationSum / md.durations.length) : 0,
    medianDurationMs: median(md.durations)
  })).sort((a, b) => b.requests - a.requests || b.answers - a.answers || (a.mode < b.mode ? -1 : a.mode > b.mode ? 1 : 0));
  for (const u of users) {
    const devKey = friendlyDeviceName(u.manufacturer, u.model);
    deviceCounts[devKey] = (deviceCounts[devKey] || 0) + 1;
    if (u.android) androidCounts[u.android] = (androidCounts[u.android] || 0) + 1;
    if (u.appVersion) versionCounts[u.appVersion] = (versionCounts[u.appVersion] || 0) + 1;
    if (platformOfUser(u) === 'ios') platformCounts.ios++;
    else if (u.manufacturer || u.model) platformCounts.android++;
    else platformCounts.other++;
    if (u.country) countryCounts[u.country] = (countryCounts[u.country] || 0) + 1;
  }

  const funnel = {
    installs: totalInstalls,
    overlay: users.filter(u => u.hasOverlay).length,
    started: users.filter(u => u.hasStarted).length,
    answered: users.filter(u => u.hasAnswer).length
  };
  let eligible1 = 0, retained1 = 0, eligible7 = 0, retained7 = 0, eligible30 = 0, retained30 = 0;
  let multiDayUsers = 0;
  for (const u of users) {
    if (u.activeDays.size > 1) multiDayUsers++;
    const firstKey = kyivDayKey(u.firstTs);
    const age = todayNum - dayKeyNumber(firstKey);
    if (age >= 1) {
      eligible1++;
      if (u.activeDays.has(addDayKey(firstKey, 1))) retained1++;
    }
    if (age >= 7) {
      eligible7++;
      if (u.activeDays.has(addDayKey(firstKey, 7))) retained7++;
    }
    if (age >= 30) {
      eligible30++;
      if (u.activeDays.has(addDayKey(firstKey, 30))) retained30++;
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

  const settingsDistribution = {};
  for (const u of users) {
    for (const [k, v] of Object.entries(u.settings || {})) {
      if (!settingsDistribution[k]) settingsDistribution[k] = {};
      settingsDistribution[k][v] = (settingsDistribution[k][v] || 0) + 1;
    }
  }

  const minTs = events.length ? Math.min(...events.map(e => e.ts)) : now;
  const range = resolveRange(rangeOpts || {}, minTs, now);
  const periodEvents = events.filter(e => e.ts >= range.fromMs && e.ts <= range.toMs);
  const periodUsers = new Set();
  const periodModes = {}, periodErrors = {}, periodEventCounts = {};
  const periodDurations = [], periodConfs = [];
  let pLaunches = 0, pAnswers = 0, pErrors = 0, pTokens = 0, pSearchUsed = 0;
  let pTokensIn = 0, pTokensOut = 0, pTokensUnsplit = 0;
  const periodModeDetail = {};
  const periodPlatform = {
    android: { users: new Set(), answers: 0, errors: 0, tokens: 0 },
    ios: { users: new Set(), answers: 0, errors: 0, tokens: 0 }
  };
  const periodVersionMap = new Map();
  const periodDurationBuckets = { '< 3 с': 0, '3–7 с': 0, '7–15 с': 0, '15–30 с': 0, '> 30 с': 0 };
  const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
  const reqEvents = [];
  const periodByUser = new Map();
  const hourAgg = Array.from({ length: 24 }, (_, h) => ({ hour: h, requests: 0, success: 0, errors: 0, tokens: 0, users: new Set() }));
  const weekLabels = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
  const weekAgg = weekLabels.map((label, i) => ({ day: i, label, requests: 0, success: 0, errors: 0, tokens: 0, users: new Set() }));
  const peakMaps = { second: new Map(), minute: new Map(), hour: new Map(), day: new Map() };

  const prevFrom = range.fromMs - range.durationMs;
  const prevTo = range.fromMs;
  const prevUsers = new Set();
  let prevAnswers = 0, prevErrors = 0, prevTokens = 0, prevNewUsers = 0;

  for (const e of events) {
    if (e.ts >= prevFrom && e.ts < prevTo) {
      prevUsers.add(e.install_id);
      if (e.event === 'answer_success') { prevAnswers++; prevTokens += num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)); }
      if (e.event === 'answer_error') prevErrors++;
    }
  }
  for (const u of users) if (u.firstTs >= prevFrom && u.firstTs < prevTo) prevNewUsers++;

  for (const e of periodEvents) {
    periodUsers.add(e.install_id);
    periodEventCounts[e.event] = (periodEventCounts[e.event] || 0) + 1;
    const evUser = installs.get(e.install_id);
    const pf = platformOfUser(evUser);
    periodPlatform[pf].users.add(e.install_id);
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
      const mk = e.mode || '(без режиму)';
      let md = periodModeDetail[mk];
      if (!md) { md = { answers: 0, errors: 0, durations: [], durationSum: 0 }; periodModeDetail[mk] = md; }
      const pp = periodPlatform[pf];
      const vKey = String(e.app_version || '').trim() || '(невідома)';
      let pv = periodVersionMap.get(vKey);
      if (!pv) { pv = { answers: 0, errors: 0, users: new Set() }; periodVersionMap.set(vKey, pv); }
      pv.users.add(e.install_id);
      if (isOk) {
        pAnswers++;
        md.answers++;
        pp.answers++;
        pp.tokens += toks;
        pv.answers++;
        if (e.mode) periodModes[e.mode] = (periodModes[e.mode] || 0) + 1;
        if (e.duration_ms > 0) {
          periodDurations.push(e.duration_ms);
          md.durations.push(e.duration_ms); md.durationSum += e.duration_ms;
          const dur = e.duration_ms;
          if (dur < 3000) periodDurationBuckets['< 3 с']++;
          else if (dur < 7000) periodDurationBuckets['3–7 с']++;
          else if (dur < 15000) periodDurationBuckets['7–15 с']++;
          else if (dur < 30000) periodDurationBuckets['15–30 с']++;
          else periodDurationBuckets['> 30 с']++;
        }
        if (typeof e.confidence === 'number') periodConfs.push(e.confidence);
        if (e.search_used) pSearchUsed++;
        pTokens += toks;
        const pin = num(e.prompt_tokens), pout = num(e.completion_tokens);
        if (pin || pout) { pTokensIn += pin; pTokensOut += pout; }
        else pTokensUnsplit += toks;
      } else {
        pErrors++;
        md.errors++;
        pp.errors++;
        pv.errors++;
        const k = sanitizeStatsError(e.error) || 'error';
        periodErrors[k] = (periodErrors[k] || 0) + 1;
      }
      hourAgg[h].requests++; hourAgg[h].success += isOk ? 1 : 0; hourAgg[h].errors += isOk ? 0 : 1; hourAgg[h].tokens += toks;
      weekAgg[wd].requests++; weekAgg[wd].success += isOk ? 1 : 0; weekAgg[wd].errors += isOk ? 0 : 1; weekAgg[wd].tokens += toks;
      heatmap[wd][h]++;
      let pu = periodByUser.get(e.install_id);
      if (!pu) { pu = { id: e.install_id, requests: 0, answers: 0, errors: 0, tokens: 0, hours: {}, lastTs: 0, durationSum: 0, durationCount: 0, modes: {}, modeLastTs: {} }; periodByUser.set(e.install_id, pu); }
      pu.requests++;
      if (isOk) {
        pu.answers++; pu.tokens += toks;
        if (e.duration_ms > 0) { pu.durationSum += e.duration_ms; pu.durationCount++; }
        if (e.mode) {
          pu.modes[e.mode] = (pu.modes[e.mode] || 0) + 1;
          if (ts > (pu.modeLastTs[e.mode] || 0)) pu.modeLastTs[e.mode] = ts;
        }
      } else pu.errors++;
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
      peakMaps.day.get(pDay).count++;
    }
  }
  const periodModeDetailList = Object.entries(periodModeDetail).map(([mode, md]) => ({
    mode, answers: md.answers, errors: md.errors, requests: md.answers + md.errors,
    errorRatePct: pct(md.errors, md.answers + md.errors),
    avgDurationMs: md.durations.length ? Math.round(md.durationSum / md.durations.length) : 0,
    medianDurationMs: median(md.durations)
  })).sort((a, b) => b.requests - a.requests || b.answers - a.answers || (a.mode < b.mode ? -1 : a.mode > b.mode ? 1 : 0));
  const mapPlatformPeriod = pp => ({
    users: pp.users.size, answers: pp.answers, errors: pp.errors,
    requests: pp.answers + pp.errors, errorRatePct: pct(pp.errors, pp.answers + pp.errors), tokens: pp.tokens
  });
  const periodPlatformOut = { android: mapPlatformPeriod(periodPlatform.android), ios: mapPlatformPeriod(periodPlatform.ios) };
  const periodByVersion = {};
  for (const [v, pv] of periodVersionMap.entries()) periodByVersion[v] = pv.answers + pv.errors;
  const topPeak = map => {
    let best = { count: 0, ts: 0 };
    for (const [k, v] of map.entries()) {
      const count = typeof v === 'number' ? v : v.count;
      const ts = typeof v === 'number' ? k : v.ts;
      if (count > best.count) best = { count, ts };
    }
    return best;
  };
  const peaks = {
    second: topPeak(peakMaps.second), minute: topPeak(peakMaps.minute),
    hour: topPeak(peakMaps.hour), day: topPeak(peakMaps.day)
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
    for (const [hKey, c] of Object.entries(pu.hours)) {
      const h = parseInt(hKey, 10);
      if (c > peakHourCount || (c === peakHourCount && (peakHour == null || h < peakHour))) { peakHourCount = c; peakHour = h; }
    }
    let topMode = '', topModeCount = 0, topModeTs = -1;
    for (const [m, c] of Object.entries(pu.modes || {})) {
      const ts = pu.modeLastTs[m] || 0;
      if (c > topModeCount || (c === topModeCount && (ts > topModeTs || (ts === topModeTs && (topMode === '' || m < topMode))))) {
        topModeCount = c; topMode = m; topModeTs = ts;
      }
    }
    return {
      installId: pu.id, idShort: pu.id.slice(0, 8),
      device: u ? friendlyDeviceName(u.manufacturer, u.model) : 'unknown',
      country: u ? u.country : '', appVersion: u ? u.appVersion : '',
      platform: platformOfUser(u),
      requests: pu.requests, answers: pu.answers, errors: pu.errors, tokens: pu.tokens,
      errorRatePct: (pu.answers + pu.errors) > 0 ? pct(pu.errors, pu.answers + pu.errors) : 0,
      avgDurationMs: pu.durationCount ? Math.round(pu.durationSum / pu.durationCount) : 0,
      topMode,
      lastTs: pu.lastTs, lastSeen: pu.lastTs ? fmtKyiv(pu.lastTs) : '—',
      peakHour, peakHourLabel: peakHour != null ? String(peakHour).padStart(2, '0') + ':00–' + String(peakHour).padStart(2, '0') + ':59' : '—',
      peakHourCount
    };
  }).sort((a, b) => b.requests - a.requests || b.answers - a.answers || b.lastTs - a.lastTs || (a.installId < b.installId ? -1 : a.installId > b.installId ? 1 : 0)).slice(0, 30);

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
      tokensIn: pTokensIn,
      tokensOut: pTokensOut,
      tokensUnsplit: pTokensUnsplit,
      successRatePct: (pAnswers + pErrors) > 0 ? pct(pAnswers, pAnswers + pErrors) : 0,
      avgTokensPerRequest: pAnswers ? Math.round(pTokens / pAnswers) : 0,
      avgTokensPerAnswer: pAnswers ? Math.round(pTokens / pAnswers) : 0,
      medianDurationMs: median(periodDurations),
      avgDurationMs: periodDurations.length ? Math.round(periodDurations.reduce((a, b) => a + b, 0) / periodDurations.length) : 0,
      p95DurationMs: percentile(periodDurations, 0.95),
      avgConfidence: periodConfs.length ? Math.round(periodConfs.reduce((a, b) => a + b, 0) / periodConfs.length * 100) / 100 : 0,
      searchUsedTotal: pSearchUsed,
      searchPct: pAnswers ? pct(pSearchUsed, pAnswers) : 0,
      avgRequestsPerActiveUser: periodUsers.size ? Math.round(reqEvents.length / periodUsers.size * 10) / 10 : 0,
      avgAnswersPerUser: periodUsers.size ? Math.round(pAnswers / periodUsers.size * 10) / 10 : 0
    },
    previous: {
      installsNew: prevNewUsers,
      activeUsers: prevUsers.size,
      answers: prevAnswers,
      errors: prevErrors,
      requests: prevAnswers + prevErrors,
      tokensTotal: prevTokens
    },
    delta: {},
    rates, peaks,
    byMode: periodModes, byModeDetail: periodModeDetailList, byError: periodErrors, eventCounts: periodEventCounts,
    platform: periodPlatformOut, byVersion: periodByVersion, durationBuckets: periodDurationBuckets,
    heatmap, byHour, byWeekday, rateSeries
  };
  period.delta = {
    installsNew: changePct(period.totals.installsNew, period.previous.installsNew),
    activeUsers: changePct(period.totals.activeUsers, period.previous.activeUsers),
    answers: changePct(period.totals.answers, period.previous.answers),
    errors: changePct(period.totals.errors, period.previous.errors),
    requests: changePct(period.totals.requests, period.previous.requests),
    tokensTotal: changePct(period.totals.tokensTotal, period.previous.tokensTotal)
  };
  const multiDayPctVal = totalInstalls ? pct(multiDayUsers, totalInstalls) : 0;

  return {
    generatedAt: new Date(now).toISOString(),
    range,
    totals: {
      installs: totalInstalls,
      newToday: users.filter(u => kyivDayKey(u.firstTs) === today).length,
      activeToday, active7d: since7.size, active30d: since30.size,
      dauMauPct: since30.size ? pct(activeToday, since30.size) : 0,
      launches: events.filter(e => e.event === 'app_open' || e.event === 'install').length,
      answers: answersTotal,
      errors: errorsTotal,
      requests: answersTotal + errorsTotal,
      errorRatePct: (answersTotal + errorsTotal) > 0 ? pct(errorsTotal, answersTotal + errorsTotal) : 0,
      successRatePct: (answersTotal + errorsTotal) > 0 ? pct(answersTotal, answersTotal + errorsTotal) : 0,
      avgAnswersPerUser: totalInstalls ? Math.round(answersTotal * 10 / totalInstalls) / 10 : 0,
      avgActiveDaysPerUser: totalInstalls ? Math.round(users.reduce((a, u) => a + u.activeDays.size, 0) / totalInstalls * 10) / 10 : 0,
      medianDurationMs: median(allDurations),
      avgDurationMs: allDurations.length ? Math.round(allDurations.reduce((a, b) => a + b, 0) / allDurations.length) : 0,
      p95DurationMs: percentile(allDurations, 0.95),
      avgConfidence: allConfs.length ? Math.round(allConfs.reduce((a, b) => a + b, 0) / allConfs.length * 100) / 100 : 0,
      tokensTotal, tokensIn: tokensInTotal, tokensOut: tokensOutTotal, tokensUnsplit: tokensUnsplitTotal,
      avgTokensPerAnswer: answersTotal ? Math.round(tokensTotal / answersTotal) : 0,
      searchUsedTotal,
      searchUsedPct: answersTotal ? pct(searchUsedTotal, answersTotal) : 0
    },
    funnel: {
      ...funnel,
      overlayPct: pct(funnel.overlay, funnel.installs), startedPct: pct(funnel.started, funnel.installs), answeredPct: pct(funnel.answered, funnel.installs),
      startedFromOverlayPct: pct(funnel.started, funnel.overlay), answeredFromStartedPct: pct(funnel.answered, funnel.started)
    },
    retention: {
      d1Pct: pct(retained1, eligible1), d1Base: eligible1,
      d7Pct: pct(retained7, eligible7), d7Base: eligible7,
      d30Pct: pct(retained30, eligible30), d30Base: eligible30,
      multiDayPct: multiDayPctVal, multiDayCount: multiDayUsers
    },
    platform: platformCounts,
    byMode: allTimeModes, byModeDetail, byError: allTimeErrors,
    byDevice: deviceCounts, byAndroid: androidCounts,
    byVersion: versionCounts, byCountry: countryCounts,
    versions, settingsDistribution,
    series, period, topUsers,
    history: archiveInfo || null
  };
}

function buildUserList(allEventsInput, accessControl) {
  const analyzed = analyzeEvents(allEventsInput);
  const banMap = new Map(((accessControl && accessControl.bans) || []).map(b => [b.installId, b]));
  return analyzed.users.map(u => {
    const access = banMap.get(u.id) || null;
    const platform = platformOfUser(u);
    const avgDurationMs = u.durations.length ? Math.round(u.durations.reduce((a, b) => a + b, 0) / u.durations.length) : 0;
    const avgConfidence = u.confs.length ? Math.round(u.confs.reduce((a, b) => a + b, 0) / u.confs.length * 100) / 100 : 0;
    return {
      id: u.id, idShort: u.id.slice(0, 8),
      country: u.country, manufacturer: u.manufacturer,
      device: friendlyDeviceName(u.manufacturer, u.model),
      rawDevice: [u.manufacturer, u.model].filter(Boolean).join(' ') || '',
      android: u.android, appVersion: u.appVersion, platform,
      firstTs: u.firstTs, lastTs: u.lastTs,
      firstSeen: fmtKyiv(u.firstTs), lastSeen: fmtKyiv(u.lastTs),
      activeDays: u.activeDays.size,
      launches: u.launches, answers: u.answers, errors: u.errors, requests: u.answers + u.errors,
      tokens: u.tokens, avgTokensPerAnswer: u.answers ? Math.round(u.tokens / u.answers) : 0,
      avgDurationMs, avgConfidence,
      lastMode: u.lastMode,
      modes: u.modes || {},
      settings: u.settings || {},
      banned: !!(access && access.banned),
      banReason: access ? (access.reason || '') : '',
      dailyLimit: access ? (access.dailyLimit || 0) : 0,
      status: access && access.banned ? 'banned' : (access && access.dailyLimit > 0 ? 'limited' : 'active'),
      hasOverlay: u.hasOverlay, hasStarted: u.hasStarted, hasAnswer: u.hasAnswer
    };
  }).sort((a, b) => b.lastTs - a.lastTs);
}

function queryUsersList(userList, params) {
  const search = String(params.search || '').trim().toLowerCase();
  const status = String(params.status || 'all');
  const platform = String(params.platform || 'all');
  const version = String(params.version || '').trim();
  const sort = String(params.sort || 'last_desc');
  const page = Math.max(1, parseInt(params.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(10, parseInt(params.pageSize, 10) || 40));
  let list = userList.filter(u => {
    if (status === 'banned' && !u.banned) return false;
    if (status === 'limited' && !(u.dailyLimit > 0)) return false;
    if (status === 'active' && (u.banned || u.dailyLimit > 0)) return false;
    if (status === 'with_answers' && !(u.answers > 0)) return false;
    if (platform !== 'all' && u.platform !== platform) return false;
    if (version && u.appVersion !== version) return false;
    if (search) {
      const hay = [u.id, u.device, u.rawDevice, u.manufacturer, u.country, u.appVersion, u.android].join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
  const cmp = {
    last_desc: (a, b) => b.lastTs - a.lastTs,
    last_asc: (a, b) => a.lastTs - b.lastTs,
    first_desc: (a, b) => b.firstTs - a.firstTs,
    first_asc: (a, b) => a.firstTs - b.firstTs,
    answers_desc: (a, b) => b.answers - a.answers || b.lastTs - a.lastTs,
    tokens_desc: (a, b) => b.tokens - a.tokens || b.lastTs - a.lastTs,
    errors_desc: (a, b) => b.errors - a.errors || b.lastTs - a.lastTs,
    active_days_desc: (a, b) => b.activeDays - a.activeDays || b.lastTs - a.lastTs
  };
  list = list.slice().sort(cmp[sort] || cmp.last_desc);
  const total = list.length;
  const start = (page - 1) * pageSize;
  return { total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), users: list.slice(start, start + pageSize) };
}

// ---------- D1 SQL aggregation (Cloudflare Workers Free has a 10 ms CPU budget) ----------
// Loading tens of thousands of event rows into JS and summarizing them in memory
// exceeds the Workers Free CPU limit. These helpers push filtering, grouping,
// pagination and top-N selection into SQLite/D1 and only assemble small results in JS.
// The in-memory summarize()/buildUserList() path above stays for DB-less tests.

function sqlQuote(v) {
  return "'" + String(v == null ? '' : v).replace(/'/g, "''") + "'";
}
function parseSqlJson(text, fallback) {
  if (text != null && typeof text === 'object') return text;
  try {
    const v = JSON.parse(text == null ? '' : text);
    return v == null ? fallback : v;
  } catch { return fallback; }
}
function sqlInternalCondition(alias) {
  const expr = "LOWER(COALESCE(" + alias + ".manufacturer,'') || ' ' || COALESCE(" + alias + ".model,''))";
  return INTERNAL_LIKE_PATTERNS.map(p => expr + " LIKE '" + p + "'").join(' OR ') +
    " OR LOWER(COALESCE(" + alias + ".install_id,'')) IN (" + sqlPlaceholderInstallIds() + ")";
}
// Europe/Kyiv local time: UTC+2 in winter, UTC+3 during DST (last Sunday of
// March 01:00 UTC .. last Sunday of October 01:00 UTC). SQLite on D1 has no tz
// database, so the offset is derived from the timestamp itself.
function sqlKyivLocalMs(tsExpr) {
  const s = `(${tsExpr})`;
  const yr = `CAST(strftime('%Y', ${s} / 1000, 'unixepoch') AS INTEGER)`;
  const lastMar = `(31 - CAST(strftime('%w', ${yr} || '-03-31') AS INTEGER))`;
  const lastOct = `(31 - CAST(strftime('%w', ${yr} || '-10-31') AS INTEGER))`;
  const start = `(CAST(strftime('%s', ${yr} || '-03-' || printf('%02d', ${lastMar}) || ' 01:00:00') AS INTEGER) * 1000)`;
  const end = `(CAST(strftime('%s', ${yr} || '-10-' || printf('%02d', ${lastOct}) || ' 01:00:00') AS INTEGER) * 1000)`;
  return `(${s} + CASE WHEN ${s} >= ${start} AND ${s} < ${end} THEN 10800000 ELSE 7200000 END)`;
}
function sqlLocalDay(localMsExpr) { return `date((${localMsExpr}) / 1000, 'unixepoch')`; }
function sqlTok(a) {
  return `(CASE WHEN COALESCE(${a}.tokens,0) != 0 THEN ${a}.tokens ELSE COALESCE(${a}.prompt_tokens,0) + COALESCE(${a}.completion_tokens,0) END)`;
}
function sqlTokIn(a) {
  return `(CASE WHEN COALESCE(${a}.prompt_tokens,0) != 0 OR COALESCE(${a}.completion_tokens,0) != 0 THEN COALESCE(${a}.prompt_tokens,0) ELSE 0 END)`;
}
function sqlTokOut(a) {
  return `(CASE WHEN COALESCE(${a}.prompt_tokens,0) != 0 OR COALESCE(${a}.completion_tokens,0) != 0 THEN COALESCE(${a}.completion_tokens,0) ELSE 0 END)`;
}
function sqlTokUnsplit(a) {
  return `(CASE WHEN COALESCE(${a}.prompt_tokens,0) = 0 AND COALESCE(${a}.completion_tokens,0) = 0 THEN ${sqlTok(a)} ELSE 0 END)`;
}
function sqlPublicSetting(keyExpr) {
  const k = `LOWER(COALESCE(${keyExpr},''))`;
  const pats = [
    'provider', 'model', 'api_key', 'api-key', 'apikey', 'own_key', 'own-key', 'ownkey',
    'token', 'secret', 'password', 'passwd', 'email', 'base_url', 'base-url', 'baseurl',
    'endpoint', 'authorization'
  ];
  return pats.map(p => `${k} NOT LIKE '%${p}%'`).join(' AND ');
}
function sqlIsIosRecord(alias) {
  return `(LOWER(TRIM(COALESCE(${alias}.app_version,''))) LIKE 'ios-%' OR UPPER(COALESCE(${alias}.mode,'')) = 'IOS' OR LOWER(COALESCE(${alias}.manufacturer,'')) = 'apple')`;
}
function sqlIsIosProfile(alias) {
  return `(LOWER(COALESCE(${alias}.latest_manufacturer,'')) = 'apple' OR LOWER(TRIM(COALESCE(${alias}.latest_app_version,''))) LIKE 'ios-%' OR UPPER(COALESCE(${alias}.latest_last_mode,'')) = 'IOS')`;
}
function sqlMeaningfulIn() {
  return '(' + Array.from(MEANINGFUL_EVENTS).map(sqlQuote).join(',') + ')';
}
function sqlValidInstallCte(alias) {
  const name = alias || '_v2';
  return `${name} AS MATERIALIZED (
  SELECT s.install_id, s.first_ts, s.last_ts, s.first_day, s.last_day,
    s.launches, s.answers, s.errors, s.tokens, s.tokens_in, s.tokens_out, s.tokens_unsplit,
    s.search_used, s.duration_sum, s.duration_count, s.conf_sum, s.conf_count,
    s.has_overlay, s.has_started, s.has_answer, s.active_days,
    s.latest_country, s.latest_manufacturer, s.latest_model, s.latest_android,
    s.latest_app_version, s.latest_last_mode,
    (CASE WHEN ${sqlIsIosProfile('s')} THEN 1 ELSE 0 END) AS is_ios
  FROM install_stats s
  WHERE s.meaningful = 1 AND s.internal = 0
)`;
}

function buildVersionsFromSql(rows, blockedVersions) {
  const map = new Map();
  for (const r of rows || []) {
    const version = String(r.version == null ? '' : r.version);
    if (!version) continue;
    map.set(version, {
      version,
      installs: num(r.installs),
      answers: num(r.answers),
      errors: num(r.errors),
      launches: num(r.launches),
      firstTs: num(r.firstTs),
      lastTs: num(r.lastTs),
      hasIos: !!num(r.hasIos),
      hasAndroid: !!num(r.hasAndroid)
    });
  }
  for (const b of blockedVersions || []) {
    const v = String(b.version || '').trim();
    if (!v || map.has(v)) continue;
    const bp = normalizeBlockPlatform(b.platform) || (isIosVersionValue(v) ? 'ios' : 'android');
    map.set(v, {
      version: v, installs: 0, answers: 0, errors: 0, launches: 0,
      firstTs: 0, lastTs: 0, hasIos: bp === 'ios', hasAndroid: bp === 'android'
    });
  }
  const blockedMap = new Map((blockedVersions || []).map(b => [String(b.version || '').toLowerCase(), b]));
  return Array.from(map.values()).map(v => {
    const b = blockedMap.get(v.version.toLowerCase());
    let platform = 'android';
    if (isIosVersionValue(v.version)) platform = 'ios';
    else if (v.hasIos && !v.hasAndroid) platform = 'ios';
    else if (v.hasIos && v.hasAndroid) platform = 'mixed';
    return {
      version: v.version,
      platform,
      code: parseVersionParts(v.version).reduce((acc, n) => acc * 1000 + n, 0),
      installs: v.installs, answers: v.answers, errors: v.errors, launches: v.launches,
      firstTs: v.firstTs, lastTs: v.lastTs,
      firstSeen: v.firstTs ? fmtKyiv(v.firstTs) : '—',
      lastSeen: v.lastTs ? fmtKyiv(v.lastTs) : '—',
      blocked: !!(b && b.enabled !== false),
      reason: b ? (b.reason || '') : '',
      blockedAt: b ? (b.blockedAt || 0) : 0,
      blockTitle: b ? (b.title || '') : '',
      blockEnabled: b ? b.enabled !== false : false
    };
  }).sort((a, b) => compareVersions(b.version, a.version) || (b.lastTs || 0) - (a.lastTs || 0));
}

function parseModeDetailRows(rows) {
  return (rows || []).map(r => {
    const answers = num(r.answers), errors = num(r.errors);
    const durationCount = num(r.durationCount);
    return {
      mode: String(r.mode || ''),
      answers, errors, requests: answers + errors,
      errorRatePct: (answers + errors) > 0 ? pct(errors, answers + errors) : 0,
      avgDurationMs: durationCount ? Math.round(num(r.durationSum) / durationCount) : 0,
      medianDurationMs: num(r.medianDurationMs)
    };
  }).sort((a, b) => b.requests - a.requests || b.answers - a.answers || (a.mode < b.mode ? -1 : a.mode > b.mode ? 1 : 0));
}

function sanitizeErrorCountRows(rows) {
  const out = {};
  for (const r of rows || []) {
    const k = sanitizeStatsError(r.error) || 'error';
    out[k] = (out[k] || 0) + num(r.c);
  }
  return out;
}

function overviewSeriesDays(now) {
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(kyivDayKey(now - i * 86400000));
  return days;
}

// Precomputes Kyiv DST bounds for the queried range in JS so generated SQL
// needs no recursive year CTE or per-row timezone lookup.
function sqlKyivLocalRangeExpr(tsExpr, fromMs, toMs) {
  const s = `(${tsExpr})`;
  const lo = Math.min(fromMs, toMs), hi = Math.max(fromMs, toMs);
  const y0 = new Date(lo).getUTCFullYear(), y1 = new Date(hi).getUTCFullYear();
  const parts = [];
  for (let y = y0; y <= y1; y++) {
    const mar31 = Date.UTC(y, 2, 31), oct31 = Date.UTC(y, 9, 31);
    parts.push({
      start: mar31 - new Date(mar31).getUTCDay() * 86400000 + 3600000,
      end: oct31 - new Date(oct31).getUTCDay() * 86400000 + 3600000
    });
  }
  if (!parts.length) return `(${s} + 7200000)`;
  if (parts.length === 1) {
    const p = parts[0];
    return `(${s} + CASE WHEN ${s} >= ${p.start} AND ${s} < ${p.end} THEN 10800000 ELSE 7200000 END)`;
  }
  const whens = parts.map(p => `WHEN ${s} >= ${p.start} AND ${s} < ${p.end} THEN 10800000`).join(' ');
  return `(${s} + CASE ${whens} ELSE 7200000 END)`;
}

const OVERVIEW_EVENT_TYPES = [
  'answer_success', 'answer_error', 'app_open', 'install', 'assistant_started',
  'overlay_allowed', 'prep_used', 'setting_change', 'settings_snapshot',
  'icon_changed', 'bubble_color_changed', 'stealth_changed'
];

// Compact per-mode duration histogram: {"MODE":"d[:c],d[:c],..."} (c omitted when 1).
// Computes total/median/p95/per-mode medians/buckets in one parse + k-way merge.
function parseDurationHistText(text) {
  const out = {
    total: 0, median: 0, p95: 0, medians: new Map(),
    buckets: { lt3: 0, lt7: 0, lt15: 0, lt30: 0, gt30: 0 }
  };
  if (!text) return out;
  let obj;
  try { obj = JSON.parse(text); } catch { return out; }
  if (!obj || typeof obj !== 'object') return out;
  const modes = Object.keys(obj);
  const nb = modes.length;
  if (!nb) return out;
  const ds = [], cs = [], blocks = new Array(nb);
  let total = 0, lt3 = 0, lt7 = 0, lt15 = 0, lt30 = 0, gt30 = 0;
  for (let mi = 0; mi < nb; mi++) {
    const mode = modes[mi];
    const s = obj[mode];
    const start = ds.length;
    let mt = 0;
    if (typeof s === 'string' && s) {
      let i = 0;
      const len = s.length;
      while (i < len) {
        let d = 0;
        while (i < len) {
          const ch = s.charCodeAt(i);
          if (ch < 48 || ch > 57) break;
          d = d * 10 + (ch - 48);
          i++;
        }
        let c = 1;
        if (i < len && s.charCodeAt(i) === 58) {
          i++;
          c = 0;
          while (i < len) {
            const ch = s.charCodeAt(i);
            if (ch < 48 || ch > 57) break;
            c = c * 10 + (ch - 48);
            i++;
          }
        }
        if (i < len) {
          if (s.charCodeAt(i) === 44) i++;
          else {
            while (i < len && s.charCodeAt(i) !== 44) i++;
            if (i < len) i++;
          }
        }
        if (!c && !d) continue;
        ds.push(d); cs.push(c); mt += c;
        if (d < 3000) lt3 += c;
        else if (d < 7000) lt7 += c;
        else if (d < 15000) lt15 += c;
        else if (d < 30000) lt30 += c;
        else gt30 += c;
      }
    }
    total += mt;
    blocks[mi] = { mode, start, end: ds.length, cur: start, cum: 0, rank: Math.floor(mt / 2) + 1, medDone: false };
  }
  out.total = total;
  out.buckets.lt3 = lt3; out.buckets.lt7 = lt7; out.buckets.lt15 = lt15;
  out.buckets.lt30 = lt30; out.buckets.gt30 = gt30;
  if (!total) return out;
  const medRank = Math.floor(total / 2) + 1;
  const p95Rank = Math.floor((95 * total + 99) / 100);
  let cum = 0, medSet = false, p95Set = false, modeDone = 0;
  while (true) {
    let bestD = Infinity, best = -1;
    for (let b = 0; b < nb; b++) {
      const bl = blocks[b];
      if (bl.cur < bl.end) {
        const d = ds[bl.cur];
        if (d < bestD) { bestD = d; best = b; }
      }
    }
    if (best < 0) break;
    const bl = blocks[best];
    const c = cs[bl.cur++];
    cum += c;
    if (!medSet && cum >= medRank) { out.median = bestD; medSet = true; }
    if (!p95Set && cum >= p95Rank) { out.p95 = bestD; p95Set = true; }
    bl.cum += c;
    if (!bl.medDone && bl.cum >= bl.rank) {
      out.medians.set(bl.mode, bestD);
      bl.medDone = true;
      modeDone++;
    }
    if (medSet && p95Set && modeDone >= nb) break;
  }
  return out;
}

// Compact second histogram for answer events: "hexOffsetSec[:count],..." sorted by time.
// Offsets are seconds from Math.floor(fromMs/1000); count omitted when 1.
function peaksFromSecondText(text, baseSec) {
  const out = { secondCount: 0, secondTs: 0, minuteCount: 0, minuteTs: 0 };
  if (!text) return out;
  let i = 0;
  const len = text.length;
  let secondCount = 0, secondSec = 0;
  const mins = new Map();
  while (i < len) {
    let off = 0, any = false;
    while (i < len) {
      const ch = text.charCodeAt(i);
      let v;
      if (ch >= 48 && ch <= 57) v = ch - 48;
      else if (ch >= 97 && ch <= 102) v = ch - 87;
      else if (ch >= 65 && ch <= 70) v = ch - 55;
      else break;
      off = off * 16 + v;
      any = true;
      i++;
    }
    if (!any) { i++; continue; }
    let c = 1;
    if (i < len && text.charCodeAt(i) === 58) {
      i++;
      c = 0;
      while (i < len) {
        const ch = text.charCodeAt(i);
        if (ch < 48 || ch > 57) break;
        c = c * 10 + (ch - 48);
        i++;
      }
    }
    if (i < len && text.charCodeAt(i) === 44) i++;
    const sec = baseSec + off;
    if (c > secondCount || (c === secondCount && sec > secondSec)) {
      secondCount = c; secondSec = sec;
    }
    const mi = Math.floor(sec / 60);
    mins.set(mi, (mins.get(mi) || 0) + c);
  }
  let minuteCount = 0, minuteIdx = 0;
  for (const [mi, c] of mins) {
    if (c > minuteCount || (c === minuteCount && mi > minuteIdx)) {
      minuteCount = c; minuteIdx = mi;
    }
  }
  out.secondCount = secondCount;
  out.secondTs = secondSec * 1000;
  out.minuteCount = minuteCount;
  out.minuteTs = minuteIdx * 60000;
  return out;
}

function canDerivePeakHour(bucketMs) {
  return bucketMs > 0 && bucketMs <= 3600000 && 3600000 % bucketMs === 0;
}

function peaksFromRateBuckets(rows, bucketStart, bucketMs) {
  const hours = new Map();
  for (let i = 0; i < (rows || []).length; i++) {
    const r = rows[i];
    const bi = parseInt(r.i, 10);
    const c = num(r.requests);
    if (!(bi >= 0) || !c) continue;
    const hb = Math.floor((bucketStart + bi * bucketMs) / 3600000);
    hours.set(hb, (hours.get(hb) || 0) + c);
  }
  let count = 0, idx = 0;
  for (const [hb, c] of hours) {
    if (c > count || (c === count && hb > idx)) { count = c; idx = hb; }
  }
  return { count, ts: idx * 3600000 };
}

function sqlOverviewAllTime(now) {
  const today = kyivDayKey(now);
  const days = overviewSeriesDays(now);
  const sStart = days[0], sEnd = days[days.length - 1];
  const valid = sqlValidInstallCte('_v2');
  return `WITH
${valid},
_vsum AS (
  SELECT COUNT(*) AS installs,
    COALESCE(SUM(CASE WHEN first_day = ${sqlQuote(today)} THEN 1 ELSE 0 END),0) AS new_today,
    COALESCE(SUM(CASE WHEN last_day = ${sqlQuote(today)} THEN 1 ELSE 0 END),0) AS active_today,
    COALESCE(SUM(CASE WHEN last_day BETWEEN date(${sqlQuote(today)},'-6 days') AND ${sqlQuote(today)} THEN 1 ELSE 0 END),0) AS active_7d,
    COALESCE(SUM(CASE WHEN last_day BETWEEN date(${sqlQuote(today)},'-29 days') AND ${sqlQuote(today)} THEN 1 ELSE 0 END),0) AS active_30d,
    COALESCE(SUM(active_days),0) AS active_days_sum,
    COALESCE(SUM(CASE WHEN active_days > 1 THEN 1 ELSE 0 END),0) AS multi_day,
    COALESCE(SUM(has_overlay),0) AS funnel_overlay,
    COALESCE(SUM(has_started),0) AS funnel_started,
    COALESCE(SUM(has_answer),0) AS funnel_answered,
    COALESCE(SUM(CASE WHEN is_ios = 1 THEN 1 ELSE 0 END),0) AS platform_ios,
    COALESCE(SUM(CASE WHEN is_ios = 0 AND (COALESCE(latest_manufacturer,'') != '' OR COALESCE(latest_model,'') != '') THEN 1 ELSE 0 END),0) AS platform_android,
    COALESCE(SUM(CASE WHEN is_ios = 0 AND COALESCE(latest_manufacturer,'') = '' AND COALESCE(latest_model,'') = '' THEN 1 ELSE 0 END),0) AS platform_other,
    MIN(first_ts) AS min_ts, MAX(last_ts) AS max_ts,
    COALESCE(SUM(launches),0) AS launches,
    COALESCE(SUM(answers),0) AS answers,
    COALESCE(SUM(errors),0) AS errors,
    COALESCE(SUM(tokens),0) AS tokens_total,
    COALESCE(SUM(tokens_in),0) AS tokens_in,
    COALESCE(SUM(tokens_out),0) AS tokens_out,
    COALESCE(SUM(tokens_unsplit),0) AS tokens_unsplit,
    COALESCE(SUM(search_used),0) AS search_used,
    COALESCE(SUM(conf_sum),0) AS conf_sum,
    COALESCE(SUM(conf_count),0) AS conf_count,
    COALESCE(SUM(duration_sum),0) AS dur_sum,
    COALESCE(SUM(duration_count),0) AS dur_count
  FROM _v2
),
_ret AS (
  SELECT
    COALESCE(SUM(CASE WHEN first_day <= date(${sqlQuote(today)},'-1 day') THEN 1 ELSE 0 END),0) AS eligible1,
    COALESCE(SUM(CASE WHEN first_day <= date(${sqlQuote(today)},'-1 day') AND EXISTS (SELECT 1 FROM install_days d WHERE d.install_id = _v2.install_id AND d.day = date(_v2.first_day,'+1 day')) THEN 1 ELSE 0 END),0) AS retained1,
    COALESCE(SUM(CASE WHEN first_day <= date(${sqlQuote(today)},'-7 days') THEN 1 ELSE 0 END),0) AS eligible7,
    COALESCE(SUM(CASE WHEN first_day <= date(${sqlQuote(today)},'-7 days') AND EXISTS (SELECT 1 FROM install_days d WHERE d.install_id = _v2.install_id AND d.day = date(_v2.first_day,'+7 days')) THEN 1 ELSE 0 END),0) AS retained7,
    COALESCE(SUM(CASE WHEN first_day <= date(${sqlQuote(today)},'-30 days') THEN 1 ELSE 0 END),0) AS eligible30,
    COALESCE(SUM(CASE WHEN first_day <= date(${sqlQuote(today)},'-30 days') AND EXISTS (SELECT 1 FROM install_days d WHERE d.install_id = _v2.install_id AND d.day = date(_v2.first_day,'+30 days')) THEN 1 ELSE 0 END),0) AS retained30
  FROM _v2
),
_mode_agg AS (
  SELECT COALESCE(m.mode,'') AS mode,
    COALESCE(SUM(m.answers),0) AS answers,
    COALESCE(SUM(m.errors),0) AS errors,
    COALESCE(SUM(m.duration_sum),0) AS duration_sum,
    COALESCE(SUM(m.duration_count),0) AS duration_count
  FROM install_modes m JOIN _v2 v ON v.install_id = m.install_id
  GROUP BY 1
),
_versions AS (
  SELECT iv.version AS version,
    COUNT(*) AS installs,
    COALESCE(SUM(iv.answers),0) AS answers,
    COALESCE(SUM(iv.errors),0) AS errors,
    COALESCE(SUM(iv.launches),0) AS launches,
    MIN(iv.first_ts) AS first_ts, MAX(iv.last_ts) AS last_ts,
    MAX(iv.has_ios) AS has_ios, MAX(iv.has_android) AS has_android
  FROM install_versions iv JOIN _v2 v ON v.install_id = iv.install_id
  GROUP BY iv.version
),
_series AS (
  SELECT d.day AS day,
    COALESCE(SUM(d.answers),0) AS answers,
    COALESCE(SUM(d.errors),0) AS errors,
    COALESCE(SUM(d.launches),0) AS opens,
    COALESCE(SUM(d.tokens),0) AS tokens
  FROM install_days d JOIN _v2 v ON v.install_id = d.install_id
  WHERE d.day BETWEEN ${sqlQuote(sStart)} AND ${sqlQuote(sEnd)}
  GROUP BY d.day
)
SELECT
  v.installs, v.new_today, v.active_today, v.active_7d, v.active_30d,
  v.active_days_sum, v.multi_day,
  v.funnel_overlay, v.funnel_started, v.funnel_answered,
  v.platform_ios, v.platform_android, v.platform_other, v.min_ts, v.max_ts,
  ra.eligible1, ra.retained1, ra.eligible7, ra.retained7, ra.eligible30, ra.retained30,
  v.launches, v.answers, v.errors, v.tokens_total, v.tokens_in, v.tokens_out, v.tokens_unsplit,
  v.search_used, v.conf_sum, v.conf_count, v.dur_sum, v.dur_count,
  (SELECT COALESCE(json_group_object(hm, h), '{}') FROM (
    SELECT hm, group_concat(hd || CASE WHEN hc > 1 THEN ':' || hc ELSE '' END, ',') AS h
    FROM (
      SELECT COALESCE(NULLIF(e.mode,''),'(без режиму)') AS hm, e.duration_ms AS hd, COUNT(*) AS hc
      FROM events e INDEXED BY idx_events_type_ts
      WHERE e.event = 'answer_success' AND e.duration_ms > 0
        AND e.install_id IN (SELECT install_id FROM install_stats WHERE meaningful = 1 AND internal = 0)
      GROUP BY 1, 2 ORDER BY 1, 2
    ) GROUP BY hm
  )) AS duration_text,
  (SELECT COALESCE(json_group_array(json_object('mode', m.mode, 'c', m.answers)), '[]')
     FROM _mode_agg m WHERE m.mode != '' AND m.answers > 0) AS modes_json,
  (SELECT COALESCE(json_group_array(json_object(
      'mode', d.mode, 'answers', d.answers, 'errors', d.errors,
      'durationSum', d.duration_sum, 'durationCount', d.duration_count,
      'medianDurationMs', 0
    )), '[]') FROM (
      SELECT CASE WHEN m.mode = '' THEN '(без режиму)' ELSE m.mode END AS mode,
        SUM(m.answers) AS answers, SUM(m.errors) AS errors,
        SUM(m.duration_sum) AS duration_sum, SUM(m.duration_count) AS duration_count
      FROM _mode_agg m GROUP BY 1
    ) d) AS mode_detail_json,
  (SELECT COALESCE(json_group_array(json_object('error', err, 'c', c)), '[]') FROM (
    SELECT COALESCE(ie.error,'') AS err, SUM(ie.c) AS c
    FROM install_errors ie JOIN _v2 v ON v.install_id = ie.install_id
    GROUP BY COALESCE(ie.error,'')
  )) AS errors_json,
  (SELECT COALESCE(json_group_array(json_object(
      'version', version, 'installs', installs, 'answers', answers, 'errors', errors, 'launches', launches,
      'firstTs', first_ts, 'lastTs', last_ts, 'hasIos', has_ios, 'hasAndroid', has_android
    )), '[]') FROM _versions) AS versions_json,
  (SELECT COALESCE(json_group_array(json_object('mf', mf, 'md', md, 'c', c)), '[]') FROM (
    SELECT COALESCE(latest_manufacturer,'') AS mf, COALESCE(latest_model,'') AS md, COUNT(*) AS c
    FROM _v2 GROUP BY 1, 2
  )) AS devices_json,
  (SELECT COALESCE(json_group_array(json_object('k', k, 'c', c)), '[]') FROM (
    SELECT latest_android AS k, COUNT(*) AS c FROM _v2
    WHERE COALESCE(latest_android,'') != '' GROUP BY 1
  )) AS android_json,
  (SELECT COALESCE(json_group_array(json_object('k', k, 'c', c)), '[]') FROM (
    SELECT latest_app_version AS k, COUNT(*) AS c FROM _v2
    WHERE COALESCE(latest_app_version,'') != '' GROUP BY 1
  )) AS userversions_json,
  (SELECT COALESCE(json_group_array(json_object('k', k, 'c', c)), '[]') FROM (
    SELECT latest_country AS k, COUNT(*) AS c FROM _v2
    WHERE COALESCE(latest_country,'') != '' GROUP BY 1
  )) AS countries_json,
  (SELECT COALESCE(json_group_array(json_object('k', k, 'v', v, 'c', c)), '[]') FROM (
    SELECT s.setting_key AS k, s.setting_value AS v, COUNT(*) AS c
    FROM install_settings s
    WHERE s.install_id IN (SELECT install_id FROM _v2) AND ${sqlPublicSetting('s.setting_key')}
    GROUP BY s.setting_key, s.setting_value
  )) AS settings_json,
  (SELECT COALESCE(json_group_array(json_object(
      'day', day, 'answers', answers, 'errors', errors, 'opens', opens, 'tokens', tokens
    )), '[]') FROM (SELECT * FROM _series ORDER BY day)) AS series_json
FROM _vsum v, _ret ra`;
}

async function queryOverviewAllTimeSql(env, now) {
  const row = (await env.DB.prepare(sqlOverviewAllTime(now)).first()) || {};
  const dur = parseDurationHistText(row.duration_text);
  row.median_duration = dur.median;
  row.p95_duration = dur.p95;
  delete row.duration_text;
  const md = parseSqlJson(row.mode_detail_json, []);
  for (let i = 0; i < md.length; i++) {
    const r = md[i];
    r.medianDurationMs = dur.medians.get(String(r.mode == null ? '' : r.mode)) || 0;
  }
  row.mode_detail_json = md;
  row._dur = dur;
  return row;
}

function sqlOverviewPeriod(fromMs, toMs, bucketStart, bucketMs, bucketCount, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const reuseDuration = !!(opts.reuseDuration || opts.reuseHist || options === true);
  const prevEmpty = !!opts.prevEmpty;
  const derivePeakHour = opts.derivePeakHour != null ? !!opts.derivePeakHour : canDerivePeakHour(bucketMs);
  const prevFrom = fromMs - (toMs - fromMs);
  const prevTo = fromMs;
  const baseSec = Math.floor(fromMs / 1000);
  const histCol = reuseDuration ? '' : `,
  (SELECT COALESCE(json_group_object(m, h), '{}') FROM (
    SELECT m, group_concat(d || CASE WHEN c > 1 THEN ':' || c ELSE '' END, ',') AS h
    FROM (
      SELECT COALESCE(NULLIF(e.mode,''),'(без режиму)') AS m, e.duration_ms AS d, COUNT(*) AS c
      FROM events e INDEXED BY idx_events_type_ts
      WHERE e.event = 'answer_success' AND e.duration_ms > 0
        AND e.ts >= ${fromMs} AND e.ts <= ${toMs}
        AND e.install_id IN (SELECT install_id FROM _valid)
      GROUP BY 1, 2 ORDER BY 1, 2
    ) GROUP BY m
  )) AS duration_text`;
  const prevCte = prevEmpty
    ? `_prev_agg AS (
  SELECT 0 AS active_users, 0 AS answers, 0 AS errors, 0 AS tokens
)`
    : `_prev_agg AS (
  SELECT COUNT(DISTINCT e.install_id) AS active_users,
    COALESCE(SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END),0) AS answers,
    COALESCE(SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END),0) AS errors,
    COALESCE(SUM(CASE WHEN e.event = 'answer_success' THEN ${sqlTok('e')} ELSE 0 END),0) AS tokens
  FROM events e INDEXED BY idx_events_ts
  WHERE e.ts >= ${prevFrom} AND e.ts < ${prevTo}
    AND e.install_id IN (SELECT install_id FROM _valid)
)`;
  const peakHCte = derivePeakHour ? '' : `,
_peak_h AS MATERIALIZED (
  SELECT hb * 3600000 AS ts, SUM(n) AS c FROM _agrp GROUP BY hb ORDER BY c DESC, hb DESC LIMIT 1
)`;
  const peakHCols = derivePeakHour ? '' : `,
  (SELECT c FROM _peak_h) AS peak_hour_count,
  (SELECT ts FROM _peak_h) AS peak_hour_ts`;
  const localTsExpr = sqlKyivLocalRangeExpr('e.ts', fromMs, toMs);
  const hbCol = derivePeakHour ? '' : `,
    CAST(x.ts / 3600000 AS INTEGER) AS hb`;
  const agrpGroupCols = derivePeakHour ? '1,2,3,4,5,6,7,8,9' : '1,2,3,4,5,6,7,8,9,10';
  return `WITH
_valid AS MATERIALIZED (SELECT install_id, first_ts FROM install_stats WHERE meaningful = 1 AND internal = 0),
_agrp AS MATERIALIZED (
  SELECT x.install_id, x.ok,
    (CAST(x.local_ts / 3600000 AS INTEGER) % 24) AS h,
    ((CAST(x.local_ts / 86400000 AS INTEGER) + 3) % 7) AS wd,
    CAST(x.local_ts / 86400000 AS INTEGER) AS local_day,
    CAST((x.ts - ${bucketStart}) / ${bucketMs} AS INTEGER) AS bi${hbCol},
    x.mode, x.ver, x.err,
    COUNT(*) AS n,
    SUM(x.tok) AS tokens,
    SUM(x.tok_in) AS tok_in,
    SUM(x.tok_out) AS tok_out,
    SUM(x.tok_unsplit) AS tok_unsplit,
    SUM(CASE WHEN x.ok = 1 AND x.search_used THEN 1 ELSE 0 END) AS search,
    SUM(CASE WHEN x.ok = 1 AND x.confidence IS NOT NULL THEN x.confidence ELSE 0 END) AS conf_sum,
    SUM(CASE WHEN x.ok = 1 AND x.confidence IS NOT NULL THEN 1 ELSE 0 END) AS conf_count,
    SUM(CASE WHEN x.ok = 1 AND x.duration_ms > 0 THEN x.duration_ms ELSE 0 END) AS dur_sum,
    SUM(CASE WHEN x.ok = 1 AND x.duration_ms > 0 THEN 1 ELSE 0 END) AS dur_count,
    MAX(x.ts) AS last_ts
  FROM (
    SELECT e.install_id, e.ts, e.duration_ms, e.confidence, e.search_used,
      CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END AS ok,
      CASE WHEN e.event = 'answer_success' THEN ${sqlTok('e')} ELSE 0 END AS tok,
      CASE WHEN e.event = 'answer_success' THEN ${sqlTokIn('e')} ELSE 0 END AS tok_in,
      CASE WHEN e.event = 'answer_success' THEN ${sqlTokOut('e')} ELSE 0 END AS tok_out,
      CASE WHEN e.event = 'answer_success' THEN ${sqlTokUnsplit('e')} ELSE 0 END AS tok_unsplit,
      COALESCE(e.mode,'') AS mode,
      COALESCE(TRIM(e.app_version),'') AS ver,
      COALESCE(e.error,'') AS err,
      ${localTsExpr} AS local_ts
    FROM events e INDEXED BY idx_events_type_ts
    WHERE e.event IN ('answer_success','answer_error')
      AND e.ts >= ${fromMs} AND e.ts <= ${toMs}
      AND e.install_id IN (SELECT install_id FROM _valid)
  ) x
  GROUP BY ${agrpGroupCols}
),
${prevCte},
_istats AS (
  SELECT COALESCE(SUM(CASE WHEN first_ts >= ${fromMs} AND first_ts <= ${toMs} THEN 1 ELSE 0 END),0) AS installs_new,
    COALESCE(SUM(CASE WHEN first_ts >= ${prevFrom} AND first_ts < ${prevTo} THEN 1 ELSE 0 END),0) AS prev_new_users
  FROM _valid
),
_modes AS MATERIALIZED (
  SELECT CASE WHEN g.mode = '' THEN '(без режиму)' ELSE g.mode END AS mode,
    SUM(g.n) AS n,
    SUM(CASE WHEN g.ok = 1 THEN g.n ELSE 0 END) AS answers,
    SUM(CASE WHEN g.ok = 0 THEN g.n ELSE 0 END) AS errors,
    SUM(g.tokens) AS tokens,
    SUM(g.tok_in) AS tokens_in,
    SUM(g.tok_out) AS tokens_out,
    SUM(g.tok_unsplit) AS tokens_unsplit,
    SUM(g.search) AS search_used,
    SUM(g.conf_sum) AS conf_sum,
    SUM(g.conf_count) AS conf_count,
    SUM(g.dur_sum) AS dur_sum,
    SUM(g.dur_count) AS dur_count
  FROM _agrp g GROUP BY 1
)${peakHCte},
_peak_d AS MATERIALIZED (
  SELECT SUM(n) AS c, MAX(last_ts) AS day_ts FROM _agrp GROUP BY local_day ORDER BY c DESC, day_ts DESC LIMIT 1
),
_top_raw AS MATERIALIZED (
  SELECT g.install_id,
    SUM(g.n) AS requests,
    SUM(CASE WHEN g.ok = 1 THEN g.n ELSE 0 END) AS answers,
    SUM(CASE WHEN g.ok = 0 THEN g.n ELSE 0 END) AS errors,
    COALESCE(SUM(g.tokens),0) AS tokens,
    COALESCE(SUM(g.dur_sum),0) AS duration_sum,
    COALESCE(SUM(g.dur_count),0) AS duration_count,
    MAX(g.last_ts) AS last_ts
  FROM _agrp g GROUP BY g.install_id
),
_top AS MATERIALIZED (
  SELECT * FROM _top_raw ORDER BY requests DESC, answers DESC, last_ts DESC, install_id ASC LIMIT 30
),
_top_hours_raw AS (
  SELECT g.install_id, g.h AS h, SUM(g.n) AS c, MAX(g.last_ts) AS last_ts
  FROM _agrp g WHERE g.install_id IN (SELECT install_id FROM _top)
  GROUP BY g.install_id, g.h
),
_top_hours AS (
  SELECT install_id, h, c, ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY c DESC, h ASC) AS rn
  FROM _top_hours_raw
),
_top_modes_raw AS (
  SELECT g.install_id, g.mode AS mode, SUM(g.n) AS c, MAX(g.last_ts) AS last_ts
  FROM _agrp g
  WHERE g.ok = 1 AND g.mode != '' AND g.install_id IN (SELECT install_id FROM _top)
  GROUP BY g.install_id, g.mode
),
_top_modes AS (
  SELECT install_id, mode, c, ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY c DESC, last_ts DESC, mode ASC) AS rn
  FROM _top_modes_raw
)
SELECT
  ist.installs_new,
  pv.active_users AS prev_active_users, pv.answers AS prev_answers, pv.errors AS prev_errors, pv.tokens AS prev_tokens,
  ist.prev_new_users,
  (SELECT COALESCE(json_group_array(json_array(
      mode, n, answers, errors, tokens, tokens_in, tokens_out, tokens_unsplit,
      search_used, conf_sum, conf_count, dur_sum, dur_count
    )), '[]') FROM _modes) AS modes_totals_json,
  (SELECT COALESCE(json_group_array(json_object('error', err, 'c', c)), '[]') FROM (
    SELECT g.err AS err, SUM(g.n) AS c FROM _agrp g WHERE g.ok = 0 GROUP BY g.err
  )) AS errors_json,
  (SELECT COALESCE(json_group_array(json_object('p', p, 'users', 0, 'answers', answers, 'errors', errors, 'tokens', tokens)), '[]') FROM (
    SELECT CASE WHEN ${sqlIsIosProfile('s')} THEN 'ios' ELSE 'android' END AS p,
      SUM(r.answers) AS answers, SUM(r.errors) AS errors, COALESCE(SUM(r.tokens),0) AS tokens
    FROM _top_raw r JOIN install_stats s ON s.install_id = r.install_id
    GROUP BY 1
  )) AS platform_json,
  (SELECT COALESCE(json_group_array(json_array(ok, ver, h, wd, bi, n, tokens)), '[]') FROM _agrp) AS agrp_rows_json,
  (SELECT COALESCE(json_group_array(json_object(
      'installId', t.install_id, 'requests', t.requests, 'answers', t.answers, 'errors', t.errors,
      'tokens', t.tokens, 'durationSum', t.duration_sum, 'durationCount', t.duration_count, 'lastTs', t.last_ts,
      'latestManufacturer', COALESCE(s.latest_manufacturer,''), 'latestModel', COALESCE(s.latest_model,''),
      'latestAppVersion', COALESCE(s.latest_app_version,''), 'latestCountry', COALESCE(s.latest_country,''),
      'isIos', CASE WHEN ${sqlIsIosProfile('s')} THEN 1 ELSE 0 END, 'peakHour', h.h, 'peakHourCount', COALESCE(h.c,0), 'topMode', COALESCE(m.mode,'')
    )), '[]') FROM (
      SELECT _top.*, ROW_NUMBER() OVER (ORDER BY requests DESC, answers DESC, last_ts DESC, install_id ASC) AS ord FROM _top
    ) t
    LEFT JOIN install_stats s ON s.install_id = t.install_id
    LEFT JOIN _top_hours h ON h.install_id = t.install_id AND h.rn = 1
    LEFT JOIN _top_modes m ON m.install_id = t.install_id AND m.rn = 1
    ORDER BY t.ord
  ) AS top_users_json,
  (SELECT c FROM _peak_d) AS peak_day_count,
  (SELECT day_ts FROM _peak_d) AS peak_day_ts${peakHCols},
  (SELECT COALESCE(group_concat(printf('%x', s - ${baseSec}) || CASE WHEN c > 1 THEN ':' || c ELSE '' END, ','), '') FROM (
    SELECT CAST(e.ts / 1000 AS INTEGER) AS s, COUNT(*) AS c
    FROM events e INDEXED BY idx_events_type_ts
    WHERE e.event IN ('answer_success','answer_error')
      AND e.ts >= ${fromMs} AND e.ts <= ${toMs}
      AND e.install_id IN (SELECT install_id FROM _valid)
    GROUP BY 1
  )) AS sec_text${histCol}
FROM _istats ist, _prev_agg pv`;
}

function sqlPeriodPresence(fromMs, toMs, bucketStart, bucketMs) {
  const evNames = OVERVIEW_EVENT_TYPES;
  const evSums = evNames.map((name, i) => `,
    SUM(CASE WHEN x.event = ${sqlQuote(name)} THEN 1 ELSE 0 END) AS e${i}`).join('');
  const evCols = evNames.map((name, i) => `${sqlQuote(name)}, COALESCE(SUM(e${i}),0)`).join(', ');
  const localTsExpr = sqlKyivLocalRangeExpr('e.ts', fromMs, toMs);
  return `WITH
_valid AS MATERIALIZED (SELECT install_id FROM install_stats WHERE meaningful = 1 AND internal = 0),
_uper AS MATERIALIZED (
  SELECT x.install_id,
    SUM(DISTINCT (1 << x.h)) AS hm,
    SUM(DISTINCT (1 << x.wd)) AS wm,
    GROUP_CONCAT(DISTINCT x.bi) AS bis${evSums}
  FROM (
    SELECT y.install_id, y.event,
      (CAST(y.local_ts / 3600000 AS INTEGER) % 24) AS h,
      ((CAST(y.local_ts / 86400000 AS INTEGER) + 3) % 7) AS wd,
      y.bi
    FROM (
      SELECT e.install_id, e.event,
        CAST((e.ts - ${bucketStart}) / ${bucketMs} AS INTEGER) AS bi,
        ${localTsExpr} AS local_ts
      FROM events e INDEXED BY idx_events_install
      WHERE e.ts >= ${fromMs} AND e.ts <= ${toMs}
        AND e.install_id IN (SELECT install_id FROM _valid)
    ) y
  ) x
  GROUP BY x.install_id
)
SELECT
  (SELECT COALESCE(json_group_array(json_array(hm, wm, bis, is_ios)), '[]') FROM (
    SELECT u.hm, u.wm, u.bis,
      CASE WHEN ${sqlIsIosProfile('s')} THEN 1 ELSE 0 END AS is_ios
    FROM _uper u JOIN install_stats s ON s.install_id = u.install_id
  )) AS users_json,
  (SELECT json_object(${evCols}) FROM _uper) AS events_json`;
}

function parsePeriodPresenceRow(row, bucketCount) {
  const hourUsers = new Array(24).fill(0);
  const wdUsers = new Array(7).fill(0);
  const bucketUsers = new Array(bucketCount).fill(0);
  const bucketMark = new Int32Array(bucketCount);
  let gen = 0;
  const eventCounts = {};
  const platformUsers = { android: 0, ios: 0 };
  let activeUsers = 0, launches = 0;
  const users = parseSqlJson(row && row.users_json, []);
  for (let i = 0; i < users.length; i++) {
    const u = users[i];
    activeUsers++;
    if (num(u[3])) platformUsers.ios++; else platformUsers.android++;
    let hm = num(u[0]) | 0;
    while (hm) {
      const bit = hm & -hm;
      const h = 31 - Math.clz32(bit);
      if (h >= 0 && h < 24) hourUsers[h]++;
      hm ^= bit;
    }
    let wm = num(u[1]) | 0;
    while (wm) {
      const bit = wm & -wm;
      const wd = 31 - Math.clz32(bit);
      if (wd >= 0 && wd < 7) wdUsers[wd]++;
      wm ^= bit;
    }
    if (u[2] != null && u[2] !== '') {
      gen++;
      const parts = String(u[2]).split(',');
      for (let j = 0; j < parts.length; j++) {
        const bi = parseInt(parts[j], 10);
        if (bi >= 0 && bi < bucketCount && bucketMark[bi] !== gen) {
          bucketMark[bi] = gen;
          bucketUsers[bi]++;
        }
      }
    }
  }
  const evObj = parseSqlJson(row && row.events_json, {});
  if (evObj && typeof evObj === 'object') {
    for (const k of Object.keys(evObj)) {
      const c = num(evObj[k]);
      if (!c) continue;
      eventCounts[k] = (eventCounts[k] || 0) + c;
      if (k === 'app_open' || k === 'install') launches += c;
    }
  }
  return { activeUsers, launches, platformUsers, hourUsers, wdUsers, bucketUsers, eventCounts };
}

async function queryOverviewPeriodSql(env, fromMs, toMs, bucketStart, bucketMs, bucketCount, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const reuseDuration = !!opts.reuseDuration && !!opts.durationStats;
  const prevEmpty = !!opts.prevEmpty;
  const derivePeakHour = opts.derivePeakHour != null ? !!opts.derivePeakHour : canDerivePeakHour(bucketMs);
  const row = (await env.DB.prepare(sqlOverviewPeriod(fromMs, toMs, bucketStart, bucketMs, bucketCount, {
    reuseDuration, prevEmpty, derivePeakHour
  })).first()) || {};

  const dur = reuseDuration ? opts.durationStats : parseDurationHistText(row.duration_text);
  delete row.duration_text;
  row.median_duration = dur.median;
  row.p95_duration = dur.p95;
  row.buckets_json = dur.buckets;

  const totals = parseSqlJson(row.modes_totals_json, []);
  delete row.modes_totals_json;
  let reqCount = 0, answers = 0, errors = 0, tokensTotal = 0;
  let tokensIn = 0, tokensOut = 0, tokensUnsplit = 0, searchUsed = 0;
  let confSum = 0, confCount = 0, durSum = 0, durCount = 0;
  const modesJson = [];
  const modeDetail = [];
  for (let i = 0; i < totals.length; i++) {
    const t = totals[i];
    const mode = String(t[0] == null ? '' : t[0]);
    const n = num(t[1]), a = num(t[2]), e = num(t[3]), tok = num(t[4]);
    const tin = num(t[5]), tout = num(t[6]), tun = num(t[7]);
    const su = num(t[8]), cs = num(t[9]), cc = num(t[10]);
    const ds = num(t[11]), dc = num(t[12]);
    reqCount += n; answers += a; errors += e; tokensTotal += tok;
    tokensIn += tin; tokensOut += tout; tokensUnsplit += tun; searchUsed += su;
    confSum += cs; confCount += cc; durSum += ds; durCount += dc;
    if (mode !== '(без режиму)' && a > 0) modesJson.push({ mode, c: a });
    modeDetail.push({
      mode, answers: a, errors: e,
      durationSum: ds, durationCount: dc,
      medianDurationMs: dur.medians.get(mode) || 0
    });
  }
  row.req_count = reqCount;
  row.answers = answers;
  row.errors = errors;
  row.tokens_total = tokensTotal;
  row.tokens_in = tokensIn;
  row.tokens_out = tokensOut;
  row.tokens_unsplit = tokensUnsplit;
  row.search_used = searchUsed;
  row.conf_sum = confSum;
  row.conf_count = confCount;
  row.dur_sum = durSum;
  row.dur_count = durCount;
  row.modes_json = modesJson;
  row.modes_detail_json = modeDetail;

  const sec = peaksFromSecondText(row.sec_text, Math.floor(fromMs / 1000));
  delete row.sec_text;
  row.peak_second_count = sec.secondCount;
  row.peak_second_ts = sec.secondTs;
  row.peak_minute_count = sec.minuteCount;
  row.peak_minute_ts = sec.minuteTs;

  const agrpRows = parseSqlJson(row.agrp_rows_json, []);
  delete row.agrp_rows_json;
  const byVersionMap = new Map();
  const wdhMap = new Map();
  const rateMap = new Map();
  for (let i = 0; i < agrpRows.length; i++) {
    const r = agrpRows[i];
    const ok = num(r[0]);
    const ver = r[1] == null ? '' : String(r[1]);
    const h = parseInt(r[2], 10), wd = parseInt(r[3], 10), bi = parseInt(r[4], 10);
    const n = num(r[5]), tok = num(r[6]);
    const vk = ver === '' ? '(невідома)' : ver;
    byVersionMap.set(vk, (byVersionMap.get(vk) || 0) + n);
    if (wd >= 0 && wd < 7 && h >= 0 && h < 24) {
      const wk = wd * 24 + h;
      let w = wdhMap.get(wk);
      if (!w) { w = [wd, h, 0, 0, 0, 0]; wdhMap.set(wk, w); }
      w[2] += n;
      if (ok) w[3] += n; else w[4] += n;
      w[5] += tok;
    }
    if (bi >= 0 && bi < bucketCount) {
      let rr = rateMap.get(bi);
      if (!rr) { rr = { i: bi, requests: 0, success: 0, errors: 0, tokens: 0, users: 0 }; rateMap.set(bi, rr); }
      rr.requests += n;
      if (ok) rr.success += n; else rr.errors += n;
      rr.tokens += tok;
    }
  }
  row.by_version_json = Array.from(byVersionMap.entries())
    .map(e => ({ k: e[0], c: e[1] }))
    .sort((a, b) => a.k < b.k ? -1 : a.k > b.k ? 1 : 0);
  row.wdh_json = Array.from(wdhMap.values()).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const rateRows = Array.from(rateMap.values()).sort((a, b) => a.i - b.i);
  if (derivePeakHour) {
    const ph = peaksFromRateBuckets(rateRows, bucketStart, bucketMs);
    row.peak_hour_count = ph.count;
    row.peak_hour_ts = ph.ts;
  }
  row.rate_series_json = rateRows;

  const wdh = parseSqlJson(row.wdh_json, []);
  delete row.wdh_json;
  const heatmapRows = [];
  const hourMap = new Map();
  const wdMap = new Map();
  for (let i = 0; i < wdh.length; i++) {
    const w = wdh[i];
    const wd = parseInt(w[0], 10), h = parseInt(w[1], 10);
    if (!(wd >= 0 && wd < 7 && h >= 0 && h < 24)) continue;
    const requests = num(w[2]), success = num(w[3]), errs = num(w[4]), toks = num(w[5]);
    heatmapRows.push({ wd, h, c: requests });
    let hr = hourMap.get(h);
    if (!hr) {
      hr = { h, requests: 0, success: 0, errors: 0, tokens: 0, users: 0 };
      hourMap.set(h, hr);
    }
    hr.requests += requests; hr.success += success; hr.errors += errs; hr.tokens += toks;
    let wr = wdMap.get(wd);
    if (!wr) {
      wr = { wd, requests: 0, success: 0, errors: 0, tokens: 0, users: 0 };
      wdMap.set(wd, wr);
    }
    wr.requests += requests; wr.success += success; wr.errors += errs; wr.tokens += toks;
  }
  row.heatmap_json = heatmapRows;
  row.by_hour_json = Array.from(hourMap.values());
  row.by_weekday_json = Array.from(wdMap.values());

  let pres = {
    activeUsers: 0, launches: 0, platformUsers: { android: 0, ios: 0 },
    hourUsers: new Array(24).fill(0), wdUsers: new Array(7).fill(0),
    bucketUsers: new Array(bucketCount).fill(0), eventCounts: {}
  };
  try {
    const prow = (await env.DB.prepare(sqlPeriodPresence(fromMs, toMs, bucketStart, bucketMs)).first()) || {};
    pres = parsePeriodPresenceRow(prow, bucketCount);
  } catch { /* presence is best-effort */ }
  row.active_users = pres.activeUsers;
  row.launches = pres.launches;
  row.event_counts_json = Object.keys(pres.eventCounts).map(k => ({ k, c: pres.eventCounts[k] }));

  const platMap = new Map();
  const platRows = parseSqlJson(row.platform_json, []);
  for (let i = 0; i < platRows.length; i++) {
    const r = platRows[i];
    const p = r.p === 'ios' ? 'ios' : 'android';
    platMap.set(p, { p, users: 0, answers: num(r.answers), errors: num(r.errors), tokens: num(r.tokens) });
  }
  for (const p of ['android', 'ios']) {
    if (!platMap.has(p)) platMap.set(p, { p, users: 0, answers: 0, errors: 0, tokens: 0 });
  }
  platMap.get('android').users = pres.platformUsers.android;
  platMap.get('ios').users = pres.platformUsers.ios;
  row.platform_json = [platMap.get('android'), platMap.get('ios')];

  row.by_hour_json = mergePresenceUsers(row.by_hour_json, 'h', 24, pres.hourUsers,
    ['requests', 'success', 'errors', 'tokens']);
  row.by_weekday_json = mergePresenceUsers(row.by_weekday_json, 'wd', 7, pres.wdUsers,
    ['requests', 'success', 'errors', 'tokens']);
  row.rate_series_json = mergePresenceUsers(row.rate_series_json, 'i', bucketCount, pres.bucketUsers,
    ['requests', 'success', 'errors', 'tokens']);
  return row;
}

function mergePresenceUsers(rows, key, size, users, baseFields) {
  const map = new Map();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const k = parseInt(r[key], 10);
    if (!(k >= 0 && k < size)) continue;
    const rec = {};
    rec[key] = k;
    for (let j = 0; j < baseFields.length; j++) rec[baseFields[j]] = num(r[baseFields[j]]);
    rec.users = 0;
    map.set(k, rec);
  }
  for (let k = 0; k < size; k++) {
    const u = users[k] || 0;
    if (!u) continue;
    let rec = map.get(k);
    if (!rec) {
      rec = {};
      rec[key] = k;
      for (let j = 0; j < baseFields.length; j++) rec[baseFields[j]] = 0;
      map.set(k, rec);
    }
    rec.users = u;
  }
  return Array.from(map.entries()).sort((a, b) => a[0] - b[0]).map(e => e[1]);
}

function buildOverviewFromSql(now, allRow, periodRow, range, bucketStart, bucketCount, blockedVersions, archiveInfo) {
  const days = overviewSeriesDays(now);
  const a = allRow || {};
  const p = periodRow || {};
  const totalInstalls = num(a.installs);
  const activeToday = num(a.active_today);
  const active7 = num(a.active_7d);
  const active30 = num(a.active_30d);
  const answersTotal = num(a.answers);
  const errorsTotal = num(a.errors);
  const tokensTotal = num(a.tokens_total);
  const tokensInTotal = num(a.tokens_in);
  const tokensOutTotal = num(a.tokens_out);
  const tokensUnsplitTotal = num(a.tokens_unsplit);
  const confCount = num(a.conf_count);
  const durationCount = num(a.dur_count) || 0;

  const modes = {};
  for (const r of parseSqlJson(a.modes_json, [])) {
    const k = String(r.mode || '');
    if (k) modes[k] = (modes[k] || 0) + num(r.c);
  }
  const modeDetail = parseModeDetailRows(parseSqlJson(a.mode_detail_json, []));
  const errors = sanitizeErrorCountRows(parseSqlJson(a.errors_json, []));
  const versions = buildVersionsFromSql(parseSqlJson(a.versions_json, []), blockedVersions);

  const deviceCounts = {};
  for (const r of parseSqlJson(a.devices_json, [])) {
    const k = friendlyDeviceName(r.mf || '', r.md || '');
    deviceCounts[k] = (deviceCounts[k] || 0) + num(r.c);
  }
  const androidCounts = {};
  for (const r of parseSqlJson(a.android_json, [])) {
    const k = String(r.k || '');
    if (k) androidCounts[k] = (androidCounts[k] || 0) + num(r.c);
  }
  const versionCounts = {};
  for (const r of parseSqlJson(a.userversions_json, [])) {
    const k = String(r.k || '');
    if (k) versionCounts[k] = (versionCounts[k] || 0) + num(r.c);
  }
  const countryCounts = {};
  for (const r of parseSqlJson(a.countries_json, [])) {
    const k = String(r.k || '');
    if (k) countryCounts[k] = (countryCounts[k] || 0) + num(r.c);
  }
  const settingsDistribution = {};
  for (const r of parseSqlJson(a.settings_json, [])) {
    const k = String(r.k || '');
    if (!k || isPrivateSettingKey(k)) continue;
    if (!settingsDistribution[k]) settingsDistribution[k] = {};
    const v = r.v == null ? '' : String(r.v);
    settingsDistribution[k][v] = (settingsDistribution[k][v] || 0) + num(r.c);
  }

  const seriesMap = new Map();
  for (const r of parseSqlJson(a.series_json, [])) {
    seriesMap.set(String(r.day || ''), r);
  }
  const series = days.map(day => {
    const r = seriesMap.get(day);
    return {
      day,
      answers: r ? num(r.answers) : 0,
      opens: r ? num(r.opens) : 0,
      errors: r ? num(r.errors) : 0,
      tokens: r ? num(r.tokens) : 0
    };
  });

  const eligible1 = num(a.eligible1), retained1 = num(a.retained1);
  const eligible7 = num(a.eligible7), retained7 = num(a.retained7);
  const eligible30 = num(a.eligible30), retained30 = num(a.retained30);
  const funnel = {
    installs: totalInstalls,
    overlay: num(a.funnel_overlay),
    started: num(a.funnel_started),
    answered: num(a.funnel_answered)
  };
  const funnelOut = {
    ...funnel,
    overlayPct: pct(funnel.overlay, funnel.installs),
    startedPct: pct(funnel.started, funnel.installs),
    answeredPct: pct(funnel.answered, funnel.installs),
    startedFromOverlayPct: pct(funnel.started, funnel.overlay),
    answeredFromStartedPct: pct(funnel.answered, funnel.started)
  };

  const totals = {
    installs: totalInstalls,
    newToday: num(a.new_today),
    activeToday,
    active7d: active7,
    active30d: active30,
    dauMauPct: active30 ? pct(activeToday, active30) : 0,
    launches: num(a.launches),
    answers: answersTotal,
    errors: errorsTotal,
    requests: answersTotal + errorsTotal,
    errorRatePct: (answersTotal + errorsTotal) > 0 ? pct(errorsTotal, answersTotal + errorsTotal) : 0,
    successRatePct: (answersTotal + errorsTotal) > 0 ? pct(answersTotal, answersTotal + errorsTotal) : 0,
    avgAnswersPerUser: totalInstalls ? Math.round(answersTotal * 10 / totalInstalls) / 10 : 0,
    avgActiveDaysPerUser: totalInstalls ? Math.round(num(a.active_days_sum) / totalInstalls * 10) / 10 : 0,
    medianDurationMs: num(a.median_duration),
    avgDurationMs: durationCount ? Math.round(num(a.dur_sum) / durationCount) : 0,
    p95DurationMs: num(a.p95_duration),
    avgConfidence: confCount ? Math.round(num(a.conf_sum) / confCount * 100) / 100 : 0,
    tokensTotal, tokensIn: tokensInTotal, tokensOut: tokensOutTotal, tokensUnsplit: tokensUnsplitTotal,
    avgTokensPerAnswer: answersTotal ? Math.round(tokensTotal / answersTotal) : 0,
    searchUsedTotal: num(a.search_used),
    searchUsedPct: answersTotal ? pct(num(a.search_used), answersTotal) : 0
  };

  const retention = {
    d1Pct: pct(retained1, eligible1), d1Base: eligible1,
    d7Pct: pct(retained7, eligible7), d7Base: eligible7,
    d30Pct: pct(retained30, eligible30), d30Base: eligible30,
    multiDayPct: totalInstalls ? pct(num(a.multi_day), totalInstalls) : 0,
    multiDayCount: num(a.multi_day)
  };

  // ---- period ----
  const pAnswers = num(p.answers);
  const pErrors = num(p.errors);
  const pTokens = num(p.tokens_total);
  const pRequests = num(p.req_count);
  const pDurCount = num(p.dur_count);
  const pConfCount = num(p.conf_count);
  const pActive = num(p.active_users);
  const durationSeconds = Math.max(1, range.durationMs / 1000);
  const rates = {
    perSecond: round4(pRequests / durationSeconds),
    perMinute: round2(pRequests / (durationSeconds / 60)),
    perHour: round2(pRequests / (durationSeconds / 3600)),
    perDay: round2(pRequests / (durationSeconds / 86400)),
    durationSeconds: Math.round(range.durationMs / 1000)
  };
  const periodModeDetail = parseModeDetailRows(parseSqlJson(p.modes_detail_json, []));
  const periodModes = {};
  for (const r of parseSqlJson(p.modes_json, [])) {
    const k = String(r.mode || '');
    if (k) periodModes[k] = (periodModes[k] || 0) + num(r.c);
  }
  const periodErrors = sanitizeErrorCountRows(parseSqlJson(p.errors_json, []));
  const eventCounts = {};
  for (const r of parseSqlJson(p.event_counts_json, [])) {
    eventCounts[String(r.k || '')] = num(r.c);
  }
  const platformMap = {
    android: { users: 0, answers: 0, errors: 0, tokens: 0 },
    ios: { users: 0, answers: 0, errors: 0, tokens: 0 }
  };
  for (const r of parseSqlJson(p.platform_json, [])) {
    const key = r.p === 'ios' ? 'ios' : 'android';
    platformMap[key] = { users: num(r.users), answers: num(r.answers), errors: num(r.errors), tokens: num(r.tokens) };
  }
  const mapPlatformPeriod = pp => ({
    users: pp.users, answers: pp.answers, errors: pp.errors,
    requests: pp.answers + pp.errors,
    errorRatePct: (pp.answers + pp.errors) > 0 ? pct(pp.errors, pp.answers + pp.errors) : 0,
    tokens: pp.tokens
  });
  const periodPlatformOut = { android: mapPlatformPeriod(platformMap.android), ios: mapPlatformPeriod(platformMap.ios) };
  const periodByVersion = {};
  for (const r of parseSqlJson(p.by_version_json, [])) {
    const k = String(r.k || '');
    periodByVersion[k] = (periodByVersion[k] || 0) + num(r.c);
  }
  const bucketRaw = parseSqlJson(p.buckets_json, {});
  const durationBuckets = {
    '< 3 с': num(bucketRaw.lt3),
    '3–7 с': num(bucketRaw.lt7),
    '7–15 с': num(bucketRaw.lt15),
    '15–30 с': num(bucketRaw.lt30),
    '> 30 с': num(bucketRaw.gt30)
  };
  const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const r of parseSqlJson(p.heatmap_json, [])) {
    const wd = parseInt(r.wd, 10), h = parseInt(r.h, 10);
    if (wd >= 0 && wd < 7 && h >= 0 && h < 24) heatmap[wd][h] = num(r.c);
  }
  const byHour = Array.from({ length: 24 }, (_, h) => ({ hour: h, requests: 0, success: 0, errors: 0, tokens: 0, users: 0 }));
  for (const r of parseSqlJson(p.by_hour_json, [])) {
    const h = parseInt(r.h, 10);
    if (h >= 0 && h < 24) byHour[h] = {
      hour: h, requests: num(r.requests), success: num(r.success), errors: num(r.errors),
      tokens: num(r.tokens), users: num(r.users)
    };
  }
  const weekLabels = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'];
  const byWeekday = weekLabels.map((label, i) => ({ day: i, label, requests: 0, success: 0, errors: 0, tokens: 0, users: 0 }));
  for (const r of parseSqlJson(p.by_weekday_json, [])) {
    const wd = parseInt(r.wd, 10);
    if (wd >= 0 && wd < 7) byWeekday[wd] = {
      day: wd, label: weekLabels[wd], requests: num(r.requests), success: num(r.success),
      errors: num(r.errors), tokens: num(r.tokens), users: num(r.users)
    };
  }
  const rateSeries = Array.from({ length: bucketCount }, (_, i) => {
    const ts = bucketStart + i * range.bucketMs;
    return {
      ts, label: fmtKyivBucket(ts, range.bucketMs),
      requests: 0, success: 0, errors: 0, tokens: 0, users: 0
    };
  });
  for (const r of parseSqlJson(p.rate_series_json, [])) {
    const idx = parseInt(r.i, 10);
    if (idx >= 0 && idx < bucketCount) {
      rateSeries[idx] = {
        ts: bucketStart + idx * range.bucketMs,
        label: fmtKyivBucket(bucketStart + idx * range.bucketMs, range.bucketMs),
        requests: num(r.requests), success: num(r.success), errors: num(r.errors),
        tokens: num(r.tokens), users: num(r.users)
      };
    }
  }
  const peaks = {
    second: { count: num(p.peak_second_count), ts: num(p.peak_second_ts) },
    minute: { count: num(p.peak_minute_count), ts: num(p.peak_minute_ts) },
    hour: { count: num(p.peak_hour_count), ts: num(p.peak_hour_ts) },
    day: { count: num(p.peak_day_count), ts: num(p.peak_day_ts) }
  };
  const topUsers = parseSqlJson(p.top_users_json, []).map(t => {
    const requests = num(t.requests), answers = num(t.answers), errorsCount = num(t.errors);
    const durationCount = num(t.durationCount);
    const peakHour = t.peakHour == null ? null : num(t.peakHour);
    const lastTs = num(t.lastTs);
    return {
      installId: String(t.installId || ''), idShort: String(t.installId || '').slice(0, 8),
      device: friendlyDeviceName(t.latestManufacturer || '', t.latestModel || ''),
      country: t.latestCountry || '', appVersion: t.latestAppVersion || '',
      platform: num(t.isIos) ? 'ios' : 'android',
      requests, answers, errors: errorsCount, tokens: num(t.tokens),
      errorRatePct: (answers + errorsCount) > 0 ? pct(errorsCount, answers + errorsCount) : 0,
      avgDurationMs: durationCount ? Math.round(num(t.durationSum) / durationCount) : 0,
      topMode: t.topMode || '',
      lastTs, lastSeen: lastTs ? fmtKyiv(lastTs) : '—',
      peakHour,
      peakHourLabel: peakHour != null ? String(peakHour).padStart(2, '0') + ':00–' + String(peakHour).padStart(2, '0') + ':59' : '—',
      peakHourCount: num(t.peakHourCount)
    };
  }).sort((x, y) => y.requests - x.requests || y.answers - x.answers || y.lastTs - x.lastTs || (x.installId < y.installId ? -1 : x.installId > y.installId ? 1 : 0)).slice(0, 30);
  const previous = {
    installsNew: num(p.prev_new_users),
    activeUsers: num(p.prev_active_users),
    answers: num(p.prev_answers),
    errors: num(p.prev_errors),
    requests: num(p.prev_answers) + num(p.prev_errors),
    tokensTotal: num(p.prev_tokens)
  };
  const periodTotals = {
    installsNew: num(p.installs_new),
    activeUsers: pActive,
    launches: num(p.launches),
    requests: pRequests,
    answers: pAnswers,
    errors: pErrors,
    errorRatePct: (pAnswers + pErrors) > 0 ? pct(pErrors, pAnswers + pErrors) : 0,
    tokensTotal: pTokens,
    tokensIn: num(p.tokens_in),
    tokensOut: num(p.tokens_out),
    tokensUnsplit: num(p.tokens_unsplit),
    successRatePct: (pAnswers + pErrors) > 0 ? pct(pAnswers, pAnswers + pErrors) : 0,
    avgTokensPerRequest: pAnswers ? Math.round(pTokens / pAnswers) : 0,
    avgTokensPerAnswer: pAnswers ? Math.round(pTokens / pAnswers) : 0,
    medianDurationMs: num(p.median_duration),
    avgDurationMs: pDurCount ? Math.round(num(p.dur_sum) / pDurCount) : 0,
    p95DurationMs: num(p.p95_duration),
    avgConfidence: pConfCount ? Math.round(num(p.conf_sum) / pConfCount * 100) / 100 : 0,
    searchUsedTotal: num(p.search_used),
    searchPct: pAnswers ? pct(num(p.search_used), pAnswers) : 0,
    avgRequestsPerActiveUser: pActive ? Math.round(pRequests / pActive * 10) / 10 : 0,
    avgAnswersPerUser: pActive ? Math.round(pAnswers / pActive * 10) / 10 : 0
  };
  const period = {
    range,
    totals: periodTotals,
    previous,
    delta: {
      installsNew: changePct(periodTotals.installsNew, previous.installsNew),
      activeUsers: changePct(periodTotals.activeUsers, previous.activeUsers),
      answers: changePct(periodTotals.answers, previous.answers),
      errors: changePct(periodTotals.errors, previous.errors),
      requests: changePct(periodTotals.requests, previous.requests),
      tokensTotal: changePct(periodTotals.tokensTotal, previous.tokensTotal)
    },
    rates,
    peaks,
    byMode: periodModes,
    byModeDetail: periodModeDetail,
    byError: periodErrors,
    eventCounts,
    platform: periodPlatformOut,
    byVersion: periodByVersion,
    durationBuckets,
    heatmap,
    byHour,
    byWeekday,
    rateSeries
  };

  return {
    generatedAt: new Date(now).toISOString(),
    range,
    totals,
    funnel: funnelOut,
    retention,
    platform: {
      android: num(a.platform_android),
      ios: num(a.platform_ios),
      other: num(a.platform_other)
    },
    byMode: modes,
    byModeDetail: modeDetail,
    byError: errors,
    byDevice: deviceCounts,
    byAndroid: androidCounts,
    byVersion: versionCounts,
    byCountry: countryCounts,
    versions,
    settingsDistribution,
    series,
    period,
    topUsers,
    history: archiveInfo || null
  };
}

async function buildOverviewSql(env, url, accessControl) {
  await flushPendingEvents(env);
  const now = Date.now();
  const allRow = await queryOverviewAllTimeSql(env, now);
  const minTs = allRow.min_ts != null ? num(allRow.min_ts) : now;
  const maxTs = allRow.max_ts != null ? num(allRow.max_ts) : 0;
  const range = resolveRange(parseRangeFromUrl(url), minTs, now);
  const bucketStart = Math.floor(range.fromMs / range.bucketMs) * range.bucketMs;
  const bucketCount = Math.max(1, Math.min(2880, Math.floor((range.toMs - bucketStart) / range.bucketMs) + 1));
  const reuseDuration = !!(allRow._dur) && range.fromMs <= minTs && range.toMs >= maxTs;
  const prevFrom = range.fromMs - range.durationMs;
  const prevEmpty = maxTs < minTs || range.fromMs <= minTs || prevFrom > maxTs;
  const periodRow = await queryOverviewPeriodSql(env, Math.round(range.fromMs), Math.round(range.toMs), bucketStart, range.bucketMs, bucketCount, {
    reuseDuration,
    durationStats: allRow._dur,
    prevEmpty,
    derivePeakHour: canDerivePeakHour(range.bucketMs)
  });
  const summary = buildOverviewFromSql(now, allRow, periodRow, range, bucketStart, bucketCount,
    accessControl.control.blockedVersions || [], null);
  let archiveInfo = null;
  try { archiveInfo = await loadArchiveInfo(env); } catch { archiveInfo = null; }
  summary.history = archiveInfo;
  summary.accessControl = { control: accessControl.control, bans: accessControl.bans };
  const sitePass = await getSitePassword(env);
  summary.accessControl.control = {
    ...accessControl.control,
    sitePasswordConfigured: !!sitePass,
    sitePasswordFromEnv: !!(env.SITE_PASSWORD || '').trim()
  };
  delete summary.accessControl.control.sitePassword;
  const releases = await listReleases(env);
  summary.releases = releases.map(r => ({
    id: r.id, platform: r.platform, version: r.version, versionCode: r.versionCode,
    title: r.title, notes: r.notes, active: r.active, publishedAt: r.publishedAt,
    downloads: r.downloads, size: r.size, sha256: r.sha256, options: r.options
  }));
  summary.recentAnswers = await queryRecentAnswersSql(env, 10);
  return summary;
}

function sqlUserBaseCtes(accessControl) {
  return `${sqlValidInstallCte('_v2')},
_user_rows AS MATERIALIZED (
  SELECT v.*,
    COALESCE(ua.banned,0) AS banned,
    COALESCE(ua.reason,'') AS ban_reason,
    COALESCE(ua.daily_limit,0) AS daily_limit
  FROM _v2 v
  LEFT JOIN user_access ua ON ua.install_id = v.install_id
)`;
}

function userFiltersSql(params, options) {
  const where = [];
  const binds = [];
  const status = String(params.status || 'all');
  const platform = String(params.platform || 'all');
  const version = String(params.version || '').trim();
  const search = String(params.search || '').trim().toLowerCase();
  if (status === 'banned') where.push('u.banned = 1');
  else if (status === 'limited') where.push('u.daily_limit > 0');
  else if (status === 'active') where.push('u.banned = 0 AND u.daily_limit <= 0');
  else if (status === 'with_answers') where.push('u.answers > 0');
  if (platform === 'ios') where.push('u.is_ios = 1');
  else if (platform === 'android') where.push('u.is_ios = 0');
  else if (platform !== 'all') where.push('0 = 1');
  if (version) { where.push('u.latest_app_version = ?'); binds.push(version); }
  if (search) {
    const hay = "LOWER(COALESCE(u.install_id,'') || ' ' || COALESCE(u.latest_manufacturer,'') || ' ' || COALESCE(u.latest_model,'') || ' ' || COALESCE(u.latest_country,'') || ' ' || COALESCE(u.latest_app_version,'') || ' ' || COALESCE(u.latest_android,''))";
    let cond = `instr(${hay}, ?) > 0`;
    binds.push(search);
    const pairs = (options && options.friendlyPairs) || [];
    if (pairs.length) {
      cond += ` OR EXISTS (SELECT 1 FROM json_each(?) _jp WHERE COALESCE(u.latest_manufacturer,'') = json_extract(_jp.value,'$[0]') AND COALESCE(u.latest_model,'') = json_extract(_jp.value,'$[1]'))`;
      binds.push(JSON.stringify(pairs));
    }
    where.push('(' + cond + ')');
  }
  return { whereSql: where.length ? ' WHERE ' + where.join(' AND ') : '', binds };
}

async function queryUsersListSql(env, params, accessControl) {
  await flushPendingEvents(env);
  const search = String(params.search || '').trim().toLowerCase();
  const sort = String(params.sort || 'last_desc');
  const page = Math.max(1, parseInt(params.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(10, parseInt(params.pageSize, 10) || 40));
  const ctes = sqlUserBaseCtes(accessControl);
  let friendlyPairs = [];
  if (search) {
    try {
      const pairRows = await env.DB.prepare(`WITH ${ctes} SELECT DISTINCT latest_manufacturer, latest_model FROM _user_rows`).all();
      friendlyPairs = (pairRows.results || []).map(r => [r.latest_manufacturer || '', r.latest_model || ''])
        .filter(pair => friendlyDeviceName(pair[0], pair[1]).toLowerCase().includes(search));
    } catch { friendlyPairs = []; }
  }
  const f = userFiltersSql(params, { friendlyPairs });
  const orderMap = {
    last_desc: 'u.last_ts DESC, u.install_id ASC',
    last_asc: 'u.last_ts ASC, u.install_id ASC',
    first_desc: 'u.first_ts DESC, u.install_id ASC',
    first_asc: 'u.first_ts ASC, u.install_id ASC',
    answers_desc: 'u.answers DESC, u.last_ts DESC, u.install_id ASC',
    tokens_desc: 'u.tokens DESC, u.last_ts DESC, u.install_id ASC',
    errors_desc: 'u.errors DESC, u.last_ts DESC, u.install_id ASC',
    active_days_desc: 'u.active_days DESC, u.last_ts DESC, u.install_id ASC'
  };
  const orderSql = orderMap[sort] || orderMap.last_desc;
  const offset = (page - 1) * pageSize;
  const selectSql = `WITH ${ctes}
SELECT u.install_id, u.first_ts, u.last_ts, u.latest_manufacturer, u.latest_model,
  u.latest_android, u.latest_app_version, u.latest_last_mode, u.is_ios,
  u.active_days, u.launches, u.answers, u.errors, u.tokens, u.duration_sum, u.duration_count,
  u.conf_sum, u.conf_count, u.latest_country, u.has_overlay, u.has_started, u.has_answer,
  u.banned, u.ban_reason, u.daily_limit, COUNT(*) OVER () AS total_count
FROM _user_rows u${f.whereSql}
ORDER BY ${orderSql} LIMIT ? OFFSET ?`;
  const binds = f.binds.concat([pageSize, offset]);
  const res = await env.DB.prepare(selectSql).bind(...binds).all();
  let rows = res.results || [];
  let total = rows.length ? num(rows[0].total_count) : -1;
  if (total < 0) {
    const cnt = await env.DB.prepare(`WITH ${ctes} SELECT COUNT(*) AS c FROM _user_rows u${f.whereSql}`).bind(...f.binds).first();
    total = num(cnt && cnt.c);
  }
  const ids = rows.map(r => r.install_id);
  const modesByUser = new Map();
  const settingsByUser = new Map();
  if (ids.length) {
    const idsJson = JSON.stringify(ids);
    try {
      const mres = await env.DB.prepare(
        `SELECT install_id, mode, answers AS c FROM install_modes
         WHERE install_id IN (SELECT value FROM json_each(?)) AND mode != '' AND answers > 0`
      ).bind(idsJson).all();
      for (const r of mres.results || []) {
        let m = modesByUser.get(r.install_id);
        if (!m) { m = {}; modesByUser.set(r.install_id, m); }
        m[r.mode] = num(r.c);
      }
    } catch { /* ignore enrichment errors */ }
    try {
      const sres = await env.DB.prepare(
        `SELECT install_id, setting_key AS k, setting_value AS v FROM install_settings
         WHERE install_id IN (SELECT value FROM json_each(?)) AND ${sqlPublicSetting('setting_key')}`
      ).bind(idsJson).all();
      for (const r of sres.results || []) {
        if (!r.k || isPrivateSettingKey(r.k)) continue;
        let s = settingsByUser.get(r.install_id);
        if (!s) { s = {}; settingsByUser.set(r.install_id, s); }
        s[r.k] = r.v == null ? '' : String(r.v);
      }
    } catch { /* ignore enrichment errors */ }
  }
  const users = rows.map(r => {
    const id = String(r.install_id || '');
    const manufacturer = String(r.latest_manufacturer || '');
    const model = String(r.latest_model || '');
    const banned = !!num(r.banned);
    const dailyLimit = num(r.daily_limit);
    const answers = num(r.answers), errorsCount = num(r.errors);
    const durCount = num(r.duration_count);
    const confCount = num(r.conf_count);
    return {
      id, idShort: id.slice(0, 8),
      country: r.latest_country || '',
      manufacturer,
      device: friendlyDeviceName(manufacturer, model),
      rawDevice: [manufacturer, model].filter(Boolean).join(' ') || '',
      android: r.latest_android || '',
      appVersion: r.latest_app_version || '',
      platform: num(r.is_ios) ? 'ios' : 'android',
      firstTs: num(r.first_ts), lastTs: num(r.last_ts),
      firstSeen: fmtKyiv(num(r.first_ts)), lastSeen: fmtKyiv(num(r.last_ts)),
      activeDays: num(r.active_days),
      launches: num(r.launches), answers, errors: errorsCount, requests: answers + errorsCount,
      tokens: num(r.tokens),
      avgTokensPerAnswer: answers ? Math.round(num(r.tokens) / answers) : 0,
      avgDurationMs: durCount ? Math.round(num(r.duration_sum) / durCount) : 0,
      avgConfidence: confCount ? Math.round(num(r.conf_sum) / confCount * 100) / 100 : 0,
      lastMode: r.latest_last_mode || '',
      modes: modesByUser.get(id) || {},
      settings: settingsByUser.get(id) || {},
      banned,
      banReason: r.ban_reason || '',
      dailyLimit,
      status: banned ? 'banned' : (dailyLimit > 0 ? 'limited' : 'active'),
      hasOverlay: !!num(r.has_overlay),
      hasStarted: !!num(r.has_started),
      hasAnswer: !!num(r.has_answer)
    };
  });
  return { total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), users };
}

async function queryVersionStatsSql(env, blockedVersions) {
  await flushPendingEvents(env);
  const profile = sqlValidInstallCte('_v2');
  const sql = `WITH ${profile}
SELECT iv.version AS version,
  COUNT(*) AS installs,
  COALESCE(SUM(iv.answers),0) AS answers,
  COALESCE(SUM(iv.errors),0) AS errors,
  COALESCE(SUM(iv.launches),0) AS launches,
  MIN(iv.first_ts) AS firstTs, MAX(iv.last_ts) AS lastTs,
  MAX(iv.has_ios) AS hasIos,
  MAX(iv.has_android) AS hasAndroid
FROM install_versions iv JOIN _v2 v ON v.install_id = iv.install_id
GROUP BY iv.version`;
  const res = await env.DB.prepare(sql).all();
  return buildVersionsFromSql(res.results || [], blockedVersions);
}

async function buildDailyDigestSql(env) {
  await flushPendingEvents(env);
  const now = Date.now();
  const today = kyivDayKey(now);
  const days = overviewSeriesDays(now);
  const yesterday = days[days.length - 2] || '';
  const profile = sqlValidInstallCte('_v2');
  const sql = `WITH ${profile}
SELECT
  (SELECT COUNT(*) FROM _v2) AS installs,
  COALESCE((SELECT SUM(CASE WHEN last_day = ${sqlQuote(today)} THEN 1 ELSE 0 END) FROM _v2),0) AS active_today,
  COALESCE((SELECT SUM(CASE WHEN last_day BETWEEN date(${sqlQuote(today)},'-6 days') AND ${sqlQuote(today)} THEN 1 ELSE 0 END) FROM _v2),0) AS active_7d,
  COALESCE((SELECT SUM(CASE WHEN answers > 0 THEN 1 ELSE 0 END) FROM _v2),0) AS answered,
  COALESCE((SELECT SUM(d.answers) FROM install_days d JOIN _v2 v ON v.install_id = d.install_id WHERE d.day = ${sqlQuote(yesterday)}),0) AS yesterday_answers,
  COALESCE((SELECT SUM(d.errors) FROM install_days d JOIN _v2 v ON v.install_id = d.install_id WHERE d.day = ${sqlQuote(yesterday)}),0) AS yesterday_errors,
  COALESCE((SELECT SUM(d.launches) FROM install_days d JOIN _v2 v ON v.install_id = d.install_id WHERE d.day = ${sqlQuote(yesterday)}),0) AS yesterday_opens`;
  const row = await env.DB.prepare(sql).first();
  return { yesterday, row: row || {} };
}

// ---------- events/answers page queries (D1 + memory) ----------
function mapEventView(e) {
  const opts = parseOptions(e);
  const privateSetting = isPrivateSettingKey(e.setting_key);
  return {
    ts: e.ts,
    event: e.event,
    status: e.event === 'answer_success' ? 'success' : (e.event === 'answer_error' ? 'error' : 'event'),
    installId: e.install_id || '',
    installShort: (e.install_id || '').slice(0, 8),
    device: friendlyDeviceName(e.manufacturer, e.model) || 'unknown',
    rawDevice: [e.manufacturer, e.model].filter(Boolean).join(' ') || '',
    manufacturer: e.manufacturer || '',
    model: e.model || '',
    android: e.android || '',
    appVersion: e.app_version || '',
    platform: platformOfRecord(e),
    country: e.country || '',
    mode: e.mode || '',
    durationMs: e.duration_ms || 0,
    confidence: typeof e.confidence === 'number' ? e.confidence : null,
    searchUsed: !!e.search_used,
    error: sanitizeStatsError(e.error),
    question: e.question || '',
    options: opts,
    optionsCount: e.options_count || opts.length,
    answerLetter: e.answer_letter || '',
    answerText: e.answer_text || '',
    explanation: e.explanation || '',
    tokens: num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)),
    promptTokens: num(e.prompt_tokens),
    completionTokens: num(e.completion_tokens),
    settingKey: privateSetting ? '' : (e.setting_key || ''),
    settingValue: privateSetting ? '' : (e.setting_value || ''),
    privateSetting
  };
}
async function queryRecentAnswersSql(env, limit) {
  if (!env.DB) return [];
  await flushPendingEvents(env);
  try {
    const cols = 'e.ts, e.install_id, e.event, e.country, e.manufacturer, e.model, e.android, e.app_version, e.mode, e.duration_ms, e.confidence, e.search_used, e.error, e.question, e.answer_text, e.options_json, e.options_count, e.answer_letter, e.explanation, e.tokens, e.prompt_tokens, e.completion_tokens, e.setting_key, e.setting_value';
    const { results } = await env.DB.prepare(
      "SELECT " + cols + " FROM events e WHERE e.event IN ('answer_success','answer_error') AND " +
      sqlNotInternal('e').replace(/^ AND /, '') + ' ORDER BY e.ts DESC LIMIT ?'
    ).bind(Math.max(1, parseInt(limit, 10) || 10)).all();
    return (results || []).map(mapEventView);
  } catch { return []; }
}

async function queryEventsPage(env, params) {
  const kind = params.kind === 'events' ? 'events' : 'answers';
  const page = Math.max(1, parseInt(params.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(10, parseInt(params.pageSize, 10) || 30));
  const offset = (page - 1) * pageSize;
  const q = String(params.search || '').trim();
  const fromMs = parseTimeParam(params.from);
  const toMs = parseTimeParam(params.to);
  const mode = String(params.mode || '').trim();
  const version = String(params.version || '').trim();
  const platform = String(params.platform || '').trim().toLowerCase();
  const status = String(params.status || 'all');
  const eventType = String(params.eventType || '').trim();

  if (!env.DB) {
    let rows = memoryStore.events.filter(e => e && e.install_id && !isInternalDevice(e.manufacturer, e.model));
    if (kind === 'answers') rows = rows.filter(e => e.event === 'answer_success' || e.event === 'answer_error');
    else rows = rows.filter(e => e.event !== 'settings_snapshot');
    if (kind === 'answers' && status === 'success') rows = rows.filter(e => e.event === 'answer_success');
    if (kind === 'answers' && status === 'error') rows = rows.filter(e => e.event === 'answer_error');
    if (kind === 'events' && eventType) rows = rows.filter(e => e.event === eventType);
    if (fromMs != null) rows = rows.filter(e => e.ts >= fromMs);
    if (toMs != null) rows = rows.filter(e => e.ts <= toMs);
    if (mode) rows = rows.filter(e => e.mode === mode);
    if (version) rows = rows.filter(e => e.app_version === version);
    if (platform === 'ios') rows = rows.filter(e => platformOfRecord(e) === 'ios');
    if (platform === 'android') rows = rows.filter(e => platformOfRecord(e) === 'android');
    if (q) {
      const needle = q.toLowerCase();
      rows = rows.filter(e => [e.question, e.answer_text, e.install_id, e.manufacturer, e.model, e.error].join(' ').toLowerCase().includes(needle));
    }
    rows.sort((a, b) => b.ts - a.ts);
    const total = rows.length;
    return { kind, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), rows: rows.slice(offset, offset + pageSize).map(mapEventView) };
  }

  await flushPendingEvents(env);
  const where = [];
  const binds = [];
  if (kind === 'answers') {
    if (status === 'success') where.push("e.event = 'answer_success'");
    else if (status === 'error') where.push("e.event = 'answer_error'");
    else where.push("e.event IN ('answer_success','answer_error')");
  } else {
    where.push("e.event != 'settings_snapshot'");
    if (eventType) { where.push('e.event = ?'); binds.push(eventType); }
  }
  where.push(sqlNotInternal('e').replace(/^ AND /, ''));
  if (fromMs != null) { where.push('e.ts >= ?'); binds.push(fromMs); }
  if (toMs != null) { where.push('e.ts <= ?'); binds.push(toMs); }
  if (mode) { where.push('e.mode = ?'); binds.push(mode); }
  if (version) { where.push('e.app_version = ?'); binds.push(version); }
  if (platform === 'ios') {
    where.push("(LOWER(COALESCE(e.manufacturer,'')) = 'apple' OR LOWER(COALESCE(e.app_version,'')) LIKE 'ios-%' OR UPPER(COALESCE(e.mode,'')) = 'IOS')");
  } else if (platform === 'android') {
    where.push("NOT (LOWER(COALESCE(e.manufacturer,'')) = 'apple' OR LOWER(COALESCE(e.app_version,'')) LIKE 'ios-%' OR UPPER(COALESCE(e.mode,'')) = 'IOS')");
  }
  if (q) {
    const like = '%' + q.replace(/[%_]/g, '') + '%';
    where.push("(e.question LIKE ? OR e.answer_text LIKE ? OR e.install_id LIKE ? OR e.manufacturer LIKE ? OR e.model LIKE ? OR e.error LIKE ?)");
    binds.push(like, like, like, like, like, like);
  }
  const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const fromSql = ' FROM events e' + whereSql;
  let total = 0;
  try {
    const cnt = await env.DB.prepare('SELECT COUNT(*) AS c' + fromSql).bind(...binds).first();
    total = (cnt && cnt.c) || 0;
    const cols = 'e.ts, e.install_id, e.event, e.country, e.manufacturer, e.model, e.android, e.app_version, e.mode, e.duration_ms, e.confidence, e.search_used, e.error, e.question, e.answer_text, e.options_json, e.options_count, e.answer_letter, e.explanation, e.tokens, e.prompt_tokens, e.completion_tokens, e.setting_key, e.setting_value';
    const { results } = await env.DB.prepare('SELECT ' + cols + fromSql + ' ORDER BY e.ts DESC LIMIT ? OFFSET ?')
      .bind(...binds, pageSize, offset).all();
    return { kind, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), rows: (results || []).map(mapEventView) };
  } catch (e) {
    return { kind, total: 0, page, pageSize, pages: 1, rows: [], error: 'query failed' };
  }
}

async function loadUserDetail(env, installId, accessControl) {
  let rows = [];
  let eventsTotal = 0;
  if (env.DB) {
    await flushPendingEvents(env);
    try {
      const cnt = await env.DB.prepare("SELECT COUNT(*) AS c FROM events WHERE install_id = ? AND event != 'settings_snapshot'").bind(installId).first();
      eventsTotal = (cnt && cnt.c) || 0;
      const cols = 'ts, event, country, manufacturer, model, android, app_version, mode, duration_ms, confidence, search_used, error, question, answer_text, options_json, options_count, answer_letter, explanation, tokens, prompt_tokens, completion_tokens, setting_key, setting_value';
      const { results } = await env.DB.prepare(
        'SELECT ' + cols + ' FROM events WHERE install_id = ? ORDER BY ts DESC LIMIT 5000'
      ).bind(installId).all();
      rows = (results || []).map(r => ({ ...r, install_id: installId }));
    } catch { rows = []; }
  } else {
    const all = memoryStore.events.filter(e => e.install_id === installId).slice().sort((a, b) => b.ts - a.ts);
    eventsTotal = all.filter(e => e.event !== 'settings_snapshot').length;
    rows = all.slice(0, 5000);
  }
  if (!eventsTotal) eventsTotal = rows.filter(e => e.event !== 'settings_snapshot').length;
  const user = buildUserList(rows, accessControl).find(u => u.id === installId) || null;
  const timeline = rows.filter(e => e.event !== 'settings_snapshot').slice(0, 500).map(e => {
    const base = { ts: e.ts, event: e.event, kind: 'event', title: e.event, detail: '' };
    if (e.event === 'install') return { ...base, kind: 'launch', title: 'Перший запуск (встановлення)' };
    if (e.event === 'app_open') return { ...base, kind: 'launch', title: 'Запуск застосунку' };
    if (e.event === 'assistant_started') return { ...base, kind: 'assistant', title: 'Помічника запущено' };
    if (e.event === 'overlay_allowed') return { ...base, kind: 'permission', title: 'Дозволено показ поверх вікон' };
    if (e.event === 'prep_used') return { ...base, kind: 'prep', title: 'Використано «Перевір себе»' };
    if (e.event === 'setting_change') {
      if (isPrivateSettingKey(e.setting_key)) return { ...base, kind: 'setting', title: 'Оновлено налаштування', detail: '' };
      return { ...base, kind: 'setting', title: e.setting_key || 'Налаштування', detail: e.setting_value || '' };
    }
    if (e.event === 'answer_error') {
      const errText = sanitizeStatsError(e.error) || 'Помилка відповіді';
      return { ...base, kind: 'error', title: errText, error: errText };
    }
    if (e.event === 'answer_success') {
      const opts = parseOptions(e);
      return {
        ...base, kind: 'answer', title: e.question || '(питання без тексту)',
        detail: opts.length ? 'Варіанти: ' + opts.map((o, i) => ('ABCD'[i] || (i + 1)) + ') ' + o).join(' · ').slice(0, 280) : '',
        options: opts, explanation: e.explanation || '',
        confidence: typeof e.confidence === 'number' ? e.confidence : null,
        ansText: e.answer_text || '', ansLetter: e.answer_letter || '',
        mode: e.mode || '', durationMs: e.duration_ms || 0,
        tokens: num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens))
      };
    }
    return base;
  }).filter(Boolean);
  const access = ((accessControl && accessControl.bans) || []).find(b => b.installId === installId) || null;
  const lifecycle = userLifecycle(rows, user);
  return { user, timeline, eventsTotal, access, lifecycle };
}

// Per-user lifecycle derived from that user's own rows: active days, longest
// streak, days since last activity, days from first event to first answer.
function userLifecycle(rows, user) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length || !user) return null;
  const days = Array.from(new Set(list.map(e => kyivDayKey(e.ts)))).sort();
  let best = 0, cur = 0, prev = '';
  for (const d of days) {
    cur = (prev && dayKeyNumber(d) - dayKeyNumber(prev) === 1) ? cur + 1 : 1;
    if (cur > best) best = cur;
    prev = d;
  }
  const firstDay = kyivDayKey(user.firstTs);
  const lastDay = kyivDayKey(user.lastTs);
  const todayNum = dayKeyNumber(kyivDayKey(Date.now()));
  const answerDays = list.filter(e => e.event === 'answer_success').map(e => kyivDayKey(e.ts)).sort();
  const firstAnswerDay = answerDays.length ? answerDays[0] : '';
  const weekendDays = days.filter(d => { const wd = new Date(d + 'T00:00:00Z').getUTCDay(); return wd === 0 || wd === 6; }).length;
  return {
    activeDays: days.length,
    maxStreak: best,
    daysSince: Math.max(0, todayNum - dayKeyNumber(lastDay)),
    daysToFirstAnswer: firstAnswerDay ? dayKeyNumber(firstAnswerDay) - dayKeyNumber(firstDay) : -1,
    weekendDays,
    avgAnswersPerDay: days.length ? Math.round(user.answers / days.length * 10) / 10 : 0,
    firstDay, lastDay
  };
}

// ---------- activity analytics (per-user lifecycle, frequency, streaks, cohorts) ----------
// One SQL pass over install_days/install_stats returns a compact per-user row;
// the Worker only buckets small arrays (no raw events are loaded).
function sqlActivityUsers(fromDay, toDay, today) {
  const valid = sqlValidInstallCte('_v2');
  const q = sqlQuote;
  return `WITH
${valid},
_days AS MATERIALIZED (
  SELECT d.install_id, d.day, d.answers, d.errors, d.launches, d.tokens
  FROM install_days d JOIN _v2 v ON v.install_id = d.install_id
  WHERE d.day >= ${q(fromDay)} AND d.day <= ${q(toDay)}
),
_uday AS MATERIALIZED (
  SELECT install_id, COUNT(*) AS days,
    SUM(answers) AS answers, SUM(errors) AS errors, SUM(launches) AS launches, SUM(tokens) AS tokens,
    SUM(CASE WHEN strftime('%w', day) IN ('0','6') THEN 1 ELSE 0 END) AS weekend_days,
    MIN(CASE WHEN answers > 0 THEN day END) AS first_answer_day
  FROM _days GROUP BY install_id
),
_streak_raw AS (
  SELECT install_id, COUNT(*) AS len FROM (
    SELECT install_id, CAST(julianday(day) AS INTEGER) - ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY day) AS grp
    FROM _days
  ) GROUP BY install_id, grp
),
_streaks AS MATERIALIZED (SELECT install_id, MAX(len) AS max_streak FROM _streak_raw GROUP BY install_id),
_coh AS MATERIALIZED (
  SELECT v.install_id,
    date(v.first_day,'weekday 0','-6 days') AS cohort,
    CASE WHEN date(v.first_day,'+13 days') <= ${q(today)} THEN
      MAX(CASE WHEN d.day BETWEEN date(v.first_day,'+7 days') AND date(v.first_day,'+13 days') THEN 1 ELSE 0 END) END AS w1,
    CASE WHEN date(v.first_day,'+20 days') <= ${q(today)} THEN
      MAX(CASE WHEN d.day BETWEEN date(v.first_day,'+14 days') AND date(v.first_day,'+20 days') THEN 1 ELSE 0 END) END AS w2,
    CASE WHEN date(v.first_day,'+34 days') <= ${q(today)} THEN
      MAX(CASE WHEN d.day BETWEEN date(v.first_day,'+28 days') AND date(v.first_day,'+34 days') THEN 1 ELSE 0 END) END AS w4
  FROM _v2 v LEFT JOIN install_days d ON d.install_id = v.install_id
    AND d.day BETWEEN v.first_day AND date(v.first_day,'+34 days')
  GROUP BY v.install_id
)
SELECT COALESCE(json_group_array(json_array(
  v.install_id, v.first_day, v.last_day, ud.days, ud.answers, ud.errors, ud.launches, ud.tokens,
  COALESCE(st.max_streak,0),
  CAST(julianday(${q(today)}) - julianday(v.last_day) AS INTEGER),
  CASE WHEN ud.first_answer_day IS NULL THEN -1 ELSE CAST(julianday(ud.first_answer_day) - julianday(v.first_day) AS INTEGER) END,
  ud.weekend_days, v.has_overlay, v.has_started, v.has_answer, v.is_ios,
  v.latest_country, v.latest_manufacturer, v.latest_model, v.latest_app_version, v.answers,
  COALESCE(c.cohort,''), c.w1, c.w2, c.w4
)), '[]') AS users_json
FROM _v2 v JOIN _uday ud ON ud.install_id = v.install_id
LEFT JOIN _streaks st ON st.install_id = v.install_id
LEFT JOIN _coh c ON c.install_id = v.install_id`;
}

function activityBuckets(list, total, defs) {
  return defs.map(d => {
    const count = list.filter(d.test).length;
    return { label: d.label, count, pct: total ? pct(count, total) : 0 };
  });
}

function assembleActivity(rows, range, today) {
  const list = (rows || []).map(r => ({
    id: String(r[0] || ''), firstDay: r[1] || '', lastDay: r[2] || '',
    activeDays: num(r[3]), answers: num(r[4]), errors: num(r[5]),
    launches: num(r[6]), tokens: num(r[7]), maxStreak: num(r[8]),
    daysSince: num(r[9]), daysToFirstAnswer: num(r[10]), weekendDays: num(r[11]),
    hasOverlay: !!num(r[12]), hasStarted: !!num(r[13]), hasAnswer: !!num(r[14]), isIos: !!num(r[15]),
    country: r[16] || '', manufacturer: r[17] || '', model: r[18] || '', appVersion: r[19] || '',
    lifeAnswers: num(r[20]), cohort: r[21] || '',
    w1: r[22] == null ? null : num(r[22]), w2: r[23] == null ? null : num(r[23]), w4: r[24] == null ? null : num(r[24])
  }));
  const total = list.length;
  const sum = f => list.reduce((a, u) => a + f(u), 0);
  const answers = sum(u => u.answers), errors = sum(u => u.errors);
  const requests = answers + errors;
  const activeDaysSum = sum(u => u.activeDays);
  const newUsers = list.filter(u => u.firstDay >= range.fromDay).length;
  const noAnswerUsers = list.filter(u => u.answers === 0).length;
  const oneDayUsers = list.filter(u => u.activeDays === 1).length;
  const coreUsers = list.filter(u => u.activeDays >= 10).length;
  const regularUsers = list.filter(u => u.activeDays >= 4 && u.activeDays <= 9).length;
  const episodicUsers = list.filter(u => u.activeDays >= 2 && u.activeDays <= 3).length;
  const active7 = list.filter(u => u.daysSince <= 6).length;
  const atRisk = list.filter(u => u.daysSince >= 7 && u.daysSince <= 29).length;
  const dormant = list.filter(u => u.daysSince >= 30).length;
  const stuckOverlay = list.filter(u => u.hasOverlay && !u.hasStarted);
  const startedNoAnswer = list.filter(u => u.hasStarted && u.answers === 0);
  const highError = list.filter(u => (u.answers + u.errors) >= 10 && u.errors * 4 >= (u.answers + u.errors));
  const churnedPower = list.filter(u => u.lifeAnswers >= 20 && u.daysSince >= 14);
  const weekendUsers = list.filter(u => u.weekendDays * 2 > u.activeDays).length;
  const streak7Users = list.filter(u => u.maxStreak >= 7).length;
  const streak30Users = list.filter(u => u.maxStreak >= 30).length;
  const rateOf = u => u.activeDays > 0 ? u.answers / u.activeDays : 0;
  const sortedByAnswers = list.slice().sort((a, b) => b.answers - a.answers || b.activeDays - a.activeDays);
  const top10Count = Math.max(1, Math.ceil(total / 10));
  const top10Answers = sortedByAnswers.slice(0, top10Count).reduce((a, u) => a + u.answers, 0);

  const brief = u => ({
    installId: u.id, idShort: u.id.slice(0, 8),
    device: friendlyDeviceName(u.manufacturer, u.model),
    country: u.country, appVersion: u.appVersion, platform: u.isIos ? 'ios' : 'android',
    activeDays: u.activeDays, answers: u.answers, errors: u.errors,
    errorRatePct: (u.answers + u.errors) > 0 ? pct(u.errors, u.answers + u.errors) : 0,
    avgPerDay: Math.round(rateOf(u) * 10) / 10,
    maxStreak: u.maxStreak, daysSince: u.daysSince, daysToFirstAnswer: u.daysToFirstAnswer,
    lifeAnswers: u.lifeAnswers, launches: u.launches, tokens: u.tokens,
    firstDay: u.firstDay, lastDay: u.lastDay
  });

  const topDays = list.slice().sort((a, b) => b.activeDays - a.activeDays || b.answers - a.answers || (a.id < b.id ? -1 : 1)).slice(0, 10).map(brief);
  const topStreak = list.slice().sort((a, b) => b.maxStreak - a.maxStreak || b.activeDays - a.activeDays || (a.id < b.id ? -1 : 1)).slice(0, 10).map(brief);
  const topRate = list.filter(u => u.activeDays >= 2 && u.answers > 0)
    .sort((a, b) => rateOf(b) - rateOf(a) || b.answers - a.answers || (a.id < b.id ? -1 : 1)).slice(0, 10).map(brief);

  const cohortMap = new Map();
  for (const u of list) {
    if (!u.cohort) continue;
    let c = cohortMap.get(u.cohort);
    if (!c) { c = { cohort: u.cohort, size: 0, w1: 0, w1n: 0, w2: 0, w2n: 0, w4: 0, w4n: 0 }; cohortMap.set(u.cohort, c); }
    c.size++;
    if (u.w1 != null) { c.w1n++; c.w1 += u.w1; }
    if (u.w2 != null) { c.w2n++; c.w2 += u.w2; }
    if (u.w4 != null) { c.w4n++; c.w4 += u.w4; }
  }
  const cohorts = Array.from(cohortMap.values())
    .sort((a, b) => (a.cohort < b.cohort ? 1 : a.cohort > b.cohort ? -1 : 0))
    .slice(0, 14)
    .map(c => ({
      cohort: c.cohort, size: c.size,
      w1Pct: c.w1n ? pct(c.w1, c.w1n) : null, w1Base: c.w1n,
      w2Pct: c.w2n ? pct(c.w2, c.w2n) : null, w2Base: c.w2n,
      w4Pct: c.w4n ? pct(c.w4, c.w4n) : null, w4Base: c.w4n
    }));

  return {
    generatedAt: new Date().toISOString(),
    range: { fromDay: range.fromDay, toDay: range.toDay, label: range.label },
    totals: {
      users: total, newUsers, answers, errors, requests,
      errorRatePct: requests > 0 ? pct(errors, requests) : 0,
      launches: sum(u => u.launches), tokens: sum(u => u.tokens),
      activeDaysSum,
      avgAnswersPerUser: total ? Math.round(answers / total * 10) / 10 : 0,
      avgActiveDaysPerUser: total ? Math.round(activeDaysSum / total * 10) / 10 : 0,
      avgAnswersPerActiveDay: activeDaysSum ? Math.round(answers / activeDaysSum * 10) / 10 : 0,
      avgLaunchesPerActiveDay: activeDaysSum ? Math.round(sum(u => u.launches) / activeDaysSum * 10) / 10 : 0,
      noAnswerUsers, noAnswerPct: total ? pct(noAnswerUsers, total) : 0,
      oneDayUsers, oneDayPct: total ? pct(oneDayUsers, total) : 0,
      coreUsers, corePct: total ? pct(coreUsers, total) : 0,
      regularUsers, episodicUsers,
      active7, atRisk, dormant,
      stuckOverlay: stuckOverlay.length, startedNoAnswer: startedNoAnswer.length,
      highErrorUsers: highError.length, churnedPower: churnedPower.length,
      weekendUsers, streak7Users, streak30Users,
      top10SharePct: answers > 0 ? pct(top10Answers, answers) : 0,
      top10Users: top10Count
    },
    segments: [
      { key: 'core', label: 'Ядро (10+ днів)', count: coreUsers, pct: total ? pct(coreUsers, total) : 0 },
      { key: 'regular', label: 'Регулярні (4–9 днів)', count: regularUsers, pct: total ? pct(regularUsers, total) : 0 },
      { key: 'episodic', label: 'Епізодичні (2–3 дні)', count: episodicUsers, pct: total ? pct(episodicUsers, total) : 0 },
      { key: 'single', label: 'Одноденні (1 день)', count: oneDayUsers, pct: total ? pct(oneDayUsers, total) : 0 }
    ],
    recencyBuckets: activityBuckets(list, total, [
      { label: '0 (сьогодні)', test: u => u.daysSince <= 0 },
      { label: '1 день', test: u => u.daysSince === 1 },
      { label: '2–3 дні', test: u => u.daysSince >= 2 && u.daysSince <= 3 },
      { label: '4–7 днів', test: u => u.daysSince >= 4 && u.daysSince <= 7 },
      { label: '8–14 днів', test: u => u.daysSince >= 8 && u.daysSince <= 14 },
      { label: '15–30 днів', test: u => u.daysSince >= 15 && u.daysSince <= 30 },
      { label: '31–60 днів', test: u => u.daysSince >= 31 && u.daysSince <= 60 },
      { label: '60+ днів', test: u => u.daysSince > 60 }
    ]),
    rateBuckets: activityBuckets(list, total, [
      { label: '0 (без відповідей)', test: u => u.answers === 0 },
      { label: '< 2', test: u => u.answers > 0 && rateOf(u) < 2 },
      { label: '2–5', test: u => rateOf(u) >= 2 && rateOf(u) < 6 },
      { label: '6–15', test: u => rateOf(u) >= 6 && rateOf(u) < 16 },
      { label: '16–40', test: u => rateOf(u) >= 16 && rateOf(u) < 41 },
      { label: '40+', test: u => rateOf(u) >= 41 }
    ]),
    streakBuckets: activityBuckets(list, total, [
      { label: '1 день', test: u => u.maxStreak <= 1 },
      { label: '2–3 дні', test: u => u.maxStreak >= 2 && u.maxStreak <= 3 },
      { label: '4–6 днів', test: u => u.maxStreak >= 4 && u.maxStreak <= 6 },
      { label: '7–13 днів', test: u => u.maxStreak >= 7 && u.maxStreak <= 13 },
      { label: '14–29 днів', test: u => u.maxStreak >= 14 && u.maxStreak <= 29 },
      { label: '30+ днів', test: u => u.maxStreak >= 30 }
    ]),
    activeDaysBuckets: activityBuckets(list, total, [
      { label: '1', test: u => u.activeDays <= 1 },
      { label: '2–3', test: u => u.activeDays >= 2 && u.activeDays <= 3 },
      { label: '4–9', test: u => u.activeDays >= 4 && u.activeDays <= 9 },
      { label: '10–29', test: u => u.activeDays >= 10 && u.activeDays <= 29 },
      { label: '30+', test: u => u.activeDays >= 30 }
    ]),
    firstAnswerBuckets: activityBuckets(list, total, [
      { label: 'Того ж дня', test: u => u.daysToFirstAnswer === 0 },
      { label: '1 день', test: u => u.daysToFirstAnswer === 1 },
      { label: '2–3 дні', test: u => u.daysToFirstAnswer >= 2 && u.daysToFirstAnswer <= 3 },
      { label: '4–7 днів', test: u => u.daysToFirstAnswer >= 4 && u.daysToFirstAnswer <= 7 },
      { label: '8+ днів', test: u => u.daysToFirstAnswer >= 8 },
      { label: 'Ще не відповідали', test: u => u.daysToFirstAnswer < 0 }
    ]),
    cohorts,
    topDays, topStreak, topRate,
    risks: {
      highError: highError.slice().sort((a, b) => (b.errors / (b.answers + b.errors)) - (a.errors / (a.answers + a.errors)) || b.errors - a.errors).slice(0, 10).map(brief),
      churnedPower: churnedPower.slice().sort((a, b) => b.lifeAnswers - a.lifeAnswers || b.daysSince - a.daysSince).slice(0, 10).map(brief),
      stuckOverlay: stuckOverlay.slice().sort((a, b) => b.daysSince - a.daysSince).slice(0, 10).map(brief),
      startedNoAnswer: startedNoAnswer.slice().sort((a, b) => b.daysSince - a.daysSince).slice(0, 10).map(brief)
    }
  };
}

async function buildActivitySql(env, url) {
  await flushPendingEvents(env);
  const now = Date.now();
  const today = kyivDayKey(now);
  let minTs = now, maxTs = 0;
  try {
    const r = await env.DB.prepare('SELECT MIN(first_ts) AS mn, MAX(last_ts) AS mx FROM install_stats WHERE meaningful = 1 AND internal = 0').first();
    if (r && r.mn != null) minTs = num(r.mn);
    if (r && r.mx != null) maxTs = num(r.mx);
  } catch { /* ignore */ }
  const range = resolveRange(parseRangeFromUrl(url), minTs, now);
  const fromDay = kyivDayKey(range.fromMs), toDay = kyivDayKey(range.toMs);
  const row = (await env.DB.prepare(sqlActivityUsers(fromDay, toDay, today)).first()) || {};
  const users = parseSqlJson(row.users_json, []);
  return assembleActivity(users, { fromDay, toDay, label: range.label }, today);
}

// DB-less fallback: derive the same per-user rows from raw events in memory.
function buildActivityMemory(events, url) {
  const now = Date.now();
  const today = kyivDayKey(now);
  const analyzed = analyzeEvents(events || []);
  const minTs = analyzed.users.length ? Math.min(...analyzed.users.map(u => u.firstTs)) : now;
  const range = resolveRange(parseRangeFromUrl(url), minTs, now);
  const fromDay = kyivDayKey(range.fromMs), toDay = kyivDayKey(range.toMs);
  const byUser = new Map();
  for (const e of analyzed.events) {
    const day = kyivDayKey(e.ts);
    if (day < fromDay || day > toDay) continue;
    let u = byUser.get(e.install_id);
    if (!u) { u = { days: new Set(), answers: 0, errors: 0, launches: 0, tokens: 0, weekend: 0, firstAnswerDay: '' }; byUser.set(e.install_id, u); }
    if (!u.days.has(day)) { u.days.add(day); const wd = new Date(day + 'T00:00:00Z').getUTCDay(); if (wd === 0 || wd === 6) u.weekend++; }
    if (e.event === 'answer_success') { u.answers++; u.tokens += num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)); if (!u.firstAnswerDay || day < u.firstAnswerDay) u.firstAnswerDay = day; }
    if (e.event === 'answer_error') u.errors++;
    if (e.event === 'app_open' || e.event === 'install') u.launches++;
  }
  const allDays = new Map();
  for (const e of analyzed.events) {
    const id = e.install_id;
    let s = allDays.get(id); if (!s) { s = new Set(); allDays.set(id, s); }
    s.add(kyivDayKey(e.ts));
  }
  const rows = [];
  for (const u of analyzed.users) {
    const agg = byUser.get(u.id);
    if (!agg) continue;
    const days = Array.from(allDays.get(u.id) || []).sort();
    let best = 0, cur = 0, prev = '';
    for (const d of days) {
      cur = (prev && dayKeyNumber(d) - dayKeyNumber(prev) === 1) ? cur + 1 : 1;
      if (cur > best) best = cur;
      prev = d;
    }
    const firstDay = kyivDayKey(u.firstTs), lastDay = kyivDayKey(u.lastTs);
    const daysSince = dayKeyNumber(today) - dayKeyNumber(lastDay);
    const tfa = agg.firstAnswerDay ? dayKeyNumber(agg.firstAnswerDay) - dayKeyNumber(firstDay) : -1;
    const cohort = addDayKey(firstDay, -((new Date(firstDay + 'T00:00:00Z').getUTCDay() + 6) % 7));
    const has = d => (allDays.get(u.id) || new Set()).has(d);
    const inWin = (a, b) => { for (let i = a; i <= b; i++) if (has(addDayKey(firstDay, i))) return 1; return 0; };
    const mature = n => dayKeyNumber(today) - dayKeyNumber(firstDay) >= n;
    rows.push([
      u.id, firstDay, lastDay, agg.days.size, agg.answers, agg.errors, agg.launches, agg.tokens,
      best, daysSince, tfa, agg.weekend, u.hasOverlay ? 1 : 0, u.hasStarted ? 1 : 0, u.hasAnswer ? 1 : 0,
      platformOfUser(u) === 'ios' ? 1 : 0, u.country, u.manufacturer, u.model, u.appVersion, u.answers,
      cohort, mature(13) ? inWin(7, 13) : null, mature(20) ? inWin(14, 20) : null, mature(34) ? inWin(28, 34) : null
    ]);
  }
  return assembleActivity(rows, { fromDay, toDay, label: range.label }, today);
}

// ---------- data quality: duplicate events, placeholder ids, repeated answers ----------
// Read-only report over the aggregates + a narrow cleanup that only removes
// exact duplicate rows (same install, event, ts, payload) and flags placeholder
// install ids as internal so they stop counting as users.
async function buildDataQualitySql(env) {
  await flushPendingEvents(env);
  const one = async (sql) => (await env.DB.prepare(sql).first()) || {};
  const exactDupes = await one(`SELECT COUNT(*) AS groups, COALESCE(SUM(n-1),0) AS extra FROM (
    SELECT install_id, event, ts, question, answer_text, setting_key, setting_value, duration_ms, tokens, COUNT(*) AS n
    FROM events GROUP BY 1,2,3,4,5,6,7,8,9 HAVING n > 1
  )`);
  const dupByEvent = (await env.DB.prepare(`SELECT event, COUNT(*) AS groups, COALESCE(SUM(n-1),0) AS extra FROM (
    SELECT install_id, event, ts, question, answer_text, setting_key, setting_value, duration_ms, tokens, COUNT(*) AS n
    FROM events GROUP BY 1,2,3,4,5,6,7,8,9 HAVING n > 1
  ) GROUP BY event ORDER BY extra DESC`).all()).results || [];
  const repeatedAnswers = await one(`SELECT COUNT(*) AS groups, COUNT(*) AS extra FROM (
    SELECT ts, LAG(ts) OVER (PARTITION BY install_id, question, answer_text ORDER BY ts) AS prev_ts
    FROM events WHERE event = 'answer_success' AND question != ''
  ) WHERE prev_ts IS NOT NULL AND ts - prev_ts < 120000`);
  const placeholderRows = await one(`SELECT COUNT(*) AS rows, COUNT(DISTINCT install_id) AS ids FROM events
    WHERE LOWER(COALESCE(install_id,'')) IN (${sqlPlaceholderInstallIds()})`);
  const placeholderUsers = await one(`SELECT COUNT(*) AS users FROM install_stats
    WHERE LOWER(COALESCE(install_id,'')) IN (${sqlPlaceholderInstallIds()}) AND internal = 0`);
  const internalRows = await one(`SELECT COUNT(*) AS rows, COUNT(DISTINCT install_id) AS ids FROM events
    WHERE ${sqlInternalCondition('events')}`);
  const nonUuid = await one(`SELECT COUNT(*) AS ids FROM install_stats WHERE length(install_id) != 36 AND internal = 0`);
  const dupUsers = (await env.DB.prepare(`SELECT install_id, SUM(n-1) AS extra FROM (
    SELECT install_id, event, ts, question, answer_text, setting_key, setting_value, duration_ms, tokens, COUNT(*) AS n
    FROM events GROUP BY 1,2,3,4,5,6,7,8,9 HAVING n > 1
  ) GROUP BY install_id ORDER BY extra DESC LIMIT 10`).all()).results || [];
  return {
    generatedAt: new Date().toISOString(),
    exactDuplicates: { groups: num(exactDupes.groups), extraRows: num(exactDupes.extra), byEvent: dupByEvent.map(r => ({ event: r.event, groups: num(r.groups), extra: num(r.extra) })), topUsers: dupUsers.map(r => ({ installId: r.install_id, extra: num(r.extra) })) },
    repeatedAnswers: { groups: num(repeatedAnswers.groups), extra: num(repeatedAnswers.extra) },
    placeholderIds: { rows: num(placeholderRows.rows), ids: num(placeholderRows.ids), countedAsUsers: num(placeholderUsers.users), list: PLACEHOLDER_INSTALL_IDS },
    internalTraffic: { rows: num(internalRows.rows), ids: num(internalRows.ids) },
    nonUuidUsers: num(nonUuid.ids)
  };
}

function buildDataQualityMemory(events) {
  const list = events || [];
  const key = e => [e.install_id, e.event, e.ts, e.question || '', e.answer_text || '', e.setting_key || '', e.setting_value || '', e.duration_ms || 0, e.tokens || 0].join('\u0001');
  const counts = new Map();
  for (const e of list) { const k = key(e); counts.set(k, (counts.get(k) || 0) + 1); }
  let groups = 0, extra = 0;
  const byEvent = {};
  for (const e of list) {
    const c = counts.get(key(e));
    if (c > 1) { groups++; extra += c - 1; byEvent[e.event] = (byEvent[e.event] || 0) + (c - 1); }
  }
  const placeholder = list.filter(e => isPlaceholderInstallId(e.install_id));
  return {
    generatedAt: new Date().toISOString(),
    exactDuplicates: { groups, extraRows: extra, byEvent: Object.entries(byEvent).map(([event, x]) => ({ event, groups: 0, extra: x })), topUsers: [] },
    repeatedAnswers: { groups: 0, extra: 0 },
    placeholderIds: { rows: placeholder.length, ids: new Set(placeholder.map(e => e.install_id)).size, countedAsUsers: 0, list: PLACEHOLDER_INSTALL_IDS },
    internalTraffic: { rows: list.filter(e => isInternalDevice(e.manufacturer, e.model)).length, ids: 0 },
    nonUuidUsers: 0
  };
}

async function cleanDataQuality(env) {
  if (!env.DB) return { removedDuplicates: 0, flaggedPlaceholders: 0, rebuiltUsers: 0 };
  await flushPendingEvents(env);
  // Only the users that actually own duplicate rows need their aggregates rebuilt.
  const affected = (await env.DB.prepare(`SELECT DISTINCT install_id FROM (
    SELECT install_id FROM events GROUP BY install_id, event, ts, question, answer_text, setting_key, setting_value, duration_ms, tokens
    HAVING COUNT(*) > 1
  )`).all()).results || [];
  const res = await env.DB.prepare(`DELETE FROM events WHERE id NOT IN (
    SELECT MIN(id) FROM events GROUP BY install_id, event, ts, question, answer_text, setting_key, setting_value, duration_ms, tokens
  )`).run();
  const removed = num(res && res.meta && res.meta.changes != null ? res.meta.changes : (res && res.changes));
  const ph = await env.DB.prepare(`UPDATE install_stats SET internal = 1
    WHERE LOWER(COALESCE(install_id,'')) IN (${sqlPlaceholderInstallIds()}) AND internal = 0`).run();
  const flagged = num(ph && ph.meta && ph.meta.changes != null ? ph.meta.changes : (ph && ph.changes));
  const ids = affected.map(r => r.install_id).filter(Boolean);
  for (let i = 0; i < ids.length; i += 25) {
    try { await rebuildInstallAggregates(env, ids.slice(i, i + 25)); } catch { /* best effort */ }
  }
  return { removedDuplicates: removed, flaggedPlaceholders: flagged, rebuiltUsers: ids.length };
}

// ---------- export ----------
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
        confidence: typeof e.confidence === 'number' ? e.confidence : null,
        durationMs: e.duration_ms || 0,
        tokens: num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)),
        promptTokens: num(e.prompt_tokens),
        completionTokens: num(e.completion_tokens),
        searchUsed: !!e.search_used,
        device: friendlyDeviceName(e.manufacturer, e.model) || 'unknown',
        rawDevice: [e.manufacturer, e.model].filter(Boolean).join(' ') || 'unknown',
        android: e.android || '', appVersion: e.app_version || '', country: e.country || '',
        platform: platformOfRecord(e)
      }));
    const deduped = [];
    for (const r of rows) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.installId === r.installId && prev.question === r.question &&
          prev.answerText === r.answerText &&
          Math.abs(Date.parse(r.ts) - Date.parse(prev.ts)) < 120000) continue;
      deduped.push(r);
    }
    return {
      kind: 'answers-audit',
      generatedAt: new Date(now).toISOString(),
      days: days || 'all',
      count: deduped.length,
      instruction: 'Audit file for Solver answers. For EACH item: read question and options, decide the correct answer yourself, then compare with answerText/answerLetter. Report per-item verdict (correct/wrong), overall accuracy by mode/subject if detectable, and list every wrong answer with the right one.',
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
  const head = ['ts', 'installId', 'question', 'options', 'answerLetter', 'answerText', 'explanation', 'mode', 'confidence', 'durationMs', 'tokens', 'promptTokens', 'completionTokens', 'searchUsed', 'device', 'appVersion', 'platform'];
  const lines = [head.join(',')];
  for (const a of payload.answers) {
    lines.push([
      a.ts, a.installId, a.question, a.options.join(' | '), a.answerLetter, a.answerText,
      a.explanation, a.mode, a.confidence == null ? '' : a.confidence,
      a.durationMs, a.tokens, a.promptTokens, a.completionTokens, a.searchUsed ? 1 : 0,
      a.device, a.appVersion, a.platform
    ].map(csvCell).join(','));
  }
  return lines.join('\n');
}

// ---------- auth ----------
function checkToken(request, env, header, queryParam) {
  const expected = header === 'x-admin-token' ? env.ADMIN_TOKEN : env.STATS_TOKEN;
  if (!expected) return header === 'x-admin-token' ? 'not-configured' : 'ok';
  const given = request.headers.get(header) || new URL(request.url).searchParams.get(queryParam) || '';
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
  if (sitePass) {
    const cookie = getCookie(request, cookieName());
    if (cookie && cookie === await sessionCookieValue(env, sitePass)) return 'ok';
    return 'denied';
  }
  if (env.ADMIN_TOKEN) {
    const cookie = getCookie(request, cookieName());
    if (cookie && cookie === await sessionCookieValue(env, env.ADMIN_TOKEN)) return 'ok';
    return 'denied';
  }
  return 'ok';
}

function renderLogin(error) {
  return '<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Solver — вхід</title><style>' +
    '*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:radial-gradient(900px 500px at 20% 0%,#12233a 0%,#080c14 60%);color:#e8eefb;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '.box{width:min(390px,92vw);background:#101723;border:1px solid #1e2b3f;border-radius:22px;padding:28px;box-shadow:0 30px 90px rgba(0,0,0,.55)}' +
    '.mark{width:48px;height:48px;border-radius:15px;background:linear-gradient(145deg,#0ea5e9,#22d3ee 60%,#a3e635);display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:900;color:#03131c;margin-bottom:15px;box-shadow:0 10px 30px rgba(34,211,238,.25)}' +
    'h1{font-size:21px;margin:0 0 6px}p{color:#8293b3;font-size:13px;margin:0 0 18px;line-height:1.5}' +
    'input{width:100%;background:#0b131f;border:1px solid #24344c;border-radius:12px;color:#e8eefb;padding:12px 13px;font-size:14px;margin-bottom:12px;outline:none}' +
    'input:focus{border-color:#38bdf8;box-shadow:0 0 0 3px rgba(56,189,248,.16)}' +
    'button{width:100%;background:linear-gradient(135deg,#38bdf8,#22d3ee);color:#04131c;border:none;border-radius:12px;padding:12px 14px;font-size:14px;font-weight:800;cursor:pointer}' +
    'button:hover{filter:brightness(1.08)}.err{color:#fda4af;font-size:12.5px;margin-bottom:10px}' +
    '</style></head><body><form class="box" method="post" action="/login">' +
    '<div class="mark">S</div><h1>Solver — вхід власника</h1>' +
    '<p>Введіть пароль сайту. Якщо пароль сайту не задано, використайте ADMIN_TOKEN із налаштувань воркера.</p>' +
    (error ? '<div class="err">Невірний пароль. Спробуйте ще раз.</div>' : '') +
    '<input type="password" name="password" placeholder="Пароль" autofocus autocomplete="current-password">' +
    '<button type="submit">Увійти</button></form></body></html>';
}

const ADMIN_PAGE = String.raw`<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Solver — панель керування</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%230ea5e9'/%3E%3Cstop offset='.6' stop-color='%2322d3ee'/%3E%3Cstop offset='1' stop-color='%23a3e635'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='64' height='64' rx='16' fill='url(%23g)'/%3E%3Ctext x='32' y='45' font-family='Arial,sans-serif' font-size='38' font-weight='900' text-anchor='middle' fill='%2304131c'%3ES%3C/text%3E%3C/svg%3E">
<style>
:root{
  --bg:#070b12; --bg2:#0a101a; --panel:#101824; --panel2:#0c131f; --panel3:#132033;
  --stroke:#1c2a3f; --stroke2:#263956; --ink:#e9effb; --muted:#8496b5; --muted2:#657896;
  --accent:#38bdf8; --accent2:#22d3ee; --lime:#a3e635; --ok:#34d399; --warn:#fbbf24;
  --danger:#fb7185; --purple:#a78bfa; --radius:16px;
  --shadow:0 18px 45px rgba(0,0,0,.35);
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:radial-gradient(1100px 600px at 12% -10%,#102238 0%,rgba(7,11,18,0) 58%),var(--bg);color:var(--ink);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.45;-webkit-font-smoothing:antialiased}
button,input,select,textarea{font-family:inherit;font-size:14px}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
::-webkit-scrollbar{width:10px;height:10px}
::-webkit-scrollbar-thumb{background:#22344e;border-radius:8px}
::-webkit-scrollbar-track{background:transparent}
.app{display:grid;grid-template-columns:238px minmax(0,1fr);min-height:100vh}
.sidebar{position:sticky;top:0;height:100vh;display:flex;flex-direction:column;gap:18px;padding:22px 14px 16px;background:linear-gradient(180deg,rgba(16,24,36,.96),rgba(8,13,21,.96));border-right:1px solid var(--stroke);z-index:20}
.brand{display:flex;align-items:center;gap:11px;padding:2px 8px 8px}
.brand-mark{width:38px;height:38px;border-radius:12px;background:linear-gradient(145deg,#0ea5e9,#22d3ee 58%,#a3e635);display:flex;align-items:center;justify-content:center;color:#04131c;font-weight:900;font-size:18px;box-shadow:0 8px 24px rgba(34,211,238,.22)}
.brand-name{font-weight:800;font-size:16px;letter-spacing:.2px}
.brand-sub{font-size:10.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.12em;margin-top:1px}
.nav{display:flex;flex-direction:column;gap:4px}
.nav button{display:flex;align-items:center;gap:10px;width:100%;background:transparent;border:1px solid transparent;color:var(--muted);padding:10px 11px;border-radius:12px;cursor:pointer;text-align:left;font-weight:600;transition:.15s}
.nav button svg{width:17px;height:17px;flex:0 0 17px;opacity:.85}
.nav button:hover{color:var(--ink);background:rgba(255,255,255,.04)}
.nav button.active{color:#eaf8ff;background:linear-gradient(135deg,rgba(56,189,248,.16),rgba(34,211,238,.07));border-color:rgba(56,189,248,.28)}
.nav button .nav-badge{margin-left:auto;font-size:10.5px;font-weight:800;padding:2px 7px;border-radius:99px;background:rgba(163,230,53,.15);color:var(--lime);border:1px solid rgba(163,230,53,.25)}
.side-foot{margin-top:auto;display:flex;flex-direction:column;gap:8px;padding:8px}
.side-foot a,.side-foot button{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--muted);background:transparent;border:0;padding:4px 0;cursor:pointer;text-align:left}
.side-foot a:hover,.side-foot button:hover{color:var(--ink)}
.status-dot{width:8px;height:8px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 4px rgba(52,211,153,.12);display:inline-block}
.main{min-width:0;padding:24px 26px 60px}
.topbar{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;margin-bottom:22px}
.topbar h1{margin:0;font-size:23px;letter-spacing:-.3px}
.topbar .sub{color:var(--muted);font-size:12.5px;margin-top:3px}
.top-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;border:1px solid var(--stroke2);background:var(--panel2);color:var(--ink);padding:9px 13px;border-radius:11px;font-weight:700;cursor:pointer;transition:.14s;white-space:nowrap}
.btn:hover{border-color:#365176;background:#122036}
.btn.primary{background:linear-gradient(135deg,#38bdf8,#22d3ee);border-color:transparent;color:#04131c}
.btn.primary:hover{filter:brightness(1.08)}
.btn.lime{background:linear-gradient(135deg,#a3e635,#4ade80);border-color:transparent;color:#0a1a08}
.btn.danger{background:rgba(251,113,133,.12);border-color:rgba(251,113,133,.35);color:#fecdd3}
.btn.danger:hover{background:rgba(251,113,133,.2)}
.btn.ghost{background:transparent}
.btn.sm{padding:6px 10px;font-size:12.5px;border-radius:9px}
.btn:disabled{opacity:.45;cursor:not-allowed;filter:none}
.card{background:linear-gradient(180deg,rgba(18,27,42,.92),rgba(12,19,31,.92));border:1px solid var(--stroke);border-radius:var(--radius);padding:18px;box-shadow:var(--shadow)}
.card h2,.card h3{margin:0 0 4px;font-size:15px;letter-spacing:-.1px}
.card .hint{color:var(--muted);font-size:12px;margin:0}
.section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap}
.section-head h2{margin:0;font-size:16px}
.grid{display:grid;gap:14px}
.g2{grid-template-columns:repeat(2,minmax(0,1fr))}
.g3{grid-template-columns:repeat(3,minmax(0,1fr))}
.g4{grid-template-columns:repeat(4,minmax(0,1fr))}
.g5{grid-template-columns:repeat(5,minmax(0,1fr))}
.g6{grid-template-columns:repeat(6,minmax(0,1fr))}
.stack{display:flex;flex-direction:column;gap:14px}
.row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.row.between{justify-content:space-between}
.muted{color:var(--muted)}
.small{font-size:12px}
.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.nowrap{white-space:nowrap}
.truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pre{white-space:pre-wrap;overflow-wrap:anywhere}
.kpi{position:relative;overflow:hidden}
.kpi .label{font-size:11.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em;font-weight:700}
.kpi .value{font-size:26px;font-weight:800;letter-spacing:-.5px;margin-top:5px;line-height:1.15}
.kpi .foot{font-size:11.5px;color:var(--muted2);margin-top:5px}
.kpi .delta{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:800;padding:2px 7px;border-radius:99px;margin-left:6px;vertical-align:middle}
.delta.up{background:rgba(52,211,153,.13);color:#6ee7b7}
.delta.down{background:rgba(251,113,133,.13);color:#fda4af}
.delta.flat{background:rgba(148,163,184,.13);color:#cbd5e1}
.pills{display:flex;gap:8px;flex-wrap:wrap}
.pill{display:inline-flex;align-items:center;gap:7px;background:rgba(15,24,38,.8);border:1px solid var(--stroke);border-radius:12px;padding:8px 11px}
.pill b{font-size:14px}
.pill span{font-size:11px;color:var(--muted)}
.badge{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;font-weight:800;padding:3px 8px;border-radius:99px;border:1px solid var(--stroke2);background:rgba(255,255,255,.03);color:var(--muted);letter-spacing:.02em;white-space:nowrap}
.badge.ok{color:#6ee7b7;border-color:rgba(52,211,153,.28);background:rgba(52,211,153,.1)}
.badge.warn{color:#fde68a;border-color:rgba(251,191,36,.28);background:rgba(251,191,36,.1)}
.badge.danger{color:#fda4af;border-color:rgba(251,113,133,.28);background:rgba(251,113,133,.1)}
.badge.info{color:#7dd3fc;border-color:rgba(56,189,248,.28);background:rgba(56,189,248,.1)}
.badge.purple{color:#c4b5fd;border-color:rgba(167,139,250,.28);background:rgba(167,139,250,.1)}
table{width:100%;border-collapse:collapse}
th,td{padding:10px 8px;text-align:left;border-bottom:1px solid rgba(28,42,63,.65);vertical-align:top}
th{font-size:10.5px;text-transform:uppercase;letter-spacing:.09em;color:var(--muted2);font-weight:800;white-space:nowrap}
tbody tr:hover{background:rgba(255,255,255,.02)}
tbody tr.clickable{cursor:pointer}
.table-wrap{overflow-x:auto;margin:0 -4px;padding:0 4px}
.bar-row{display:grid;grid-template-columns:minmax(90px,1fr) minmax(80px,2fr) auto;gap:9px;align-items:center;padding:5px 0}
.bar-track{height:7px;background:rgba(255,255,255,.06);border-radius:99px;overflow:hidden}
.bar-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,#38bdf8,#a3e635)}
.bar-label{font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar-val{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.chart-box{width:100%;overflow:hidden}
.chart-box svg{display:block;width:100%;height:auto}
.tabs-chips{display:inline-flex;gap:4px;padding:3px;background:rgba(9,15,24,.8);border:1px solid var(--stroke);border-radius:11px;flex-wrap:wrap}
.tabs-chips button{border:0;background:transparent;color:var(--muted);padding:6px 10px;border-radius:8px;cursor:pointer;font-weight:700;font-size:12px}
.tabs-chips button.active{background:rgba(56,189,248,.16);color:#e0f6ff}
.field{display:flex;flex-direction:column;gap:5px;min-width:0}
.field label,.field .label{font-size:11.5px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
input[type=text],input[type=password],input[type=number],input[type=datetime-local],input[type=date],select,textarea{width:100%;background:#0a121e;border:1px solid #22344d;color:var(--ink);border-radius:11px;padding:9px 11px;outline:none;transition:.14s}
input:focus,select:focus,textarea:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(56,189,248,.13)}
textarea{resize:vertical;min-height:100px;line-height:1.5}
input[type=checkbox]{width:17px;height:17px;accent-color:#38bdf8;vertical-align:middle}
.check{display:flex;align-items:flex-start;gap:9px;padding:9px 11px;background:rgba(9,15,24,.55);border:1px solid var(--stroke);border-radius:11px;cursor:pointer}
.check input{margin-top:2px;flex:0 0 17px}
.check b{font-size:13px;display:block}
.check span{font-size:11.5px;color:var(--muted);display:block}
.filters{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:10px;align-items:end}
.filters .f2{grid-column:span 2}.filters .f3{grid-column:span 3}.filters .f4{grid-column:span 4}.filters .f6{grid-column:span 6}.filters .f12{grid-column:span 12}
.pager{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;flex-wrap:wrap}
.list-item{padding:11px 12px;border:1px solid var(--stroke);border-radius:12px;background:rgba(9,15,24,.45)}
.list-item + .list-item{margin-top:8px}
.question-snippet{font-weight:600;overflow-wrap:anywhere}
.answer-line{font-size:12px;color:var(--muted);margin-top:3px;overflow-wrap:anywhere}
.timeline{display:flex;flex-direction:column;gap:8px}
.tl-item{display:grid;grid-template-columns:132px 1fr;gap:10px;padding:9px 10px;border-left:2px solid #2a405f;background:rgba(9,15,24,.45);border-radius:0 10px 10px 0}
.tl-time{font-size:11px;color:var(--muted2);white-space:nowrap}
.tl-title{font-weight:600;font-size:12.5px;overflow-wrap:anywhere}
.tl-detail{font-size:11.5px;color:var(--muted);margin-top:2px;overflow-wrap:anywhere}
.empty{padding:26px;text-align:center;color:var(--muted);border:1px dashed var(--stroke2);border-radius:13px;background:rgba(9,15,24,.35)}
.loading{padding:40px;text-align:center;color:var(--muted)}
.loading:before{content:"";display:inline-block;width:18px;height:18px;border:2px solid #2a405f;border-top-color:var(--accent);border-radius:50%;vertical-align:middle;margin-right:9px;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.overlay{position:fixed;inset:0;background:rgba(3,6,11,.72);backdrop-filter:blur(5px);z-index:100;display:flex;justify-content:center;align-items:flex-start;padding:32px 16px;overflow-y:auto}
.modal{width:min(820px,96vw);background:#0d1522;border:1px solid var(--stroke2);border-radius:18px;box-shadow:0 30px 90px rgba(0,0,0,.6);padding:20px}
.modal.wide{width:min(980px,96vw)}
.modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px}
.modal-head h2{margin:0;font-size:18px}
.modal-close{border:0;background:rgba(255,255,255,.05);color:var(--muted);width:32px;height:32px;border-radius:10px;cursor:pointer;font-size:17px}
.toast-wrap{position:fixed;right:18px;bottom:18px;z-index:200;display:flex;flex-direction:column;gap:8px;max-width:min(360px,90vw)}
.toast{background:#111e31;border:1px solid #2b4568;border-radius:12px;padding:11px 13px;box-shadow:var(--shadow);font-size:13px;animation:tin .18s ease-out}
.toast.err{border-color:rgba(251,113,133,.5);background:#2a141c;color:#ffe4e8}
.toast.ok{border-color:rgba(52,211,153,.45);background:#0f2a24;color:#d1fae5}
@keyframes tin{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.preview-dialog{width:min(360px,100%);background:#162131;border:1px solid #2d4667;border-radius:20px;padding:20px;box-shadow:0 20px 45px rgba(0,0,0,.4)}
.preview-dialog .pd-title{font-size:17px;font-weight:800;margin-bottom:9px;color:#fff}
.preview-dialog .pd-text{font-size:12.5px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;color:#d4e1f6;max-height:180px;overflow:auto}
.preview-actions{display:flex;justify-content:flex-end;gap:4px;flex-wrap:wrap;margin-top:14px;padding:0}
.preview-actions span{font-size:12.5px;font-weight:700;padding:7px 10px;border-radius:9px;color:#7dd3fc}
.preview-actions span.primary{color:#7dd3fc}
.preview-actions span.link{color:#8fb4d8}
.dropzone{border:1.5px dashed #2e486b;border-radius:14px;padding:18px;text-align:center;background:rgba(9,15,24,.45);cursor:pointer;transition:.15s}
.dropzone:hover{border-color:var(--accent);background:rgba(56,189,248,.05)}
.dropzone.has{border-style:solid;border-color:rgba(52,211,153,.4);background:rgba(52,211,153,.05)}
.file-meta{font-size:12px;color:var(--muted);margin-top:7px;overflow-wrap:anywhere}
.block-card{border:1px solid var(--stroke);border-radius:13px;padding:13px;background:rgba(9,15,24,.45)}
.block-card.off{opacity:.62}
.block-card + .block-card{margin-top:9px}
.split-2{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(300px,.85fr);gap:14px;align-items:start}
.kv{display:grid;grid-template-columns:150px 1fr;gap:7px 12px;font-size:12.5px}
.kv .k{color:var(--muted)}
.audit-item{display:grid;grid-template-columns:120px minmax(0,1fr);gap:10px;padding:7px 0;border-bottom:1px solid rgba(28,42,63,.5);font-size:12.5px}
.audit-item>div{min-width:0;overflow-wrap:anywhere}
.audit-item:last-child{border-bottom:0}
.kv>div{min-width:0;overflow-wrap:anywhere}
hr.sep{border:0;border-top:1px solid var(--stroke);margin:14px 0}
.heat-wrap{overflow-x:auto;margin:0 -4px;padding:0 4px}
.heat-grid{display:grid;grid-template-columns:34px repeat(24,minmax(16px,1fr));gap:3px;min-width:560px;font-size:10px;color:var(--muted2)}
.heat-row-label{display:flex;align-items:center;font-weight:700;color:var(--muted)}
.heat-h{text-align:center;font-size:9.5px;color:var(--muted2)}
.heat-cell{height:18px;border-radius:4px;background:rgba(56,189,248,.06);border:1px solid rgba(28,42,63,.55)}
.heat-cell.l1{background:rgba(56,189,248,.20);border-color:rgba(56,189,248,.18)}
.heat-cell.l2{background:rgba(56,189,248,.40);border-color:rgba(56,189,248,.30)}
.heat-cell.l3{background:rgba(56,189,248,.64);border-color:rgba(56,189,248,.45)}
.heat-cell.l4{background:linear-gradient(135deg,#38bdf8,#a3e635);border-color:transparent}
.mini-bars{display:flex;align-items:flex-end;gap:4px;height:84px}
.mini-bar{flex:1;min-width:4px;border-radius:4px 4px 0 0;background:linear-gradient(180deg,#38bdf8,#1e6f96);position:relative;overflow:hidden}
.mini-bar .err{position:absolute;left:0;right:0;bottom:0;background:#fb7185}
.mini-labels{display:flex;gap:4px;margin-top:4px}
.mini-labels span{flex:1;text-align:center;font-size:9px;color:var(--muted2);white-space:nowrap;overflow:hidden}
.vbar-label{font-size:9px;color:var(--muted2);text-align:center;margin-top:4px;overflow:hidden;white-space:nowrap}
.table-compact th,.table-compact td{padding:7px 6px;font-size:12px}
.table-compact th{font-size:10px}
.num{font-variant-numeric:tabular-nums}
.nowrap-all{white-space:nowrap}
.flow-pct{font-size:10.5px;color:var(--muted2);margin-left:4px;font-weight:600}
.legend{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--muted);margin-top:8px}
.legend i{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:4px;vertical-align:-1px}
.empty.sm{padding:14px;font-size:12px}
.mobile-top{display:none}
@media(max-width:1180px){
  .g6{grid-template-columns:repeat(3,minmax(0,1fr))}
  .g5{grid-template-columns:repeat(3,minmax(0,1fr))}
  .g4{grid-template-columns:repeat(2,minmax(0,1fr))}
  .split-2{grid-template-columns:1fr}
}
@media(max-width:860px){
  .app{grid-template-columns:1fr}
  .sidebar{position:relative;height:auto;flex-direction:row;align-items:center;overflow-x:auto;max-width:100vw;min-width:0;padding:10px 12px;gap:10px;border-right:0;border-bottom:1px solid var(--stroke)}
  .brand{padding:0 4px 0 0;flex:0 0 auto}
  .brand-sub{display:none}
  .nav{flex-direction:row;gap:3px;flex:1 1 auto;min-width:0;overflow-x:auto}
  .nav button{white-space:nowrap;padding:8px 10px}
  .nav button .nav-badge{display:none}
  .side-foot{display:none}
  .main{padding:16px 13px 50px}
  .topbar{flex-direction:column;gap:8px}
  .top-actions{width:100%}
  .top-actions .btn{flex:1}
  .g3{grid-template-columns:repeat(2,minmax(0,1fr))}
  .filters .f2,.filters .f3,.filters .f4,.filters .f6{grid-column:span 6}
  .filters .f12{grid-column:span 12}
  .kv{grid-template-columns:120px 1fr}
}
@media(max-width:560px){
  .g2{grid-template-columns:1fr}
  .g4,.g5,.g6{grid-template-columns:repeat(2,minmax(0,1fr))}
  .g3{grid-template-columns:1fr}
  .kpi .value{font-size:21px}
  .bar-row{grid-template-columns:minmax(64px,1fr) minmax(44px,1.2fr) auto;gap:6px}
  .tl-item{grid-template-columns:1fr;gap:3px}
  .audit-item{grid-template-columns:1fr;gap:3px}
  .filters .f2,.filters .f3,.filters .f4,.filters .f6{grid-column:span 12}
  .nav button span.nav-text{display:none}
  .nav button{padding:9px 11px}
  .modal{padding:14px}
  .kv{grid-template-columns:96px 1fr}
}
</style>
</head>
<body>
<div class="app">
  <aside class="sidebar">
    <div class="brand">
      <div class="brand-mark">S</div>
      <div><div class="brand-name">Solver</div><div class="brand-sub">Панель керування</div></div>
    </div>
    <nav class="nav" id="nav">
      <button data-tab="overview" class="active"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11.5 12 4l9 7.5"/><path d="M5 10v10h14V10"/></svg><span class="nav-text">Огляд</span></button>
      <button data-tab="users"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.2 2.7-5 6-5s6 1.8 6 5"/><path d="M16 7.5a3 3 0 0 1 0 5.8M17 20c0-2.2-.8-3.8-2-4.8"/></svg><span class="nav-text">Користувачі</span></button>
      <button data-tab="activity"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 17l4-6 4 3 4-8 6 11"/><path d="M3 21h18"/></svg><span class="nav-text">Активність</span></button>
      <button data-tab="answers"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h16v11H8l-4 4z"/><path d="M8 9h8M8 12.5h5"/></svg><span class="nav-text">Відповіді</span></button>
      <button data-tab="releases"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 17v3h16v-3"/></svg><span class="nav-text">Оновлення</span><span class="nav-badge" id="navRelease"></span></button>
      <button data-tab="restrictions"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3 4 6.5v5.2c0 4.6 3.2 7.6 8 9.3 4.8-1.7 8-4.7 8-9.3V6.5z"/><path d="M9 12.2l2.1 2.1L15.4 10"/></svg><span class="nav-text">Версії й обмеження</span></button>
      <button data-tab="promos"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 12v9H4v-9"/><path d="M2 7h20v5H2z"/><path d="M12 7v14"/><path d="M12 7c-1.5-3-5-3-5-1s3 1 5 1c2 0 5 1 5-1s-3.5-2-5 1z"/></svg><span class="nav-text">Промокоди</span></button>
      <button data-tab="archive"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16v13H4z"/><path d="M3 4h18v3H3z"/><path d="M10 11h4"/></svg><span class="nav-text">Архів і дані</span></button>
    </nav>
    <div class="side-foot">
      <a href="/admin" id="sideRefresh" title="Оновити"><span class="status-dot"></span><span class="foot-text">Оновити дані</span></a>
      <a href="/logout"><span>Вийти</span></a>
    </div>
  </aside>
  <main class="main">
    <header class="topbar">
      <div><h1 id="pageTitle">Огляд</h1><div class="sub" id="pageSub">Статистика Solver</div></div>
      <div class="top-actions"><button class="btn sm" id="refreshBtn">Оновити</button><a class="btn sm ghost" href="/logout">Вийти</a></div>
    </header>
    <section id="view"><div class="loading">Завантаження…</div></section>
  </main>
</div>
<div id="toastWrap" class="toast-wrap"></div>
<div id="modalRoot"></div>
<input type="file" id="apkFileInput" accept=".apk,application/vnd.android.package-archive" style="display:none">
<script>
(function(){
'use strict';
var state = {
  tab: 'overview',
  token: new URLSearchParams(location.search).get('token') || '',
  overviewRange: { key: '14d', fromMs: null, toMs: null },
  activityRange: { key: '30d', fromMs: null, toMs: null },
  activity: null,
  duplicates: null,
  answersRange: { key: '30d', fromMs: null, toMs: null },
  chartMetric: 'success',
  overview: null,
  users: { page: 1, search: '', status: 'all', platform: 'all', version: '', sort: 'last_desc', data: null },
  answers: { page: 1, kind: 'answers', search: '', status: 'all', platform: 'all', mode: '', version: '', eventType: '', data: null },
  releases: { data: null, form: null, file: null, inspect: null, saving: false, presetManage: false },
  restrictions: { data: null, blockForm: null, gateForm: null, saving: false },
  promos: { data: null, lastCreated: [], editingProviderId: 0 },
  archive: null,
  modal: null,
  modalSeq: 0
};
var LOAD_SEQ = {};
var TITLES = { overview: 'Огляд', users: 'Користувачі', activity: 'Активність', answers: 'Відповіді', releases: 'Оновлення', restrictions: 'Версії й обмеження', promos: 'Промокоди', archive: 'Архів і дані' };
var SUBS = {
  overview: 'Живі метрики, воронка, пристрої й історія',
  users: 'Пошук, фільтри, блокування та ліміти',
  activity: 'Життєвий цикл користувачів, частота, повернення, ризики',
  answers: 'Журнал відповідей і подій',
  releases: 'Завантаження APK і роздача оновлень у застосунку',
  restrictions: 'Блокування версій, тексти й загальні обмеження',
  promos: 'Промокоди, серверні провайдери, денні ліміти й статистика преміуму',
  archive: 'Збережені дані, знімки, експорт і безпека'
};

function $(sel, root){ return (root || document).querySelector(sel); }
function $$(sel, root){ return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
function esc(v){ return String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function numFmt(n){ n = Number(n) || 0; try { return n.toLocaleString('uk-UA'); } catch(e){ return String(n); } }
function fmtBytes(n){ n = Number(n) || 0; if(n < 1024) return n + ' Б'; if(n < 1048576) return (n/1024).toFixed(1) + ' КБ'; return (n/1048576).toFixed(2) + ' МБ'; }
function fmtDur(ms){ ms = Number(ms) || 0; if(!ms) return '—'; if(ms < 1000) return ms + ' мс'; return (Math.round(ms/100)/10) + ' с'; }
function pad2(n){ return n < 10 ? '0' + n : '' + n; }
var kyivFmt = null;
try { kyivFmt = new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,hourCycle:'h23'}); } catch(e){}
function kyivParts(ts){
  if(!ts) return null;
  var d = new Date(ts);
  if(!isFinite(d.getTime())) return null;
  if(kyivFmt && kyivFmt.formatToParts){
    var out = {};
    try { kyivFmt.formatToParts(d).forEach(function(p){ if(p.type !== 'literal') out[p.type] = p.value; }); } catch(e){ out = {}; }
    if(out.year && out.month && out.day) return out;
  }
  return { year:String(d.getFullYear()), month:pad2(d.getMonth()+1), day:pad2(d.getDate()), hour:pad2(d.getHours()), minute:pad2(d.getMinutes()) };
}
function fmtDate(ts){ var p = kyivParts(ts); if(!p) return '—'; return p.day + '.' + p.month + '.' + p.year + ' ' + p.hour + ':' + p.minute; }
function fmtShort(ts){ var p = kyivParts(ts); if(!p) return '—'; return p.day + '.' + p.month + ' ' + p.hour + ':' + p.minute; }
function fmtClock(ts){ var p = kyivParts(ts); if(!p) return '—'; return p.hour + ':' + p.minute; }
function fmtDay(ts){ var p = kyivParts(ts); if(!p) return '—'; return p.day + '.' + p.month; }
function ago(ts){ if(!ts) return '—'; var diff = Date.now() - Number(ts); if(!isFinite(diff)) return '—'; var s = Math.max(0, Math.floor(diff/1000)); if(s < 60) return 'щойно'; if(s < 3600) return Math.floor(s/60) + ' хв тому'; if(s < 86400) return Math.floor(s/3600) + ' год тому'; return Math.floor(s/86400) + ' дн тому'; }
function copyText(text){
  text = String(text == null ? '' : text);
  function legacyCopy(){
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch(e){ ok = false; }
    if(ta.parentNode) ta.parentNode.removeChild(ta);
    if(ok) toast('Скопійовано', 'ok');
    else toast('Не вдалося скопіювати', 'err');
  }
  try {
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(function(){ toast('Скопійовано', 'ok'); }, legacyCopy);
    } else legacyCopy();
  } catch(e){ legacyCopy(); }
}
function toast(msg, kind){
  var wrap = $('#toastWrap');
  var el = document.createElement('div');
  el.className = 'toast ' + (kind || '');
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(function(){ if(el.parentNode) el.parentNode.removeChild(el); }, 3800);
}
function withToken(url){
  if(!state.token) return url;
  return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(state.token);
}
function api(path, opts){
  opts = opts || {};
  var headers = opts.headers || {};
  if(state.token) headers['X-Admin-Token'] = state.token;
  if(opts.json){
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.json);
    opts.method = opts.method || 'POST';
    delete opts.json;
  }
  opts.headers = headers;
  return fetch(path, opts).then(function(res){
    return res.text().then(function(txt){
      var data = {};
      try { data = txt ? JSON.parse(txt) : {}; } catch(e){ data = {}; }
      if(!res.ok){
        if(res.status === 401) data.error = 'Потрібно увійти в панель';
        throw new Error(data.error || ('Помилка ' + res.status));
      }
      return data;
    });
  });
}
function setLoading(){ $('#view').innerHTML = '<div class="loading">Завантаження…</div>'; }
function beginLoad(tab){
  LOAD_SEQ[tab] = (LOAD_SEQ[tab] || 0) + 1;
  if(state.tab === tab) setLoading();
  return LOAD_SEQ[tab];
}
function isCurrentLoad(tab, seq){ return state.tab === tab && LOAD_SEQ[tab] === seq; }
function failLoad(tab, seq, err){ if(isCurrentLoad(tab, seq)) showError(err); }
function showError(err){
  var msg = (err && err.message) || String(err || 'Помилка');
  $('#view').innerHTML = '<div class="empty"><b>Не вдалося завантажити дані</b><div class="small muted" style="margin-top:6px">' + esc(msg) + '</div><div style="margin-top:12px"><button class="btn sm" id="retryLoad">Спробувати ще</button></div></div>';
  var btn = $('#retryLoad'); if(btn) btn.addEventListener('click', function(){ loadTab(); });
}
function openModal(html){
  $('#modalRoot').innerHTML = '<div class="overlay" id="modalOverlay"><div class="modal wide" id="modalBox">' + html + '</div></div>';
  var ov = $('#modalOverlay');
  ov.addEventListener('click', function(e){ if(e.target === ov) closeModal(); });
  document.body.style.overflow = 'hidden';
  var closeBtn = $('.modal-close', $('#modalBox')); if(closeBtn) { try { closeBtn.focus(); } catch(e){} }
}
function closeModal(){
  $('#modalRoot').innerHTML = '';
  document.body.style.overflow = '';
  state.modal = null;
  state.modalSeq = (state.modalSeq || 0) + 1;
}
window.closeModal = closeModal;
document.addEventListener('keydown', function(e){ if(e.key === 'Escape' && $('#modalOverlay')) closeModal(); });
function modalHead(title, sub){
  return '<div class="modal-head"><div><h2>' + esc(title) + '</h2>' + (sub ? '<div class="small muted" style="margin-top:3px">' + esc(sub) + '</div>' : '') + '</div><button class="modal-close" onclick="closeModal()">×</button></div>';
}
function badge(text, cls){ return '<span class="badge ' + (cls || '') + '">' + esc(text) + '</span>'; }
function deltaHtml(v, invert){
  if(v === null || v === undefined) return '';
  var cls = v > 0 ? 'up' : (v < 0 ? 'down' : 'flat');
  if(invert && v !== 0) cls = v > 0 ? 'down' : 'up';
  var sign = v > 0 ? '+' : '';
  return '<span class="delta ' + cls + '" title="' + (invert ? 'менше — краще' : 'більше — краще') + '">' + sign + v + '%</span>';
}
function kpi(label, value, foot, delta, invert){
  return '<div class="card kpi"><div class="label">' + esc(label) + '</div><div class="value">' + value + (delta !== undefined ? deltaHtml(delta, invert) : '') + '</div>' + (foot ? '<div class="foot">' + foot + '</div>' : '') + '</div>';
}
function pctText(v){ var n = Number(v) || 0; return (Math.round(n * 10) / 10) + '%'; }
function dec1(v){ return String(Math.round((Number(v) || 0) * 10) / 10); }
function barList(obj, limit, emptyText){
  var entries = [];
  if(obj) for(var k in obj) if(Object.prototype.hasOwnProperty.call(obj,k)) entries.push([k, Number(obj[k]) || 0]);
  entries.sort(function(a,b){ return b[1] - a[1]; });
  entries = entries.slice(0, limit || 8);
  if(!entries.length) return '<div class="empty">' + esc(emptyText || 'Немає даних') + '</div>';
  var max = entries[0][1] || 1;
  return entries.map(function(e){
    var pct = Math.max(2, Math.round(e[1] * 100 / max));
    return '<div class="bar-row"><div class="bar-label" title="' + esc(e[0]) + '">' + esc(e[0] || '(порожньо)') + '</div><div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div><div class="bar-val">' + numFmt(e[1]) + '</div></div>';
  }).join('');
}
function rangeMs(r){
  var now = Date.now();
  if(r.key === 'custom') return { from: r.fromMs != null ? r.fromMs : now - 7*86400000, to: r.toMs != null ? r.toMs : now };
  if(r.key === 'all') return { from: null, to: null };
  if(r.key === '24h') return { from: now - 86400000, to: now };
  var days = parseInt(r.key, 10) || 14;
  return { from: now - days*86400000, to: now };
}
function rangeQuery(r){
  var m = rangeMs(r);
  var q = [];
  if(m.from != null) q.push('from=' + encodeURIComponent(m.from));
  if(m.to != null) q.push('to=' + encodeURIComponent(m.to));
  return q.length ? '?' + q.join('&') : '';
}
function rangeDays(r){
  if(r.key === 'all') return 0;
  if(r.key === '24h') return 1;
  if(r.key === 'custom'){
    var m = rangeMs(r);
    return Math.max(1, Math.ceil((m.to - m.from) / 86400000));
  }
  return parseInt(r.key, 10) || 14;
}
function rangeBarHtml(id, r, compact){
  var opts = [['24h','24 год'],['7d','7 днів'],['14d','14 днів'],['30d','30 днів'],['90d','90 днів'],['all','Усе'],['custom','Свій період']];
  var html = '<div class="row" style="gap:8px">';
  html += '<div class="tabs-chips" data-range-tabs="' + id + '">';
  opts.forEach(function(o){ html += '<button data-key="' + o[0] + '" class="' + (r.key === o[0] ? 'active' : '') + '">' + o[1] + '</button>'; });
  html += '</div>';
  if(r.key === 'custom'){
    var m = rangeMs(r);
    html += '<input type="datetime-local" id="' + id + '_from" value="' + toLocalInput(m.from) + '" style="width:auto">';
    html += '<span class="muted small">—</span>';
    html += '<input type="datetime-local" id="' + id + '_to" value="' + toLocalInput(m.to) + '" style="width:auto">';
    html += '<button class="btn sm primary" id="' + id + '_apply">Застосувати</button>';
  }
  html += '</div>';
  return html;
}
function toLocalInput(ms){
  var d = new Date(ms || Date.now());
  return d.getFullYear() + '-' + pad2(d.getMonth()+1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function bindRangeBar(id, r, reload){
  $$('[data-range-tabs="' + id + '"] button').forEach(function(btn){
    btn.addEventListener('click', function(){
      r.key = btn.getAttribute('data-key');
      if(r.key !== 'custom'){ r.fromMs = null; r.toMs = null; }
      reload();
    });
  });
  var apply = $('#' + id + '_apply');
  if(apply) apply.addEventListener('click', function(){
    var f = $('#' + id + '_from').value;
    var t = $('#' + id + '_to').value;
    var fromMs = f ? new Date(f).getTime() : NaN;
    var toMs = t ? new Date(t).getTime() : NaN;
    if(!isFinite(fromMs) || !isFinite(toMs)){ toast('Вкажіть коректні дату й час періоду', 'err'); return; }
    if(fromMs >= toMs){ toast('Початок періоду має бути раніше за кінець', 'err'); return; }
    r.fromMs = fromMs;
    r.toMs = toMs;
    reload();
  });
}

/* ---------- chart ---------- */
function buildChart(series, metric){
  if(!series || !series.length) return '<div class="empty">Немає даних для графіка</div>';
  var W = 1000, H = 260, padL = 46, padR = 16, padT = 18, padB = 34;
  var values = series.map(function(p){ return Number(p[metric]) || 0; });
  var max = Math.max.apply(null, values.concat([1]));
  var stepX = series.length > 1 ? (W - padL - padR) / (series.length - 1) : 0;
  var pts = values.map(function(v, i){
    var x = padL + i * stepX;
    var y = padT + (H - padT - padB) * (1 - v / max);
    return [x, y];
  });
  var line = pts.map(function(p, i){ return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join(' ');
  var area = line + ' L' + pts[pts.length-1][0].toFixed(1) + ' ' + (H-padB) + ' L' + pts[0][0].toFixed(1) + ' ' + (H-padB) + ' Z';
  var grid = '';
  for(var g = 0; g <= 4; g++){
    var gy = padT + (H - padT - padB) * g / 4;
    var gv = Math.round(max * (1 - g/4));
    grid += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W-padR) + '" y2="' + gy.toFixed(1) + '" stroke="#1b2a40" stroke-width="1"/>';
    grid += '<text x="' + (padL-7) + '" y="' + (gy+4).toFixed(1) + '" text-anchor="end" font-size="10" fill="#657896">' + esc(gv) + '</text>';
  }
  var labels = '';
  var labelEvery = Math.max(1, Math.ceil(series.length / 8));
  for(var i = 0; i < series.length; i += labelEvery){
    var lx = padL + i * stepX;
    labels += '<text x="' + lx.toFixed(1) + '" y="' + (H-10) + '" text-anchor="middle" font-size="10" fill="#657896">' + esc(series[i].label || '') + '</text>';
  }
  var dots = '';
  if(series.length <= 48){
    pts.forEach(function(p, i){
      dots += '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="2.6" fill="#38bdf8" stroke="#0b1320" stroke-width="1"><title>' + esc((series[i].label || '') + ': ' + numFmt(values[i])) + '</title></circle>';
    });
  }
  return '<div class="chart-box"><svg viewBox="0 0 ' + W + ' ' + H + '" role="img">' +
    '<defs><linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38bdf8" stop-opacity=".34"/><stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/></linearGradient></defs>' +
    grid + '<path d="' + area + '" fill="url(#areaGrad)"/>' +
    '<path d="' + line + '" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>' +
    dots + labels + '</svg></div>';
}

/* ---------- navigation ---------- */
function setTab(tab, skipHash){
  if(!TITLES[tab]) tab = 'overview';
  state.tab = tab;
  $$('#nav button').forEach(function(b){ b.classList.toggle('active', b.getAttribute('data-tab') === tab); });
  $('#pageTitle').textContent = TITLES[tab];
  $('#pageSub').textContent = SUBS[tab];
  if(!skipHash) { try { history.replaceState(null, '', '#' + tab); } catch(e){} }
  loadTab();
}
function loadTab(){
  if(state.tab === 'overview') return loadOverview();
  if(state.tab === 'users') return loadUsers();
  if(state.tab === 'activity') return loadActivity();
  if(state.tab === 'answers') return loadAnswers();
  if(state.tab === 'releases') return loadReleases();
  if(state.tab === 'restrictions') return loadRestrictions();
  if(state.tab === 'promos') return loadPromos();
  if(state.tab === 'archive') return loadArchive();
}
function refreshCurrent(){
  var btn = $('#refreshBtn');
  if(btn && !btn.disabled){ btn.disabled = true; btn.textContent = 'Оновлюю…'; }
  var p = loadTab();
  function done(){ var b = $('#refreshBtn'); if(b){ b.disabled = false; b.textContent = 'Оновити'; } }
  if(p && typeof p.then === 'function') p.then(done, done); else done();
}
$$('#nav button').forEach(function(b){
  b.addEventListener('click', function(){ setTab(b.getAttribute('data-tab')); });
});
$('#refreshBtn').addEventListener('click', refreshCurrent);
$('#sideRefresh').addEventListener('click', function(e){ e.preventDefault(); refreshCurrent(); });
window.addEventListener('hashchange', function(){
  var t = location.hash.replace('#','');
  if(TITLES[t] && t !== state.tab) setTab(t, true);
});

/* ================= OVERVIEW ================= */
function updateReleaseBadge(releases){
  var rel = (releases || []).filter(function(r){ return r.active; })[0];
  var el = $('#navRelease'); if(el) el.textContent = rel ? ('v' + rel.version) : '';
}
function loadOverview(){
  var seq = beginLoad('overview');
  return api('/api/admin/overview' + rangeQuery(state.overviewRange)).then(function(d){
    if(!isCurrentLoad('overview', seq)) return;
    state.overview = d;
    paintOverview();
    updateReleaseBadge(d.releases);
  }).catch(function(e){ failLoad('overview', seq, e); });
}
function peakText(peak, kind){
  if(!peak || !peak.count) return '—';
  var when = '';
  if(peak.ts){
    if(kind === 'day') when = fmtDay(peak.ts);
    else when = fmtClock(peak.ts);
  }
  return numFmt(peak.count) + (when ? ' · ' + when : '');
}
function weekdayBars(arr){
  if(!arr || !arr.length) return '<div class="empty sm">Немає даних</div>';
  var max = Math.max.apply(null, arr.map(function(x){ return x.requests; }).concat([1]));
  var html = '<div style="display:flex;align-items:flex-end;gap:6px;height:96px">';
  arr.forEach(function(x){
    var h = Math.round((x.requests || 0) * 100 / max);
    var tip = x.label + ': ' + numFmt(x.requests) + ' запитів · ' + numFmt(x.users) + ' кор. · ' + pctText(x.requests ? x.errors * 100 / x.requests : 0) + ' помилок';
    html += '<div style="flex:1;min-width:0;display:flex;flex-direction:column;justify-content:flex-end;height:100%" title="' + esc(tip) + '"><div style="height:' + Math.max(3, h) + '%;min-height:3px;background:linear-gradient(180deg,#38bdf8,#1e6f96);border-radius:5px 5px 0 0"></div></div>';
  });
  html += '</div><div class="row" style="gap:6px;margin-top:5px">';
  arr.forEach(function(x){ html += '<div style="flex:1;text-align:center" class="small muted">' + esc(x.label) + '</div>'; });
  html += '</div>';
  return html;
}
function heatmapHtml(heat){
  if(!heat || !heat.length) return '<div class="empty sm">Немає даних</div>';
  var labels = ['Пн','Вт','Ср','Чт','Пт','Сб','Нд'];
  var max = 1, total = 0;
  heat.forEach(function(row){ row.forEach(function(v){ if(v > max) max = v; total += v; }); });
  if(!total) return '<div class="empty sm">За період запитів немає</div>';
  var html = '<div class="heat-wrap"><div class="heat-grid"><div></div>';
  for(var h = 0; h < 24; h++) html += '<div class="heat-h">' + (h % 3 === 0 ? pad2(h) : '') + '</div>';
  heat.forEach(function(row, d){
    html += '<div class="heat-row-label">' + labels[d] + '</div>';
    row.forEach(function(v, h){
      var lvl = v ? Math.min(4, Math.max(1, Math.ceil(v * 4 / max))) : 0;
      var tip = labels[d] + ', ' + pad2(h) + ':00–' + pad2(h) + ':59 — ' + numFmt(v) + ' запитів';
      html += '<div class="heat-cell' + (lvl ? ' l' + lvl : '') + '" title="' + esc(tip) + '"></div>';
    });
  });
  html += '</div></div><div class="legend"><span><i style="background:rgba(56,189,248,.10)"></i>менше</span><span><i style="background:rgba(56,189,248,.24)"></i></span><span><i style="background:rgba(56,189,248,.42)"></i></span><span><i style="background:rgba(56,189,248,.65)"></i></span><span><i style="background:linear-gradient(135deg,#38bdf8,#a3e635)"></i>більше</span></div>';
  return html;
}
function miniSeries(series){
  if(!series || !series.length) return '<div class="empty sm">Немає даних</div>';
  var max = 1, totAns = 0, totErr = 0, totOpens = 0, totTok = 0;
  series.forEach(function(s){
    max = Math.max(max, (s.answers || 0) + (s.errors || 0));
    totAns += s.answers || 0; totErr += s.errors || 0; totOpens += s.opens || 0; totTok += s.tokens || 0;
  });
  var html = '<div class="mini-bars">';
  series.forEach(function(s){
    var total = (s.answers || 0) + (s.errors || 0);
    var h = Math.round(total * 100 / max);
    var eh = total ? Math.round((s.errors || 0) * 100 / total) : 0;
    var tip = String(s.day || '') + ': ' + numFmt(s.answers) + ' відповідей · ' + numFmt(s.errors) + ' помилок · ' + numFmt(s.opens) + ' запусків';
    html += '<div class="mini-bar" style="height:' + Math.max(4, h) + '%" title="' + esc(tip) + '">' + (eh ? '<div class="err" style="height:' + eh + '%"></div>' : '') + '</div>';
  });
  html += '</div><div class="mini-labels">';
  series.forEach(function(s, i){
    var day = String(s.day || '');
    var lab = day.slice(8, 10) + '.' + day.slice(5, 7);
    html += '<span>' + ((i % 2 === 1 || series.length <= 8) ? esc(lab) : '') + '</span>';
  });
  html += '</div><div class="row small muted" style="margin-top:10px;gap:8px 12px"><span>Відповіді: <b>' + numFmt(totAns) + '</b></span><span>Помилки: <b>' + numFmt(totErr) + '</b></span><span>Запуски: <b>' + numFmt(totOpens) + '</b></span><span>Токени: <b>' + numFmt(totTok) + '</b></span></div>';
  return html;
}
function modeDetailTable(list){
  if(!list || !list.length) return '<div class="empty sm">За період відповідей немає</div>';
  var html = '<div class="table-wrap"><table class="table-compact"><thead><tr><th>Режим</th><th class="num">Запити</th><th class="num">Відповіді</th><th class="num">Помилки</th><th class="num">% помилок</th><th class="num">Сер. час</th><th class="num">Медіана</th></tr></thead><tbody>';
  list.slice(0, 12).forEach(function(m){
    html += '<tr><td>' + badge(m.mode || '(без режиму)', 'info') + '</td><td class="num">' + numFmt(m.requests) + '</td><td class="num">' + numFmt(m.answers) + '</td><td class="num">' + numFmt(m.errors) + '</td><td class="num">' + pctText(m.errorRatePct) + '</td><td class="num nowrap">' + fmtDur(m.avgDurationMs) + '</td><td class="num nowrap">' + fmtDur(m.medianDurationMs) + '</td></tr>';
  });
  html += '</tbody></table></div>';
  return html;
}
function platformPeriodTable(pp){
  pp = pp || {};
  var rows = [['Android', pp.android || {}, ''], ['iOS', pp.ios || {}, 'purple']];
  var html = '<div class="table-wrap"><table class="table-compact"><thead><tr><th>Платформа</th><th class="num">Користувачі</th><th class="num">Запити</th><th class="num">Відповіді</th><th class="num">Помилки</th><th class="num">% помилок</th><th class="num">Токени</th></tr></thead><tbody>';
  rows.forEach(function(r){
    var x = r[1];
    html += '<tr><td>' + badge(r[0], r[2]) + '</td><td class="num">' + numFmt(x.users) + '</td><td class="num">' + numFmt(x.requests) + '</td><td class="num">' + numFmt(x.answers) + '</td><td class="num">' + numFmt(x.errors) + '</td><td class="num">' + pctText(x.errorRatePct) + '</td><td class="num">' + numFmt(x.tokens) + '</td></tr>';
  });
  html += '</tbody></table></div>';
  return html;
}
function durationBars(buckets){
  var keys = ['< 3 с','3–7 с','7–15 с','15–30 с','> 30 с'];
  var total = 0, vals = [];
  keys.forEach(function(k){ var v = Number(buckets && buckets[k] || 0); vals.push(v); total += v; });
  if(!total) return '<div class="empty sm">За період відповідей немає</div>';
  var max = Math.max.apply(null, vals.concat([1]));
  return keys.map(function(k, i){
    var v = vals[i];
    var w = Math.max(2, Math.round(v * 100 / max));
    return '<div class="bar-row"><div class="bar-label">' + k + '</div><div class="bar-track"><div class="bar-fill" style="width:' + w + '%"></div></div><div class="bar-val">' + numFmt(v) + ' · ' + pctText(total ? v * 100 / total : 0) + '</div></div>';
  }).join('');
}
function topUsersTable(list){
  if(!list || !list.length) return '<div class="empty sm">За період активності немає</div>';
  var html = '<div class="table-wrap"><table class="table-compact"><thead><tr><th>Користувач</th><th>Платформа</th><th class="num">Запити</th><th class="num">Відповіді</th><th class="num">Помилки</th><th class="num">Токени</th><th class="num">Сер. час</th><th>Режим</th><th>Останній запит</th></tr></thead><tbody>';
  list.slice(0, 10).forEach(function(u){
    html += '<tr class="clickable" data-top-user="' + esc(u.installId) + '"><td><div>' + esc(u.device || u.idShort) + '</div><div class="small muted mono">' + esc(u.idShort) + '… ' + (u.appVersion ? ('· v' + esc(u.appVersion)) : '') + '</div></td><td>' + badge(u.platform === 'ios' ? 'iOS' : 'Android', u.platform === 'ios' ? 'purple' : '') + '</td><td class="num">' + numFmt(u.requests) + '</td><td class="num">' + numFmt(u.answers) + '</td><td class="num">' + numFmt(u.errors) + (u.errorRatePct ? ' <span class="muted small">' + pctText(u.errorRatePct) + '</span>' : '') + '</td><td class="num">' + numFmt(u.tokens) + '</td><td class="num nowrap">' + fmtDur(u.avgDurationMs) + '</td><td>' + esc(u.topMode || '—') + '</td><td class="small nowrap">' + esc(fmtShort(u.lastTs)) + '<div class="muted">' + esc(u.country || '') + '</div></td></tr>';
  });
  html += '</tbody></table></div>';
  return html;
}
function paintOverview(){
  var d = state.overview; if(!d) return;
  var t = d.totals || {}, p = d.period || {}, pt = p.totals || {}, dl = p.delta || {};
  var html = '';
  html += '<div class="stack">';
  html += '<div class="card"><div class="row between" style="align-items:flex-start"><div><h2>Період</h2><div class="hint">' + esc(d.range && d.range.label || '') + ' · оновлено ' + esc(fmtDate(Date.parse(d.generatedAt))) + '</div></div>' + rangeBarHtml('ovrange', state.overviewRange) + '</div></div>';
  html += '<div class="grid g5">' +
    kpi('Усього користувачів', numFmt(t.installs), 'сьогодні: ' + numFmt(t.activeToday) + ' · 7д: ' + numFmt(t.active7d) + ' · 30д: ' + numFmt(t.active30d) + ' · DAU/MAU ' + pctText(t.dauMauPct) + ' · сер. днів активності ' + dec1(t.avgActiveDaysPerUser)) +
    kpi('Відповідей усього', numFmt(t.answers), 'помилок: ' + numFmt(t.errors) + ' · ' + pctText(t.errorRatePct) + ' · успішність ' + pctText(t.successRatePct)) +
    kpi('Токени всього', numFmt(t.tokensTotal), 'вхід ' + numFmt(t.tokensIn) + ' · вихід ' + numFmt(t.tokensOut) + (t.tokensUnsplit ? ' · без поділу ' + numFmt(t.tokensUnsplit) : '') + ' · ≈ ' + numFmt(t.avgTokensPerAnswer) + ' на відповідь') +
    kpi('Сер. час відповіді', fmtDur(t.avgDurationMs), 'медіана ' + fmtDur(t.medianDurationMs) + ' · p95 ' + fmtDur(t.p95DurationMs) + ' · впевненість ' + (t.avgConfidence != null ? t.avgConfidence : '—')) +
    kpi('Запусків усього', numFmt(t.launches), 'нових сьогодні: ' + numFmt(t.newToday) + ' · пошук у ' + pctText(t.searchUsedPct) + ' · сер. ' + numFmt(t.avgAnswersPerUser) + ' відп./кор.') +
  '</div>';
  html += '<div class="grid g6">' +
    kpi('Активні за період', numFmt(pt.activeUsers), 'нових: ' + numFmt(pt.installsNew) + ' · сер. ' + numFmt(pt.avgRequestsPerActiveUser) + ' зап./акт.', dl.activeUsers) +
    kpi('Нові за період', numFmt(pt.installsNew), 'запусків: ' + numFmt(pt.launches) + ' · сьогодні: ' + numFmt(t.newToday), dl.installsNew) +
    kpi('Відповіді за період', numFmt(pt.answers), 'запитів: ' + numFmt(pt.requests) + ' · сер. ' + numFmt(pt.avgAnswersPerUser) + '/акт.', dl.answers) +
    kpi('Помилки за період', numFmt(pt.errors), pctText(pt.errorRatePct) + ' від запитів · успішність ' + pctText(pt.successRatePct), dl.errors, true) +
    kpi('Токени за період', numFmt(pt.tokensTotal), 'вхід ' + numFmt(pt.tokensIn) + ' · вихід ' + numFmt(pt.tokensOut) + ' · ≈ ' + numFmt(pt.avgTokensPerAnswer) + ' на відп.', dl.tokensTotal) +
    kpi('Швидкість за період', fmtDur(pt.medianDurationMs), 'сер. ' + fmtDur(pt.avgDurationMs) + ' · p95 ' + fmtDur(pt.p95DurationMs) + ' · пошук ' + pctText(pt.searchPct)) +
  '</div>';
  var metrics = [['success','Відповіді'],['requests','Запити'],['errors','Помилки'],['tokens','Токени'],['users','Активні']];
  var bucket = p.range || {};
  html += '<div class="card"><div class="section-head"><div><h2>Динаміка</h2><div class="hint">' + esc(bucket.bucket || '') + ' · крок ' + (bucket.bucketMs >= 86400000 ? 'день' : (bucket.bucketMs >= 3600000 ? 'година' : 'хвилина')) + '</div></div><div class="tabs-chips" id="chartTabs">';
  metrics.forEach(function(m){ html += '<button data-metric="' + m[0] + '" class="' + (state.chartMetric === m[0] ? 'active' : '') + '">' + m[1] + '</button>'; });
  html += '</div></div><div id="chartArea">' + buildChart(p.rateSeries, state.chartMetric) + '</div>';
  html += '<div class="row small muted" style="margin-top:10px;gap:8px 16px"><span>Середньо: <b>' + Number((p.rates && p.rates.perHour) || 0) + '</b>/год · <b>' + Number((p.rates && p.rates.perMinute) || 0) + '</b>/хв</span><span>Пік/год: <b>' + esc(peakText(p.peaks && p.peaks.hour, 'hour')) + '</b></span><span>Пік/день: <b>' + esc(peakText(p.peaks && p.peaks.day, 'day')) + '</b></span>' + (p.peaks && p.peaks.minute && p.peaks.minute.count > 1 ? '<span>Пік/хв: <b>' + esc(peakText(p.peaks.minute, 'minute')) + '</b></span>' : '') + (p.peaks && p.peaks.second && p.peaks.second.count > 1 ? '<span>Пік/с: <b>' + esc(peakText(p.peaks.second, 'second')) + '</b></span>' : '') + '</div></div>';

  html += '<div class="grid g2">';
  html += '<div class="card"><div class="section-head"><div><h2>Воронка</h2><div class="hint">від встановлення до першої відповіді</div></div></div>';
  var fun = d.funnel || {};
  [['Встановили', fun.installs, 100, ''], ['Дозвіл поверх вікон', fun.overlay, fun.overlayPct, ''], ['Запуск помічника', fun.started, fun.startedPct, 'від дозволу: ' + pctText(fun.startedFromOverlayPct)], ['Отримали відповідь', fun.answered, fun.answeredPct, 'від запуску: ' + pctText(fun.answeredFromStartedPct)]].forEach(function(x){
    html += '<div title="' + esc(x[0] + ': ' + numFmt(x[1]) + ' · ' + pctText(x[2])) + '"><div class="bar-row"><div class="bar-label">' + x[0] + '</div><div class="bar-track"><div class="bar-fill" style="width:' + Math.max(2, Math.round(x[2] || 0)) + '%"></div></div><div class="bar-val">' + numFmt(x[1]) + ' · ' + pctText(x[2]) + '</div></div>' + (x[3] ? '<div class="small muted" style="margin:-4px 0 4px 0;font-size:11px">' + esc(x[3]) + '</div>' : '') + '</div>';
  });
  html += '</div>';
  var ret = d.retention || {};
  html += '<div class="card"><div class="section-head"><div><h2>Повернення</h2><div class="hint">користувачі, що повернулися наступного дня / через тиждень / через місяць</div></div></div>';
  html += '<div class="grid g3">' + kpi('На 1-й день', pctText(ret.d1Pct), 'база: ' + numFmt(ret.d1Base)) + kpi('На 7-й день', pctText(ret.d7Pct), 'база: ' + numFmt(ret.d7Base)) + kpi('На 30-й день', pctText(ret.d30Pct), 'база: ' + numFmt(ret.d30Base)) + '</div>';
  html += '<div class="row small muted" style="margin-top:10px;gap:8px 14px"><span>2+ дні активності: <b>' + pctText(ret.multiDayPct) + '</b> (' + numFmt(ret.multiDayCount) + ')</span><span>Платформи за весь час: Android <b>' + numFmt(d.platform && d.platform.android) + '</b> · iOS <b>' + numFmt(d.platform && d.platform.ios) + '</b>' + (d.platform && d.platform.other ? ' · інші ' + numFmt(d.platform.other) : '') + '</span></div></div>';
  html += '</div>';

  html += '<div class="grid g2">';
  html += '<div class="card"><div class="section-head"><div><h2>Платформи за період</h2><div class="hint">розподіл користувачів, запитів і відповідей</div></div></div>' + platformPeriodTable(p.platform) + '</div>';
  html += '<div class="card"><div class="section-head"><div><h2>Швидкість відповідей</h2><div class="hint">розподіл часу успішних відповідей за період</div></div></div>' + durationBars(p.durationBuckets) + '<div class="row small muted" style="margin-top:8px;gap:8px 12px"><span>Медіана: <b>' + fmtDur(pt.medianDurationMs) + '</b></span><span>Середнє: <b>' + fmtDur(pt.avgDurationMs) + '</b></span><span>p95: <b>' + fmtDur(pt.p95DurationMs) + '</b></span><span>Впевненість: <b>' + (pt.avgConfidence != null ? pt.avgConfidence : '—') + '</b></span></div></div>';
  html += '</div>';

  html += '<div class="grid g2">';
  html += '<div class="card"><h2>Версії за період</h2><div class="hint" style="margin-bottom:10px">запити за версіями застосунку</div>' + barList(p.byVersion, 8, 'Немає даних') + '</div>';
  html += '<div class="card"><h2>Події за період</h2><div class="hint" style="margin-bottom:10px">кількість подій кожного типу</div>' + barList(p.eventCounts, 10, 'Немає даних') + '</div>';
  html += '</div>';

  html += '<div class="grid g2">';
  html += '<div class="card"><div class="section-head"><div><h2>Режими за період</h2><div class="hint">запити, помилки та час відповіді за режимами</div></div></div>' + modeDetailTable(p.byModeDetail) + '</div>';
  html += '<div class="card"><div class="section-head"><div><h2>Помилки за період</h2><div class="hint">' + numFmt(pt.errors) + ' помилок · ' + pctText(pt.errorRatePct) + ' від запитів</div></div></div>' + barList(p.byError, 10, 'Помилок за період немає') + '</div>';
  html += '</div>';

  html += '<div class="card"><div class="section-head"><div><h2>Теплокарта активності</h2><div class="hint">запити за днями тижня та годинами (Київ)</div></div></div>' + heatmapHtml(p.heatmap) + '</div>';

  html += '<div class="grid g3">';
  html += '<div class="card"><h2>За годинами доби</h2><div class="hint" style="margin-bottom:10px">запити за період (Київ)</div>' + hourBars(p.byHour) + '</div>';
  html += '<div class="card"><h2>За днями тижня</h2><div class="hint" style="margin-bottom:10px">запити за період (Київ)</div>' + weekdayBars(p.byWeekday) + '</div>';
  html += '<div class="card"><h2>Останні 14 днів</h2><div class="hint" style="margin-bottom:10px">відповіді (синій) і помилки (червоний)</div>' + miniSeries(d.series) + '</div>';
  html += '</div>';

  html += '<div class="card"><div class="section-head"><div><h2>Топ користувачів за період</h2><div class="hint">натисніть на рядок, щоб відкрити картку користувача</div></div><button class="btn sm ghost" id="goUsers">Усі користувачі →</button></div>' + topUsersTable(d.topUsers) + '</div>';

  html += '<div class="card"><div class="section-head"><div><h2>Останні відповіді</h2><div class="hint">свіжі запити користувачів</div></div><button class="btn sm ghost" id="goAnswers">Усі відповіді →</button></div>';
  if(!d.recentAnswers || !d.recentAnswers.length) html += '<div class="empty">Ще немає відповідей</div>';
  else {
    html += '<div class="stack" style="gap:8px">';
    d.recentAnswers.forEach(function(a){
      var ok = a.status === 'success';
      html += '<div class="list-item"><div class="row between"><div style="min-width:0;flex:1"><div class="question-snippet">' + esc(a.question || (ok ? '(без тексту питання)' : (a.error || 'Помилка'))) + '</div>';
      html += '<div class="answer-line">' + (ok ? ('<b>' + esc(a.answerLetter || '') + '</b> ' + esc(a.answerText || '')) : ('<span style="color:#fda4af">' + esc(a.error || 'error') + '</span>')) + '</div></div>';
      html += '<div style="text-align:right;flex:0 0 auto"><div class="small">' + badge(ok ? 'ok' : 'error', ok ? 'ok' : 'danger') + '</div><div class="small muted" style="margin-top:4px">' + esc(a.device || '') + ' · v' + esc(a.appVersion || '—') + ' · ' + esc(a.platform || '') + '</div><div class="small muted">' + esc(fmtDate(a.ts)) + ' · ' + fmtDur(a.durationMs) + '</div></div></div></div>';
    });
    html += '</div>';
  }
  html += '</div>';

  html += '<div class="grid g2">';
  var rel = (d.releases || []).filter(function(r){ return r.active; })[0];
  html += '<div class="card"><div class="section-head"><div><h2>Роздача оновлень</h2><div class="hint">активний реліз для застосунку</div></div><button class="btn sm ghost" id="goReleases">Керувати →</button></div>';
  if(rel) html += '<div class="row" style="gap:10px;margin-top:6px">' + badge('v' + rel.version, 'ok') + '<b>' + esc(rel.title || 'Без заголовка') + '</b></div><div class="small muted" style="margin-top:6px">Опубліковано ' + esc(fmtDate(rel.publishedAt)) + ' · завантажень: ' + numFmt(rel.downloads) + ' · ' + fmtBytes(rel.size) + '</div>';
  else html += '<div class="empty" style="margin-top:8px">Активного релізу немає. <button class="btn sm primary" id="goReleases2" style="margin-left:8px">Завантажити APK</button></div>';
  html += '</div>';
  var hist = d.history || {};
  var legacy = hist.legacy || {};
  html += '<div class="card"><div class="section-head"><div><h2>Архівна історія</h2><div class="hint">старі дані збережено, ключі й провайдери приховані</div></div><button class="btn sm ghost" id="goArchive">Архів →</button></div>';
  html += '<div class="grid g3" style="margin-top:6px">' + kpi('Запитів старого пулу', numFmt(legacy.requests || 0), 'успішних: ' + numFmt(legacy.success || 0)) + kpi('Токенів старого пулу', numFmt((legacy.tokensIn || 0) + (legacy.tokensOut || 0)), 'вхід ' + numFmt(legacy.tokensIn || 0) + ' · вихід ' + numFmt(legacy.tokensOut || 0)) + kpi('Подій у базі', numFmt(hist.eventsCount || 0), 'з ' + esc(fmtDate(hist.eventsMinTs)) + ' по ' + esc(fmtDate(hist.eventsMaxTs))) + '</div></div>';
  html += '</div>';

  html += '<div class="grid g3">';
  html += '<div class="card"><h2>Пристрої</h2><div class="hint" style="margin-bottom:10px">за користувачами (за весь час)</div>' + barList(d.byDevice, 8, 'Немає пристроїв') + '</div>';
  html += '<div class="card"><h2>Версії застосунку</h2><div class="hint" style="margin-bottom:10px">за користувачами (за весь час)</div>' + barList(d.byVersion, 8, 'Немає версій') + '</div>';
  html += '<div class="card"><h2>Країни</h2><div class="hint" style="margin-bottom:10px">за користувачами (за весь час)</div>' + barList(d.byCountry, 8, 'Немає країн') + '</div>';
  html += '</div>';

  html += '</div>';
  $('#view').innerHTML = html;
  bindRangeBar('ovrange', state.overviewRange, loadOverview);
  $$('#chartTabs button').forEach(function(b){
    b.addEventListener('click', function(){
      state.chartMetric = b.getAttribute('data-metric');
      $$('#chartTabs button').forEach(function(x){ x.classList.toggle('active', x === b); });
      $('#chartArea').innerHTML = buildChart(state.overview.period.rateSeries, state.chartMetric);
    });
  });
  var ga = $('#goAnswers'); if(ga) ga.addEventListener('click', function(){ setTab('answers'); });
  var gu = $('#goUsers'); if(gu) gu.addEventListener('click', function(){ setTab('users'); });
  var gr = $('#goReleases'); if(gr) gr.addEventListener('click', function(){ setTab('releases'); });
  var gr2 = $('#goReleases2'); if(gr2) gr2.addEventListener('click', function(){ setTab('releases'); });
  var gar = $('#goArchive'); if(gar) gar.addEventListener('click', function(){ setTab('archive'); });
  $$('[data-top-user]').forEach(function(tr){ tr.addEventListener('click', function(){ openUser(tr.getAttribute('data-top-user')); }); });
}
function hourBars(arr){
  if(!arr || !arr.length) return '<div class="empty">Немає даних</div>';
  var max = Math.max.apply(null, arr.map(function(x){ return x.requests; }).concat([1]));
  var html = '<div style="display:flex;align-items:flex-end;gap:3px;height:96px">';
  arr.forEach(function(x){
    var h = Math.round((x.requests || 0) * 100 / max);
    html += '<div title="' + pad2(x.hour) + ':00 — ' + numFmt(x.requests) + ' запитів" style="flex:1;min-width:4px;height:' + Math.max(3,h) + '%;background:linear-gradient(180deg,#38bdf8,#1e6f96);border-radius:4px 4px 0 0"></div>';
  });
  html += '</div><div class="row small muted" style="justify-content:space-between;margin-top:4px"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>';
  return html;
}

/* ================= USERS ================= */
function loadUsers(){
  var seq = beginLoad('users');
  var u = state.users;
  var q = '?page=' + u.page + '&search=' + encodeURIComponent(u.search) + '&status=' + encodeURIComponent(u.status) + '&platform=' + encodeURIComponent(u.platform) + '&version=' + encodeURIComponent(u.version) + '&sort=' + encodeURIComponent(u.sort);
  return api('/api/admin/users' + q).then(function(d){
    if(!isCurrentLoad('users', seq)) return;
    u.data = d;
    paintUsers();
  }).catch(function(e){ failLoad('users', seq, e); });
}
function paintUsers(){
  var u = state.users, d = u.data;
  var html = '<div class="stack">';
  html += '<div class="card"><div class="filters">';
  html += '<div class="field f4"><label>Пошук</label><input type="text" id="uSearch" placeholder="ID, пристрій, країна, версія…" value="' + esc(u.search) + '"></div>';
  html += '<div class="field f2"><label>Статус</label><select id="uStatus"><option value="all"' + (u.status==='all'?' selected':'') + '>Усі</option><option value="active"' + (u.status==='active'?' selected':'') + '>Активні</option><option value="banned"' + (u.status==='banned'?' selected':'') + '>Заблоковані</option><option value="limited"' + (u.status==='limited'?' selected':'') + '>З лімітом</option><option value="with_answers"' + (u.status==='with_answers'?' selected':'') + '>З відповідями</option></select></div>';
  html += '<div class="field f2"><label>Платформа</label><select id="uPlatform"><option value="all"' + (u.platform==='all'?' selected':'') + '>Усі</option><option value="android"' + (u.platform==='android'?' selected':'') + '>Android</option><option value="ios"' + (u.platform==='ios'?' selected':'') + '>iOS</option></select></div>';
  html += '<div class="field f2"><label>Версія</label><input type="text" id="uVersion" placeholder="напр. 2.1.2" value="' + esc(u.version) + '"></div>';
  html += '<div class="field f2"><label>Сортування</label><select id="uSort"><option value="last_desc"' + (u.sort==='last_desc'?' selected':'') + '>Остання активність</option><option value="first_desc"' + (u.sort==='first_desc'?' selected':'') + '>Новіші</option><option value="answers_desc"' + (u.sort==='answers_desc'?' selected':'') + '>Більше відповідей</option><option value="tokens_desc"' + (u.sort==='tokens_desc'?' selected':'') + '>Більше токенів</option><option value="errors_desc"' + (u.sort==='errors_desc'?' selected':'') + '>Більше помилок</option><option value="active_days_desc"' + (u.sort==='active_days_desc'?' selected':'') + '>Більше днів активності</option></select></div>';
  html += '<div class="field f2" style="align-self:end"><button class="btn sm" id="uReset">Скинути</button></div>';
  html += '</div></div>';
  html += '<div class="card"><div class="section-head"><div><h2>Користувачі <span class="muted small">(' + numFmt(d.total) + ')</span></h2><div class="hint">Натисніть на рядок, щоб відкрити картку й керувати доступом</div></div></div>';
  if(!d.users.length) html += '<div class="empty">Нічого не знайдено</div>';
  else {
    html += '<div class="table-wrap"><table><thead><tr><th>Користувач</th><th>Пристрій</th><th>Країна</th><th>Версія</th><th>Остання активність</th><th>Відповіді</th><th>Токени</th><th>Статус</th></tr></thead><tbody>';
    d.users.forEach(function(x){
      var st = x.banned ? badge('заблоковано','danger') : (x.dailyLimit > 0 ? badge('ліміт ' + x.dailyLimit,'warn') : badge('активний','ok'));
      html += '<tr class="clickable" data-user="' + esc(x.id) + '"><td><div class="mono small">' + esc(x.idShort) + '…</div><div class="small muted">' + esc(x.platform === 'ios' ? 'iOS' : 'Android') + ' · ' + x.activeDays + ' дн. активності</div></td><td><div>' + esc(x.device) + '</div><div class="small muted">' + esc(x.rawDevice) + '</div></td><td>' + esc(x.country || '—') + '</td><td class="nowrap">' + esc(x.appVersion || '—') + '</td><td class="nowrap"><div>' + esc(fmtDate(x.lastTs)) + '</div><div class="small muted">' + esc(ago(x.lastTs)) + '</div></td><td>' + numFmt(x.answers) + '<div class="small muted">помилок: ' + numFmt(x.errors) + '</div></td><td>' + numFmt(x.tokens) + '</td><td>' + st + '</td></tr>';
    });
    html += '</tbody></table></div>';
  }
  html += '<div class="pager"><div class="small muted">Сторінка ' + d.page + ' з ' + d.pages + ' · усього ' + numFmt(d.total) + '</div><div class="row"><button class="btn sm" id="uPrev"' + (d.page <= 1 ? ' disabled' : '') + '>← Назад</button><button class="btn sm" id="uNext"' + (d.page >= d.pages ? ' disabled' : '') + '>Далі →</button></div></div>';
  html += '</div></div>';
  $('#view').innerHTML = html;
  var searchTimer = null;
  function apply(){ if(state.tab !== 'users') return; u.page = 1; loadUsers(); }
  $('#uSearch').addEventListener('input', function(){ u.search = this.value; if(searchTimer) clearTimeout(searchTimer); searchTimer = setTimeout(apply, 350); });
  $('#uSearch').addEventListener('keydown', function(e){ if(e.key === 'Enter'){ if(searchTimer) clearTimeout(searchTimer); apply(); } });
  $('#uStatus').addEventListener('change', function(){ u.status = this.value; apply(); });
  $('#uPlatform').addEventListener('change', function(){ u.platform = this.value; apply(); });
  $('#uVersion').addEventListener('change', function(){ u.version = this.value.trim(); apply(); });
  $('#uSort').addEventListener('change', function(){ u.sort = this.value; apply(); });
  $('#uReset').addEventListener('click', function(){ state.users = { page:1, search:'', status:'all', platform:'all', version:'', sort:'last_desc', data:null }; loadUsers(); });
  $('#uPrev').addEventListener('click', function(){ if(u.page > 1){ u.page--; loadUsers(); } });
  $('#uNext').addEventListener('click', function(){ if(u.data && u.page < u.data.pages){ u.page++; loadUsers(); } });
  $$('[data-user]').forEach(function(tr){ tr.addEventListener('click', function(){ openUser(tr.getAttribute('data-user')); }); });
}
function statusBadge(x){
  if(!x) return badge('активний','ok');
  if(x.banned) return badge('заблоковано','danger');
  if(x.dailyLimit > 0) return badge('ліміт ' + x.dailyLimit,'warn');
  return badge('активний','ok');
}
function openUser(id){
  var seq = ++state.modalSeq;
  openModal('<div class="loading">Завантаження картки…</div>');
  api('/api/admin/user?id=' + encodeURIComponent(id)).then(function(d){
    if(state.modalSeq !== seq || !$('#modalOverlay')) return;
    state.modal = d;
    paintUserModal(d);
  }).catch(function(e){
    if(state.modalSeq !== seq || !$('#modalOverlay')) return;
    openModal(modalHead('Помилка','') + '<div class="empty">' + esc(e.message || e) + '</div>');
  });
}
function paintUserModal(d){
  var x = d.user || {};
  var timeline = d.timeline || [];
  var html = modalHead(x.device || x.idShort || 'Користувач', (x.id || d.id));
  html += '<div class="row" style="margin-bottom:12px">' + statusBadge(d.access) + (x.appVersion ? badge('v' + x.appVersion, 'info') : '') + (x.platform ? badge(x.platform, 'purple') : '') + (x.country ? badge(x.country, '') : '') + '<button class="btn sm ghost" data-copy="' + esc(d.id) + '">Копіювати ID</button></div>';
  var successPct = x.requests ? Math.round((x.answers || 0) * 1000 / x.requests) / 10 : 0;
  var avgTokens = x.avgTokensPerAnswer != null ? x.avgTokensPerAnswer : ((x.answers ? Math.round((x.tokens || 0) / x.answers) : 0));
  html += '<div class="grid g5" style="margin-bottom:12px">' +
    kpi('Відповіді', numFmt(x.answers || 0), 'помилок: ' + numFmt(x.errors || 0) + ' · успішність ' + pctText(successPct)) +
    kpi('Токени', numFmt(x.tokens || 0), '≈ ' + numFmt(avgTokens) + ' на відповідь') +
    kpi('Сер. час', fmtDur(x.avgDurationMs || 0), 'впевненість: ' + (x.avgConfidence != null ? x.avgConfidence : '—')) +
    kpi('Активність', numFmt(x.activeDays || 0) + ' дн.', 'запусків: ' + numFmt(x.launches || 0)) +
    kpi('Перший візит', fmtShort(x.firstTs), 'останній: ' + fmtShort(x.lastTs)) +
  '</div>';
  var lc = d.lifecycle;
  if(lc){
    html += '<div class="pills" style="margin-bottom:12px">' +
      '<div class="pill"><b>' + numFmt(lc.maxStreak) + ' дн.</b><span>макс. стрік</span></div>' +
      '<div class="pill"><b>' + numFmt(lc.daysSince) + ' дн.</b><span>з останньої активності</span></div>' +
      '<div class="pill"><b>' + (lc.daysToFirstAnswer < 0 ? '—' : numFmt(lc.daysToFirstAnswer) + ' дн.') + '</b><span>до першої відповіді</span></div>' +
      '<div class="pill"><b>' + dec1(lc.avgAnswersPerDay) + '</b><span>відповідей/акт. день</span></div>' +
      '<div class="pill"><b>' + numFmt(lc.weekendDays) + '</b><span>днів у вихідні</span></div>' +
    '</div>';
  }
  html += '<div class="row" style="margin-bottom:12px"><button class="btn sm danger" id="umBan"' + (x.banned ? ' disabled' : '') + '>Заблокувати</button><button class="btn sm" id="umUnban"' + (!x.banned ? ' disabled' : '') + '>Розблокувати</button><button class="btn sm" id="umLimit">Ліміт на день</button><button class="btn sm ghost" id="umClear">Скинути доступ</button></div>';
  html += '<div id="userActionPanel"></div>';
  html += '<div class="grid g3" style="margin-top:12px">';
  html += '<div class="card"><h3>Налаштування</h3>';
  var settings = x.settings || {};
  var keys = Object.keys(settings);
  if(!keys.length) html += '<div class="small muted" style="margin-top:8px">Немає збережених налаштувань</div>';
  else { keys.sort(); html += '<div class="kv" style="margin-top:8px">'; keys.forEach(function(k){ html += '<div class="k">' + esc(k) + '</div><div class="mono small">' + esc(settings[k]) + '</div>'; }); html += '</div>'; }
  html += '</div>';
  html += '<div class="card"><h3>Доступ</h3><div class="kv" style="margin-top:8px"><div class="k">Заблоковано</div><div>' + (d.access && d.access.banned ? 'так' : 'ні') + '</div><div class="k">Причина</div><div>' + esc((d.access && d.access.reason) || '—') + '</div><div class="k">Денний ліміт</div><div>' + ((d.access && d.access.dailyLimit) || 0) + '</div><div class="k">Оновлено</div><div>' + esc(d.access && d.access.updatedAt ? fmtDate(d.access.updatedAt) : '—') + '</div></div></div>';
  html += '<div class="card"><h3>Режими <span class="muted small">(' + (x.lastMode ? 'останній: ' + esc(x.lastMode) : '—') + ')</span></h3><div style="margin-top:6px">' + barList(x.modes || {}, 6, 'Немає даних') + '</div></div>';
  html += '</div>';
  var shown = Math.min(timeline.length, 120);
  html += '<div class="card" style="margin-top:12px"><h3>Хронологія <span class="muted small">(показано ' + shown + ' із ' + numFmt(d.eventsTotal || timeline.length) + ')</span></h3>';
  html += '<div class="timeline" style="margin-top:10px;max-height:380px;overflow:auto">';
  if(!timeline.length) html += '<div class="empty">Подій немає</div>';
  timeline.slice(0, 120).forEach(function(t){
    html += '<div class="tl-item"><div class="tl-time">' + esc(fmtDate(t.ts)) + '</div><div><div class="row" style="gap:6px"><span class="tl-title">' + esc(t.title) + '</span>' + (t.kind === 'answer' ? badge('відповідь', 'ok') : (t.kind === 'error' ? badge('помилка', 'danger') : '')) + '</div>';
    if(t.kind === 'answer'){
      if(t.ansLetter || t.ansText) html += '<div class="tl-detail"><b>' + esc(t.ansLetter || '') + '</b> ' + esc(t.ansText || '') + (t.durationMs ? ' · ' + fmtDur(t.durationMs) : '') + (t.tokens ? ' · ' + numFmt(t.tokens) + ' ток.' : '') + '</div>';
      if(t.detail) html += '<div class="tl-detail">' + esc(t.detail) + '</div>';
      if(t.explanation) html += '<div class="tl-detail">' + esc(t.explanation) + '</div>';
    } else if(t.detail || t.error){
      html += '<div class="tl-detail">' + esc(t.detail || t.error) + '</div>';
    }
    html += '</div></div>';
  });
  html += '</div></div>';
  openModal(html);
  $$('[data-copy]', $('#modalBox')).forEach(function(b){ b.addEventListener('click', function(){ copyText(b.getAttribute('data-copy')); }); });
  function reloadUser(){ var uid = (state.modal && state.modal.id) || d.id; openUser(uid); if(state.users.data) loadUsers(); }
  $('#umUnban').addEventListener('click', function(){
    api('/api/admin/control', { json: { action: 'unban', installId: d.id } }).then(function(){ toast('Користувача розблоковано', 'ok'); reloadUser(); }).catch(function(e){ toast(e.message, 'err'); });
  });
  $('#umClear').addEventListener('click', function(){
    api('/api/admin/control', { json: { action: 'clear', installId: d.id } }).then(function(){ toast('Доступ скинуто', 'ok'); reloadUser(); }).catch(function(e){ toast(e.message, 'err'); });
  });
  $('#umBan').addEventListener('click', function(){ showUserActionPanel('ban', d); });
  $('#umLimit').addEventListener('click', function(){ showUserActionPanel('limit', d); });
}
function showUserActionPanel(kind, d){
  var panel = $('#userActionPanel');
  if(kind === 'ban' && !(state.restrictions && state.restrictions.data)){
    api('/api/admin/restrictions').then(function(res){ state.restrictions.data = res; showUserActionPanel(kind, d); }).catch(function(e){ toast(e.message, 'err'); });
    return;
  }
  var html = '';
  if(kind === 'ban'){
    var presets = (state.restrictions && state.restrictions.data && state.restrictions.data.presets || []).filter(function(p){ return p.kind === 'ban'; });
    html += '<div class="card" style="border-color:rgba(251,113,133,.35)"><h3>Заблокувати користувача</h3><div class="field" style="margin-top:8px"><label>Швидкий текст (пресет)</label><select id="banPreset"><option value="">— свій текст —</option>';
    presets.forEach(function(p,i){ html += '<option value="' + i + '">' + esc(p.name) + '</option>'; });
    html += '</select></div><div class="field" style="margin-top:8px"><label>Причина (показується користувачу)</label><textarea id="banReason" placeholder="Опишіть причину…">' + esc((d.access && d.access.reason) || '') + '</textarea></div><div class="row" style="margin-top:10px"><button class="btn sm danger" id="banConfirm">Заблокувати</button><button class="btn sm ghost" id="banCancel">Скасувати</button></div></div>';
  } else {
    var presetsL = [0, 10, 20, 50, 100, 200, 500];
    html += '<div class="card" style="border-color:rgba(251,191,36,.35)"><h3>Денний ліміт відповідей</h3><div class="small muted">0 = без ліміту. Ліміт діє для цього встановлення.</div><div class="row" style="margin-top:9px">';
    presetsL.forEach(function(v){ html += '<button class="btn sm" data-limit="' + v + '">' + (v === 0 ? 'Без ліміту' : v) + '</button>'; });
    html += '</div><div class="row" style="margin-top:9px"><input type="number" id="limitCustom" min="0" style="width:140px" value="' + ((d.access && d.access.dailyLimit) || 0) + '"><button class="btn sm primary" id="limitConfirm">Застосувати</button><button class="btn sm ghost" id="limitCancel">Скасувати</button></div></div>';
  }
  panel.innerHTML = html;
  var cancel = $('#' + (kind === 'ban' ? 'banCancel' : 'limitCancel'));
  if(cancel) cancel.addEventListener('click', function(){ panel.innerHTML = ''; });
  if(kind === 'ban'){
    var reasonEl = $('#banReason');
    var sel = $('#banPreset');
    if(sel) sel.addEventListener('change', function(){
      if(sel.value === '') return;
      var p = presets[Number(sel.value)]; if(p) reasonEl.value = p.body || '';
    });
    $('#banConfirm').addEventListener('click', function(){
      var reason = reasonEl.value.trim();
      if(!reason && !confirm('Заблокувати без тексту причини?')) return;
      var btn = $('#banConfirm'); if(btn){ if(btn.disabled) return; btn.disabled = true; btn.textContent = 'Блокую…'; }
      api('/api/admin/control', { json: { action: 'ban', installId: d.id, reason: reason } }).then(function(){ toast('Користувача заблоковано', 'ok'); openUser(d.id); if(state.users.data) loadUsers(); }).catch(function(e){ if(btn){ btn.disabled = false; btn.textContent = 'Заблокувати'; } toast(e.message, 'err'); });
    });
  } else {
    $$('[data-limit]').forEach(function(b){ b.addEventListener('click', function(){ $('#limitCustom').value = b.getAttribute('data-limit'); }); });
    $('#limitConfirm').addEventListener('click', function(){
      var lim = parseInt($('#limitCustom').value, 10) || 0;
      var btn = $('#limitConfirm'); if(btn){ if(btn.disabled) return; btn.disabled = true; btn.textContent = 'Зберігаю…'; }
      api('/api/admin/control', { json: { action: 'set_limit', installId: d.id, dailyLimit: lim } }).then(function(){ toast('Ліміт оновлено', 'ok'); openUser(d.id); if(state.users.data) loadUsers(); }).catch(function(e){ if(btn){ btn.disabled = false; btn.textContent = 'Застосувати'; } toast(e.message, 'err'); });
    });
  }
}

/* ================= ACTIVITY ================= */
function loadActivity(){
  var seq = beginLoad('activity');
  return Promise.all([
    api('/api/admin/activity' + rangeQuery(state.activityRange)),
    api('/api/admin/duplicates').catch(function(){ return null; })
  ]).then(function(res){
    if(!isCurrentLoad('activity', seq)) return;
    state.activity = res[0];
    state.duplicates = res[1];
    paintActivity();
  }).catch(function(e){ failLoad('activity', seq, e); });
}
function dataQualityHtml(dq){
  if(!dq) return '<h2>Якість даних</h2><div class="empty sm">Звіт недоступний</div>';
  var dup = dq.exactDuplicates || {}, rep = dq.repeatedAnswers || {}, ph = dq.placeholderIds || {}, it = dq.internalTraffic || {};
  var html = '<div class="section-head"><div><h2>Якість даних</h2><div class="hint">перевірка на дублікати й фальш-статистику</div></div>' +
    ((dup.extraRows || ph.countedAsUsers) ? '<button class="btn sm danger" id="dqClean">Очистити дублікати</button>' : '') + '</div>';
  html += '<div class="grid g4">' +
    kpi('Точні дублікати подій', numFmt(dup.extraRows || 0), numFmt(dup.groups || 0) + ' груп · однакові install+event+ts+дані') +
    kpi('Повторні відповіді', numFmt(rep.extra || 0), 'та сама відповідь на те саме питання в межах 2 хв') +
    kpi('Псевдо-id', numFmt(ph.countedAsUsers || 0), 'рахувались як користувачі · рядків: ' + numFmt(ph.rows || 0)) +
    kpi('Внутрішній трафік', numFmt(it.rows || 0), 'рядків з ' + numFmt(it.ids || 0) + ' тестових пристроїв · приховані') +
  '</div>';
  if(dup.byEvent && dup.byEvent.length){
    html += '<div class="small muted" style="margin-top:10px">Дублікати за типами: ' + dup.byEvent.map(function(x){ return esc(x.event) + ' — ' + numFmt(x.extra); }).join(' · ') + '</div>';
  }
  if(dup.topUsers && dup.topUsers.length){
    html += '<div class="small muted" style="margin-top:6px">Найбільше дублікатів: ' + dup.topUsers.slice(0, 5).map(function(u){ return '<span class="mono">' + esc(String(u.installId).slice(0, 8)) + '…</span> — ' + numFmt(u.extra); }).join(' · ') + '</div>';
  }
  html += '<div class="small muted" style="margin-top:8px">Очищення видаляє лише повністю ідентичні рядки подій і позначає псевдо-id як внутрішні; повторні відповіді не чіпає.</div>';
  return html;
}
function activityBucketsHtml(list, hint){
  if(!list || !list.length) return '<div class="empty sm">Немає даних</div>';
  var max = Math.max.apply(null, list.map(function(x){ return x.count || 0; }).concat([1]));
  return list.map(function(x){
    var w = Math.max(2, Math.round((x.count || 0) * 100 / max));
    return '<div class="bar-row" title="' + esc(x.label + ': ' + numFmt(x.count) + ' · ' + pctText(x.pct)) + '"><div class="bar-label">' + esc(x.label) + '</div><div class="bar-track"><div class="bar-fill" style="width:' + w + '%"></div></div><div class="bar-val">' + numFmt(x.count) + ' · ' + pctText(x.pct) + '</div></div>';
  }).join('') + (hint ? '<div class="small muted" style="margin-top:6px">' + esc(hint) + '</div>' : '');
}
function activityUserTable(list, cols, emptyText){
  if(!list || !list.length) return '<div class="empty sm">' + esc(emptyText || 'Немає даних') + '</div>';
  var html = '<div class="table-wrap"><table class="table-compact"><thead><tr><th>Користувач</th>';
  cols.forEach(function(c){ html += '<th class="' + (c.num ? 'num' : '') + '">' + esc(c.label) + '</th>'; });
  html += '</tr></thead><tbody>';
  list.forEach(function(u){
    html += '<tr class="clickable" data-act-user="' + esc(u.installId) + '"><td><div>' + esc(u.device || u.idShort) + '</div><div class="small muted mono">' + esc(u.idShort) + '… ' + (u.appVersion ? '· v' + esc(u.appVersion) : '') + (u.country ? ' · ' + esc(u.country) : '') + '</div></td>';
    cols.forEach(function(c){ html += '<td class="' + (c.num ? 'num' : '') + ' nowrap">' + c.render(u) + '</td>'; });
    html += '</tr>';
  });
  html += '</tbody></table></div>';
  return html;
}
function paintActivity(){
  var d = state.activity; if(!d) return;
  var t = d.totals || {};
  var html = '<div class="stack">';
  html += '<div class="card"><div class="row between" style="align-items:flex-start"><div><h2>Активність користувачів</h2><div class="hint">' + esc((d.range && d.range.label) || '') + ' · метрики періоду — за вибраний діапазон, давність і «втрачені» — за весь час</div></div>' + rangeBarHtml('actrange', state.activityRange) + '</div></div>';

  html += '<div class="grid g5">' +
    kpi('Активні за період', numFmt(t.users), 'нових: ' + numFmt(t.newUsers) + ' · сегмент ядра: ' + pctText(t.corePct)) +
    kpi('Відповідей на користувача', dec1(t.avgAnswersPerUser), 'на активний день: ' + dec1(t.avgAnswersPerActiveDay) + ' · запусків/день: ' + dec1(t.avgLaunchesPerActiveDay)) +
    kpi('Днів активності', dec1(t.avgActiveDaysPerUser), 'усього днів: ' + numFmt(t.activeDaysSum) + ' · ядро (10+): ' + numFmt(t.coreUsers)) +
    kpi('Одноденні', pctText(t.oneDayPct), numFmt(t.oneDayUsers) + ' користувачів з 1 днем активності') +
    kpi('Без відповідей', pctText(t.noAnswerPct), numFmt(t.noAnswerUsers) + ' активних, але 0 відповідей') +
  '</div>';

  html += '<div class="grid g4">' +
    kpi('Повернулися (≤7 дн)', numFmt(t.active7), 'остання активність за тиждень') +
    kpi('Під ризиком (7–29 дн)', numFmt(t.atRisk), 'не заходили 1–4 тижні') +
    kpi('Сплячі (30+ дн)', numFmt(t.dormant), 'остання активність місяць+ тому') +
    kpi('Концентрація', pctText(t.top10SharePct), 'частка відповідей топ-10% активних (' + numFmt(t.top10Users) + ' кор.)') +
  '</div>';

  html += '<div class="grid g3">';
  html += '<div class="card"><h2>Сегменти за днями активності</h2><div class="hint" style="margin-bottom:10px">скільки днів з активністю має користувач</div>' + activityBucketsHtml(d.segments) + '</div>';
  html += '<div class="card"><h2>Скільки днів тому були</h2><div class="hint" style="margin-bottom:10px">давність останньої активності</div>' + activityBucketsHtml(d.recencyBuckets) + '</div>';
  html += '<div class="card"><h2>Стріки</h2><div class="hint" style="margin-bottom:10px">найдовша серія днів підряд у періоді · 7+ днів: ' + numFmt(t.streak7Users) + ' · 30+ днів: ' + numFmt(t.streak30Users) + '</div>' + activityBucketsHtml(d.streakBuckets) + '</div>';
  html += '</div>';

  html += '<div class="grid g3">';
  html += '<div class="card"><h2>Відповідей на активний день</h2><div class="hint" style="margin-bottom:10px">інтенсивність використання</div>' + activityBucketsHtml(d.rateBuckets) + '</div>';
  html += '<div class="card"><h2>Днів активності за період</h2><div class="hint" style="margin-bottom:10px">розподіл глибини використання</div>' + activityBucketsHtml(d.activeDaysBuckets) + '</div>';
  html += '<div class="card"><h2>Час до першої відповіді</h2><div class="hint" style="margin-bottom:10px">від першої події до першої відповіді</div>' + activityBucketsHtml(d.firstAnswerBuckets) + '</div>';
  html += '</div>';

  html += '<div class="card"><div class="section-head"><div><h2>Когорти за тижнями</h2><div class="hint">частка користувачів тижня, що повернулися на 2-й, 3-й та 5-й тиждень після першої появи</div></div></div>';
  if(!d.cohorts || !d.cohorts.length) html += '<div class="empty sm">Немає даних</div>';
  else {
    html += '<div class="table-wrap"><table class="table-compact"><thead><tr><th>Тиждень появи</th><th class="num">Нових</th><th class="num">Тиждень 2</th><th class="num">Тиждень 3</th><th class="num">Тиждень 5</th></tr></thead><tbody>';
    d.cohorts.forEach(function(c){
      function cell(p, base){ return p == null ? '<span class="muted">—</span>' : pctText(p) + ' <span class="muted small">(' + numFmt(base) + ')</span>'; }
      html += '<tr><td>' + esc(c.cohort) + '</td><td class="num">' + numFmt(c.size) + '</td><td class="num">' + cell(c.w1Pct, c.w1Base) + '</td><td class="num">' + cell(c.w2Pct, c.w2Base) + '</td><td class="num">' + cell(c.w4Pct, c.w4Base) + '</td></tr>';
    });
    html += '</tbody></table></div>';
  }
  html += '</div>';

  html += '<div class="grid g2">';
  html += '<div class="card"><h2>Найактивніші за днями</h2><div class="hint" style="margin-bottom:10px">більше днів з активністю</div>' +
    activityUserTable(d.topDays, [
      { label: 'Днів', num: true, render: function(u){ return numFmt(u.activeDays); } },
      { label: 'Відповіді', num: true, render: function(u){ return numFmt(u.answers); } },
      { label: 'Стрік', num: true, render: function(u){ return numFmt(u.maxStreak); } },
      { label: 'Давність', num: true, render: function(u){ return u.daysSince + ' дн'; } }
    ]) + '</div>';
  html += '<div class="card"><h2>Найдовші стріки</h2><div class="hint" style="margin-bottom:10px">серія днів підряд</div>' +
    activityUserTable(d.topStreak, [
      { label: 'Стрік', num: true, render: function(u){ return numFmt(u.maxStreak); } },
      { label: 'Днів', num: true, render: function(u){ return numFmt(u.activeDays); } },
      { label: 'Відповіді', num: true, render: function(u){ return numFmt(u.answers); } },
      { label: 'Давність', num: true, render: function(u){ return u.daysSince + ' дн'; } }
    ]) + '</div>';
  html += '</div>';

  html += '<div class="grid g2">';
  html += '<div class="card"><h2>Найвища інтенсивність</h2><div class="hint" style="margin-bottom:10px">відповідей на активний день (2+ дні)</div>' +
    activityUserTable(d.topRate, [
      { label: 'Відп./день', num: true, render: function(u){ return dec1(u.avgPerDay); } },
      { label: 'Відповіді', num: true, render: function(u){ return numFmt(u.answers); } },
      { label: 'Днів', num: true, render: function(u){ return numFmt(u.activeDays); } },
      { label: 'Помилки', num: true, render: function(u){ return pctText(u.errorRatePct); } }
    ]) + '</div>';
  html += '<div class="card"><h2>Високий рівень помилок</h2><div class="hint" style="margin-bottom:10px">10+ запитів і ≥25% помилок</div>' +
    activityUserTable((d.risks && d.risks.highError) || [], [
      { label: 'Помилки', num: true, render: function(u){ return pctText(u.errorRatePct); } },
      { label: 'Запити', num: true, render: function(u){ return numFmt(u.answers + u.errors); } },
      { label: 'Днів', num: true, render: function(u){ return numFmt(u.activeDays); } },
      { label: 'Давність', num: true, render: function(u){ return u.daysSince + ' дн'; } }
    ], 'Немає користувачів з високим рівнем помилок') + '</div>';
  html += '</div>';

  html += '<div class="grid g3">';
  html += '<div class="card"><h2>Застрягли на дозволі</h2><div class="hint" style="margin-bottom:10px">дозвіл поверх вікон є, помічник не запускався</div>' +
    activityUserTable((d.risks && d.risks.stuckOverlay) || [], [
      { label: 'Давність', num: true, render: function(u){ return u.daysSince + ' дн'; } },
      { label: 'Днів', num: true, render: function(u){ return numFmt(u.activeDays); } }
    ], 'Немає таких користувачів') + '</div>';
  html += '<div class="card"><h2>Запускали без відповідей</h2><div class="hint" style="margin-bottom:10px">помічник запускався, але жодної відповіді</div>' +
    activityUserTable((d.risks && d.risks.startedNoAnswer) || [], [
      { label: 'Давність', num: true, render: function(u){ return u.daysSince + ' дн'; } },
      { label: 'Запуски', num: true, render: function(u){ return numFmt(u.launches); } }
    ], 'Немає таких користувачів') + '</div>';
  html += '<div class="card"><h2>Втрачені активні</h2><div class="hint" style="margin-bottom:10px">20+ відповідей за весь час, не заходили 14+ днів</div>' +
    activityUserTable((d.risks && d.risks.churnedPower) || [], [
      { label: 'Всього відп.', num: true, render: function(u){ return numFmt(u.lifeAnswers); } },
      { label: 'Давність', num: true, render: function(u){ return u.daysSince + ' дн'; } }
    ], 'Немає таких користувачів') + '</div>';
  html += '</div>';

  html += '<div class="card" id="dqCard">' + dataQualityHtml(state.duplicates) + '</div>';

  html += '</div>';
  $('#view').innerHTML = html;
  bindRangeBar('actrange', state.activityRange, loadActivity);
  var dqBtn = $('#dqClean');
  if(dqBtn) dqBtn.addEventListener('click', function(){
    if(!confirm('Видалити точні дублікати подій і прибрати псевдо-id зі статистики? Це змінює дані в базі.')) return;
    dqBtn.disabled = true; dqBtn.textContent = 'Очищаю…';
    api('/api/admin/duplicates/clean', { json: {} }).then(function(res){
      toast('Видалено дублікатів: ' + numFmt(res.removedDuplicates) + ' · позначено псевдо-id: ' + numFmt(res.flaggedPlaceholders), 'ok');
      loadActivity();
    }).catch(function(e){ dqBtn.disabled = false; dqBtn.textContent = 'Очистити дублікати'; toast(e.message, 'err'); });
  });
  $$('[data-act-user]').forEach(function(tr){ tr.addEventListener('click', function(){ openUser(tr.getAttribute('data-act-user')); }); });
}

/* ================= ANSWERS / EVENTS ================= */
function loadAnswers(){
  var seq = beginLoad('answers');
  var a = state.answers;
  var m = rangeMs(state.answersRange);
  var q = '?kind=' + encodeURIComponent(a.kind) + '&page=' + a.page + '&search=' + encodeURIComponent(a.search) + '&status=' + encodeURIComponent(a.kind === 'answers' ? a.status : 'all') + '&platform=' + encodeURIComponent(a.platform) + '&mode=' + encodeURIComponent(a.mode) + '&version=' + encodeURIComponent(a.version) + '&eventType=' + encodeURIComponent(a.kind === 'events' ? a.eventType : '');
  if(m.from != null) q += '&from=' + encodeURIComponent(m.from);
  if(m.to != null) q += '&to=' + encodeURIComponent(m.to);
  return api('/api/admin/answers' + q).then(function(d){
    if(!isCurrentLoad('answers', seq)) return;
    a.data = d;
    paintAnswers();
  }).catch(function(e){ failLoad('answers', seq, e); });
}
function paintAnswers(){
  var a = state.answers, d = a.data;
  var days = rangeDays(state.answersRange);
  var html = '<div class="stack">';
  html += '<div class="card"><div class="row between" style="margin-bottom:10px"><div class="tabs-chips" id="ansKind"><button data-kind="answers" class="' + (a.kind==='answers'?'active':'') + '">Відповіді</button><button data-kind="events" class="' + (a.kind==='events'?'active':'') + '">Усі події</button></div>' + rangeBarHtml('ansrange', state.answersRange) + '</div>';
  html += '<div class="filters">';
  html += '<div class="field f4"><label>Пошук</label><input type="text" id="aSearch" placeholder="питання, відповідь, ID, пристрій…" value="' + esc(a.search) + '"></div>';
  if(a.kind === 'answers'){
    html += '<div class="field f2"><label>Статус</label><select id="aStatus"><option value="all"' + (a.status==='all'?' selected':'') + '>Усі</option><option value="success"' + (a.status==='success'?' selected':'') + '>Успішні</option><option value="error"' + (a.status==='error'?' selected':'') + '>Помилки</option></select></div>';
  } else {
    html += '<div class="field f2"><label>Подія</label><select id="aEvent"><option value="">Усі</option>';
    ['install','app_open','overlay_allowed','assistant_started','answer_success','answer_error','prep_used','setting_change','icon_changed','bubble_color_changed','stealth_changed'].forEach(function(ev){ html += '<option value="' + ev + '"' + (a.eventType===ev?' selected':'') + '>' + ev + '</option>'; });
    html += '</select></div>';
  }
  html += '<div class="field f2"><label>Платформа</label><select id="aPlatform"><option value=""' + (!a.platform?' selected':'') + '>Усі</option><option value="android"' + (a.platform==='android'?' selected':'') + '>Android</option><option value="ios"' + (a.platform==='ios'?' selected':'') + '>iOS</option></select></div>';
  html += '<div class="field f2"><label>Режим</label><input type="text" id="aMode" placeholder="напр. MAX" value="' + esc(a.mode) + '"></div>';
  html += '<div class="field f2"><label>Версія</label><input type="text" id="aVersion" placeholder="напр. 2.1.2" value="' + esc(a.version) + '"></div>';
  html += '</div>';
  html += '<hr class="sep"><div class="row between"><div class="row"><a class="btn sm ghost" href="' + withToken('/api/export?type=answers&format=csv&days=' + days) + '">Експорт відповідей CSV</a><a class="btn sm ghost" href="' + withToken('/api/export?type=answers&format=json&days=' + days) + '">JSON</a><a class="btn sm ghost" href="' + withToken('/api/export?type=events&format=json&days=' + days) + '">Усі події JSON</a></div><div class="small muted">' + (d.total ? ('Знайдено: ' + numFmt(d.total)) : '') + '</div></div>';
  html += '</div>';
  html += '<div class="card"><div class="section-head"><div><h2>' + (a.kind === 'answers' ? 'Відповіді' : 'Журнал подій') + ' <span class="muted small">(' + numFmt(d.total) + ')</span></h2><div class="hint">' + (a.kind === 'answers' ? 'Натисніть на рядок, щоб побачити повне питання й варіанти' : 'Усі події, крім налаштувань-знімків') + '</div></div></div>';
  if(!d.rows.length) html += '<div class="empty">Нічого не знайдено</div>';
  else if(a.kind === 'answers'){
    html += '<div class="stack" style="gap:8px">';
    d.rows.forEach(function(r, idx){
      var ok = r.status === 'success';
      html += '<div class="list-item clickable" data-row="' + idx + '" style="cursor:pointer"><div class="row between"><div style="min-width:0;flex:1"><div class="question-snippet">' + esc(r.question || (ok ? '(без тексту питання)' : (r.error || 'Помилка'))) + '</div>';
      html += '<div class="answer-line">' + (ok
        ? ('<b>' + esc(r.answerLetter || '') + '</b> ' + esc(r.answerText || '') + (r.explanation ? ' — ' + esc(r.explanation.slice(0,160)) : ''))
        : ('<span style="color:#fda4af">' + esc(r.error || 'error') + '</span>')) + '</div>';
      html += '<div class="small muted" style="margin-top:4px">' + esc(r.device || 'unknown') + ' · v' + esc(r.appVersion || '—') + ' · ' + esc(r.platform) + (r.mode ? ' · ' + esc(r.mode) : '') + ' · ID ' + esc(r.installShort) + '…</div></div>';
      html += '<div style="text-align:right;flex:0 0 auto"><div>' + badge(ok ? 'успіх' : 'помилка', ok ? 'ok' : 'danger') + '</div><div class="small muted" style="margin-top:4px">' + esc(fmtDate(r.ts)) + '</div><div class="small muted">' + fmtDur(r.durationMs) + (r.tokens ? ' · ' + numFmt(r.tokens) + ' ток.' : '') + (r.confidence != null ? ' · conf ' + r.confidence : '') + '</div></div></div></div>';
    });
    html += '</div>';
  } else {
    html += '<div class="table-wrap"><table><thead><tr><th>Час</th><th>Подія</th><th>Користувач</th><th>Пристрій</th><th>Деталі</th></tr></thead><tbody>';
    d.rows.forEach(function(r, idx){
      var detail = r.event === 'answer_success' ? (r.answerLetter + ' ' + r.answerText + (r.question ? ' · ' + r.question : '')) :
        (r.event === 'answer_error' ? (r.error || 'error') :
        (r.event === 'setting_change' ? (r.privateSetting ? 'оновлено налаштування' : (r.settingKey + ' = ' + r.settingValue)) :
        (r.event === 'settings_snapshot' ? '' : (r.mode || r.error || ''))));
      html += '<tr class="clickable" data-row="' + idx + '"><td class="nowrap small">' + esc(fmtDate(r.ts)) + '</td><td>' + badge(r.event, r.event === 'answer_error' ? 'danger' : (r.event === 'answer_success' ? 'ok' : 'info')) + '</td><td class="mono small">' + esc(r.installShort) + '…</td><td class="small">' + esc(r.device || '') + '<div class="muted">v' + esc(r.appVersion || '—') + '</div></td><td class="small pre">' + esc(String(detail).slice(0, 220)) + '</td></tr>';
    });
    html += '</tbody></table></div>';
  }
  html += '<div class="pager"><div class="small muted">Сторінка ' + d.page + ' з ' + d.pages + '</div><div class="row"><button class="btn sm" id="aPrev"' + (d.page <= 1 ? ' disabled' : '') + '>← Назад</button><button class="btn sm" id="aNext"' + (d.page >= d.pages ? ' disabled' : '') + '>Далі →</button></div></div></div>';
  html += '</div>';
  $('#view').innerHTML = html;
  bindRangeBar('ansrange', state.answersRange, function(){ state.answers.page = 1; loadAnswers(); });
  $$('#ansKind button').forEach(function(b){ b.addEventListener('click', function(){ a.kind = b.getAttribute('data-kind'); a.page = 1; loadAnswers(); }); });
  var st = null;
  function apply(){ if(state.tab !== 'answers') return; a.page = 1; loadAnswers(); }
  $('#aSearch').addEventListener('input', function(){ a.search = this.value; if(st) clearTimeout(st); st = setTimeout(apply, 350); });
  $('#aSearch').addEventListener('keydown', function(e){ if(e.key === 'Enter'){ if(st) clearTimeout(st); apply(); } });
  var sSel = $('#aStatus'); if(sSel) sSel.addEventListener('change', function(){ a.status = this.value; apply(); });
  var eSel = $('#aEvent'); if(eSel) eSel.addEventListener('change', function(){ a.eventType = this.value; apply(); });
  $('#aPlatform').addEventListener('change', function(){ a.platform = this.value; apply(); });
  $('#aMode').addEventListener('change', function(){ a.mode = this.value.trim(); apply(); });
  $('#aVersion').addEventListener('change', function(){ a.version = this.value.trim(); apply(); });
  $('#aPrev').addEventListener('click', function(){ if(a.page > 1){ a.page--; loadAnswers(); } });
  $('#aNext').addEventListener('click', function(){ if(a.data && a.page < a.data.pages){ a.page++; loadAnswers(); } });
  $$('[data-row]').forEach(function(el){
    el.addEventListener('click', function(){
      var row = a.data.rows[Number(el.getAttribute('data-row'))];
      if(row) openEventModal(row);
    });
  });
}
function openEventModal(r){
  var ok = r.status === 'success';
  var html = modalHead(r.event === 'answer_success' ? 'Відповідь' : (r.event === 'answer_error' ? 'Помилка' : r.event), fmtDate(r.ts) + ' · ' + r.device + ' · v' + (r.appVersion || '—'));
  html += '<div class="row" style="margin-bottom:12px">' + badge(ok ? 'успіх' : (r.status === 'error' ? 'помилка' : 'подія'), ok ? 'ok' : (r.status === 'error' ? 'danger' : 'info')) + badge(r.platform, 'purple') + (r.mode ? badge(r.mode, '') : '') + (r.searchUsed ? badge('пошук', 'warn') : '') + '</div>';
  if(r.question){
    html += '<div class="card"><div class="label small muted">Питання</div><div class="pre" style="margin-top:6px;font-weight:600">' + esc(r.question) + '</div></div>';
  }
  if(r.options && r.options.length){
    html += '<div class="card" style="margin-top:10px"><div class="label small muted">Варіанти</div>';
    r.options.forEach(function(o,i){ html += '<div style="padding:5px 0;border-bottom:1px solid rgba(28,42,63,.4)"><b>' + esc(String.fromCharCode(65 + Math.min(i,25)) + ')') + '</b> ' + esc(o) + '</div>'; });
    html += '</div>';
  }
  if(ok){
    html += '<div class="card" style="margin-top:10px"><div class="label small muted">Відповідь</div><div style="font-size:19px;font-weight:800;margin-top:6px">' + esc(r.answerLetter || '') + ' ' + esc(r.answerText || '') + '</div>' + (r.explanation ? '<div class="small muted pre" style="margin-top:8px">' + esc(r.explanation) + '</div>' : '') + '</div>';
  }
  if(r.error) html += '<div class="card" style="margin-top:10px;border-color:rgba(251,113,133,.35)"><div class="label small muted">Помилка</div><div style="margin-top:6px;color:#fda4af">' + esc(r.error) + '</div></div>';
  if(r.status === 'success' || r.status === 'error'){
    html += '<div class="grid g3" style="margin-top:10px">' + kpi('Час відповіді', fmtDur(r.durationMs)) + kpi('Токени', numFmt(r.tokens), 'вхід ' + numFmt(r.promptTokens) + ' · вихід ' + numFmt(r.completionTokens)) + kpi('Впевненість', r.confidence == null ? '—' : String(r.confidence)) + '</div>';
  }
  html += '<div class="kv" style="margin-top:12px"><div class="k">Install ID</div><div class="mono small">' + esc(r.installId) + ' <button class="btn sm ghost" data-copy="' + esc(r.installId) + '">Копіювати</button></div><div class="k">Пристрій</div><div>' + esc(r.rawDevice || r.device || '—') + '</div><div class="k">Країна</div><div>' + esc(r.country || '—') + '</div><div class="k">Платформа</div><div>' + esc(r.platform || '—') + ' · v' + esc(r.appVersion || '—') + '</div>' + (r.privateSetting ? '<div class="k">Налаштування</div><div class="small muted">ключ і значення приховано зі статистики</div>' : (r.settingKey ? '<div class="k">' + esc(r.settingKey) + '</div><div class="pre small">' + esc(r.settingValue) + '</div>' : '')) + '</div>';
  openModal(html);
  $$('[data-copy]', $('#modalBox')).forEach(function(b){ b.addEventListener('click', function(){ copyText(b.getAttribute('data-copy')); }); });
}

/* ================= RELEASES ================= */
function emptyReleaseForm(settings){
  return { id: null, platform: 'android', version: '', versionCode: '', title: '', notes: '', showLater: true, showTelegram: true, showBanner: true, telegramUrl: (settings && settings.defaultTgUrl) || 'https://t.me/qrewsolver', mirrorGithub: false, presetName: '', active: false, file: null, inspect: null };
}
function loadReleases(){
  var seq = beginLoad('releases');
  return api('/api/admin/releases').then(function(d){
    if(!isCurrentLoad('releases', seq)) return;
    state.releases.data = d;
    if(!state.releases.form) state.releases.form = emptyReleaseForm(d.settings);
    paintReleases();
    updateReleaseBadge(d.releases);
  }).catch(function(e){ failLoad('releases', seq, e); });
}
function syncReleaseFormFromDom(){
  var f = state.releases.form; if(!f) return;
  function val(id){ var el = $('#' + id); return el ? el.value : ''; }
  function chk(id){ var el = $('#' + id); return el ? !!el.checked : false; }
  f.version = val('relVersion').trim();
  f.versionCode = val('relVersionCode').trim();
  f.title = val('relTitle');
  f.notes = val('relNotes');
  f.telegramUrl = val('relTgUrl').trim();
  f.showLater = chk('relShowLater');
  f.showTelegram = chk('relShowTelegram');
  f.showBanner = chk('relShowBanner');
  f.mirrorGithub = chk('relMirror');
}
function releasePreviewHtml(f){
  var ver = f.version || 'X.Y.Z';
  var title = (f.title || '').trim() || ('Доступне оновлення Solver ' + ver);
  var notes = (f.notes || '').trim() || 'Встановіть нову версію застосунку, щоб отримати виправлення й покращення.';
  var html = '<div class="preview-dialog"><div class="pd-title">' + esc(title) + '</div><div class="pd-text">' + esc(notes) + '</div><div class="preview-actions"><span class="primary">Оновити</span>';
  if(f.showTelegram) html += '<span class="link">Деталі в Telegram</span>';
  if(f.showLater) html += '<span>Пізніше</span>';
  html += '</div></div>';
  return html;
}
function updateReleasePreview(){
  syncReleaseFormFromDom();
  var el = $('#relPreview'); if(el) el.innerHTML = releasePreviewHtml(state.releases.form);
  var urlInput = $('#relTgUrl'); if(urlInput) urlInput.disabled = !state.releases.form.showTelegram;
}
function paintReleases(){
  var data = state.releases.data; if(!data) return;
  var f = state.releases.form || emptyReleaseForm(data.settings);
  var active = data.releases.filter(function(r){ return r.active; })[0] || null;
  var html = '<div class="stack">';
  if(active){
    html += '<div class="card" style="border-color:rgba(52,211,153,.32)"><div class="row between" style="align-items:flex-start"><div><div class="row">' + badge('активний реліз', 'ok') + badge('v' + active.version, 'info') + badge('versionCode ' + (active.versionCode || '—'), '') + '</div><h2 style="margin-top:8px;font-size:18px">' + esc(active.title || ('Solver ' + active.version)) + '</h2><div class="small muted" style="margin-top:3px">Опубліковано ' + esc(fmtDate(active.publishedAt)) + ' · ' + fmtBytes(active.size) + ' · завантажень: ' + numFmt(active.downloads) + '</div></div><div class="row"><a class="btn sm" href="' + withToken('/api/update/apk/' + active.id) + '">APK</a><button class="btn sm" data-rel-edit="' + active.id + '">Редагувати</button><button class="btn sm danger" data-rel-deactivate="' + active.id + '">Зняти з роздачі</button></div></div>';
    html += '<div class="small pre" style="margin-top:10px;color:#cbd8ee">' + esc(active.notes || '') + '</div>';
    html += '<div class="row small muted" style="margin-top:10px;gap:14px"><span>Кнопка «Пізніше»: <b>' + (active.options.showLater ? 'увімкнена' : 'вимкнена') + '</b></span><span>Telegram: <b>' + (active.options.showTelegram ? 'увімкнено' : 'вимкнено') + '</b></span><span>Банер: <b>' + (active.options.showBanner ? 'увімкнено' : 'вимкнено') + '</b></span>' + (active.githubReleaseUrl ? '<a href="' + esc(active.githubReleaseUrl) + '" target="_blank">GitHub release ↗</a>' : '') + '</div></div>';
  } else {
    html += '<div class="card"><div class="row between"><div><h2>Активного релізу немає</h2><div class="hint">Завантажте APK нижче й опублікуйте — застосунок побачить оновлення при наступній перевірці.</div></div>' + badge('роздача вимкнена', 'warn') + '</div></div>';
  }

  html += '<div class="split-2">';
  html += '<div class="card"><div class="section-head"><div><h2>' + (f.id ? ('Редагування v' + esc(f.version)) : 'Новий реліз') + '</h2><div class="hint">APK зберігається на сервері та віддається застосунку напряму</div></div>' + (f.id ? '<button class="btn sm ghost" id="relNewBtn">+ Новий</button>' : '') + '</div>';
  html += '<div class="stack" style="gap:12px">';
  html += '<div><div class="field"><label>APK-файл' + (f.id ? ' (замінити, необовʼязково)' : '') + '</label><div class="dropzone' + (state.releases.file ? ' has' : '') + '" id="relDrop"><div id="relFileLabel">' + (state.releases.file ? ('<b>' + esc(state.releases.file.name) + '</b><div class="file-meta">' + fmtBytes(state.releases.file.size) + '</div>') : '<b>Натисніть, щоб вибрати APK</b><div class="file-meta">Версія та versionCode визначаться автоматично з AndroidManifest</div>') + '</div></div></div>';
  if(state.releases.inspect){
    var ins = state.releases.inspect;
    html += '<div class="file-meta">Пакет: <b>' + esc(ins.packageName || 'не визначено') + '</b> · versionName: <b>' + esc(ins.versionName || '—') + '</b> · versionCode: <b>' + esc(ins.versionCode || '—') + '</b> · SHA-256: <span class="mono">' + esc((ins.sha256 || '').slice(0,16)) + '…</span></div>';
  }
  html += '</div>';
  html += '<div class="grid g2"><div class="field"><label>Версія (versionName)</label><input type="text" id="relVersion" placeholder="2.1.3" value="' + esc(f.version) + '"></div><div class="field"><label>versionCode</label><input type="number" id="relVersionCode" min="1" placeholder="13" value="' + esc(f.versionCode) + '"></div></div>';
  html += '<div class="field"><label>Заголовок вікна оновлення</label><input type="text" id="relTitle" placeholder="Напр. Solver 2.1.3 — виправлення" value="' + esc(f.title) + '"></div>';
  html += '<div class="field"><label>Текст оновлення</label><textarea id="relNotes" rows="6" placeholder="Що нового…">' + esc(f.notes) + '</textarea></div>';
  html += '<div class="row" style="align-items:flex-end"><div class="field" style="flex:1;min-width:200px"><label>Пресет тексту</label><select id="relPresetSel"><option value="">— оберіть пресет —</option>';
  data.presets.filter(function(p){ return p.kind === 'release'; }).forEach(function(p){ html += '<option value="' + p.id + '">' + esc(p.name) + '</option>'; });
  html += '</select></div><button class="btn sm" id="relApplyPreset">Застосувати</button><button class="btn sm ghost" id="relSavePresetOpen">Зберегти як пресет</button></div>';
  html += '<div id="relSavePresetRow" style="display:none"><div class="row"><input type="text" id="relPresetName" placeholder="Назва пресета" style="flex:1;min-width:160px"><button class="btn sm primary" id="relSavePreset">Зберегти</button></div><div class="small muted" style="margin-top:5px">Пресет замінює <b>{version}</b> на поточну версію. Порожній заголовок пресета не змінює ваш заголовок.</div></div>';
  html += '<hr class="sep">';
  html += '<div class="grid g2"><label class="check"><input type="checkbox" id="relShowLater"' + (f.showLater ? ' checked' : '') + '><span><b>Кнопка «Пізніше»</b><span>Вимкнення робить вікно обовʼязковим</span></span></label><label class="check"><input type="checkbox" id="relShowTelegram"' + (f.showTelegram ? ' checked' : '') + '><span><b>Кнопка «Деталі в Telegram»</b><span>Показувати посилання в діалозі</span></span></label></div>';
  html += '<div class="grid g2"><label class="check"><input type="checkbox" id="relShowBanner"' + (f.showBanner ? ' checked' : '') + '><span><b>Банер на головній</b><span>Тихе нагадування про оновлення</span></span></label><label class="check"' + (data.settings.githubMirrorAvailable ? '' : ' style="opacity:.55"') + '><input type="checkbox" id="relMirror"' + (f.mirrorGithub ? ' checked' : '') + (data.settings.githubMirrorAvailable ? '' : ' disabled') + '><span><b>Дзеркало GitHub</b><span>' + (data.settings.githubMirrorAvailable ? 'Створити release для старих версій' : 'Потрібен GITHUB_TOKEN на сервері') + '</span></span></label></div>';
  html += '<div class="field"><label>Посилання Telegram</label><input type="text" id="relTgUrl" placeholder="https://t.me/qrewsolver" value="' + esc(f.telegramUrl) + '"></div>';
  html += '<div class="row">';
  if(!f.id){
    html += '<button class="btn primary" id="relPublish">Опублікувати зараз</button><button class="btn" id="relDraft">Зберегти чернетку</button>';
  } else {
    html += '<button class="btn primary" id="relSave">' + (f.active ? 'Зберегти зміни' : 'Зберегти й опублікувати') + '</button>';
    html += '<button class="btn" id="relSaveDraft">' + (f.active ? 'Зберегти як чернетку (зняти з роздачі)' : 'Зберегти чернетку') + '</button>';
  }
  html += '</div></div></div>';
  html += '<div class="card"><div class="section-head"><div><h2>Попередній перегляд</h2><div class="hint">так виглядатиме діалог у застосунку</div></div></div><div id="relPreview" style="display:flex;justify-content:center">' + releasePreviewHtml(f) + '</div>';
  html += '<hr class="sep"><div class="section-head"><div><h2>Пресети</h2><div class="hint">можна змінювати й видаляти власні</div></div></div><div class="stack" style="gap:6px">';
  data.presets.filter(function(p){ return p.kind === 'release'; }).forEach(function(p){
    html += '<div class="list-item"><div class="row between"><div><b>' + esc(p.name) + '</b> ' + (p.builtin ? badge('вбудований','') : badge('свій','purple')) + '<div class="small muted" style="margin-top:3px">' + esc(p.title || 'без заголовка') + '</div></div>' + (p.builtin ? '' : '<button class="btn sm ghost" data-del-preset="' + p.id + '">Видалити</button>') + '</div></div>';
  });
  html += '</div></div></div>';

  html += '<div class="card"><div class="section-head"><div><h2>Історія релізів</h2><div class="hint">активним може бути лише один реліз на платформу</div></div></div>';
  if(!data.releases.length) html += '<div class="empty">Релізів ще немає</div>';
  else {
    html += '<div class="table-wrap"><table><thead><tr><th>Версія</th><th>Статус</th><th>Заголовок</th><th>Розмір</th><th>Завантажень</th><th>Дата</th><th></th></tr></thead><tbody>';
    data.releases.forEach(function(r){
      html += '<tr><td><b>v' + esc(r.version) + '</b><div class="small muted">code ' + (r.versionCode || '—') + '</div></td><td>' + (r.active ? badge('активний','ok') : (r.publishedAt ? badge('архів','') : badge('чернетка','warn'))) + '</td><td><div class="truncate" style="max-width:260px">' + esc(r.title || '—') + '</div><div class="small muted">' + esc(r.presetName || '') + '</div></td><td class="nowrap">' + fmtBytes(r.size) + '</td><td>' + numFmt(r.downloads) + '</td><td class="nowrap small">' + esc(fmtDate(r.createdAt)) + '</td><td><div class="row" style="gap:5px;flex-wrap:nowrap"><a class="btn sm ghost" href="' + withToken('/api/update/apk/' + r.id) + '">APK</a><button class="btn sm" data-rel-edit="' + r.id + '">Редагувати</button>' + (r.active ? '<button class="btn sm" data-rel-deactivate="' + r.id + '">Зняти</button>' : '<button class="btn sm" data-rel-activate="' + r.id + '">Активувати</button>') + '<button class="btn sm danger" data-rel-delete="' + r.id + '">✕</button></div></td></tr>';
    });
    html += '</tbody></table></div>';
  }
  html += '</div></div></div>';
  $('#view').innerHTML = html;
  bindReleaseEvents();
  updateReleasePreview();
}
function bindReleaseEvents(){
  var data = state.releases.data;
  var drop = $('#relDrop');
  if(drop) drop.addEventListener('click', function(){ $('#apkFileInput').value = ''; $('#apkFileInput').click(); });
  var inp = $('#apkFileInput');
  inp.onchange = function(){
    var file = inp.files && inp.files[0];
    if(!file) return;
    state.releases.file = file;
    state.releases.inspect = null;
    paintReleases();
    var fd = new FormData();
    fd.append('file', file);
    toast('Читаю метадані APK…');
    api('/api/admin/apk/inspect', { method: 'POST', body: fd }).then(function(res){
      state.releases.inspect = res;
      var f = state.releases.form;
      if(!f.version && res.versionName) f.version = res.versionName;
      if(!f.versionCode && res.versionCode) f.versionCode = String(res.versionCode);
      paintReleases();
      toast(res.packageName === 'com.testhelper.app' ? 'APK розпізнано: v' + res.versionName : (res.packageName ? ('Пакет: ' + res.packageName) : 'Метадані не прочитано — заповніть вручну'), res.packageName === 'com.testhelper.app' ? 'ok' : '');
    }).catch(function(e){ toast(e.message, 'err'); });
  };
  ['relVersion','relVersionCode','relTitle','relNotes','relTgUrl'].forEach(function(id){
    var el = $('#' + id); if(el) el.addEventListener('input', updateReleasePreview);
  });
  ['relShowLater','relShowTelegram','relShowBanner'].forEach(function(id){
    var el = $('#' + id); if(el) el.addEventListener('change', updateReleasePreview);
  });
  var applyP = $('#relApplyPreset');
  if(applyP) applyP.addEventListener('click', function(){
    var sel = $('#relPresetSel'); var pid = parseInt(sel && sel.value, 10) || 0;
    var p = data.presets.filter(function(x){ return x.id === pid; })[0];
    if(!p){ toast('Оберіть пресет', 'err'); return; }
    syncReleaseFormFromDom();
    var f = state.releases.form;
    var ver = f.version || '';
    if(p.title) f.title = p.title.replace(/\{version\}/g, ver || '');
    f.notes = (p.body || '').replace(/\{version\}/g, ver || '');
    f.presetName = p.name;
    paintReleases();
    var ta = $('#relNotes'); if(ta){ ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
    toast('Пресет застосовано: ' + p.name, 'ok');
  });
  var openSave = $('#relSavePresetOpen');
  if(openSave) openSave.addEventListener('click', function(){ var row = $('#relSavePresetRow'); if(row) row.style.display = row.style.display === 'none' ? 'block' : 'none'; });
  var saveP = $('#relSavePreset');
  if(saveP) saveP.addEventListener('click', function(){
    syncReleaseFormFromDom();
    var f = state.releases.form;
    var name = ($('#relPresetName') && $('#relPresetName').value || '').trim();
    if(!name){ toast('Вкажіть назву пресета', 'err'); return; }
    api('/api/admin/control', { json: { action: 'save_preset', preset: { kind: 'release', name: name, title: f.title || '', body: f.notes || '' } } }).then(function(){
      toast('Пресет збережено', 'ok');
      return api('/api/admin/releases');
    }).then(function(d){ state.releases.data = d; state.releases.form = f; paintReleases(); }).catch(function(e){ toast(e.message, 'err'); });
  });
  $$('[data-del-preset]').forEach(function(b){ b.addEventListener('click', function(){
    var id = b.getAttribute('data-del-preset');
    if(!confirm('Видалити пресет?')) return;
    api('/api/admin/control', { json: { action: 'delete_preset', id: Number(id) } }).then(function(){ toast('Пресет видалено', 'ok'); return api('/api/admin/releases'); }).then(function(d){ state.releases.data = d; paintReleases(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  var newBtn = $('#relNewBtn');
  if(newBtn) newBtn.addEventListener('click', function(){ state.releases.form = emptyReleaseForm(data.settings); state.releases.file = null; state.releases.inspect = null; paintReleases(); });
  function submit(publishMode){
    syncReleaseFormFromDom();
    var f = state.releases.form;
    if(!f.id && !state.releases.file){ toast('Виберіть APK-файл', 'err'); return; }
    if(!f.version && !state.releases.file){ toast('Вкажіть версію', 'err'); return; }
    if(state.releases.saving) return;
    state.releases.saving = true;
    var buttons = $$('#view .btn'); buttons.forEach(function(b){ b.disabled = true; });
    var payload = {
      id: f.id || undefined, version: f.version, versionCode: f.versionCode, title: f.title, notes: f.notes,
      showLater: f.showLater, showTelegram: f.showTelegram, showBanner: f.showBanner,
      telegramUrl: f.telegramUrl, mirrorGithub: f.mirrorGithub, presetName: f.presetName || ''
    };
    var req;
    if(state.releases.file){
      var fd = new FormData();
      fd.append('file', state.releases.file);
      if(f.id) fd.append('id', String(f.id));
      fd.append('platform', 'android');
      fd.append('version', f.version || '');
      fd.append('versionCode', f.versionCode || '');
      fd.append('title', f.title || '');
      fd.append('notes', f.notes || '');
      fd.append('showLater', f.showLater ? '1' : '0');
      fd.append('showTelegram', f.showTelegram ? '1' : '0');
      fd.append('showBanner', f.showBanner ? '1' : '0');
      fd.append('telegramUrl', f.telegramUrl || '');
      fd.append('mirrorGithub', f.mirrorGithub ? '1' : '0');
      fd.append('presetName', f.presetName || '');
      fd.append('publish', publishMode ? '1' : '0');
      req = api('/api/admin/release/upload', { method: 'POST', body: fd });
    } else {
      req = api('/api/admin/release/update', { json: {
        id: f.id, version: f.version, versionCode: f.versionCode, title: f.title, notes: f.notes,
        options: { showLater: f.showLater, showTelegram: f.showTelegram, showBanner: f.showBanner, telegramUrl: f.telegramUrl },
        active: publishMode, mirrorGithub: f.mirrorGithub, presetName: f.presetName || ''
      } });
    }
    req.then(function(res){
      state.releases.saving = false;
      var mirror = res.mirror;
      if(mirror && !mirror.ok && !mirror.skipped) toast('GitHub: ' + (mirror.message || 'помилка'), 'err');
      else toast(f.id ? 'Реліз оновлено' : (publishMode ? 'APK завантажено й опубліковано' : 'Чернетку збережено'), 'ok');
      state.releases.form = null;
      state.releases.file = null;
      state.releases.inspect = null;
      loadReleases();
    }).catch(function(e){
      state.releases.saving = false;
      buttons.forEach(function(b){ b.disabled = false; });
      toast(e.message || 'Помилка', 'err');
    });
  }
  var pub = $('#relPublish'); if(pub) pub.addEventListener('click', function(){ submit(true); });
  var draft = $('#relDraft'); if(draft) draft.addEventListener('click', function(){ submit(false); });
  var save = $('#relSave'); if(save) save.addEventListener('click', function(){ syncReleaseFormFromDom(); submit(true); });
  var saveDraft = $('#relSaveDraft'); if(saveDraft) saveDraft.addEventListener('click', function(){ syncReleaseFormFromDom(); submit(false); });
  function loadReleaseIntoForm(id){
    var r = data.releases.filter(function(x){ return x.id === Number(id); })[0]; if(!r) return;
    state.releases.form = { id: r.id, platform: r.platform, version: r.version, versionCode: String(r.versionCode || ''), title: r.title, notes: r.notes, showLater: r.options.showLater !== false, showTelegram: r.options.showTelegram !== false, showBanner: r.options.showBanner !== false, telegramUrl: r.options.telegramUrl || data.settings.defaultTgUrl || '', mirrorGithub: !!r.mirrorGithub, presetName: r.presetName || '', active: !!r.active, file: null, inspect: null };
    state.releases.file = null; state.releases.inspect = null;
    paintReleases();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  $$('[data-rel-edit]').forEach(function(b){ b.addEventListener('click', function(){ loadReleaseIntoForm(b.getAttribute('data-rel-edit')); }); });
  $$('[data-rel-activate]').forEach(function(b){ b.addEventListener('click', function(){
    var id = Number(b.getAttribute('data-rel-activate'));
    api('/api/admin/release/update', { json: { id: id, active: true } }).then(function(res){ if(res.mirror && !res.mirror.ok && !res.mirror.skipped) toast('GitHub: ' + res.mirror.message, 'err'); else toast('Реліз активовано', 'ok'); loadReleases(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  $$('[data-rel-deactivate]').forEach(function(b){ b.addEventListener('click', function(){
    var id = Number(b.getAttribute('data-rel-deactivate'));
    if(!confirm('Зняти реліз із роздачі? Користувачі перестануть бачити це оновлення.')) return;
    api('/api/admin/release/update', { json: { id: id, active: false } }).then(function(){ toast('Реліз знято з роздачі', 'ok'); loadReleases(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  $$('[data-rel-delete]').forEach(function(b){ b.addEventListener('click', function(){
    var id = Number(b.getAttribute('data-rel-delete'));
    var r = data.releases.filter(function(x){ return x.id === id; })[0];
    if(!confirm('Видалити реліз ' + (r ? 'v' + r.version : '') + ' разом із APK? Дію не можна скасувати.')) return;
    api('/api/admin/release/delete', { json: { id: id } }).then(function(){ toast('Реліз видалено', 'ok'); loadReleases(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
}

/* ================= RESTRICTIONS ================= */
function loadRestrictions(){
  var seq = beginLoad('restrictions');
  return api('/api/admin/restrictions').then(function(d){
    if(!isCurrentLoad('restrictions', seq)) return;
    state.restrictions.data = d;
    if(!state.restrictions.blockForm) state.restrictions.blockForm = emptyBlockForm('android');
    if(!state.restrictions.gateForm) state.restrictions.gateForm = emptyGateForm(d.control);
    paintRestrictions();
  }).catch(function(e){ failLoad('restrictions', seq, e); });
}
function emptyBlockForm(platform){
  return { originalVersion: '', version: '', platform: platform || 'android', title: '', message: '', showTelegram: true, allowLater: false, telegramUrl: '', enabled: true };
}
function emptyGateForm(ctl){
  ctl = ctl || {};
  return {
    killSwitch: !!ctl.killSwitch, minVersionCode: ctl.minVersionCode || 1, gateTitle: ctl.gateTitle || '',
    showTg: ctl.showTg !== false, allowOutdatedLater: !!ctl.allowOutdatedLater,
    tgChannelUrl: ctl.tgChannelUrl || 'https://t.me/qrewsolver',
    killMessage: ctl.killMessage || ctl.message || '', outdatedMessage: ctl.outdatedMessage || ctl.message || ''
  };
}
function paintRestrictions(){
  var data = state.restrictions.data; if(!data) return;
  var bf = state.restrictions.blockForm;
  var gf = state.restrictions.gateForm;
  var ctl = data.control || {};
  var html = '<div class="stack">';

  html += '<div class="card"><div class="section-head"><div><h2>Заблоковані версії</h2><div class="hint">повний контроль тексту, заголовка, кнопок і посилання</div></div>' + badge(data.blockedVersions.length + ' блок(ів)', data.blockedVersions.length ? 'warn' : '') + '</div>';
  if(!data.blockedVersions.length) html += '<div class="empty">Жодна версія не заблокована</div>';
  data.blockedVersions.slice().sort(function(a,b){ return String(b.version).localeCompare(String(a.version),undefined,{numeric:true}); }).forEach(function(b){
    var on = b.enabled !== false;
    html += '<div class="block-card' + (on ? '' : ' off') + '"><div class="row between" style="align-items:flex-start"><div style="min-width:0"><div class="row">' + badge(b.version, on ? 'danger' : '') + badge(b.platform === 'ios' ? 'iOS' : 'Android', 'purple') + (on ? badge('активний', 'warn') : badge('вимкнено', '')) + '</div><div style="font-weight:700;margin-top:7px">' + esc(b.title || 'Без заголовка') + '</div><div class="small muted pre" style="margin-top:3px">' + esc((b.reason || '').slice(0, 260)) + (b.reason && b.reason.length > 260 ? '…' : '') + '</div><div class="row small muted" style="margin-top:7px;gap:12px"><span>Telegram: <b>' + (b.showTelegram !== false ? 'увімк.' : 'вимк.') + '</b></span><span>«Пізніше»: <b>' + (b.allowLater ? 'увімк.' : 'вимк.') + '</b></span>' + (b.telegramUrl ? '<span>URL: ' + esc(b.telegramUrl) + '</span>' : '') + '<span>оновлено ' + esc(fmtDate(b.updatedAt || b.blockedAt)) + '</span></div></div><div class="row" style="flex-wrap:nowrap"><button class="btn sm" data-block-edit="' + esc(b.version) + '">Редагувати</button><button class="btn sm ghost" data-block-toggle="' + esc(b.version) + '" data-enabled="' + (on ? '0' : '1') + '">' + (on ? 'Вимкнути' : 'Увімкнути') + '</button><button class="btn sm danger" data-block-delete="' + esc(b.version) + '">Видалити</button></div></div></div>';
  });
  html += '</div>';

  html += '<div class="split-2">';
  html += '<div class="card"><div class="section-head"><div><h2>' + (bf.originalVersion ? ('Редагування блоку ' + esc(bf.originalVersion)) : 'Новий блок версії') + '</h2><div class="hint">Текст замінює стандартне повідомлення повністю</div></div>' + (bf.originalVersion ? '<button class="btn sm ghost" id="blkCancelEdit">Новий блок</button>' : '') + '</div>';
  html += '<div class="stack" style="gap:11px">';
  html += '<div class="grid g2"><div class="field"><label>Версія</label><input type="text" id="blkVersion" placeholder="2.0.0 або 0.9.0" value="' + esc(bf.version) + '"></div><div class="field"><label>Платформа</label><select id="blkPlatform"><option value="android"' + (bf.platform === 'android' ? ' selected' : '') + '>Android</option><option value="ios"' + (bf.platform === 'ios' ? ' selected' : '') + '>iOS-скрипт</option></select></div></div>';
  html += '<div class="field"><label>Пресет</label><div class="row"><select id="blkPresetSel" style="flex:1;min-width:160px"><option value="">— оберіть пресет —</option>';
  data.presets.filter(function(p){ return p.kind === 'block'; }).forEach(function(p){ html += '<option value="' + p.id + '">' + esc(p.name) + (p.builtin ? '' : ' •') + '</option>'; });
  html += '</select><button class="btn sm" id="blkApplyPreset">Застосувати</button><button class="btn sm ghost" id="blkSavePreset">Зберегти як пресет</button><button class="btn sm ghost" id="blkDelPreset">Видалити пресет</button></div></div>';
  html += '<div class="field"><label>Заголовок вікна</label><input type="text" id="blkTitle" placeholder="Напр. Потрібне оновлення" value="' + esc(bf.title) + '"></div>';
  html += '<div class="field"><label>Текст блокування</label><textarea id="blkMessage" rows="5" placeholder="Повний текст для користувача…">' + esc(bf.message) + '</textarea></div>';
  html += '<div class="grid g2"><label class="check"><input type="checkbox" id="blkShowTg"' + (bf.showTelegram ? ' checked' : '') + '><span><b>Кнопка Telegram</b><span>Показувати кнопку каналу</span></span></label><label class="check"><input type="checkbox" id="blkLater"' + (bf.allowLater ? ' checked' : '') + '><span><b>Кнопка «Пізніше»</b><span>Дозволити закрити повідомлення (iOS та новий Android)</span></span></label></div>';
  html += '<div class="field"><label>Telegram URL (порожньо = загальний канал)</label><input type="text" id="blkTgUrl" placeholder="' + esc(gf.tgChannelUrl) + '" value="' + esc(bf.telegramUrl) + '"></div>';
  html += '<label class="check"><input type="checkbox" id="blkEnabled"' + (bf.enabled ? ' checked' : '') + '><span><b>Блок активний</b><span>Зніміть прапорець, щоб зберегти блок вимкненим</span></span></label>';
  html += '<button class="btn primary" id="blkSave">' + (bf.originalVersion ? 'Зберегти зміни' : 'Заблокувати версію') + '</button>';
  html += '</div></div>';

  html += '<div class="card"><div class="section-head"><div><h2>Загальні обмеження</h2><div class="hint">kill switch, мінімальна версія та загальні тексти</div></div></div>';
  html += '<div class="stack" style="gap:11px">';
  html += '<label class="check"><input type="checkbox" id="gateKill"' + (gf.killSwitch ? ' checked' : '') + '><span><b>Сервіс вимкнено (kill switch)</b><span>Блокує роботу всіх користувачів</span></span></label>';
  html += '<div class="field"><label>Мінімальний Android versionCode</label><input type="number" id="gateMinVc" min="1" value="' + esc(gf.minVersionCode) + '"><div class="small muted">0 або 1 = без обмеження. Версії з меншим versionCode отримають екран «Потрібне оновлення».</div></div>';
  html += '<div class="grid g2"><div class="field"><label>Заголовок вікна</label><input type="text" id="gateTitle" placeholder="Напр. Сервіс тимчасово недоступний" value="' + esc(gf.gateTitle) + '"></div><div class="field"><label>Telegram URL</label><input type="text" id="gateTgUrl" value="' + esc(gf.tgChannelUrl) + '"></div></div>';
  html += '<div class="grid g2"><label class="check"><input type="checkbox" id="gateShowTg"' + (gf.showTg ? ' checked' : '') + '><span><b>Показувати Telegram</b><span>Кнопка каналу у вікнах обмежень</span></span></label><label class="check"><input type="checkbox" id="gateLater"' + (gf.allowOutdatedLater ? ' checked' : '') + '><span><b>«Пізніше» для застарілої версії</b><span>Дозволити закрити екран outdated</span></span></label></div>';
  html += '<div class="row"><div class="field" style="flex:1;min-width:180px"><label>Пресет загального тексту</label><select id="gatePresetSel"><option value="">— оберіть пресет —</option>';
  data.presets.filter(function(p){ return p.kind === 'gate'; }).forEach(function(p){ html += '<option value="' + p.id + '">' + esc(p.name) + (p.builtin ? '' : ' •') + '</option>'; });
  html += '</select></div><div class="field" style="width:170px"><label>Куди застосувати</label><select id="gatePresetTarget"><option value="kill">Kill switch</option><option value="outdated">Застаріла версія</option></select></div><button class="btn sm" id="gateApplyPreset" style="align-self:end">Застосувати</button><button class="btn sm ghost" id="gateSavePreset" style="align-self:end">Зберегти як пресет</button></div>';
  html += '<div class="field"><label>Текст для kill switch</label><textarea id="gateKillMsg" rows="3">' + esc(gf.killMessage) + '</textarea></div>';
  html += '<div class="field"><label>Текст для застарілої версії</label><textarea id="gateOutdatedMsg" rows="3">' + esc(gf.outdatedMessage) + '</textarea></div>';
  html += '<button class="btn primary" id="gateSave">Зберегти загальні налаштування</button>';
  html += '</div></div></div>';

  html += '<div class="card"><div class="section-head"><div><h2>Історія версій</h2><div class="hint">використання версій користувачами; можна швидко заблокувати</div></div></div>';
  if(!data.versions || !data.versions.length) html += '<div class="empty">Немає даних про версії</div>';
  else {
    html += '<div class="table-wrap"><table><thead><tr><th>Версія</th><th>Платформа</th><th>Користувачі</th><th>Відповіді</th><th>Помилки</th><th>Останній раз</th><th>Стан</th><th></th></tr></thead><tbody>';
    data.versions.forEach(function(v){
      html += '<tr><td><b>' + esc(v.version) + '</b></td><td>' + badge(v.platform === 'ios' ? 'iOS' : (v.platform === 'mixed' ? 'змішана' : 'Android'), 'purple') + '</td><td>' + numFmt(v.installs) + '</td><td>' + numFmt(v.answers) + '</td><td>' + numFmt(v.errors) + '</td><td class="small nowrap">' + esc(v.lastSeen) + '</td><td>' + (v.blocked ? badge('заблоковано', 'danger') : badge('активна', 'ok')) + '</td><td><button class="btn sm" data-block-from-version="' + esc(v.version) + '" data-platform="' + esc(v.platform === 'ios' ? 'ios' : 'android') + '">' + (v.blocked ? 'Редагувати блок' : 'Заблокувати') + '</button></td></tr>';
    });
    html += '</tbody></table></div>';
  }
  html += '</div></div>';
  $('#view').innerHTML = html;
  bindRestrictionsEvents();
}
function bindRestrictionsEvents(){
  var data = state.restrictions.data;
  function syncBlock(){
    var b = state.restrictions.blockForm;
    b.version = $('#blkVersion').value.trim();
    b.platform = $('#blkPlatform').value;
    b.title = $('#blkTitle').value;
    b.message = $('#blkMessage').value;
    b.showTelegram = $('#blkShowTg').checked;
    b.allowLater = $('#blkLater').checked;
    b.telegramUrl = $('#blkTgUrl').value.trim();
    b.enabled = $('#blkEnabled').checked;
  }
  function syncGate(){
    var g = state.restrictions.gateForm;
    g.killSwitch = $('#gateKill').checked;
    g.minVersionCode = parseInt($('#gateMinVc').value, 10) || 1;
    g.gateTitle = $('#gateTitle').value;
    g.tgChannelUrl = $('#gateTgUrl').value.trim();
    g.showTg = $('#gateShowTg').checked;
    g.allowOutdatedLater = $('#gateLater').checked;
    g.killMessage = $('#gateKillMsg').value;
    g.outdatedMessage = $('#gateOutdatedMsg').value;
  }
  var ap = $('#blkApplyPreset');
  if(ap) ap.addEventListener('click', function(){
    var pid = parseInt($('#blkPresetSel').value, 10) || 0;
    var p = data.presets.filter(function(x){ return x.id === pid; })[0];
    if(!p){ toast('Оберіть пресет', 'err'); return; }
    var ver = $('#blkVersion').value.trim() || 'X';
    $('#blkTitle').value = (p.title || '').replace(/\{version\}/g, ver);
    $('#blkMessage').value = (p.body || '').replace(/\{version\}/g, ver);
    syncBlock();
    toast('Пресет застосовано: ' + p.name, 'ok');
  });
  var blkSavePreset = $('#blkSavePreset');
  if(blkSavePreset) blkSavePreset.addEventListener('click', function(){
    syncBlock();
    var b = state.restrictions.blockForm;
    var name = (window.prompt('Назва пресета для блокування:', '') || '').trim();
    if(!name) return;
    api('/api/admin/control', { json: { action: 'save_preset', preset: { kind: 'block', name: name, title: b.title || '', body: b.message || '' } } }).then(function(){
      toast('Пресет блокування збережено', 'ok');
      return api('/api/admin/restrictions');
    }).then(function(d){ state.restrictions.data = d; paintRestrictions(); }).catch(function(e){ toast(e.message, 'err'); });
  });
  var blkDelPreset = $('#blkDelPreset');
  if(blkDelPreset) blkDelPreset.addEventListener('click', function(){
    var pid = parseInt($('#blkPresetSel').value, 10) || 0;
    var p = data.presets.filter(function(x){ return x.id === pid; })[0];
    if(!p){ toast('Оберіть пресет для видалення', 'err'); return; }
    if(p.builtin){ toast('Вбудований пресет не можна видалити', 'err'); return; }
    if(!confirm('Видалити пресет «' + p.name + '»?')) return;
    api('/api/admin/control', { json: { action: 'delete_preset', id: pid } }).then(function(){
      toast('Пресет видалено', 'ok');
      return api('/api/admin/restrictions');
    }).then(function(d){ state.restrictions.data = d; paintRestrictions(); }).catch(function(e){ toast(e.message, 'err'); });
  });
  var cancelEdit = $('#blkCancelEdit');
  if(cancelEdit) cancelEdit.addEventListener('click', function(){ state.restrictions.blockForm = emptyBlockForm('android'); paintRestrictions(); });
  var saveBlk = $('#blkSave');
  if(saveBlk) saveBlk.addEventListener('click', function(){
    syncBlock();
    var b = state.restrictions.blockForm;
    if(!b.version){ toast('Вкажіть версію', 'err'); return; }
    if(saveBlk.disabled) return;
    var oldLabel = saveBlk.textContent;
    saveBlk.disabled = true; saveBlk.textContent = 'Зберігаю…';
    api('/api/admin/control', { json: {
      action: 'save_block', version: b.version, originalVersion: b.originalVersion || '', platform: b.platform,
      title: b.title, message: b.message, showTelegram: b.showTelegram, allowLater: b.allowLater,
      telegramUrl: b.telegramUrl, enabled: b.enabled
    } }).then(function(){
      toast('Блок збережено', 'ok');
      state.restrictions.blockForm = emptyBlockForm(b.platform);
      return api('/api/admin/restrictions');
    }).then(function(d){ state.restrictions.data = d; paintRestrictions(); }).catch(function(e){ saveBlk.disabled = false; saveBlk.textContent = oldLabel; toast(e.message, 'err'); });
  });
  var gs = $('#gateSave');
  if(gs) gs.addEventListener('click', function(){
    syncGate();
    var g = state.restrictions.gateForm;
    if(gs.disabled) return;
    var oldLabel = gs.textContent;
    gs.disabled = true; gs.textContent = 'Зберігаю…';
    api('/api/admin/control', { json: {
      action: 'set_gate_settings', killSwitch: g.killSwitch, minVersionCode: g.minVersionCode,
      gateTitle: g.gateTitle, showTg: g.showTg, allowOutdatedLater: g.allowOutdatedLater,
      tgChannelUrl: g.tgChannelUrl, killMessage: g.killMessage, outdatedMessage: g.outdatedMessage
    } }).then(function(){
      toast('Загальні обмеження збережено', 'ok');
      return api('/api/admin/restrictions');
    }).then(function(d){ state.restrictions.data = d; state.restrictions.gateForm = emptyGateForm(d.control); paintRestrictions(); }).catch(function(e){ gs.disabled = false; gs.textContent = oldLabel; toast(e.message, 'err'); });
  });
  var gap = $('#gateApplyPreset');
  if(gap) gap.addEventListener('click', function(){
    var pid = parseInt($('#gatePresetSel').value, 10) || 0;
    var p = data.presets.filter(function(x){ return x.id === pid; })[0];
    if(!p){ toast('Оберіть пресет', 'err'); return; }
    if($('#gatePresetTarget').value === 'kill'){ $('#gateKillMsg').value = p.body || ''; if(!$('#gateTitle').value) $('#gateTitle').value = p.title || ''; }
    else { $('#gateOutdatedMsg').value = p.body || ''; if(!$('#gateTitle').value) $('#gateTitle').value = p.title || ''; }
    syncGate();
    toast('Пресет застосовано: ' + p.name, 'ok');
  });
  var gsp = $('#gateSavePreset');
  if(gsp) gsp.addEventListener('click', function(){
    syncGate();
    var g = state.restrictions.gateForm;
    var target = $('#gatePresetTarget').value;
    var name = (window.prompt('Назва пресета:', '') || '').trim();
    if(!name) return;
    api('/api/admin/control', { json: { action: 'save_preset', preset: { kind: 'gate', name: name, title: g.gateTitle || '', body: target === 'kill' ? (g.killMessage || '') : (g.outdatedMessage || '') } } }).then(function(){
      toast('Пресет збережено', 'ok');
      return api('/api/admin/restrictions');
    }).then(function(d){ state.restrictions.data = d; paintRestrictions(); }).catch(function(e){ toast(e.message, 'err'); });
  });
  $$('[data-block-edit]').forEach(function(b){ b.addEventListener('click', function(){
    var ver = b.getAttribute('data-block-edit');
    var blk = data.blockedVersions.filter(function(x){ return x.version === ver; })[0]; if(!blk) return;
    state.restrictions.blockForm = { originalVersion: blk.version, version: blk.version, platform: blk.platform === 'ios' ? 'ios' : 'android', title: blk.title || '', message: blk.reason || '', showTelegram: blk.showTelegram !== false, allowLater: !!blk.allowLater, telegramUrl: blk.telegramUrl || '', enabled: blk.enabled !== false };
    paintRestrictions();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }); });
  $$('[data-block-from-version]').forEach(function(b){ b.addEventListener('click', function(){
    var ver = b.getAttribute('data-block-from-version');
    var blk = data.blockedVersions.filter(function(x){ return x.version === ver; })[0];
    if(blk){
      state.restrictions.blockForm = { originalVersion: blk.version, version: blk.version, platform: blk.platform === 'ios' ? 'ios' : 'android', title: blk.title || '', message: blk.reason || '', showTelegram: blk.showTelegram !== false, allowLater: !!blk.allowLater, telegramUrl: blk.telegramUrl || '', enabled: blk.enabled !== false };
      paintRestrictions();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    state.restrictions.blockForm = emptyBlockForm(b.getAttribute('data-platform') || 'android');
    state.restrictions.blockForm.version = ver;
    paintRestrictions();
    var el = $('#blkVersion'); if(el){ el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); }
  }); });
  $$('[data-block-toggle]').forEach(function(b){ b.addEventListener('click', function(){
    api('/api/admin/control', { json: { action: 'toggle_block', version: b.getAttribute('data-block-toggle'), enabled: b.getAttribute('data-enabled') === '1' } }).then(function(){ return api('/api/admin/restrictions'); }).then(function(d){ state.restrictions.data = d; paintRestrictions(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  $$('[data-block-delete]').forEach(function(b){ b.addEventListener('click', function(){
    var ver = b.getAttribute('data-block-delete');
    if(!confirm('Видалити блок версії ' + ver + '?')) return;
    api('/api/admin/control', { json: { action: 'delete_block', version: ver } }).then(function(){ toast('Блок видалено', 'ok'); return api('/api/admin/restrictions'); }).then(function(d){ state.restrictions.data = d; paintRestrictions(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
}

/* ================= PROMOS ================= */
function promoDisplay(norm){
  var n = String(norm || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if(!n) return '';
  if(n.indexOf('SOLVER') === 0) n = n.slice(6);
  var parts = n.match(/.{1,4}/g) || [];
  return 'SOLVER' + (parts.length ? '-' + parts.join('-') : '');
}
function promoDaysLeft(until){
  var ms = (Number(until) || 0) - Date.now();
  if(ms <= 0) return 0;
  return Math.max(1, Math.ceil(ms / 86400000));
}
function promoLimitText(limit, schedule, totalLimit){
  var bits = [];
  var sched = String(schedule || '').trim();
  if(sched){
    bits.push(sched.split(',').map(function(part){
      var m = /^(\d+)x(\d+)$/.exec(part.trim());
      return m ? (m[1] + '/день×' + m[2] + 'д') : part.trim();
    }).join(' → '));
  } else if(Number(limit) > 0){
    bits.push(Number(limit) + '/день');
  } else {
    bits.push('без денного ліміту');
  }
  if(Number(totalLimit) > 0) bits.push('всього до ' + Number(totalLimit));
  return bits.join(' · ');
}
function loadPromos(){
  var seq = beginLoad('promos');
  return api('/api/admin/promos').then(function(d){
    if(!isCurrentLoad('promos', seq)) return;
    state.promos.data = d;
    paintPromos();
  }).catch(function(e){ failLoad('promos', seq, e); });
}
function paintPromos(){
  var pm = state.promos, d = pm.data; if(!d) return;
  var st = d.stats || {};
  var codes = d.codes || [];
  var ents = d.entitlements || [];
  var providers = d.providers || [];
  var settings = d.settings || {};
  var usage = d.usage || {};
  var ut = usage.totals || {};
  var html = '<div class="stack">';
  if(pm.lastCreated && pm.lastCreated.length){
    html += '<div class="card" style="border-color:rgba(52,211,153,.4)"><div class="section-head"><div><h2>Щойно додані коди <span class="muted small">(' + pm.lastCreated.length + ')</span></h2><div class="hint">Скопіюйте або надішліть переможцям. Кожен код одноразовий.</div></div><div class="row"><button class="btn sm primary" id="pmCopyCreated">Копіювати всі</button><button class="btn sm ghost" id="pmDismissCreated">Сховати</button></div></div><textarea id="pmCreatedText" readonly style="min-height:110px">' + esc(pm.lastCreated.join('\n')) + '</textarea></div>';
  }
  html += '<div class="grid g5">' +
    kpi('Усього кодів', numFmt(st.total || 0), 'типово 30 днів преміуму') +
    kpi('Вільні', numFmt(st.unused || 0), 'можна активувати') +
    kpi('Використані', numFmt(st.used || 0), 'активовані · не скасовані') +
    kpi('Скасовані', numFmt(st.revoked || 0), 'не діють') +
    kpi('Активний преміум', numFmt(st.activePremium || 0), 'зараз діє') +
  '</div>';
  html += '<div class="grid g5">' +
    kpi('Запитів сьогодні', numFmt(st.requestsToday || 0), 'усього ' + numFmt(st.requestsTotal || 0)) +
    kpi('Користувачів сьогодні', numFmt(st.activeUsersToday || 0), 'преміум-відповіді') +
    kpi('Глобальний ліміт', (settings.globalDailyLimit > 0 ? numFmt(st.globalToday || 0) + ' / ' + numFmt(settings.globalDailyLimit) : 'без ліміту'), 'оновлюється опівночі за Києвом') +
    kpi('Токенів усього', numFmt(st.tokensTotal || 0), 'вхід + вихід') +
    kpi('Помилок', numFmt(ut.errors || 0), 'успішних ' + numFmt(ut.success || 0)) +
  '</div>';

  /* ---- premium providers ---- */
  html += '<div class="card"><div class="section-head"><div><h2>Провайдери преміум-маршруту <span class="muted small">(' + providers.length + ')</span></h2><div class="hint">OpenAI-сумісні API (base URL + модель + ключ). Перебираються за пріоритетом (менше = раніше); після помилок тимчасово ставляться на паузу.</div></div><div class="row"><button class="btn sm primary" id="pmAddProvider">Додати провайдера</button></div></div>';
  if(!providers.length) html += '<div class="empty">Провайдерів ще немає — преміум працює через старий пул (якщо він увімкнений нижче)</div>';
  else providers.forEach(function(p){
    var now = Date.now();
    var bits = [];
    if(p.lastUsedTs) bits.push('останній раз ' + ago(p.lastUsedTs));
    bits.push('OK: ' + numFmt(p.successCount || 0));
    bits.push('помилок: ' + numFmt(p.errorCount || 0));
    if(((p.tokensIn || 0) + (p.tokensOut || 0)) > 0) bits.push('токенів: ' + numFmt((p.tokensIn || 0) + (p.tokensOut || 0)));
    html += '<div class="list-item"><div class="row between"><div style="min-width:0;flex:1">' +
      '<b>' + esc(p.name || ('Провайдер #' + p.id)) + '</b> ' +
      (p.enabled ? badge('увімкнено', 'ok') : badge('вимкнено', 'danger')) +
      (p.vision ? ' ' + badge('vision', 'info') : ' ' + badge('без зображень', '')) +
      ' ' + badge('пріоритет ' + (p.priority || 0), 'purple') +
      (p.cooldownUntil > now ? ' ' + badge('пауза до ' + fmtClock(p.cooldownUntil), 'warn') : '') +
      '<div class="small muted mono" style="margin-top:3px;overflow-wrap:anywhere">' + esc(p.baseUrl || '') + ' · ' + esc(p.model || '') + ' · ключ ' + esc(p.apiKeyMasked || '—') + '</div>' +
      '<div class="small muted" style="margin-top:3px">' + esc(bits.join(' · ')) + (p.lastOkTs ? ' · відповів ' + esc(ago(p.lastOkTs)) : '') + '</div>' +
      (p.lastError ? '<div class="small" style="margin-top:3px;color:#fda4af;overflow-wrap:anywhere">Остання помилка: ' + esc(p.lastError) + '</div>' : '') +
      '</div><div class="row" style="flex-wrap:wrap;justify-content:flex-end">' +
      '<button class="btn sm" data-pm-prov-test="' + p.id + '">Перевірити</button>' +
      '<button class="btn sm" data-pm-prov-edit="' + p.id + '">Редагувати</button>' +
      '<button class="btn sm ghost" data-pm-prov-toggle="' + p.id + '">' + (p.enabled ? 'Вимкнути' : 'Увімкнути') + '</button>' +
      '<button class="btn sm danger" data-pm-prov-del="' + p.id + '">Видалити</button>' +
      '</div></div></div>';
  });
  html += '<hr class="sep"><div id="pmProviderForm"><h3 id="pmProvFormTitle">Новий провайдер</h3><div class="hint">Base URL має починатися з https://; можна вказувати як api.example.com/v1, так і повний шлях до /chat/completions.</div>';
  html += '<div class="filters" style="margin-top:10px">' +
    '<div class="field f3"><label>Назва</label><input type="text" id="pmProvName" placeholder="Напр. DeepSeek Pool" maxlength="80"></div>' +
    '<div class="field f6"><label>Base URL (https)</label><input type="text" id="pmProvBase" placeholder="https://api.example.com/v1" maxlength="300"></div>' +
    '<div class="field f3"><label>Модель</label><input type="text" id="pmProvModel" placeholder="deepseek-chat" maxlength="160"></div>' +
    '<div class="field f6"><label>API-ключ</label><input type="password" id="pmProvKey" placeholder="sk-..." maxlength="500" autocomplete="off"></div>' +
    '<div class="field f3"><label>Пріоритет (менше — раніше)</label><input type="number" id="pmProvPriority" min="0" max="10000" value="100"></div>' +
  '</div>';
  html += '<div class="row" style="margin-top:10px">' +
    '<label class="check" style="flex:1"><input type="checkbox" id="pmProvVision" checked><span><b>Vision</b><span>модель приймає зображення (скріншоти)</span></span></label>' +
    '<label class="check" style="flex:1"><input type="checkbox" id="pmProvEnabled" checked><span><b>Увімкнено</b><span>використовувати в ланцюжку</span></span></label>' +
  '</div>';
  html += '<div class="row" style="margin-top:10px"><button class="btn sm primary" id="pmProvSave">Зберегти провайдера</button><button class="btn sm ghost" id="pmProvReset">Очистити форму</button><span class="small muted">Ключ зберігається на сервері й у панелі показується лише замаскованим.</span></div>';
  html += '</div></div>';

  /* ---- settings + manual grant ---- */
  html += '<div class="grid g2">';
  html += '<div class="card"><h2>Глобальні ліміти й запасний пул</h2><div class="hint">Денний ліміт запитів на весь преміум-маршрут (0 = без ліміту) і старий серверний пул як запасний варіант.</div>';
  html += '<div class="filters" style="margin-top:10px"><div class="field f4"><label>Глобальний ліміт / день</label><input type="number" id="pmGlobalLimit" min="0" max="100000" value="' + (Number(settings.globalDailyLimit) || 0) + '"></div><div class="field f6"><label>Сьогодні використано</label><div style="padding:8px 0">' + numFmt(st.globalToday || 0) + (settings.globalDailyLimit > 0 ? ' / ' + numFmt(settings.globalDailyLimit) : ' · без ліміту') + '</div></div></div>';
  html += '<label class="check" style="margin-top:10px"><input type="checkbox" id="pmLegacyFallback"' + (settings.legacyFallback !== false ? ' checked' : '') + '><span><b>Старий пул як запасний</b><span>Якщо кастомні провайдери не відповіли, пробувати ключі з llm_keys</span></span></label>';
  html += '<div class="row" style="margin-top:10px"><button class="btn sm primary" id="pmSaveSettings">Зберегти налаштування</button></div></div>';
  html += '<div class="card"><h2>Видати преміум вручну</h2><div class="hint">Без промокоду — для конкретного install_id (наприклад, переможцю вручну). Дні додаються до поточного терміну.</div>';
  html += '<div class="filters" style="margin-top:10px"><div class="field f6"><label>install_id</label><input type="text" id="pmGrantInstall" placeholder="UUID встановлення" maxlength="80"></div><div class="field f3"><label>Днів</label><input type="number" id="pmGrantDays" min="1" max="3650" value="30"></div><div class="field f3"><label>Ліміт / день</label><input type="number" id="pmGrantLimit" min="0" max="100000" value="0"></div></div>';
  html += '<div class="row" style="margin-top:10px"><button class="btn sm primary" id="pmGrant">Видати преміум</button></div></div>';
  html += '</div>';

  /* ---- create / import ---- */
  html += '<div class="grid g2">';
  html += '<div class="card"><h2>Створити коди</h2><div class="hint">Згенерувати нові одноразові коди формату SOLVER-XXXX-XXXX-XXXX. Ліміт 0 = без денного обмеження.</div>';
  html += '<div class="filters" style="margin-top:10px"><div class="field f4"><label>Мітка (необовʼязково)</label><input type="text" id="pmGenLabel" placeholder="Напр. Telegram giveaway"></div><div class="field f2"><label>Кількість</label><input type="number" id="pmGenCount" min="1" max="100" value="10"></div><div class="field f3"><label>Днів</label><input type="number" id="pmGenDays" min="1" max="3650" value="30"></div><div class="field f3"><label>Ліміт / день</label><input type="number" id="pmGenLimit" min="0" max="100000" value="50"></div></div>';
  html += '<div class="row" style="margin-top:10px"><button class="btn sm primary" id="pmGenerate">Створити коди</button></div></div>';

  html += '<div class="card"><h2>Імпортувати свої коди</h2><div class="hint">Один код у рядку або через кому. Префікс SOLVER і дефіси додаються автоматично.</div>';
  html += '<div class="filters" style="margin-top:10px"><div class="field f6"><label>Мітка</label><input type="text" id="pmImpLabel" placeholder="Напр. Ручні коди"></div><div class="field f3"><label>Днів</label><input type="number" id="pmImpDays" min="1" max="3650" value="30"></div><div class="field f3"><label>Ліміт / день</label><input type="number" id="pmImpLimit" min="0" max="100000" value="50"></div></div>';
  html += '<div class="field" style="margin-top:10px"><label>Коди</label><textarea id="pmImportText" placeholder="SOLVER-ABCD-EFGH-JKLM&#10;SOLVER-NPQR-STUV-WXYZ" style="min-height:78px"></textarea></div>';
  html += '<div class="row" style="margin-top:10px"><button class="btn sm" id="pmImport">Імпортувати</button></div></div>';
  html += '</div>';

  /* ---- active entitlements ---- */
  html += '<div class="card"><div class="section-head"><div><h2>Активні преміуми <span class="muted small">(' + ents.length + ')</span></h2><div class="hint">Привʼязка до install_id пристрою. Завершення прибирає доступ одразу.</div></div></div>';
  if(!ents.length) html += '<div class="empty">Ще ніхто не активував преміум</div>';
  else ents.forEach(function(e){
    var left = promoDaysLeft(e.premiumUntil);
    var lim = (e.dailyLimit > 0 ? (numFmt(e.usedToday || 0) + ' / ' + numFmt(e.dailyLimit) + ' за сьогодні') : (numFmt(e.usedToday || 0) + ' за сьогодні · без ліміту')) + (e.totalLimit > 0 ? (' · загальний ліміт ' + numFmt(e.totalLimit)) : '');
    html += '<div class="list-item"><div class="row between"><div><b class="mono">' + esc(String(e.installId || '').slice(0, 18)) + '…</b> ' + (left > 0 ? badge('активний · ще ' + left + ' дн.', 'ok') : badge('завершився', '')) + '<div class="small muted" style="margin-top:3px">до ' + esc(fmtDate(e.premiumUntil)) + ' · джерело: ' + esc(e.source || 'promo') + (e.codeNorm ? ' · код ' + esc(promoDisplay(e.codeNorm)) : '') + ' · ' + esc(lim) + ' · усього ' + numFmt(e.requestsTotal || 0) + '</div><div class="small muted mono">' + esc(e.installId || '') + '</div></div><div class="row" style="flex-wrap:nowrap"><button class="btn sm ghost" data-pm-copy="' + esc(e.installId || '') + '">Копіювати ID</button>' + (left > 0 ? '<button class="btn sm danger" data-pm-end="' + esc(e.installId || '') + '">Завершити</button>' : '') + '</div></div></div>';
  });
  html += '</div>';

  /* ---- usage ---- */
  var daily = usage.daily || [];
  var insts = usage.installs || [];
  html += '<div class="card"><div class="section-head"><div><h2>Використання преміуму</h2><div class="hint">Серверні відповіді за київськими днями (останні 30 днів) і активність по встановленнях.</div></div></div>';
  if(!daily.length && !insts.length) html += '<div class="empty">Ще не було преміум-запитів</div>';
  else {
    if(daily.length){
      html += '<div class="table-wrap" style="margin-top:8px"><table class="table-compact"><thead><tr><th>День</th><th>Запитів</th><th>Успішно</th><th>Помилок</th><th>Токенів</th><th>Користувачів</th></tr></thead><tbody>';
      daily.slice(0, 14).forEach(function(r){
        html += '<tr><td class="mono">' + esc(r.day || '') + '</td><td>' + numFmt(r.requests) + '</td><td>' + numFmt(r.success) + '</td><td>' + numFmt(r.errors) + '</td><td>' + numFmt(r.tokens) + '</td><td>' + numFmt(r.users) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
    if(insts.length){
      html += '<h3 style="margin-top:14px">За встановленнями <span class="muted small">(' + insts.length + ')</span></h3><div class="table-wrap"><table class="table-compact"><thead><tr><th>Встановлення</th><th>Код</th><th>Сьогодні</th><th>Усього</th><th>Успішно / помилок</th><th>Токенів</th><th>Сер. час</th><th>Останній запит</th><th>Останній провайдер</th></tr></thead><tbody>';
      insts.slice(0, 50).forEach(function(r){
        var code = r.codeNorm ? promoDisplay(r.codeNorm) : '—';
        var prov = (r.lastProvider || '') + (r.lastModel ? ' · ' + r.lastModel : '');
        html += '<tr><td class="mono" title="' + esc(r.installId || '') + '">' + esc(String(r.installId || '').slice(0, 12)) + '…</td><td class="mono">' + esc(code) + '</td><td>' + numFmt(r.requestsToday) + '</td><td>' + numFmt(r.requests) + '</td><td>' + numFmt(r.success) + ' / ' + numFmt(r.errors) + '</td><td>' + numFmt(r.tokens) + '</td><td>' + esc(fmtDur(r.avgMs)) + '</td><td>' + esc(fmtDate(r.lastTs)) + '</td><td class="small">' + esc(prov || '—') + '</td></tr>';
      });
      html += '</tbody></table></div>';
      if(insts.length > 50) html += '<div class="small muted" style="margin-top:6px">Показано перші 50 із ' + insts.length + '.</div>';
    }
  }
  html += '</div>';

  /* ---- codes ---- */
  var unusedCodes = codes.filter(function(c){ return !c.usedBy && !c.revoked; }).map(function(c){ return c.code; });
  html += '<div class="card"><div class="section-head"><div><h2>Усі коди <span class="muted small">(' + codes.length + ')</span></h2><div class="hint">Нові зверху. Використаний код не можна активувати повторно. Ліміт змінюється кнопкою «Ліміт».</div></div><div class="row"><button class="btn sm" id="pmCopyUnused"' + (unusedCodes.length ? '' : ' disabled') + '>Копіювати вільні (' + unusedCodes.length + ')</button></div></div>';
  if(!codes.length) html += '<div class="empty">Кодів ще немає</div>';
  else {
    html += '<div class="stack" style="gap:8px">';
    codes.forEach(function(c){
      var status = c.revoked ? badge('скасовано', 'danger') : (c.usedBy ? badge('використано', 'info') : badge('вільний', 'ok'));
      var limitText = promoLimitText(c.dailyLimit, c.dailyLimitSchedule, c.totalLimit);
      var todayText = (c.usedToday || 0) > 0 ? ' · сьогодні ' + numFmt(c.usedToday) : '';
      html += '<div class="list-item"' + (c.revoked || c.usedBy ? ' style="opacity:.82"' : '') + '><div class="row between"><div><b class="mono">' + esc(c.code) + '</b> ' + status + (c.label ? ' ' + badge(c.label, 'purple') : '') + ((c.usedToday || 0) > 0 ? ' ' + badge('сьогодні ' + numFmt(c.usedToday), 'warn') : '') + '<div class="small muted" style="margin-top:3px">' + c.durationDays + ' дн. · ліміт ' + esc(limitText) + todayText + ' · створено ' + esc(fmtDate(c.createdAt)) + (c.usedAt ? ' · використано ' + esc(fmtDate(c.usedAt)) : '') + (c.usedBy ? ' · ID ' + esc(String(c.usedBy).slice(0, 14)) + '…' : '') + '</div></div><div class="row" style="flex-wrap:wrap;justify-content:flex-end"><button class="btn sm ghost" data-pm-copy="' + esc(c.code) + '">Копіювати</button><button class="btn sm" data-pm-limit="' + c.id + '" data-pm-limit-cur="' + (Number(c.dailyLimit) || 0) + '">Ліміт</button>' + (c.revoked ? '<button class="btn sm" data-pm-restore="' + c.id + '">Відновити</button>' : '<button class="btn sm danger" data-pm-revoke="' + c.id + '">Скасувати</button>') + '</div></div></div>';
    });
    html += '</div>';
    if(codes.length >= 1000) html += '<div class="small muted" style="margin-top:8px">Показано останні 1000 кодів.</div>';
  }
  html += '</div>';
  html += '</div>';
  $('#view').innerHTML = html;

  var createdText = $('#pmCreatedText');
  var copyCreated = $('#pmCopyCreated');
  if(copyCreated) copyCreated.addEventListener('click', function(){ copyText((state.promos.lastCreated || []).join('\n')); });
  var dismissCreated = $('#pmDismissCreated');
  if(dismissCreated) dismissCreated.addEventListener('click', function(){ state.promos.lastCreated = []; paintPromos(); });
  var copyUnused = $('#pmCopyUnused');
  if(copyUnused) copyUnused.addEventListener('click', function(){ copyText(unusedCodes.join('\n')); });

  /* providers handlers */
  function resetProviderForm(){
    pm.editingProviderId = 0;
    var t = $('#pmProvFormTitle'); if(t) t.textContent = 'Новий провайдер';
    ['pmProvName','pmProvBase','pmProvModel','pmProvKey'].forEach(function(id){ var el = $('#' + id); if(el) el.value = ''; });
    var pr = $('#pmProvPriority'); if(pr) pr.value = '100';
    var v = $('#pmProvVision'); if(v) v.checked = true;
    var en = $('#pmProvEnabled'); if(en) en.checked = true;
    var k = $('#pmProvKey'); if(k) k.placeholder = 'sk-...';
  }
  var addProvBtn = $('#pmAddProvider');
  if(addProvBtn) addProvBtn.addEventListener('click', function(){
    resetProviderForm();
    var box = $('#pmProviderForm'); if(box && box.scrollIntoView) box.scrollIntoView({behavior:'smooth', block:'center'});
    var n = $('#pmProvName'); if(n) { try { n.focus(); } catch(e){} }
  });
  var provReset = $('#pmProvReset');
  if(provReset) provReset.addEventListener('click', resetProviderForm);
  $$('[data-pm-prov-edit]').forEach(function(b){ b.addEventListener('click', function(){
    var id = Number(b.getAttribute('data-pm-prov-edit'));
    var p = providers.filter(function(x){ return x.id === id; })[0]; if(!p) return;
    pm.editingProviderId = id;
    $('#pmProvName').value = p.name || '';
    $('#pmProvBase').value = p.baseUrl || '';
    $('#pmProvModel').value = p.model || '';
    $('#pmProvKey').value = '';
    $('#pmProvKey').placeholder = 'Порожньо — залишити поточний (' + (p.apiKeyMasked || '') + ')';
    $('#pmProvPriority').value = String(p.priority == null ? 100 : p.priority);
    $('#pmProvVision').checked = !!p.vision;
    $('#pmProvEnabled').checked = !!p.enabled;
    var t = $('#pmProvFormTitle'); if(t) t.textContent = 'Редагувати провайдера #' + p.id;
    var box = $('#pmProviderForm'); if(box && box.scrollIntoView) box.scrollIntoView({behavior:'smooth', block:'center'});
  }); });
  var provSave = $('#pmProvSave');
  if(provSave) provSave.addEventListener('click', function(){
    var base = ($('#pmProvBase').value || '').trim();
    var model = ($('#pmProvModel').value || '').trim();
    if(!base){ toast('Вкажіть Base URL', 'err'); return; }
    if(!model){ toast('Вкажіть ID моделі', 'err'); return; }
    var prio = parseInt($('#pmProvPriority').value, 10);
    if(!isFinite(prio) || prio < 0) prio = 100;
    var payload = {
      action: 'save_provider',
      name: ($('#pmProvName').value || '').trim(),
      baseUrl: base,
      model: model,
      apiKey: ($('#pmProvKey').value || '').trim(),
      priority: prio,
      vision: !!$('#pmProvVision').checked,
      enabled: !!$('#pmProvEnabled').checked
    };
    if(pm.editingProviderId) payload.id = pm.editingProviderId;
    provSave.disabled = true; provSave.textContent = 'Зберігаю…';
    api('/api/admin/promos', { json: payload }).then(function(){
      toast('Провайдера збережено', 'ok');
      pm.editingProviderId = 0;
      loadPromos();
    }).catch(function(e){ provSave.disabled = false; provSave.textContent = 'Зберегти провайдера'; toast(e.message, 'err'); });
  });
  $$('[data-pm-prov-toggle]').forEach(function(b){ b.addEventListener('click', function(){
    var id = Number(b.getAttribute('data-pm-prov-toggle'));
    var p = providers.filter(function(x){ return x.id === id; })[0]; if(!p) return;
    b.disabled = true;
    api('/api/admin/promos', { json: { action: 'save_provider', id: id, enabled: !p.enabled } }).then(function(){
      toast(p.enabled ? 'Провайдера вимкнено' : 'Провайдера увімкнено', 'ok');
      loadPromos();
    }).catch(function(e){ b.disabled = false; toast(e.message, 'err'); });
  }); });
  $$('[data-pm-prov-del]').forEach(function(b){ b.addEventListener('click', function(){
    var id = Number(b.getAttribute('data-pm-prov-del'));
    if(!confirm('Видалити цього провайдера разом із ключем?')) return;
    b.disabled = true;
    api('/api/admin/promos', { json: { action: 'delete_provider', id: id } }).then(function(){
      toast('Провайдера видалено', 'ok');
      if(pm.editingProviderId === id) pm.editingProviderId = 0;
      loadPromos();
    }).catch(function(e){ b.disabled = false; toast(e.message, 'err'); });
  }); });
  $$('[data-pm-prov-test]').forEach(function(b){ b.addEventListener('click', function(){
    var id = Number(b.getAttribute('data-pm-prov-test'));
    b.disabled = true; var old = b.textContent; b.textContent = 'Перевіряю…';
    api('/api/admin/promos', { json: { action: 'test_provider', id: id } }).then(function(res){
      if(res && res.ok) toast('Провайдер відповів за ' + (Number(res.ms) || 0) + ' мс', 'ok');
      else toast('Помилка: ' + ((res && res.error) || 'немає відповіді'), 'err');
      b.disabled = false; b.textContent = old;
    }).catch(function(e){ b.disabled = false; b.textContent = old; toast(e.message, 'err'); });
  }); });

  /* settings handler */
  var saveSettings = $('#pmSaveSettings');
  if(saveSettings) saveSettings.addEventListener('click', function(){
    var gl = parseInt($('#pmGlobalLimit').value, 10);
    if(!isFinite(gl) || gl < 0) gl = 0;
    saveSettings.disabled = true; saveSettings.textContent = 'Зберігаю…';
    api('/api/admin/promos', { json: { action: 'set_settings', globalDailyLimit: gl, legacyFallback: !!$('#pmLegacyFallback').checked } }).then(function(){
      toast('Налаштування збережено', 'ok');
      loadPromos();
    }).catch(function(e){ saveSettings.disabled = false; saveSettings.textContent = 'Зберегти налаштування'; toast(e.message, 'err'); });
  });
  var grantBtn = $('#pmGrant');
  if(grantBtn) grantBtn.addEventListener('click', function(){
    var iid = ($('#pmGrantInstall').value || '').trim();
    if(iid.length < 6){ toast('Вкажіть install_id', 'err'); return; }
    var gd = parseInt($('#pmGrantDays').value, 10) || 30;
    var glmt = parseInt($('#pmGrantLimit').value, 10);
    if(!isFinite(glmt) || glmt < 0) glmt = 0;
    grantBtn.disabled = true; grantBtn.textContent = 'Видаю…';
    api('/api/admin/promos', { json: { action: 'grant_premium', installId: iid, durationDays: gd, dailyLimit: glmt } }).then(function(){
      toast('Преміум видано', 'ok');
      loadPromos();
    }).catch(function(e){ grantBtn.disabled = false; grantBtn.textContent = 'Видати преміум'; toast(e.message, 'err'); });
  });

  /* codes handlers */
  var genBtn = $('#pmGenerate');
  if(genBtn) genBtn.addEventListener('click', function(){
    var count = parseInt($('#pmGenCount').value, 10) || 10;
    var days = parseInt($('#pmGenDays').value, 10) || 30;
    var lim = parseInt($('#pmGenLimit').value, 10);
    if(!isFinite(lim) || lim < 0) lim = 0;
    var label = ($('#pmGenLabel').value || '').trim();
    genBtn.disabled = true; genBtn.textContent = 'Створюю…';
    api('/api/admin/promos', { json: { action: 'generate', count: count, durationDays: days, dailyLimit: lim, label: label, source: 'admin' } }).then(function(res){
      state.promos.lastCreated = (res.created || []).map(function(c){ return c.code; });
      toast('Створено кодів: ' + state.promos.lastCreated.length, 'ok');
      loadPromos();
    }).catch(function(e){ genBtn.disabled = false; genBtn.textContent = 'Створити коди'; toast(e.message, 'err'); });
  });
  var impBtn = $('#pmImport');
  if(impBtn) impBtn.addEventListener('click', function(){
    var text = $('#pmImportText').value || '';
    if(!text.trim()){ toast('Вставте один або кілька кодів', 'err'); return; }
    var days = parseInt($('#pmImpDays').value, 10) || 30;
    var lim = parseInt($('#pmImpLimit').value, 10);
    if(!isFinite(lim) || lim < 0) lim = 0;
    var label = ($('#pmImpLabel').value || '').trim();
    impBtn.disabled = true; impBtn.textContent = 'Імпортую…';
    api('/api/admin/promos', { json: { action: 'import', codes: text, durationDays: days, dailyLimit: lim, label: label, source: 'import' } }).then(function(res){
      state.promos.lastCreated = (res.created || []).map(function(c){ return c.code; });
      var msg = 'Додано: ' + state.promos.lastCreated.length;
      if(res.duplicates && res.duplicates.length) msg += ' · дублікатів: ' + res.duplicates.length;
      if(res.invalid && res.invalid.length) msg += ' · некоректних: ' + res.invalid.length;
      toast(msg, 'ok');
      loadPromos();
    }).catch(function(e){ impBtn.disabled = false; impBtn.textContent = 'Імпортувати'; toast(e.message, 'err'); });
  });
  $$('[data-pm-copy]').forEach(function(b){ b.addEventListener('click', function(){ copyText(b.getAttribute('data-pm-copy')); }); });
  $$('[data-pm-limit]').forEach(function(b){ b.addEventListener('click', function(){
    var id = Number(b.getAttribute('data-pm-limit'));
    var cur = Number(b.getAttribute('data-pm-limit-cur')) || 0;
    var raw = window.prompt('Денний ліміт запитів для цього коду (0 = без ліміту):', String(cur));
    if(raw === null) return;
    var lim = parseInt(raw, 10);
    if(!isFinite(lim) || lim < 0) lim = 0;
    api('/api/admin/promos', { json: { action: 'set_limit', id: id, dailyLimit: lim } }).then(function(){
      toast(lim > 0 ? 'Ліміт встановлено: ' + lim + '/день' : 'Ліміт знято', 'ok');
      loadPromos();
    }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  $$('[data-pm-revoke]').forEach(function(b){ b.addEventListener('click', function(){
    if(!confirm('Скасувати цей промокод? Якщо він уже активований, преміум буде завершено.')) return;
    api('/api/admin/promos', { json: { action: 'revoke', id: Number(b.getAttribute('data-pm-revoke')) } }).then(function(res){
      toast(res.ended ? 'Код скасовано, преміум завершено' : 'Код скасовано', 'ok');
      loadPromos();
    }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  $$('[data-pm-restore]').forEach(function(b){ b.addEventListener('click', function(){
    api('/api/admin/promos', { json: { action: 'restore', id: Number(b.getAttribute('data-pm-restore')) } }).then(function(){ toast('Код відновлено', 'ok'); loadPromos(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  $$('[data-pm-end]').forEach(function(b){ b.addEventListener('click', function(){
    var id = b.getAttribute('data-pm-end');
    if(!confirm('Завершити преміум для цього встановлення?')) return;
    api('/api/admin/promos', { json: { action: 'end_premium', installId: id } }).then(function(){ toast('Преміум завершено', 'ok'); loadPromos(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  if(createdText) createdText.addEventListener('focus', function(){ createdText.select(); });
}

/* ================= ARCHIVE ================= */
function loadArchive(){
  var seq = beginLoad('archive');
  return api('/api/admin/archive').then(function(d){
    if(!isCurrentLoad('archive', seq)) return;
    state.archive = d;
    paintArchive();
  }).catch(function(e){ failLoad('archive', seq, e); });
}
function paintArchive(){
  var d = state.archive; if(!d) return;
  var legacy = d.legacy || {};
  var html = '<div class="stack">';
  html += '<div class="card"><div class="section-head"><div><h2>Збереження даних</h2><div class="hint">Усі історичні дані збережено. Старі ключі й провайдери приховані з основного сайту, але доступні лише в архівному експорті для відновлення на запит.</div></div></div>';
  html += '<div class="grid g5">' +
    kpi('Архівних ключів', numFmt(legacy.keys || 0), 'приховано з сайту') +
    kpi('Запитів старого пулу', numFmt(legacy.requests || 0), 'успішних ' + numFmt(legacy.success || 0) + ' · помилок ' + numFmt(legacy.errors || 0)) +
    kpi('Токенів старого пулу', numFmt(d.tokensTotal || 0), 'вхід ' + numFmt(legacy.tokensIn || 0) + ' · вихід ' + numFmt(legacy.tokensOut || 0)) +
    kpi('Подій у базі', numFmt(d.eventsCount || 0), 'з ' + esc(fmtDate(d.eventsMinTs).slice(0,10)) + ' по ' + esc(fmtDate(d.eventsMaxTs).slice(0,10))) +
    kpi('Архівних знімків', numFmt((d.snapshots || []).length), 'збережено в D1') +
  '</div></div>';

  html += '<div class="grid g2">';
  html += '<div class="card"><h2>Архівні знімки</h2><div class="hint">Повний JSON-знімок даних, розбитий на частини в D1. Знімок «Усе» включає події.</div>';
  html += '<div class="row" style="margin-top:10px"><select id="snapScope" style="width:auto"><option value="legacy">Старі дані (ключі, доступ, налаштування)</option><option value="all">Усе разом із подіями (може бути великим)</option></select><input type="text" id="snapTitle" placeholder="Назва знімка (необовʼязково)" style="flex:1;min-width:160px"><button class="btn sm primary" id="snapCreate">Створити знімок</button></div>';
  html += '<hr class="sep">';
  if(!d.snapshots || !d.snapshots.length) html += '<div class="empty">Знімків ще немає</div>';
  else d.snapshots.forEach(function(s){
    html += '<div class="list-item"><div class="row between"><div><b>' + esc(s.title || ('Знімок #' + s.id)) + '</b> ' + badge(s.kind === 'all' ? 'усе' : 'старі дані', 'purple') + '<div class="small muted" style="margin-top:3px">' + esc(fmtDate(s.createdAt)) + ' · ' + fmtBytes(s.sizeBytes) + ' · частин: ' + s.chunkCount + ' · ❖ ' + esc((s.sha256 || '').slice(0, 16)) + '…</div><div class="small muted">ключів: ' + numFmt(s.meta && s.meta.legacyKeys || 0) + ' · подій: ' + numFmt(s.meta && s.meta.events || 0) + '</div></div><div class="row" style="flex-wrap:nowrap"><a class="btn sm" href="' + withToken('/api/admin/archive/snapshot-download?id=' + s.id) + '">Завантажити</a><button class="btn sm danger" data-snap-del="' + s.id + '">✕</button></div></div></div>';
  });
  html += '</div>';

  html += '<div class="card"><h2>Експорт</h2><div class="hint">Завантажити дані у файл (лише для власника)</div>';
  html += '<div class="stack" style="gap:8px;margin-top:10px">';
  html += '<a class="btn" href="' + withToken('/api/admin/archive/download?scope=legacy') + '">Повний архів старих даних (JSON)</a>';
  html += '<a class="btn" href="' + withToken('/api/admin/archive/download?scope=all') + '">Усе разом із подіями (JSON)</a>';
  html += '<a class="btn ghost" href="' + withToken('/api/export?type=answers&format=csv&days=0') + '">Відповіді CSV</a>';
  html += '<a class="btn ghost" href="' + withToken('/api/export?type=answers&format=json&days=0') + '">Відповіді JSON</a>';
  html += '<a class="btn ghost" href="' + withToken('/api/export?type=events&format=json&days=0') + '">Усі події JSON</a>';
  html += '<a class="btn ghost" href="' + withToken('/api/export?type=settings&format=json&days=0') + '">Налаштування JSON</a>';
  html += '</div><div class="small muted" style="margin-top:10px">Повний архів містить старі API-ключі. Не публікуйте ці файли.</div></div>';
  html += '</div>';

  html += '<div class="grid g2">';
  html += '<div class="card"><h2>Безпека сайту</h2><div class="hint">Пароль для входу в панель. Якщо задано SITE_PASSWORD у воркері, він має пріоритет.</div>';
  html += '<div class="row" style="margin-top:9px">' + (d.control.sitePasswordConfigured ? badge('пароль сайту задано', 'ok') : badge('пароль сайту не задано', 'warn')) + (d.control.sitePasswordFromEnv ? badge('із SITE_PASSWORD', 'info') : '') + '</div>';
  html += '<div class="row" style="margin-top:10px"><input type="password" id="sitePassInput" placeholder="Новий пароль сайту" style="flex:1;min-width:160px"><button class="btn sm primary" id="sitePassSave">Зберегти</button>' + (d.control.sitePasswordFromEnv ? '' : '<button class="btn sm danger" id="sitePassClear">Прибрати пароль</button>') + '</div>';
  html += '<div class="small muted" style="margin-top:8px">Вхід також працює через ADMIN_TOKEN (поле пароля або ?token=…).</div></div>';
  html += '<div class="card"><h2>Останні дії власника</h2><div class="hint">журнал змін без секретів</div><div style="margin-top:8px;max-height:300px;overflow:auto">';
  if(!d.actions || !d.actions.length) html += '<div class="empty">Дій ще немає</div>';
  else d.actions.forEach(function(a){ html += '<div class="audit-item"><div class="small muted">' + esc(fmtDate(a.ts)) + '</div><div><b>' + esc(a.action) + '</b> ' + (a.target ? '<span class="mono small">' + esc(a.target) + '</span>' : '') + '<div class="small muted">' + esc(a.summary || '') + '</div></div></div>'; });
  html += '</div></div></div>';
  html += '</div>';
  $('#view').innerHTML = html;
  var sc = $('#snapCreate');
  if(sc) sc.addEventListener('click', function(){
    sc.disabled = true; sc.textContent = 'Створюю…';
    api('/api/admin/archive/snapshot', { json: { scope: $('#snapScope').value, title: $('#snapTitle').value.trim() } }).then(function(res){
      toast('Знімок #' + res.snapshot.id + ' створено', 'ok');
      loadArchive();
    }).catch(function(e){ sc.disabled = false; sc.textContent = 'Створити знімок'; toast(e.message, 'err'); });
  });
  $$('[data-snap-del]').forEach(function(b){ b.addEventListener('click', function(){
    if(!confirm('Видалити архівний знімок? Самі дані залишаться в базі.')) return;
    api('/api/admin/archive/snapshot', { json: { action: 'delete', id: Number(b.getAttribute('data-snap-del')) } }).then(function(){ toast('Знімок видалено', 'ok'); loadArchive(); }).catch(function(e){ toast(e.message, 'err'); });
  }); });
  function saveSitePass(){
    var inp = $('#sitePassInput');
    var pass = inp ? inp.value : '';
    if(!pass){ toast('Введіть новий пароль', 'err'); return; }
    if(sps && sps.disabled) return;
    if(sps){ sps.disabled = true; sps.textContent = 'Зберігаю…'; }
    api('/api/admin/control', { json: { action: 'set_site_password', password: pass } }).then(function(){ toast('Пароль сайту збережено', 'ok'); loadArchive(); }).catch(function(e){ if(sps){ sps.disabled = false; sps.textContent = 'Зберегти'; } toast(e.message, 'err'); });
  }
  var sps = $('#sitePassSave');
  if(sps) sps.addEventListener('click', saveSitePass);
  var spi = $('#sitePassInput');
  if(spi) spi.addEventListener('keydown', function(e){ if(e.key === 'Enter'){ e.preventDefault(); saveSitePass(); } });
  var spc = $('#sitePassClear');
  if(spc) spc.addEventListener('click', function(){
    if(!confirm('Прибрати пароль сайту? Вхід залишиться через ADMIN_TOKEN.')) return;
    if(spc.disabled) return;
    spc.disabled = true; spc.textContent = 'Прибираю…';
    api('/api/admin/control', { json: { action: 'clear_site_password' } }).then(function(){ toast('Пароль сайту прибрано', 'ok'); loadArchive(); }).catch(function(e){ spc.disabled = false; spc.textContent = 'Прибрати пароль'; toast(e.message, 'err'); });
  });
}

/* ---------- boot ---------- */
var initialTab = location.hash.replace('#','');
if(TITLES[initialTab]) state.tab = initialTab;
setTab(state.tab, true);
})();
</script>
</body>
</html>
`;

// ---------- admin API helpers ----------
function parseRangeFromUrl(url) {
  return {
    fromMs: parseTimeParam(url.searchParams.get('from') || url.searchParams.get('fromMs')),
    toMs: parseTimeParam(url.searchParams.get('to') || url.searchParams.get('toMs')),
    bucket: url.searchParams.get('bucket') || 'auto'
  };
}
async function buildOverview(env, url, accessControl) {
  const events = await loadSummaryEvents(env);
  const archiveInfo = await loadArchiveInfo(env);
  const summary = summarize(events, parseRangeFromUrl(url), accessControl.control.blockedVersions || [], archiveInfo);
  summary.accessControl = {
    control: accessControl.control,
    bans: accessControl.bans
  };
  const sitePass = await getSitePassword(env);
  summary.accessControl.control = {
    ...accessControl.control,
    sitePasswordConfigured: !!sitePass,
    sitePasswordFromEnv: !!(env.SITE_PASSWORD || '').trim()
  };
  delete summary.accessControl.control.sitePassword;
  const releases = await listReleases(env);
  summary.releases = releases.map(r => ({
    id: r.id, platform: r.platform, version: r.version, versionCode: r.versionCode,
    title: r.title, notes: r.notes, active: r.active, publishedAt: r.publishedAt,
    downloads: r.downloads, size: r.size, sha256: r.sha256, options: r.options
  }));
  const recent = await queryEventsPage(env, { kind: 'answers', page: 1, pageSize: 10 });
  summary.recentAnswers = recent.rows;
  return summary;
}

async function handleAdminControl(env, body) {
  const action = str(body.action, 60);
  if (action === 'set_min_version') {
    const v = Math.max(1, parseInt(body.minVersionCode, 10) || 1);
    await setControlValue(env, 'min_version_code', String(v));
  } else if (action === 'set_kill_switch') {
    await setControlValue(env, 'kill_switch', body.enabled ? '1' : '0');
  } else if (action === 'set_message') {
    await setControlValue(env, 'gate_message', str(body.message, 1000));
  } else if (action === 'set_channel') {
    await setControlValue(env, 'tg_channel_url', str(body.tgChannelUrl, 300));
  } else if (action === 'set_site_password') {
    const pass = str(body.password, 100);
    await setControlValue(env, 'site_password', pass);
    return { ok: true, sitePasswordConfigured: !!pass };
  } else if (action === 'clear_site_password') {
    await setControlValue(env, 'site_password', '');
    return { ok: true, sitePasswordConfigured: false };
  } else if (action === 'set_gate_settings') {
    if (body.killSwitch !== undefined) await setControlValue(env, 'kill_switch', body.killSwitch ? '1' : '0');
    if (body.minVersionCode !== undefined) await setControlValue(env, 'min_version_code', String(Math.max(1, parseInt(body.minVersionCode, 10) || 1)));
    if (body.gateTitle !== undefined) await setControlValue(env, 'gate_title', str(body.gateTitle, 160));
    if (body.showTg !== undefined) await setControlValue(env, 'gate_show_tg', body.showTg ? '1' : '0');
    if (body.allowOutdatedLater !== undefined) await setControlValue(env, 'gate_allow_later', body.allowOutdatedLater ? '1' : '0');
    if (body.tgChannelUrl !== undefined) await setControlValue(env, 'tg_channel_url', str(body.tgChannelUrl, 300));
    if (body.killMessage !== undefined) await setControlValue(env, 'kill_message', str(body.killMessage, 1000));
    if (body.outdatedMessage !== undefined) await setControlValue(env, 'outdated_message', str(body.outdatedMessage, 1000));
    if (body.message !== undefined) await setControlValue(env, 'gate_message', str(body.message, 1000));
  } else if (action === 'block_version' || action === 'save_block') {
    const version = str(body.version, 30).trim();
    if (!version) return { error: 'version required', status: 400 };
    const accessNow = await loadAccessControl(env, true);
    let list = (accessNow.control.blockedVersions || []).slice();
    const platform = normalizeBlockPlatform(body.platform) || (isIosVersionValue(version) ? 'ios' : 'android');
    const existing = list.find(x => String(x.version || '').toLowerCase() === version.toLowerCase());
    const hasAllow = body.allowLater !== undefined;
    const originalVersion = str(body.originalVersion, 30).trim().toLowerCase();
    const entry = serializeBlockedVersion({
      version, platform,
      reason: str(body.message != null ? body.message : (body.reason != null ? body.reason : (existing ? existing.reason : '')), 1000).trim(),
      title: str(body.title != null ? body.title : (existing ? existing.title : ''), 120).trim(),
      showTelegram: body.showTelegram !== undefined ? !!body.showTelegram : (existing ? existing.showTelegram !== false : true),
      allowLater: hasAllow ? !!body.allowLater : (existing ? !!existing.allowLater : platform === 'ios'),
      telegramUrl: str(body.telegramUrl != null ? body.telegramUrl : (existing ? existing.telegramUrl : ''), 300).trim(),
      enabled: body.enabled !== undefined ? !!body.enabled : (existing ? existing.enabled !== false : true),
      blockedAt: existing ? (existing.blockedAt || Date.now()) : Date.now(),
      updatedAt: Date.now()
    });
    list = list.filter(x => {
      const lv = String(x.version || '').toLowerCase();
      return lv !== version.toLowerCase() && (!originalVersion || lv !== originalVersion);
    });
    list.push(entry);
    await setControlValue(env, 'blocked_versions', JSON.stringify(list));
    await logAction(env, 'save_block', version, (entry.enabled ? 'block ' : 'disabled block ') + platform + (entry.title ? ' · ' + entry.title : ''));
  } else if (action === 'unblock_version' || action === 'delete_block') {
    const version = str(body.version, 30).trim();
    if (!version) return { error: 'version required', status: 400 };
    const accessNow = await loadAccessControl(env, true);
    let list = (accessNow.control.blockedVersions || []).slice();
    list = list.filter(x => String(x.version || '').toLowerCase() !== version.toLowerCase());
    await setControlValue(env, 'blocked_versions', JSON.stringify(list));
    await logAction(env, 'unblock_version', version, 'removed block');
  } else if (action === 'toggle_block') {
    const version = str(body.version, 30).trim();
    if (!version) return { error: 'version required', status: 400 };
    const accessNow = await loadAccessControl(env, true);
    let list = (accessNow.control.blockedVersions || []).slice();
    let changed = false;
    let nowEnabled = false;
    for (const x of list) {
      if (String(x.version || '').toLowerCase() === version.toLowerCase()) {
        const hasEnabled = body.enabled !== undefined && body.enabled !== null;
        x.enabled = hasEnabled ? boolParam(body.enabled, x.enabled !== false) : !(x.enabled !== false);
        nowEnabled = !!x.enabled;
        x.updatedAt = Date.now();
        changed = true;
      }
    }
    if (!changed) return { error: 'block not found', status: 404 };
    await setControlValue(env, 'blocked_versions', JSON.stringify(list));
    await logAction(env, 'toggle_block', version, nowEnabled ? 'enabled' : 'disabled');
  } else if (action === 'save_preset') {
    const res = await savePreset(env, body.preset || body);
    if (res.error) return { error: res.error, status: 400 };
    await logAction(env, 'save_preset', str((body.preset || body).kind, 20), str((body.preset || body).name, 80));
    return { ok: true, preset: res.preset };
  } else if (action === 'delete_preset') {
    const ok = await deletePreset(env, body.id);
    if (!ok) return { error: 'preset not found', status: 404 };
    await logAction(env, 'delete_preset', String(body.id || ''), 'deleted');
  } else if (['ban', 'unban', 'set_limit', 'clear'].includes(action)) {
    const installId = await resolveInstallId(env, body.installId);
    if (!installId) return { error: 'install not found (use full ID or unique prefix)', status: 400 };
    if (action === 'ban') {
      await upsertUserAccess(env, installId, { banned: true, reason: str(body.reason, 500) });
      await logAction(env, 'ban', installId.slice(0, 12), str(body.reason, 120));
    } else if (action === 'unban') {
      await upsertUserAccess(env, installId, { banned: false, reason: '' });
      await logAction(env, 'unban', installId.slice(0, 12), 'unbanned');
    } else if (action === 'set_limit') {
      const lim = Math.max(0, parseInt(body.dailyLimit, 10) || 0);
      await upsertUserAccess(env, installId, { dailyLimit: lim });
      await logAction(env, 'set_limit', installId.slice(0, 12), 'limit ' + lim);
    } else {
      await deleteUserAccess(env, installId);
      await logAction(env, 'clear', installId.slice(0, 12), 'access cleared');
    }
  } else {
    return { error: 'unknown action', status: 400 };
  }
  return { ok: true };
}

function parseReleaseFormOptions(source) {
  const opts = {};
  if (source.options && typeof source.options === 'object') {
    Object.assign(opts, source.options);
  } else if (typeof source.options === 'string' && source.options.trim()) {
    try { Object.assign(opts, JSON.parse(source.options)); } catch { /* ignore */ }
  }
  for (const key of ['showLater', 'showTelegram', 'showBanner']) {
    if (source[key] !== undefined && source[key] !== null && source[key] !== '') {
      opts[key] = boolParam(source[key], true);
    }
  }
  if (source.telegramUrl !== undefined && source.telegramUrl !== null) {
    opts.telegramUrl = str(source.telegramUrl, 300).trim();
  }
  return parseReleaseOptions(opts);
}

async function handleReleaseUpload(env, request, origin) {
  let form;
  try { form = await request.formData(); } catch { return { error: 'Очікується multipart/form-data з файлом APK', status: 400 }; }
  const file = form.get('file');
  if (!file || typeof file === 'string') return { error: 'Файл APK не вибрано', status: 400 };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) return { error: 'Порожній файл', status: 400 };
  if (bytes.length > MAX_APK_BYTES) return { error: 'APK завеликий (максимум 80 МБ)', status: 413 };
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) return { error: 'Файл не схожий на APK (ZIP)', status: 400 };
  const parsed = await parseApkMetadata(bytes);
  if (parsed.packageName && parsed.packageName !== 'com.testhelper.app') {
    return { error: 'APK належить іншому застосунку: ' + parsed.packageName + ' (очікується com.testhelper.app)', status: 400 };
  }
  const id = parseInt(form.get('id'), 10) || 0;
  const existing = id ? await getRelease(env, id) : null;
  if (id && !existing) return { error: 'Реліз не знайдено', status: 400 };
  let version = str(form.get('version'), 30).trim() || parsed.versionName || '';
  version = version.replace(/^[vV]/, '');
  if (!version) return { error: 'Вкажіть версію (versionName) — не вдалося прочитати з APK', status: 400 };
  if (!/^[0-9A-Za-z._-]{1,30}$/.test(version)) return { error: 'Некоректна версія', status: 400 };
  const versionCode = parseInt(form.get('versionCode'), 10) || parsed.versionCode || (existing ? existing.versionCode : 0);
  const title = str(form.get('title') != null ? form.get('title') : (existing ? existing.title : ''), 200).trim();
  const notes = str(form.get('notes') != null ? form.get('notes') : (existing ? existing.notes : ''), 4000).trim();
  const platform = normalizeBlockPlatform(form.get('platform')) || 'android';
  const options = parseReleaseFormOptions({
    showLater: form.get('showLater'), showTelegram: form.get('showTelegram'), showBanner: form.get('showBanner'),
    telegramUrl: form.get('telegramUrl'), options: form.get('options') !== null && form.get('options') !== '' ? form.get('options') : (existing ? existing.options : {})
  });
  const publish = boolParam(form.get('publish'), false);
  const presetName = str(form.get('presetName'), 80).trim();
  const mirrorGithub = boolParam(form.get('mirrorGithub'), false);
  const sha = await sha256Hex(bytes);
  const apkName = str(file.name || (existing && existing.apkName) || 'Solver.apk', 120) || 'Solver.apk';
  const now = Date.now();
  let releaseId = id;
  if (!existing) {
    if (env.DB) {
      const res = await env.DB.prepare(
        'INSERT INTO releases (platform, version, version_code, title, notes, apk_name, apk_size, apk_sha256, package_name, active, published_at, created_at, updated_at, options_json, preset_name, mirror_github) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)'
      ).bind(platform, version, versionCode, title, notes, apkName, bytes.length, sha, parsed.packageName || '', now, now, JSON.stringify(options), presetName, mirrorGithub ? 1 : 0).run();
      releaseId = (res.meta && res.meta.last_row_id) || 0;
    } else {
      releaseId = memoryStore.nextReleaseId++;
      memoryStore.releases.push({
        id: releaseId, platform, version, versionCode, title, notes, apkName, size: bytes.length, sha256: sha,
        packageName: parsed.packageName || '', active: false, publishedAt: 0, createdAt: now, updatedAt: now,
        downloads: 0, options, presetName, mirrorGithub, githubReleaseUrl: ''
      });
    }
  } else {
    await updateReleaseFields(env, releaseId, {
      platform, version, version_code: versionCode, title, notes, apk_name: apkName,
      apk_size: bytes.length, apk_sha256: sha, package_name: parsed.packageName || '',
      options_json: JSON.stringify(options), preset_name: presetName, mirror_github: mirrorGithub ? 1 : 0
    });
  }
  try { await storeReleaseChunks(env, releaseId, bytes); } catch (e) {
    return { error: 'Не вдалося зберегти APK у сховищі', status: 503 };
  }
  let release = await getRelease(env, releaseId);
  let mirror = null;
  if (publish) {
    await activateRelease(env, release, true);
    release = await getRelease(env, releaseId);
    if (mirrorGithub) {
      mirror = await mirrorReleaseToGithub(env, release, bytes);
      if (mirror.ok || mirror.releaseUrl) {
        await updateReleaseFields(env, releaseId, { github_release_url: mirror.releaseUrl || '' });
      }
    }
    await logAction(env, 'publish_release', 'v' + release.version, (release.title || '') + (mirror ? (mirror.ok ? ' · GitHub OK' : (mirror.skipped ? '' : ' · GitHub: ' + (mirror.message || 'error'))) : ''));
  } else {
    if (existing && existing.active) await activateRelease(env, release, false);
    await logAction(env, 'upload_release', 'v' + release.version, existing ? 'APK replaced (draft)' : 'draft created');
  }
  release = await getRelease(env, releaseId);
  return { ok: true, release, parsed, mirror, apkUrl: origin + '/api/update/apk/' + release.id };
}

async function handleReleaseUpdate(env, body, origin) {
  const id = parseInt(body.id, 10) || 0;
  const release = await getRelease(env, id);
  if (!release) return { error: 'Реліз не знайдено', status: 404 };
  const fields = {};
  if (body.version !== undefined) {
    const v = str(body.version, 30).trim().replace(/^[vV]/, '');
    if (!/^[0-9A-Za-z._-]{1,30}$/.test(v)) return { error: 'Некоректна версія', status: 400 };
    fields.version = v;
  }
  if (body.versionCode !== undefined) {
    const vc = parseInt(body.versionCode, 10) || 0;
    fields.version_code = vc > 0 ? vc : (release.versionCode || 0);
  }
  if (body.title !== undefined) fields.title = str(body.title, 200).trim();
  if (body.notes !== undefined) fields.notes = str(body.notes, 4000).trim();
  if (body.presetName !== undefined) fields.preset_name = str(body.presetName, 80).trim();
  if (body.mirrorGithub !== undefined) fields.mirror_github = body.mirrorGithub ? 1 : 0;
  const optionsChanged = body.options !== undefined || body.showLater !== undefined || body.showTelegram !== undefined ||
    body.showBanner !== undefined || body.telegramUrl !== undefined;
  if (optionsChanged) {
    const options = parseReleaseFormOptions({
      options: body.options !== undefined ? body.options : release.options,
      showLater: body.showLater, showTelegram: body.showTelegram, showBanner: body.showBanner, telegramUrl: body.telegramUrl
    });
    fields.options_json = JSON.stringify(options);
  }
  if (Object.keys(fields).length) await updateReleaseFields(env, id, fields);
  let updated = await getRelease(env, id);
  let mirror = null;
  const wantActive = body.active !== undefined ? !!body.active : updated.active;
  if (body.active !== undefined) {
    if (wantActive && !updated.active) {
      await activateRelease(env, updated, true);
      updated = await getRelease(env, id);
      if (body.mirrorGithub || updated.mirrorGithub) {
        const bytes = await loadReleaseBytes(env, id);
        if (bytes.length) {
          mirror = await mirrorReleaseToGithub(env, updated, bytes);
          if (mirror.ok || mirror.releaseUrl) await updateReleaseFields(env, id, { github_release_url: mirror.releaseUrl || '' });
        }
      }
      await logAction(env, 'activate_release', 'v' + updated.version, updated.title || '');
    } else if (!wantActive && updated.active) {
      await activateRelease(env, updated, false);
      updated = await getRelease(env, id);
      await logAction(env, 'deactivate_release', 'v' + updated.version, 'removed from distribution');
    }
  }
  updated = await getRelease(env, id);
  return { ok: true, release: updated, mirror, apkUrl: origin + '/api/update/apk/' + updated.id };
}

// ---------- scheduled daily digest ----------
async function sendTelegram(env, text) {
  if (!env.TG_BOT_TOKEN || !env.TG_CHAT_ID) return;
  try {
    await fetch('https://api.telegram.org/bot' + env.TG_BOT_TOKEN + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TG_CHAT_ID, text, disable_web_page_preview: true })
    });
  } catch { /* best effort */ }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const origin = url.origin;

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Stats-Token, X-Admin-Token'
        }
      });
    }

    if (path === '/health') return json({ ok: true, version: 'stats-v2' });

    if (path === '/login' && request.method === 'POST') {
      let form = '';
      try { form = await request.text(); } catch { form = ''; }
      let given = '';
      try { given = new URLSearchParams(form).get('password') || ''; } catch { given = ''; }
      const sitePass = await getSitePassword(env);
      const expected = sitePass || (env.ADMIN_TOKEN || '');
      const ok = expected ? given === expected : true;
      if (ok) {
        const headers = { Location: '/admin', 'Cache-Control': 'no-store' };
        if (expected) {
          const token = await sessionCookieValue(env, expected);
          headers['Set-Cookie'] = cookieName() + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000';
        }
        return new Response(null, { status: 303, headers });
      }
      return htmlResponse(renderLogin(true), 401);
    }

    if (path === '/logout') {
      return new Response(null, {
        status: 303,
        headers: { Location: '/admin', 'Set-Cookie': cookieName() + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0', 'Cache-Control': 'no-store' }
      });
    }

    if ((path === '/api/llm' || path === '/api/search' || path === '/api/gateway/solve' || path === '/api/gateway/search') && request.method === 'POST') {
      if (!PUBLIC_MODEL_ENDPOINTS) {
        if (path === '/api/search') return json({ error: OWN_KEY_REQUIRED_MESSAGE, code: 'own_key_required', results: [] }, 410);
        return json({ error: { message: OWN_KEY_REQUIRED_MESSAGE, code: 'own_key_required' } }, 410);
      }
    }

    if (path === '/event' && request.method === 'POST') {
      if (checkToken(request, env, 'x-stats-token', 'token') !== 'ok') return json({ error: 'unauthorized' }, 401);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
      const event = str(body.event, 40);
      const installId = str(body.installId || body.install_id, 80);
      if (!ALLOWED_EVENTS.has(event) || installId.length < 6) return json({ error: 'invalid event' }, 400);
      const device = body.device || {};
      const data = body.data || {};
      const cfCountry = request.headers.get('cf-ipcountry') || (request.cf && request.cf.country) || '';
      const entry = {
        install_id: installId, event, ts: Date.now(),
        country: str(body.country || cfCountry, 4).toUpperCase(),
        manufacturer: str(device.manufacturer, 40), model: str(device.model, 60),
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
        setting_value: data.settingKey ? str(data.settingValue, 200) : JSON.stringify(data.settings || {}).slice(0, 2000),
        tokens: num(data.tokens), prompt_tokens: num(data.promptTokens),
        completion_tokens: num(data.completionTokens), options_count: num(data.optionsCount)
      };
      if (isInternalDevice(entry.manufacturer, entry.model)) return json({ ok: true, ignored: 'internal' });
      if (isPlaceholderInstallId(entry.install_id)) return json({ ok: true, ignored: 'placeholder_id' });
      {
        const access = await loadAccessControl(env);
        const evVer = String(entry.app_version || '').trim().toLowerCase();
        const blockedV = (access.control.blockedVersions || []).find(b => {
          if (b.enabled === false) return false;
          const bv = String(b.version || '').trim();
          const bp = normalizeBlockPlatform(b.platform);
          if (isIosVersionValue(evVer)) return bp !== 'android' && normalizeIosVersion(bv) === normalizeIosVersion(evVer);
          if (bp === 'ios' || isIosVersionValue(bv)) return false;
          return bv.toLowerCase() === evVer;
        });
        if (blockedV) return json({ ok: true, ignored: 'version_blocked' });
      }
      const migrateFrom = str(body.migrateFrom || body.migrate_from, 80);
      if (migrateFrom.length >= 6 && migrateFrom !== installId) await migrateInstallId(env, migrateFrom, installId);
      queueEvent(env, entry, ctx);
      if (event === 'install') {
        await sendTelegram(env, 'Новая установка Solver\ninstall: ' + installId.slice(0, 6) + '\n' +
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
      decision.llmGateway = false;
      decision.searchGateway = false;
      let premiumActive = false;
      let premiumUntil = 0;
      if (installId.length >= 6) {
        try {
          const ent = await getPremiumEntitlement(env, installId);
          if (ent && ent.premiumUntil > Date.now()) {
            premiumActive = true;
            premiumUntil = ent.premiumUntil;
          }
        } catch { /* entitlement lookup must never break /api/config */ }
      }
      decision.premiumActive = premiumActive;
      decision.premiumUntil = premiumUntil;
      return json(decision);
    }

    if (path === '/api/promo/redeem' && request.method === 'POST') {
      if (checkToken(request, env, 'x-stats-token', 'token') !== 'ok') return json({ error: 'unauthorized' }, 401);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
      const installId = str(body && (body.installId || body.install_id), 80).trim();
      if (installId.length < 6) return json({ error: 'Не вдалося визначити встановлення. Перезапустіть застосунок.', code: 'install_required' }, 400);
      const norm = canonicalPromoNorm(body && body.code);
      if (!norm) return json({ error: 'Перевірте код і спробуйте ще раз.', code: 'invalid_code' }, 400);
      const platform = normalizeBlockPlatform(body && body.platform) || 'android';
      const access = await loadAccessControl(env);
      const gateBlock = serverAccessBlock(
        access, installId,
        (body && (body.vc || body.versionCode)) || '',
        (body && (body.vn || body.versionName)) || '',
        platform
      );
      if (gateBlock) return json({ error: gateBlock.message, code: gateBlock.code, blocked: true }, 403);
      const now = Date.now();
      const promo = await getPromoByNorm(env, norm);
      if (!promo) return json({ error: 'Код не знайдено. Перевірте введені дані.', code: 'not_found' }, 404);
      if (promo.revoked) return json({ error: 'Цей код скасовано.', code: 'revoked' }, 410);
      if (promo.usedBy) {
        if (promo.usedBy !== installId) return json({ error: 'Цей код уже використано.', code: 'used' }, 409);
        const ent = await getPremiumEntitlement(env, installId);
        if (ent && ent.premiumUntil > now && ent.codeNorm === norm) {
          return json({
            ok: true, already: true, premiumActive: true, premiumUntil: ent.premiumUntil,
            durationDays: promo.durationDays, daysLeft: Math.max(1, Math.ceil((ent.premiumUntil - now) / 86400000))
          });
        }
        return json({ error: 'Цей код уже використано.', code: 'used' }, 409);
      }
      const claimed = await claimPromoCode(env, norm, installId, now);
      if (!claimed) return json({ error: 'Цей код уже використано.', code: 'used' }, 409);
      const grant = await grantPremiumDays(env, installId, promo.durationDays, norm, now);
      await logAction(env, 'promo_redeem', '#' + promo.id, 'install ' + installId.slice(0, 12) + ' · ' + promo.durationDays + ' дн.');
      return json({
        ok: true, already: false, premiumActive: true, premiumUntil: grant.premiumUntil,
        durationDays: promo.durationDays, extended: !!grant.extended,
        daysLeft: Math.max(1, Math.ceil((grant.premiumUntil - now) / 86400000))
      });
    }

    if (path === '/api/premium/solve' && request.method === 'POST') {
      if (checkToken(request, env, 'x-stats-token', 'token') !== 'ok') {
        return json({ error: { message: 'unauthorized', code: 'unauthorized' } }, 401);
      }
      let body;
      try { body = await request.json(); } catch { return json({ error: { message: 'invalid json', code: 'invalid_json' } }, 400); }
      const installId = str((body && (body.installId || body.install_id)) || request.headers.get('X-Solver-Install-Id'), 80).trim();
      if (installId.length < 6) {
        return json({ error: { message: 'Не вдалося визначити встановлення.', code: 'install_required' } }, 400);
      }
      const platform = normalizeBlockPlatform(body && body.platform) || 'android';
      const access = await loadAccessControl(env);
      const gateBlock = serverAccessBlock(
        access, installId,
        (body && (body.versionCode || body.vc)) || request.headers.get('X-Solver-Version-Code') || '',
        (body && (body.versionName || body.vn)) || request.headers.get('X-Solver-App-Version') || '',
        platform
      );
      if (gateBlock) return json({ error: { message: gateBlock.message, code: gateBlock.code } }, 403);
      const nowSolve = Date.now();
      const entitlement = await getPremiumEntitlement(env, installId);
      if (!entitlement || entitlement.premiumUntil <= nowSolve) {
        return json({ error: { message: 'Доступ неактивний. Додайте свій API-ключ у Налаштуваннях → «Свій API-ключ».', code: 'premium_required' } }, 403);
      }
      if (!body || !Array.isArray(body.messages) || !body.messages.length) {
        return json({ error: { message: 'messages required', code: 'bad_request' } }, 400);
      }
      if (body.messages.length > 40) {
        return json({ error: { message: 'too many messages', code: 'bad_request' } }, 400);
      }
      let dailyLimit = entitlement.dailyLimit || 0;
      let totalLimit = promoTotalLimit(entitlement.totalLimit);
      let promo = null;
      if (entitlement.codeNorm) {
        promo = await getPromoByNorm(env, entitlement.codeNorm);
      }
      const limitSource = promo || {
        dailyLimit: entitlement.dailyLimit || 0,
        dailyLimitSchedule: entitlement.dailyLimitSchedule || '',
        totalLimit: entitlement.totalLimit || 0,
        usedAt: entitlement.updatedAt || 0
      };
      const activatedAt = (promo && promo.usedAt) || entitlement.updatedAt || nowSolve;
      dailyLimit = promoDailyLimitForDay(limitSource, nowSolve, activatedAt);
      totalLimit = promoTotalLimit(limitSource.totalLimit);
      const premiumSettings = await getPremiumSettings(env);
      const usageDay = kyivDayKey(nowSolve);
      const reservation = await reservePremiumUsage(env, {
        installId,
        codeNorm: entitlement.codeNorm || '',
        day: usageDay,
        limit: dailyLimit,
        totalLimit,
        globalLimit: premiumSettings.globalDailyLimit,
        now: nowSolve
      });
      if (!reservation.ok) {
        const quotaMessage = reservation.reason === 'global_limit'
          ? 'Сервіс тимчасово перевищив денний ліміт. Спробуйте завтра.'
          : (reservation.reason === 'total_limit'
            ? 'Ліміт питань за цим ключем вичерпано.'
            : 'Ліміт запитів на сьогодні вичерпано. Спробуйте завтра.');
        return json({ error: { message: quotaMessage, code: reservation.reason || 'daily_limit' } }, 403);
      }
      const solveStarted = Date.now();
      // The iOS userscript sends its own prompt and parses the raw model JSON;
      // the Android-only prompt/normalizer stay on the Android path.
      const promptBody = platform === 'ios' ? body : appendAndroidServerRules(body);
      let routed;
      try { routed = await routePremiumLlm(env, promptBody, ctx, premiumSettings); } catch { routed = null; }
      if (!routed || routed.error || !routed.content) {
        await recordPremiumUsageResult(env, {
          installId, day: usageDay, ok: false, tokensIn: 0, tokensOut: 0,
          durationMs: Date.now() - solveStarted, provider: '', model: '', now: Date.now()
        });
        return json({ error: { message: (routed && routed.error) || 'Сервіс тимчасово недоступний. Спробуйте ще раз.', code: 'premium_unavailable' } }, 502);
      }
      let finalRouted = routed;
      let rawContent = routed.content;
      let usage = routed.usage || {};
      let searched = false;
      try {
        const refined = await autoSearchRefine(env, promptBody, routed.content, ctx, {
          route: (e, b) => routePremiumLlm(e, b, ctx, premiumSettings)
        });
        if (refined && refined.routed) {
          finalRouted = refined.routed;
          rawContent = refined.content;
          usage = accUsage(usage, refined.routed.usage);
          searched = true;
        }
      } catch { /* search refinement must never break solving */ }
      let contentOut = platform === 'ios' ? rawContent : normalizeAndroidLlmContent(rawContent);
      if (searched && platform !== 'ios') {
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
      await recordPremiumUsageResult(env, {
        installId, day: usageDay, ok: true,
        tokensIn: promptTokens, tokensOut: completionTokens,
        durationMs: Date.now() - solveStarted,
        provider: finalRouted.providerLabel || finalRouted.provider || '',
        model: finalRouted.model || '',
        now: Date.now()
      });
      // Never expose provider/model/key details: premium answers look like a
      // plain OpenAI-compatible completion.
      return json({
        id: 'solver-' + Date.now().toString(36),
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: 'solver-premium',
        choices: [{ index: 0, message: { role: 'assistant', content: contentOut }, finish_reason: finalRouted.finish || 'stop' }],
        usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens }
      });
    }

    if (path === '/api/update' && request.method === 'GET') {
      const platform = normalizeBlockPlatform(url.searchParams.get('platform')) || 'android';
      const vc = parseInt(url.searchParams.get('vc') || url.searchParams.get('versionCode') || '0', 10) || 0;
      const vn = (url.searchParams.get('vn') || url.searchParams.get('versionName') || url.searchParams.get('version') || '').trim().replace(/^[vV]/, '');
      const access = await loadAccessControl(env);
      const tgDefault = access.control.tgChannelUrl || 'https://t.me/qrewsolver';
      const all = await listReleases(env);
      const candidates = all.filter(r => r.platform === platform && r.active && r.size > 0);
      candidates.sort((a, b) => (b.versionCode || 0) - (a.versionCode || 0) || compareVersions(b.version, a.version) || (b.publishedAt || 0) - (a.publishedAt || 0));
      const latest = candidates[0] || null;
      const hasUpdate = !!(latest && isReleaseNewer(latest, vc, vn));
      return json({
        hasUpdate,
        current: { platform, version: vn, versionCode: vc },
        latestVersion: latest ? latest.version : '',
        release: hasUpdate ? serializeClientRelease(origin, latest, tgDefault) : null
      });
    }

    if (path.startsWith('/api/update/apk/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const id = parseInt(path.slice('/api/update/apk/'.length), 10) || 0;
      const release = await getRelease(env, id);
      if (!release) return json({ error: 'release not found' }, 404);
      if (!release.active) {
        const gate = await adminGate(request, env);
        if (gate !== 'ok') return json({ error: 'release not active' }, 404);
      }
      const bytes = await loadReleaseBytes(env, id);
      if (!bytes.length) return json({ error: 'apk missing' }, 404);
      if (release.active && request.method === 'GET') {
        try {
          if (env.DB) await env.DB.prepare('UPDATE releases SET downloads = downloads + 1 WHERE id = ?').bind(id).run();
          else { const rel = memoryStore.releases.find(r => r.id === id); if (rel) rel.downloads = (rel.downloads || 0) + 1; }
        } catch { /* best effort */ }
      }
      const headers = {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': String(bytes.length),
        'Content-Disposition': 'attachment; filename="Solver.apk"',
        'Cache-Control': 'public, max-age=300',
        'Access-Control-Allow-Origin': '*',
        'ETag': '"' + (release.sha256 || release.id) + '"'
      };
      return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers });
    }

    // ---------- admin routes ----------
    const isAdminPage = path === '/admin' || path === '/admin/' || path === '/';
    const isAdminApi = path.startsWith('/api/admin/') || path === '/api/summary' || path === '/api/export';
    if (isAdminPage || isAdminApi) {
      const gate = await adminGate(request, env);
      if (gate !== 'ok') {
        if (isAdminPage) return htmlResponse(renderLogin(url.searchParams.get('e') === '1'), 401);
        return json({ error: 'unauthorized' }, 401);
      }
      if (isAdminPage) return htmlResponse(ADMIN_PAGE);

      if (path === '/api/export') {
        const typeParam = url.searchParams.get('type');
        const type = ['answers', 'events', 'settings'].includes(typeParam) ? typeParam : 'answers';
        const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'json';
        const days = Math.min(3650, Math.max(0, parseInt(url.searchParams.get('days') || '0', 10) || 0));
        const payload = exportPayload(await loadEventsForExport(env), type, days);
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        const fname = 'solver-' + type + '-' + stamp + '.' + format;
        if (format === 'csv' && type === 'answers') {
          return new Response(answersCsv(payload), {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': 'attachment; filename="' + fname + '"',
              'Cache-Control': 'no-store'
            }
          });
        }
        return new Response(JSON.stringify(payload, null, 1), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="' + fname + '"',
            'Cache-Control': 'no-store'
          }
        });
      }

      if (path === '/api/summary' || path === '/api/admin/overview') {
        const accessControl = await loadAccessControl(env, true);
        if (env.DB) return json(await buildOverviewSql(env, url, accessControl));
        return json(await buildOverview(env, url, accessControl));
      }

      if (path === '/api/admin/users') {
        const accessControl = await loadAccessControl(env, true);
        const params = {
          search: url.searchParams.get('search') || '',
          status: url.searchParams.get('status') || 'all',
          platform: url.searchParams.get('platform') || 'all',
          version: url.searchParams.get('version') || '',
          sort: url.searchParams.get('sort') || 'last_desc',
          page: url.searchParams.get('page') || '1',
          pageSize: url.searchParams.get('pageSize') || '40'
        };
        if (env.DB) return json(await queryUsersListSql(env, params, accessControl));
        const events = await loadSummaryEvents(env);
        const users = buildUserList(events, accessControl);
        return json(queryUsersList(users, params));
      }

      if (path === '/api/admin/activity') {
        if (env.DB) return json(await buildActivitySql(env, url));
        return json(buildActivityMemory(await loadSummaryEvents(env), url));
      }

      if (path === '/api/admin/duplicates') {
        if (env.DB) return json(await buildDataQualitySql(env));
        return json(buildDataQualityMemory(await loadSummaryEvents(env)));
      }

      if (path === '/api/admin/duplicates/clean' && request.method === 'POST') {
        const res = await cleanDataQuality(env);
        await logAction(env, 'clean_duplicates', 'events', 'removed ' + res.removedDuplicates + ' duplicate rows, flagged ' + res.flaggedPlaceholders + ' placeholder ids');
        return json({ ok: true, ...res });
      }

      if (path === '/api/admin/user') {
        const accessControl = await loadAccessControl(env, true);
        const installId = await resolveInstallId(env, url.searchParams.get('id') || url.searchParams.get('installId'));
        if (!installId) return json({ error: 'install not found' }, 404);
        const detail = await loadUserDetail(env, installId, accessControl);
        return json({ id: installId, ...detail });
      }

      if (path === '/api/admin/answers' || path === '/api/admin/events') {
        const kindParam = url.searchParams.get('kind') === 'events' || path === '/api/admin/events' ? 'events' : 'answers';
        return json(await queryEventsPage(env, {
          kind: kindParam,
          page: url.searchParams.get('page') || '1',
          pageSize: url.searchParams.get('pageSize') || '30',
          search: url.searchParams.get('search') || '',
          status: url.searchParams.get('status') || 'all',
          from: url.searchParams.get('from') || '',
          to: url.searchParams.get('to') || '',
          mode: url.searchParams.get('mode') || '',
          version: url.searchParams.get('version') || '',
          platform: url.searchParams.get('platform') || '',
          eventType: url.searchParams.get('eventType') || ''
        }));
      }

      if (path === '/api/admin/releases' && request.method === 'GET') {
        const releases = await listReleases(env);
        const presets = await loadPresets(env);
        const access = await loadAccessControl(env, true);
        return json({
          releases,
          presets,
          settings: {
            githubMirrorAvailable: !!env.GITHUB_TOKEN,
            defaultTgUrl: access.control.tgChannelUrl || 'https://t.me/qrewsolver',
            tgShowEnabled: access.control.showTg !== false
          }
        });
      }

      if (path === '/api/admin/apk/inspect' && request.method === 'POST') {
        let form;
        try { form = await request.formData(); } catch { return json({ error: 'Потрібен файл APK' }, 400); }
        const file = form.get('file');
        if (!file || typeof file === 'string') return json({ error: 'Файл APK не вибрано' }, 400);
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_APK_BYTES) return json({ error: 'Некоректний розмір файлу' }, 400);
        const parsed = await parseApkMetadata(bytes);
        return json({
          ok: true,
          apkName: str(file.name || 'Solver.apk', 120),
          size: bytes.length,
          sha256: await sha256Hex(bytes),
          ...parsed
        });
      }

      if (path === '/api/admin/release/upload' && request.method === 'POST') {
        const result = await handleReleaseUpload(env, request, origin);
        if (result.error) return json({ error: result.error }, result.status || 400);
        return json(result);
      }

      if (path === '/api/admin/release/update' && request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
        const result = await handleReleaseUpdate(env, body, origin);
        if (result.error) return json({ error: result.error }, result.status || 400);
        return json(result);
      }

      if (path === '/api/admin/release/delete' && request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
        const id = parseInt(body.id, 10) || 0;
        const release = await getRelease(env, id);
        if (!release) return json({ error: 'Реліз не знайдено' }, 404);
        await deleteRelease(env, id);
        await logAction(env, 'delete_release', 'v' + release.version, release.title || '');
        return json({ ok: true });
      }

      if (path === '/api/admin/restrictions' && request.method === 'GET') {
        const access = await loadAccessControl(env, true);
        let versions;
        if (env.DB) {
          versions = await queryVersionStatsSql(env, access.control.blockedVersions || []);
        } else {
          const events = await loadSummaryEvents(env);
          const summary = summarize(events, {}, access.control.blockedVersions || [], null);
          versions = summary.versions;
        }
        const presets = await loadPresets(env);
        const sitePass = await getSitePassword(env);
        return json({
          control: {
            ...access.control,
            sitePasswordConfigured: !!sitePass,
            sitePasswordFromEnv: !!(env.SITE_PASSWORD || '').trim()
          },
          blockedVersions: access.control.blockedVersions || [],
          versions,
          presets
        });
      }

      if (path === '/api/admin/control' && request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
        const result = await handleAdminControl(env, body);
        if (result.error && result.status) return json({ error: result.error }, result.status);
        if (result.error) return json({ error: result.error }, 400);
        try { result.accessControl = await loadAccessControl(env, true); } catch { /* ignore */ }
        const extraHeaders = {};
        if (body.action === 'set_site_password' || body.action === 'clear_site_password') {
          // Changing the site password invalidates the previous session cookie:
          // issue a fresh one for the current owner session.
          const nextPass = await getSitePassword(env);
          const cookieSecret = nextPass || (env.ADMIN_TOKEN || '').trim();
          if (cookieSecret) {
            const token = await sessionCookieValue(env, cookieSecret);
            extraHeaders['Set-Cookie'] = cookieName() + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000';
          }
        }
        return json(result, 200, extraHeaders);
      }

      if (path === '/api/admin/promos' && request.method === 'GET') {
        const now = Date.now();
        const day = kyivDayKey(now);
        const rawCodes = await listPromoCodes(env);
        const rawEntitlements = await listPremiumEntitlements(env);
        const providers = await listPremiumProviders(env);
        const settings = await getPremiumSettings(env);
        const usage = await loadPremiumUsageSummary(env, day);
        const codeTodayMap = new Map(usage.codeToday.map(c => [c.codeNorm, c]));
        const codes = rawCodes.map(c => {
          const cu = codeTodayMap.get(c.codeNorm);
          return { ...c, usedToday: cu ? cu.requests : 0, usersToday: cu ? cu.users : 0 };
        });
        const codeByNorm = new Map(codes.map(c => [c.codeNorm, c]));
        const installUsage = new Map(usage.installs.map(i => [i.installId, i]));
        const entitlements = [];
        for (const e of rawEntitlements) {
          let limit = e.dailyLimit || 0;
          let schedule = '';
          let totalLimit = 0;
          if (e.codeNorm) {
            let promo = codeByNorm.get(e.codeNorm);
            if (!promo) {
              try { promo = await getPromoByNorm(env, e.codeNorm); } catch { promo = null; }
            }
            if (promo) {
              limit = promoDailyLimitForDay(promo, now, e.updatedAt || now);
              schedule = promo.dailyLimitSchedule || '';
              totalLimit = promoTotalLimit(promo.totalLimit);
            }
          }
          const u = installUsage.get(e.installId);
          entitlements.push({
            ...e,
            active: e.premiumUntil > now,
            dailyLimit: limit,
            dailyLimitSchedule: schedule,
            totalLimit,
            usedTotal: e.usedTotal || 0,
            usedToday: u ? u.requestsToday : 0,
            requestsTotal: u ? u.requests : 0
          });
        }
        return json({
          codes,
          entitlements,
          providers,
          settings,
          usage,
          stats: {
            total: codes.length,
            unused: codes.filter(c => !c.usedBy && !c.revoked).length,
            used: codes.filter(c => !!c.usedBy && !c.revoked).length,
            revoked: codes.filter(c => c.revoked).length,
            activePremium: entitlements.filter(e => e.active).length,
            requestsToday: usage.totals.requestsToday,
            activeUsersToday: usage.totals.usersToday,
            requestsTotal: usage.totals.requests,
            tokensTotal: usage.totals.tokens,
            globalToday: usage.totals.globalToday,
            globalDailyLimit: settings.globalDailyLimit
          }
        });
      }

      if (path === '/api/admin/promos' && request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
        const action = str(body && body.action, 30);
        const days = promoDays(body && body.durationDays);
        const dailyLimit = promoDailyLimit(body && body.dailyLimit);
        const dailyLimitSchedule = formatPromoDailySchedule(body && body.dailyLimitSchedule);
        const totalLimit = promoTotalLimit(body && body.totalLimit);
        const label = str(body && body.label, 80).trim();
        const source = str(body && body.source, 40).trim() || (action === 'import' ? 'import' : 'admin');
        if (action === 'generate') {
          const count = Math.min(PROMO_MAX_GENERATE, Math.max(1, parseInt(body && body.count, 10) || 1));
          const created = [];
          let attempts = 0;
          while (created.length < count && attempts < count * 5 + 20) {
            attempts++;
            const norm = randomPromoCodeNorm();
            const res = await insertPromoCode(env, { norm, label, source, durationDays: days, dailyLimit, dailyLimitSchedule, totalLimit });
            if (res && res.row) created.push(res.row);
          }
          if (!created.length) return json({ error: 'Не вдалося створити промокоди' }, 500);
          await logAction(env, 'generate_promo_codes', created.length + ' шт.', (label ? label + ' · ' : '') + days + ' дн.' + (dailyLimitSchedule ? ' · графік ' + dailyLimitSchedule : (dailyLimit > 0 ? ' · ' + dailyLimit + '/день' : '')) + (totalLimit > 0 ? ' · всього ' + totalLimit : ''));
          return json({ ok: true, created, days, dailyLimit, dailyLimitSchedule, totalLimit });
        }
        if (action === 'import') {
          const raw = Array.isArray(body && body.codes)
            ? body.codes.map(String).join('\n')
            : String((body && (body.codes || body.text)) || '');
          const tokens = raw.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
          if (!tokens.length) return json({ error: 'Вставте один або кілька промокодів' }, 400);
          if (tokens.length > PROMO_MAX_IMPORT) return json({ error: 'Забагато кодів за раз (максимум ' + PROMO_MAX_IMPORT + ')' }, 400);
          const created = [];
          const duplicates = [];
          const invalid = [];
          const seen = new Set();
          for (const t of tokens) {
            const norm = canonicalPromoNorm(t);
            if (!norm) { invalid.push(str(t, 40)); continue; }
            if (seen.has(norm)) { duplicates.push(formatPromoCode(norm)); continue; }
            seen.add(norm);
            const res = await insertPromoCode(env, { norm, label, source: source || 'import', durationDays: days, dailyLimit, dailyLimitSchedule, totalLimit });
            if (res && res.row) created.push(res.row);
            else if (res && res.duplicate) duplicates.push(formatPromoCode(norm));
            else invalid.push(formatPromoCode(norm));
          }
          await logAction(env, 'import_promo_codes', created.length + ' шт.', (label ? label + ' · ' : '') + days + ' дн.' + (dailyLimitSchedule ? ' · графік ' + dailyLimitSchedule : (dailyLimit > 0 ? ' · ' + dailyLimit + '/день' : '')) + (totalLimit > 0 ? ' · всього ' + totalLimit : '') + ' · дублікатів ' + duplicates.length);
          return json({ ok: true, created, duplicates, invalid, days, dailyLimit, dailyLimitSchedule, totalLimit });
        }
        if (action === 'set_limit') {
          const promo = await getPromoById(env, body && body.id);
          if (!promo) return json({ error: 'Промокод не знайдено' }, 404);
          const limit = promoDailyLimit(body && body.dailyLimit);
          const schedule = Object.prototype.hasOwnProperty.call(body || {}, 'dailyLimitSchedule')
            ? formatPromoDailySchedule(body.dailyLimitSchedule)
            : formatPromoDailySchedule(promo.dailyLimitSchedule);
          const total = Object.prototype.hasOwnProperty.call(body || {}, 'totalLimit')
            ? promoTotalLimit(body.totalLimit)
            : promoTotalLimit(promo.totalLimit);
          const ok = await setPromoDailyLimit(env, promo.id, limit, schedule, total);
          if (!ok) return json({ error: 'Промокод не знайдено' }, 404);
          const termsText = schedule ? 'графік ' + schedule : (limit > 0 ? limit + '/день' : 'без ліміту');
          await logAction(env, 'set_promo_limit', '#' + promo.id, formatPromoCode(promo.codeNorm) + ' · ' + termsText + (total > 0 ? ' · всього ' + total : ''));
          return json({ ok: true, id: promo.id, dailyLimit: limit, dailyLimitSchedule: schedule, totalLimit: total });
        }
        if (action === 'save_provider') {
          const res = await savePremiumProvider(env, body);
          if (!res || res.error) return json({ error: (res && res.error) || 'Не вдалося зберегти провайдера' }, 400);
          const p = res.provider;
          await logAction(env, 'save_premium_provider', '#' + p.id, (p.name || p.model || '') + ' · ' + p.baseUrl + ' · ' + (p.enabled ? 'увімкнено' : 'вимкнено'));
          return json({ ok: true, provider: p });
        }
        if (action === 'delete_provider') {
          const id = parseInt(body && body.id, 10) || 0;
          const p = await getPremiumProviderRow(env, id);
          if (!p) return json({ error: 'Провайдера не знайдено' }, 404);
          const ok = await deletePremiumProvider(env, id);
          if (!ok) return json({ error: 'Провайдера не знайдено' }, 404);
          await logAction(env, 'delete_premium_provider', '#' + id, str(p.name || p.model, 80));
          return json({ ok: true });
        }
        if (action === 'test_provider') {
          const p = await getPremiumProviderRow(env, body && body.id);
          if (!p) return json({ error: 'Провайдера не знайдено' }, 404);
          const result = await testPremiumProvider(env, p);
          return json(result);
        }
        if (action === 'set_settings') {
          const saved = await savePremiumSettings(env, {
            globalDailyLimit: body && body.globalDailyLimit !== undefined ? body.globalDailyLimit : undefined,
            legacyFallback: body && body.legacyFallback !== undefined ? body.legacyFallback : undefined
          });
          await logAction(env, 'set_premium_settings', 'global', 'ліміт/день: ' + (saved.globalDailyLimit || 0) + ' · старий пул: ' + (saved.legacyFallback ? 'так' : 'ні'));
          return json({ ok: true, settings: saved });
        }
        if (action === 'grant_premium') {
          const installId = str(body && (body.installId || body.install_id), 80).trim();
          if (installId.length < 6) return json({ error: 'Вкажіть install_id' }, 400);
          const grantDays = promoDays(body && (body.durationDays !== undefined ? body.durationDays : body.days));
          const limit = promoDailyLimit(body && body.dailyLimit);
          const granted = await grantPremiumDays(env, installId, grantDays, '', Date.now(), limit, 'admin');
          await logAction(env, 'grant_premium', installId.slice(0, 12), grantDays + ' дн. · ' + (limit > 0 ? limit + '/день' : 'без ліміту'));
          return json({ ok: true, premiumUntil: granted.premiumUntil, days: grantDays, dailyLimit: limit });
        }
        if (action === 'revoke' || action === 'restore') {
          const revoked = action === 'revoke';
          const promo = await getPromoById(env, body && body.id);
          if (!promo) return json({ error: 'Промокод не знайдено' }, 404);
          const ok = await setPromoRevoked(env, promo.id, revoked);
          if (!ok) return json({ error: 'Промокод не знайдено' }, 404);
          let ended = false;
          if (revoked && promo.usedBy) {
            const ent = await getPremiumEntitlement(env, promo.usedBy);
            if (ent && ent.codeNorm === promo.codeNorm && ent.premiumUntil > Date.now()) {
              await endPremiumEntitlement(env, promo.usedBy, Date.now());
              ended = true;
            }
          }
          await logAction(env, revoked ? 'revoke_promo_code' : 'restore_promo_code', '#' + promo.id, formatPromoCode(promo.codeNorm) + (ended ? ' · premium ended' : ''));
          return json({ ok: true, revoked, ended });
        }
        if (action === 'end_premium') {
          const installId = str(body && (body.installId || body.install_id), 80).trim();
          if (installId.length < 6) return json({ error: 'Вкажіть install_id' }, 400);
          const ent = await getPremiumEntitlement(env, installId);
          if (!ent || ent.premiumUntil <= Date.now()) return json({ error: 'Активного преміуму не знайдено' }, 404);
          await endPremiumEntitlement(env, installId, Date.now());
          await logAction(env, 'end_premium', installId.slice(0, 12), 'premium ended');
          return json({ ok: true });
        }
        return json({ error: 'unknown action' }, 400);
      }

      if (path === '/api/admin/archive' && request.method === 'GET') {
        const info = await loadArchiveInfo(env);
        const access = await loadAccessControl(env, true);
        const sitePass = await getSitePassword(env);
        return json({
          ...info,
          control: {
            tgChannelUrl: access.control.tgChannelUrl || 'https://t.me/qrewsolver',
            sitePasswordConfigured: !!sitePass,
            sitePasswordFromEnv: !!(env.SITE_PASSWORD || '').trim()
          },
          actions: await loadAudit(env, 60),
          exports: {
            answersCsv: '/api/export?type=answers&format=csv&days=0',
            answersJson: '/api/export?type=answers&format=json&days=0',
            eventsJson: '/api/export?type=events&format=json&days=0',
            settingsJson: '/api/export?type=settings&format=json&days=0'
          }
        });
      }

      if (path === '/api/admin/archive/snapshot' && request.method === 'POST') {
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        if (body.action === 'delete') {
          const ok = await deleteArchiveSnapshot(env, body.id);
          if (!ok) return json({ error: 'Знімок не знайдено' }, 404);
          await logAction(env, 'delete_archive_snapshot', String(body.id || ''), 'deleted');
          return json({ ok: true });
        }
        try {
          const snap = await createArchiveSnapshot(env, body);
          await logAction(env, 'create_archive_snapshot', String(snap.id), snap.title + ' · ' + snap.sizeBytes + ' B');
          return json({ ok: true, snapshot: snap });
        } catch (e) {
          return json({ error: 'Не вдалося створити архівний знімок' }, 503);
        }
      }

      if (path === '/api/admin/archive/download' && request.method === 'GET') {
        const scope = url.searchParams.get('scope') === 'all' ? 'all' : (url.searchParams.get('scope') === 'events' ? 'events' : 'legacy');
        const payload = await buildArchivePayload(env, scope);
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        return new Response(JSON.stringify(payload, null, 1), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="solver-archive-' + scope + '-' + stamp + '.json"',
            'Cache-Control': 'no-store'
          }
        });
      }

      if (path === '/api/admin/archive/snapshot-download' && request.method === 'GET') {
        const id = parseInt(url.searchParams.get('id'), 10) || 0;
        const text = await loadArchiveSnapshotText(env, id);
        if (!text) return json({ error: 'Знімок не знайдено' }, 404);
        return new Response(text, {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="solver-archive-snapshot-' + id + '.json"',
            'Cache-Control': 'no-store'
          }
        });
      }

      return json({ error: 'not found' }, 404);
    }

    return json({ error: 'not found' }, 404);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      if (!env.TG_BOT_TOKEN || !env.TG_CHAT_ID) return;
      let y, installs, activeToday, active7d, answeredPct;
      if (env.DB) {
        const digest = await buildDailyDigestSql(env);
        const row = digest.row || {};
        y = {
          day: digest.yesterday,
          answers: num(row.yesterday_answers),
          opens: num(row.yesterday_opens),
          errors: num(row.yesterday_errors)
        };
        installs = num(row.installs);
        activeToday = num(row.active_today);
        active7d = num(row.active_7d);
        answeredPct = pct(num(row.answered), installs);
      } else {
        const events = await loadSummaryEvents(env);
        const s = summarize(events, {}, [], null);
        y = s.series[s.series.length - 2] || { answers: 0, opens: 0, errors: 0, day: '' };
        installs = s.totals.installs;
        activeToday = s.totals.activeToday;
        active7d = s.totals.active7d;
        answeredPct = s.funnel.answeredPct;
      }
      await sendTelegram(env,
        'Solver — статистика за вчора (' + y.day + ')\n' +
        'Відповідей: ' + y.answers + ' · запусків: ' + y.opens + ' · помилок: ' + y.errors + '\n' +
        'Усього встановлень: ' + installs + ' · активних сьогодні: ' + activeToday +
        ' · активних за 7 днів: ' + active7d + '\n' +
        'Воронка до першої відповіді: ' + answeredPct + '%');
    })());
  }
};
