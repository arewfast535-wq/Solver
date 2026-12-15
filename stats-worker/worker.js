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

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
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

async function insertEvent(env, e) {
  if (env.DB) {
    const baseBinds = [
      e.install_id, e.event, e.ts, e.country || '', e.manufacturer || '', e.model || '', e.android || '',
      e.app_version || '', e.mode || '', e.duration_ms || 0,
      (typeof e.confidence === 'number' ? e.confidence : null),
      e.search_used ? 1 : 0, e.error || '', (typeof e.key_index === 'number' ? e.key_index : -1),
      e.question || '', e.answer_text || '', e.tokens || 0, e.prompt_tokens || 0,
      e.completion_tokens || 0, e.options_count || 0
    ];
    try {
      await env.DB.prepare(
        'INSERT INTO events (' + EVENT_COLUMNS + ') VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
      ).bind(...baseBinds,
        e.options_json || '', e.answer_letter || '', e.explanation || '',
        e.setting_key || '', e.setting_value || '').run();
    } catch (_) {
      // DB not migrated yet (migration2.sql): fall back to legacy columns.
      await env.DB.prepare(
        'INSERT INTO events (' + EVENT_LEGACY_COLUMNS + ') VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
      ).bind(...baseBinds).run();
    }
  } else {
    memoryEvents.push(e);
  }
}

async function loadEvents(env) {
  if (env.DB) {
    const { results } = await env.DB.prepare(
      'SELECT * FROM events ORDER BY ts DESC LIMIT 200000'
    ).all();
    return results || [];
  }
  return memoryEvents.slice();
}

// ---------- Access control (bans, limits, force-update, kill switch) ----------
const memoryAccess = {
  control: { minVersionCode: 1, killSwitch: false, message: '', tgChannelUrl: 'https://t.me/qrewsolver' },
  bans: new Map()
};

function controlFromRows(rows) {
  const ctl = { minVersionCode: 1, killSwitch: false, message: '', tgChannelUrl: 'https://t.me/qrewsolver' };
  for (const r of rows || []) {
    if (r.key === 'min_version_code') ctl.minVersionCode = parseInt(r.value || '1', 10) || 1;
    if (r.key === 'kill_switch') ctl.killSwitch = r.value === '1';
    if (r.key === 'gate_message') ctl.message = r.value || '';
    if (r.key === 'tg_channel_url') ctl.tgChannelUrl = r.value || ctl.tgChannelUrl;
  }
  return ctl;
}

async function loadAccessControl(env) {
  if (env.DB) {
    try {
      const ctlRows = await env.DB.prepare('SELECT key, value FROM control').all();
      const bans = await env.DB.prepare(
        'SELECT install_id, banned, reason, daily_limit, updated_at FROM user_access ORDER BY updated_at DESC LIMIT 500'
      ).all();
      return {
        control: controlFromRows(ctlRows.results || []),
        bans: (bans.results || []).map(r => ({
          installId: r.install_id, banned: !!r.banned, reason: r.reason || '',
          dailyLimit: r.daily_limit || 0, updatedAt: r.updated_at || 0
        }))
      };
    } catch { /* tables may not exist yet (migration3 not run) */ }
  }
  return {
    control: { ...memoryAccess.control },
    bans: Array.from(memoryAccess.bans.values()).sort((a, b) => b.updatedAt - a.updatedAt)
  };
}

async function setControlValue(env, key, value) {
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
}

async function upsertUserAccess(env, installId, patch) {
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

function accessDecision(access, installId, versionCode) {
  const ctl = access.control || {};
  const row = (access.bans || []).find(b => b.installId === installId) || null;
  const tg = ctl.tgChannelUrl || 'https://t.me/qrewsolver';
  if (ctl.killSwitch) {
    return {
      blocked: true, code: 'kill_switch', tgChannelUrl: tg,
      message: ctl.message || 'Сервіс тимчасово зупинено власником. Спробуйте пізніше або слідкуйте за каналом.'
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
  const vc = parseInt(versionCode || '0', 10) || 0;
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

function normalizeDevice(manufacturer, model) {
  const mf = String(manufacturer || '').trim();
  const md = String(model || '').replace(/\s+/g, ' ').trim();
  if (/sdk_gphone|emulator|android sdk/i.test(md)) return 'Емулятор Android';
  if (!mf && /^iPhone/i.test(md)) return 'Apple iPhone (Safari)';
  if (!mf && /^iPad/i.test(md)) return 'Apple iPad (Safari)';
  const prettyMf = mf ? mf.charAt(0).toUpperCase() + mf.slice(1).toLowerCase() : '';
  return [prettyMf, md].filter(Boolean).join(' ') || 'Невідомий пристрій';
}

// Owner/emulator devices stay visible in a separate "internal" filter for
// debugging, but never count toward public statistics, exports or alerts.
const INTERNAL_DEVICE_RE = /24116RACCG|sdk_gphone|emulator|Android SDK built for|Android-x86_64|generic_x86|vbox86|goldfish|ranchu|AOSP on IA/i;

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

function providerGroup(k) {
  if (k === 90) return { id: 'packet', label: 'Packet (free)' };
  if (k === 91) return { id: 'vaaya', label: 'Vaaya (free)' };
  if (k === 92) return { id: 'kado', label: 'Kado (free)' };
  if (k === 93) return { id: 'openrouter', label: 'OpenRouter Muse (free)' };
  if (k === 94) return { id: 'gptoss', label: 'Vaaya GPT-OSS (free)' };
  if (k === 95) return { id: 'dlnew', label: 'DL.new DeepSeek (free)' };
  if (typeof k === 'number' && k >= 0 && k <= 15) return { id: 'legacy', label: 'Старий основний шлюз' };
  return { id: 'service', label: 'Службові та старі записи' };
}

function keyLabel(k) {
  return providerGroup(k).label;
}

function summarize(events) {
  const now = Date.now();
  const today = dayKey(now);
  const installs = new Map();

  for (const e of events) {
    const id = e.install_id;
    if (!id) continue;
    let u = installs.get(id);
    if (!u) {
      u = {
        id, firstTs: e.ts, lastTs: e.ts, country: '', manufacturer: '', model: '',
        android: '', appVersion: '', launches: 0, answers: 0, errors: 0,
        activeDays: new Set(), modes: {}, lastMode: '', durations: [], confs: [],
        hasOverlay: false, hasStarted: false, hasAnswer: false, keys: {},
        tokens: 0, lastQuestion: '', settings: {}, settingsTs: {},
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
    u.activeDays.add(dayKey(e.ts));
    if (e.event === 'app_open' || e.event === 'install') u.launches++;
    if (e.event === 'overlay_allowed') u.hasOverlay = true;
    if (e.event === 'assistant_started') u.hasStarted = true;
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
  const internalIds = internalInstallIds(events);
  const internalUsers = allUsers.filter(u => internalIds.has(u.id));
  const users = allUsers.filter(u => !internalIds.has(u.id));
  const realEvents = events.filter(e => !internalIds.has(e.install_id));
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
  const modeCounts = {}, errorCounts = {}, deviceCounts = {}, androidCounts = {}, versionCounts = {};
  const platformCounts = { android: 0, ios: 0, other: 0 };
  const allDurations = [];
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

  for (const e of realEvents) {
    if (e.event === 'answer_success') {
      answersTotal++;
      if (e.mode) modeCounts[e.mode] = (modeCounts[e.mode] || 0) + 1;
      if (e.duration_ms > 0) allDurations.push(e.duration_ms);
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
    const devKey = normalizeDevice(u.manufacturer, u.model);
    deviceCounts[devKey] = (deviceCounts[devKey] || 0) + 1;
    if (u.android) androidCounts[u.android] = (androidCounts[u.android] || 0) + 1;
    if (u.appVersion) versionCounts[u.appVersion] = (versionCounts[u.appVersion] || 0) + 1;
    if (u.manufacturer === 'Apple') platformCounts.ios++;
    else if (u.manufacturer) platformCounts.android++;
    else platformCounts.other++;
  }

  // Key health: healthy when it answered recently without fresh errors.
  const providerOrder = ['openrouter', 'kado', 'packet', 'vaaya', 'gptoss', 'legacy', 'service'];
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

  const funnel = {
    installs: totalInstalls,
    overlay: users.filter(u => u.hasOverlay).length,
    started: users.filter(u => u.hasStarted).length,
    answered: users.filter(u => u.hasAnswer).length
  };
  const pct = (n, d) => d > 0 ? Math.round(n * 1000 / d) / 10 : 0;

  let eligible1 = 0, retained1 = 0, eligible7 = 0, retained7 = 0;
  for (const u of users) {
    const d1 = dayDiff(u.firstTs, now);
    if (d1 >= 1) {
      eligible1++;
      if (u.activeDays.has(dayKey(u.firstTs + 86400000))) retained1++;
    }
    if (d1 >= 7) {
      eligible7++;
      if (u.activeDays.has(dayKey(u.firstTs + 7 * 86400000))) retained7++;
    }
  }

  const series = [];
  for (let i = 13; i >= 0; i--) {
    const day = dayKey(now - i * 86400000);
    let ans = 0, opens = 0, errs = 0, toks = 0;
    for (const e of realEvents) {
      if (dayKey(e.ts) !== day) continue;
      if (e.event === 'answer_success') { ans++; toks += num(e.tokens) || (num(e.prompt_tokens) + num(e.completion_tokens)); }
      if (e.event === 'app_open' || e.event === 'install') opens++;
      if (e.event === 'answer_error') errs++;
    }
    series.push({ day, answers: ans, opens, errors: errs, tokens: toks });
  }

  // Duration buckets: is Solver thinking long on simple questions?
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

  const answerEvents = realEvents.filter(e => e.event === 'answer_success');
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
    device: [e.manufacturer, e.model].filter(Boolean).join(' ') || 'unknown'
  });
  const slowAnswers = answerEvents
    .slice()
    .sort((a, b) => (b.duration_ms || 0) - (a.duration_ms || 0))
    .slice(0, 20)
    .map(answerView);

  const recentQuestions = answerEvents
    .filter(e => e.mode !== 'VIDEO_SCRIPT')
    .slice()
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 100)
    .map(answerView);

  const lowConfidence = answerEvents
    .filter(e => typeof e.confidence === 'number' && e.confidence < 0.6 && e.mode !== 'VIDEO_SCRIPT')
    .slice()
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 30)
    .map(answerView);

  const settingsDistribution = {};
  for (const u of users) {
    for (const [k, v] of Object.entries(u.settings || {})) {
      if (!settingsDistribution[k]) settingsDistribution[k] = {};
      settingsDistribution[k][v] = (settingsDistribution[k][v] || 0) + 1;
    }
  }

  const recentSettingChanges = realEvents
    .filter(e => e.event === 'setting_change')
    .slice()
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 100)
    .map(e => ({
      ts: e.ts, userShort: (e.install_id || '').slice(0, 8),
      key: e.setting_key || '', value: e.setting_value || '',
      device: [e.manufacturer, e.model].filter(Boolean).join(' ') || 'unknown'
    }));

  const perUser = allUsers
    .map(u => ({
      idShort: u.id.slice(0, 8),
      idFull: u.id,
      internal: internalIds.has(u.id),
      country: u.country,
      manufacturer: u.manufacturer,
      device: normalizeDevice(u.manufacturer, u.model),
      android: u.android,
      appVersion: u.appVersion,
      firstSeen: dayKey(u.firstTs),
      lastSeen: dayKey(u.lastTs),
      activeDays: u.activeDays.size,
      launches: u.launches,
      answers: u.answers,
      errors: u.errors,
      tokens: u.tokens,
      avgConfidence: u.confs.length ? Math.round(u.confs.reduce((a, b) => a + b, 0) / u.confs.length * 100) / 100 : 0,
      lastMode: u.lastMode,
      lastProvider: u.lastProvider, lastAnswer: u.lastAnswer,
      settings: u.settings || {},
      lastQuestion: u.lastQuestion,
      avgDurationMs: u.durations.length ? Math.round(u.durations.reduce((a, b) => a + b, 0) / u.durations.length) : 0
    }))
    .sort((a, b) => (a.internal ? 1 : 0) - (b.internal ? 1 : 0) || b.lastSeen.localeCompare(a.lastSeen))
    .slice(0, 500);

  const timelineItem = e => {
    const base = { ts: e.ts, kind: '', title: '', detail: '', provider: '', confidence: null, ansText: '', ansLetter: '' };
    if (e.event === 'settings_snapshot') return null;
    if (e.event === 'install') return { ...base, kind: 'Запуск', title: 'Перший запуск (встановлення)' };
    if (e.event === 'app_open') return { ...base, kind: 'Запуск', title: 'Запуск застосунку' };
    if (e.event === 'assistant_started') return { ...base, kind: 'Помічник', title: 'Помічника запущено' };
    if (e.event === 'overlay_allowed') return { ...base, kind: 'Дозвіл', title: 'Дозволено показ поверх вікон' };
    if (e.event === 'prep_used') return { ...base, kind: 'Перевірка себе', title: 'Використано «Перевір себе»' };
    if (e.event === 'setting_change') {
      return { ...base, kind: 'Налаштування', title: e.setting_key || '', detail: e.setting_value || '' };
    }
    if (e.event === 'answer_error') {
      return { ...base, kind: 'Помилка', title: e.error || 'Помилка відповіді' };
    }
    if (e.event === 'answer_success') {
      const opts = parseOptions(e);
      const detail = opts.length
        ? 'Варіанти: ' + opts.map((o, i) => ('ABCD'[i] || (i + 1)) + ') ' + o).join(' · ').slice(0, 280)
        : '';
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
    if (!installs.has(e.install_id)) continue;
    const item = timelineItem(e);
    if (!item) continue;
    if (!timelineByInstall.has(e.install_id)) timelineByInstall.set(e.install_id, []);
    timelineByInstall.get(e.install_id).push(item);
  }

  const sortedAllUsers = allUsers.slice().sort((a, b) => b.lastTs - a.lastTs);
  const detailUsers = sortedAllUsers
    .filter(u => internalIds.has(u.id))
    .concat(sortedAllUsers.filter(u => !internalIds.has(u.id)).slice(0, 60));
  const deviceDetails = detailUsers
    .map(u => ({
      installId: u.id,
      idShort: u.id.slice(0, 8),
      internal: internalIds.has(u.id),
      manufacturer: u.manufacturer || '',
      device: normalizeDevice(u.manufacturer, u.model),
      country: u.country,
      android: u.android,
      appVersion: u.appVersion,
      firstSeen: dayKey(u.firstTs),
      lastSeen: dayKey(u.lastTs),
      launches: u.launches,
      answers: u.answers,
      errors: u.errors,
      tokens: u.tokens,
      settings: u.settings || {},
      timeline: (timelineByInstall.get(u.id) || [])
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 120)
    }));

  const newInstallsToday = users.filter(u => dayKey(u.firstTs) === today).length;

  return {
    generatedAt: new Date(now).toISOString(),
    internal: {
      devices: internalUsers.length,
      events: events.length - realEvents.length
    },
    totals: {
      installs: totalInstalls,
      newToday: newInstallsToday,
      activeToday, active7d: since7.size, active30d: since30.size,
      launches: realEvents.filter(e => e.event === 'app_open' || e.event === 'install').length,
      answers: answersTotal,
      errors: errorsTotal,
      errorRatePct: (answersTotal + errorsTotal) > 0 ? pct(errorsTotal, answersTotal + errorsTotal) : 0,
      avgAnswersPerUser: totalInstalls ? Math.round(answersTotal * 10 / totalInstalls) / 10 : 0,
      medianDurationMs: median(allDurations),
      avgDurationMs: allDurations.length ? Math.round(allDurations.reduce((a, b) => a + b, 0) / allDurations.length) : 0,
      tokensTotal, searchUsedTotal,
      searchUsedPct: answersTotal ? pct(searchUsedTotal, answersTotal) : 0
    },
    funnel: {
      ...funnel,
      overlayPct: pct(funnel.overlay, funnel.installs),
      startedPct: pct(funnel.started, funnel.installs),
      answeredPct: pct(funnel.answered, funnel.installs)
    },
    retention: {
      d1Pct: pct(retained1, eligible1), d1Base: eligible1,
      d7Pct: pct(retained7, eligible7), d7Base: eligible7
    },
    platform: platformCounts,
    byMode: modeCounts,
    byError: errorCounts,
    byDevice: deviceCounts,
    byAndroid: androidCounts,
    byVersion: versionCounts,
    keys: keysHealth,
    durationBuckets: buckets,
    slowAnswers,
    recentQuestions,
    lowConfidence,
    settingsDistribution,
    recentSettingChanges,
    deviceDetails,
    series,
    perUser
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
  if (!ms) return '—';
  const d = new Date(ms);
  const today = dayKey(Date.now());
  const time = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  return dayKey(ms) === today ? time : dayKey(ms) + ' ' + time;
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportPayload(allEvents, type, days) {
  const now = Date.now();
  const since = days > 0 ? now - days * 86400000 : 0;
  const internalIds = internalInstallIds(allEvents);
  const events = allEvents.filter(e => !internalIds.has(e.install_id));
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
        device: [e.manufacturer, e.model].filter(Boolean).join(' ') || 'unknown',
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
        device: [e.manufacturer, e.model].filter(Boolean).join(' ') || 'unknown',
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

function renderDashboard(s, token) {
  const t = s.totals;
  const f = s.funnel;
  const ac = s.accessControl || { control: {}, bans: [] };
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
    'OpenRouter Muse (free)': 'Текст і картинки. Безкоштовна акція до 16 грудня — зараз основний сервіс.',
    'Kado (free)': 'Текст і картинки. Запасний сервіс, денний ліміт на кожний ключ, ключі ходять по черзі.',
    'Packet (free)': 'Тільки текст, картинки не розуміє. Безкоштовний до 16 грудня.',
    'Vaaya (free)': 'Запасний: Gemma — картинки, DeepSeek — текст.',
    'Vaaya GPT-OSS (free)': 'Запасний текстовий, спрацьовує лише при відмові Vaaya.',
    'Старий основний шлюз': 'Колишній сервіс (zro), усі його ключі 1–4 обʼєднано в цей рядок. Закритий, лишився для історії.',
    'Службові та старі записи': 'Не сервіс: сценарні відповіді відео та записи до розділення провайдерів в статистиці.'
  };
  const providerDesc = label => providerInfo[label] || 'Інші або службові записи.';

  const nowMs = Date.now();
  const OR_END_MS = Date.parse('2026-12-16T07:59:00Z');
  const PACKET_END_MS = Date.parse('2026-12-17T00:00:00Z');
  const visibleProviders = (s.keys || []).filter(k =>
    k.key !== 'legacy' && k.key !== 'service' &&
    !(k.key === 'openrouter' && nowMs > OR_END_MS) &&
    !(k.key === 'packet' && nowMs > PACKET_END_MS));
  const limitText = k => {
    const d = new Date(nowMs);
    const todayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    if (k.key === 'openrouter') {
      const u = (s.providerLimits || {}).openrouter;
      if (u) return 'Сьогодні використано: $' + u.usageDaily + ' · числовий ліміт API не встановлено';
      return 'Залишок API не показує (безкоштовний тариф)';
    }
    if (k.key === 'kado') {
      if (k.lastErrorTs >= todayStart && k.lastErrorTs >= k.lastSuccessTs && /daily|allowance/i.test(k.lastError || '')) {
        return 'Сьогодні вичерпано, скидання о 00:00 UTC';
      }
      return 'Активний, залишок API не показує (денний ліміт)';
    }
    if (k.key === 'packet') return 'Безкоштовний період до 16 грудня, залишок невідомий';
    if (k.key === 'vaaya' || k.key === 'gptoss') return 'Ліміт 30 запитів/хв, залишок у хвилині не показується';
    return '—';
  };

  const keyRows = visibleProviders.map(k => `<tr>
    <td><b>${esc(k.label)}</b> ${statusBadge(k.status)}<br><span class="muted">${esc(providerDesc(k.label))}</span></td>
    <td class="num">${k.success}</td><td class="num">${k.errors}</td>
    <td class="num">${k.searchPct ? k.searchPct + '%' : '—'}</td>
    <td class="num">${k.tokens.toLocaleString('uk-UA')}<br><span class="muted">${k.promptTokens.toLocaleString('uk-UA')} / ${k.completionTokens.toLocaleString('uk-UA')}</span></td>
    <td class="muted">${esc(limitText(k))}</td>
    <td>${fmtTime(k.lastSuccessTs)}</td>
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
    const isInternal = !!u.internal;
    const internalBadge = isInternal
      ? '<span class="badge" style="color:#93C5FD;background:rgba(147,197,253,.12);border-color:rgba(147,197,253,.4)">Службовий · не в статистиці</span> '
      : '';
    const status = internalBadge + (isBanned
      ? '<span class="badge" style="color:#FCA5A5;background:rgba(248,113,113,.14);border-color:rgba(248,113,113,.45)">Забанено</span>' + (acc.reason ? '<br><span class="muted">' + esc(acc.reason) + '</span>' : '')
      : limit
        ? '<span class="badge" style="color:#FBBF24;background:rgba(251,191,36,.12);border-color:rgba(251,191,36,.4)">Ліміт ' + limit + '/день</span>'
        : '<span class="badge" style="color:#4ADE80;background:rgba(74,222,128,.12);border-color:rgba(74,222,128,.4)">Активна</span>');
    const searchHay = (u.idFull + ' ' + u.idShort + ' ' + u.device + ' ' + u.manufacturer + ' ' + u.android + ' ' + u.country + ' ' + u.appVersion + (isInternal ? ' службовий internal' : '')).toLowerCase();
    const platform = u.manufacturer === 'Apple' ? 'iOS' : 'Android';
    const banBtn = isBanned
      ? '<button class="mini ok" onclick="quickUnban(\'' + esc(u.idFull || '') + '\')">Зняти бан</button>'
      : '<button class="mini danger" onclick="openDevice(\'' + esc(u.idShort) + '\',\'ban\')">Забанити</button>';
    return `<tr data-internal="${isInternal ? '1' : '0'}" data-status="${isBanned ? 'banned' : (limit ? 'limited' : 'active')}" data-answers="${u.answers}" data-search="${esc(searchHay)}">
      <td><b>${esc(u.device)}</b>${isInternal ? ' <span class="muted">(службовий)</span>' : ''}<br><span class="muted">${esc(platform)} ${esc(u.android)} · Solver v${esc(u.appVersion)} · ${esc(u.country || '—')}</span><br><span class="muted">перший візит: ${esc(u.firstSeen)}</span></td>
      <td><span class="mono" title="${esc(u.idFull || '')}">${esc(u.idShort)}</span><br><button class="mini ghost" onclick="copyId('${esc(u.idFull || '')}')">копіювати ID</button></td>
      <td>${esc(u.lastSeen)}</td>
      <td class="num">${u.activeDays}</td>
      <td class="num">${u.launches}</td>
      <td class="num"><b>${u.answers}</b></td>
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

  const devDataJson = JSON.stringify(s.deviceDetails || []).replace(/</g, '\\u003c');
  const usersJson = JSON.stringify((s.perUser || []).map(u => ({
    idShort: u.idShort, idFull: u.idFull, internal: !!u.internal, device: u.device, country: u.country,
    android: u.android, appVersion: u.appVersion, manufacturer: u.manufacturer,
    firstSeen: u.firstSeen, lastSeen: u.lastSeen, launches: u.launches,
    answers: u.answers, errors: u.errors, tokens: u.tokens, settings: u.settings || {}
  }))).replace(/</g, '\\u003c');
  const accessJson = JSON.stringify(ac.bans || []).replace(/</g, '\\u003c');
  const labelsJson = JSON.stringify(settingLabels).replace(/</g, '\\u003c');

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
.lede{color:#7C8DB0;font-size:13.5px;margin:0 0 18px}
h2{font-size:13px;margin:32px 0 12px;letter-spacing:.16em;text-transform:uppercase;color:#67E8F9}
h3{font-size:14px;margin:0 0 9px;color:#C7D5EE}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.card{background:#121826;border:1px solid #1E2A44;border-radius:16px;padding:15px 16px}
.card .n{font-family:ui-monospace,Consolas,monospace;font-size:26px;font-weight:800;color:#fff;letter-spacing:-.5px}
.card .l{color:#8FA3C4;font-size:11px;margin-top:4px;text-transform:uppercase;letter-spacing:.11em}
.card .s{color:#5F7396;font-size:11.5px;margin-top:2px}
.panel{background:#121826;border:1px solid #1E2A44;border-radius:16px;padding:18px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px}
.chart{display:flex;align-items:flex-end;gap:4px;height:140px}
.col{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;min-width:0}
.col span{font-size:9px;color:#5F7396;margin-top:5px;font-family:ui-monospace,Consolas,monospace}
.bars{display:flex;align-items:flex-end;gap:3px;height:112px;width:74%}
.bar{flex:1;border-radius:4px 4px 0 0;min-height:2px}
.b-open{background:linear-gradient(180deg,#67E8F9,#0891B2)}
.b-ans{background:linear-gradient(180deg,#86EFAC,#16A34A)}
.frow{display:flex;align-items:center;gap:10px;margin:10px 0}
.flabel{width:190px;font-size:13px;flex-shrink:0;color:#C7D5EE}
.ftrack{flex:1;height:12px;background:#0D1526;border:1px solid #1C2A47;border-radius:7px;overflow:hidden}
.ffill{height:100%;background:linear-gradient(90deg,#22D3EE,#A3E635)}
.fnum{width:110px;font-size:12.5px;text-align:right;flex-shrink:0;font-family:ui-monospace,Consolas,monospace;color:#8FA3C4}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.toolbar input[type=text]{flex:1;min-width:220px}
select{background:#0D1526;border:1px solid #26334D;border-radius:10px;color:#E7ECF5;padding:9px 11px;font-size:13px;font-family:inherit}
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
input,textarea{background:#0D1526;border:1px solid #26334D;border-radius:10px;color:#E7ECF5;padding:9px 11px;font-size:13px;font-family:inherit}
input:focus,textarea:focus{outline:2px solid rgba(34,211,238,.5);border-color:#22D3EE}
.btn{background:#22D3EE;color:#04202B;border:none;border-radius:11px;padding:10px 16px;font-size:13px;font-weight:800;cursor:pointer;font-family:inherit}
.btn:hover{background:#67E8F9}
.btn.ghost{background:transparent;color:#C7D5EE;border:1px solid #2A3B5F}
.btn.danger{background:#DC2626;color:#fff}
.btn.danger:hover{background:#EF4444}
.acform{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}
.acform label{font-size:12px;color:#8FA3C4;font-weight:600}
.note{background:rgba(251,191,36,.07);border:1px solid rgba(251,191,36,.3);color:#FDE68A;border-radius:14px;padding:12px 16px;font-size:13px;line-height:1.55;margin-top:12px}
.lrow{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid #1A2742;font-size:13px}
.lrow b{font-family:ui-monospace,Consolas,monospace;color:#67E8F9}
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
.tlev-head{display:flex;align-items:center;gap:9px}
.tlev-time{font-size:11px;color:#5F7396;font-family:ui-monospace,Consolas,monospace}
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
@media(max-width:760px){.shell,.topin{padding-left:14px;padding-right:14px}.flabel{width:120px}}
</style></head><body>
<header class="topbar"><div class="topin">
  <div class="mark">★</div>
  <div><div class="brand-name">Solver</div><div class="brand-sub">статистика власника</div></div>
  <div class="topright">
    <span class="chip">Android <b>${s.platform.android}</b></span>
    <span class="chip">iOS <b>${s.platform.ios}</b></span>
    <span class="chip">Оновлено <b>${esc(s.generatedAt.replace('T', ' ').slice(0, 16))} UTC</b></span>
    <a class="chip" href="/api/export?token=${encodeURIComponent(token)}&amp;type=answers&amp;format=json">Експорт JSON</a>
    <a class="chip" href="/api/export?token=${encodeURIComponent(token)}&amp;type=answers&amp;format=csv">Експорт CSV</a>
  </div>
</div></header>

<div class="shell">
  <h1>Огляд</h1>
  <p class="lede">Пристрої, активність і доступ. Питання та відповіді видно тільки всередині деталей окремого пристрою. Службові пристрої (телефон власника та емулятори) не входять у статистику.</p>

  <nav class="nav">
    <a href="#overview">Огляд</a>
    <a href="#devices">Пристрої</a>
    <a href="#access">Доступ</a>
    <a href="#providers">Сервіси</a>
    <a href="#details">Налаштування та зміни</a>
  </nav>

  <div class="cards" id="overview">
    <div class="card"><div class="n">${t.installs}</div><div class="l">Встановлень усього</div><div class="s">нових сьогодні: ${t.newToday}</div></div>
    <div class="card"><div class="n">${t.activeToday}</div><div class="l">Активних сьогодні</div><div class="s">7 днів: ${t.active7d} · 30 днів: ${t.active30d}</div></div>
    <div class="card"><div class="n">${t.launches.toLocaleString('uk-UA')}</div><div class="l">Запусків застосунку</div><div class="s">Android ${s.platform.android} · iOS ${s.platform.ios}</div></div>
    <div class="card"><div class="n">${t.answers.toLocaleString('uk-UA')}</div><div class="l">Відповідей видано</div><div class="s">${t.avgAnswersPerUser} на користувача</div></div>
    <div class="card"><div class="n">${t.errors}</div><div class="l">Помилок</div><div class="s">частка від запитів: ${t.errorRatePct}%</div></div>
    <div class="card"><div class="n">${bannedCount}</div><div class="l">Забанено установок</div><div class="s">з лімітом: ${limitedCount}</div></div>
  </div>

  <h2>Активність за 14 днів</h2>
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
      <option value="real" selected>Реальні користувачі</option>
      <option value="internal">Службові (не в статистиці)</option>
      <option value="active">Активні</option>
      <option value="banned">Забанені</option>
      <option value="limited">З лімітом</option>
      <option value="noanswers">Без відповідей</option>
    </select>
    <span class="muted" id="devCount"></span>
    <span class="muted" id="internalNote"></span>
  </div>
  <div class="tblwrap"><table id="devTable">
  <thead><tr><th>Пристрій</th><th>Установка</th><th>Останній візит</th><th>Днів</th><th>Запусків</th><th>Відповідей</th><th>Помилок</th><th>Статус</th><th>Дії</th></tr></thead>
  <tbody>${deviceRows || '<tr data-empty="1"><td colspan="9" class="muted">Поки порожньо</td></tr>'}</tbody>
  </table></div>
  <div class="muted" style="margin-top:8px">Забанені установки бачать екран із причиною при наступній перевірці доступу. Кнопка «Забанити» відкриває коротку форму з причиною; «Ліміт» задає денну норму відповідей (0 — без ліміту).</div>

  <h2 id="access">Керування доступом</h2>
  <div class="panel">
    <div class="muted" style="line-height:1.55;margin-bottom:6px">Поточний стан: мінімальна версія — <b style="color:#67E8F9">${esc(ac.control.minVersionCode || 1)}</b> (versionCode), аварійна зупинка — <b style="color:#67E8F9">${ac.control.killSwitch ? 'УВІМКНЕНО (усі заблоковані)' : 'вимкнено'}</b>, забанено установок: <b style="color:#67E8F9">${bannedCount}</b>.</div>
    <div class="acform">
      <label>Мін. versionCode</label>
      <input id="acMinVersion" type="number" min="1" value="${esc(ac.control.minVersionCode || 1)}" style="width:110px">
      <button class="btn" onclick="postAction({action:'set_min_version', minVersionCode: parseInt(document.getElementById('acMinVersion').value,10)||1})">Зберегти мінімальну версію</button>
      <button class="btn ${ac.control.killSwitch ? 'ghost' : 'danger'}" onclick="postAction({action:'set_kill_switch', enabled:${ac.control.killSwitch ? 'false' : 'true'}})">${ac.control.killSwitch ? 'Вимкнути аварійну зупинку' : 'УВІМКНУТИ аварійну зупинку для всіх'}</button>
    </div>
    <div class="acform">
      <label>Повідомлення користувачам</label>
      <input id="acMessage" type="text" placeholder="Необовʼязкове повідомлення при блокуванні/оновленні" value="${esc(ac.control.message || '')}" style="flex:1;min-width:260px">
      <button class="btn ghost" onclick="postAction({action:'set_message', message: document.getElementById('acMessage').value})">Зберегти повідомлення</button>
    </div>
    <h3 style="margin-top:16px">Забанені та обмежені установки</h3>
    <div class="scroll" style="overflow-x:auto"><table>
    <thead><tr><th>Установка</th><th>Статус</th><th>Причина</th><th>Ліміт</th><th>Оновлено</th><th>Дії</th></tr></thead>
    <tbody>${banRows || '<tr><td colspan="6" class="muted">Немає забанених чи обмежених установок</td></tr>'}</tbody>
    </table></div>
  </div>

  <h2 id="providers">Сервіси відповідей</h2>
  <div class="panel" style="overflow-x:auto"><table>
  <thead><tr><th>Сервіс</th><th>Відповідей</th><th>Помилок</th><th>Пошук %</th><th>Токени (усього / запит / відповідь моделі)</th><th>Ліміт / залишок</th><th>Остання успішна</th><th>Остання помилка</th></tr></thead>
  <tbody>${keyRows || '<tr><td colspan="8" class="muted">Поки немає даних</td></tr>'}</tbody>
  </table>
  <div class="note"><b>Як це читати:</b> кожен рядок — один активний сервіс, у порядку ланцюжка. Закриті сервіси (старий шлюз) і службові записи з таблиці прибрано. Колонка «Ліміт / залишок» показує все, що провайдер віддає через API; де API залишок не показує — так і написано, а стан видно за останніми успіхами та помилками.</div>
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
<script>
const ADMIN_TOKEN = ${JSON.stringify(token)};
const SETTING_LABELS = ${labelsJson};
const DEVICES = JSON.parse(document.getElementById('devdata').textContent || '[]');
const USERS = JSON.parse(document.getElementById('usersdata').textContent || '[]');
const ACCESS_LIST = JSON.parse(document.getElementById('accessdata').textContent || '[]');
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
function fmtTs(ts) {
  if (!ts) return '—';
  var d = new Date(ts);
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
}
let toastTimer = null;
function toast(msg) {
  var el = document.getElementById('toast');
  el.textContent = msg;
  el.style.display = 'block';
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.style.display = 'none'; }, 2600);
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

function applyFilter() {
  var q = (document.getElementById('devSearch').value || '').trim().toLowerCase();
  var f = document.getElementById('devFilter').value;
  var shown = 0, realTotal = 0, internalTotal = 0;
  var rows = document.querySelectorAll('#devTable tbody tr');
  rows.forEach(function (r) {
    if (r.getAttribute('data-empty') === '1') { r.style.display = 'none'; return; }
    var isInt = r.getAttribute('data-internal') === '1';
    if (isInt) internalTotal++; else realTotal++;
    var okQ = !q || (r.getAttribute('data-search') || '').includes(q);
    var okF;
    if (f === 'internal') okF = isInt;
    else if (f === 'real') okF = !isInt;
    else okF = !isInt && (
      (f === 'active' && r.getAttribute('data-status') === 'active')
      || (f === 'banned' && r.getAttribute('data-status') === 'banned')
      || (f === 'limited' && r.getAttribute('data-status') === 'limited')
      || (f === 'noanswers' && r.getAttribute('data-answers') === '0'));
    var show = okQ && okF;
    r.style.display = show ? '' : 'none';
    if (show) shown++;
  });
  var denom = f === 'internal' ? internalTotal : realTotal;
  document.getElementById('devCount').textContent = 'Показано ' + shown + ' з ' + denom;
  var note = document.getElementById('internalNote');
  if (note) note.textContent = internalTotal
    ? 'Службових пристроїв: ' + internalTotal + ' · не враховуються в статистиці'
    : '';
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
  document.getElementById('mSub').textContent = short + ' · ' + (country || '—') + ' · ' + platform + ' ' + (android || '—') + ' · Solver v' + (ver || '—');
  var acc = ACCESS_MAP[fullId] || null;
  var isInternal = d ? !!d.internal : !!u.internal;
  var statusHtml = '';
  var actions = '';
  if (isInternal) {
    statusHtml += '<div class="note" style="background:rgba(147,197,253,.08);border-color:rgba(147,197,253,.3);color:#BFDBFE;margin:8px 0">Службовий пристрій (власник або емулятор). Він не входить у статистику: встановлення, активність, Android/iOS, відповіді та експорт.</div>';
  }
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
  document.getElementById('mMeta').innerHTML = meta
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
    tl.innerHTML = '<div class="muted">Хронологія доступна для 60 останніх активних пристроїв. Цей пристрій — у списку вище з базовою інформацією.</div>';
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

export default {
  async fetch(request, env) {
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
      const migrateFrom = str(body.migrateFrom || body.migrate_from, 80);
      if (migrateFrom.length >= 6 && migrateFrom !== installId) {
        await migrateInstallId(env, migrateFrom, installId);
      }
      try {
        await insertEvent(env, entry);
      } catch (e) {
        return json({ error: 'storage unavailable' }, 503);
      }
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
      const access = await loadAccessControl(env);
      return json(accessDecision(access, installId, vc));
    }

    if (path === '/api/admin/control' && request.method === 'POST') {
      const gate = checkToken(request, env, 'x-admin-token', 'token');
      if (gate !== 'ok') return json({ error: 'unauthorized' }, 401);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'invalid json' }, 400); }
      const action = str(body.action, 40);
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
      return json({ ok: true, accessControl: await loadAccessControl(env) });
    }

    if (path === '/api/export') {
      const gate = checkToken(request, env, 'x-admin-token', 'token');
      if (gate === 'not-configured') {
        return json({ error: 'ADMIN_TOKEN is not configured on the server' }, 503);
      }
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
      const gate = checkToken(request, env, 'x-admin-token', 'token');
      if (gate === 'not-configured') {
        return json({ error: 'ADMIN_TOKEN is not configured on the server' }, 503);
      }
      if (gate !== 'ok') return json({ error: 'unauthorized' }, 401);
      const summary = summarize(await loadEvents(env));
      summary.accessControl = await loadAccessControl(env);
      summary.providerLimits = await loadProviderLimits(env);
      if (path === '/api/summary') return json(summary);
      return new Response(renderDashboard(summary, url.searchParams.get('token') || ''), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }

    return json({ error: 'not found' }, 404);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      if (!env.TG_BOT_TOKEN || !env.TG_CHAT_ID) return;
      const events = await loadEvents(env);
      const s = summarize(events);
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
