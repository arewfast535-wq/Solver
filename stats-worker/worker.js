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

function providerGroup(k) {
  if (k === 90) return { id: 'packet', label: 'Packet (free)' };
  if (k === 91) return { id: 'vaaya', label: 'Vaaya (free)' };
  if (k === 92) return { id: 'kado', label: 'Kado (free)' };
  if (k === 93) return { id: 'openrouter', label: 'OpenRouter Muse (free)' };
  if (k === 94) return { id: 'gptoss', label: 'Vaaya GPT-OSS (free)' };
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

  const users = Array.from(installs.values());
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

  for (const e of events) {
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
    for (const e of events) {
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

  const recentSettingChanges = events
    .filter(e => e.event === 'setting_change')
    .slice()
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 100)
    .map(e => ({
      ts: e.ts, userShort: (e.install_id || '').slice(0, 8),
      key: e.setting_key || '', value: e.setting_value || '',
      device: [e.manufacturer, e.model].filter(Boolean).join(' ') || 'unknown'
    }));

  const perUser = users
    .map(u => ({
      idShort: u.id.slice(0, 8),
      idFull: u.id,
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
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
    .slice(0, 300);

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
        detail,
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

  const deviceDetails = users
    .slice()
    .sort((a, b) => b.lastTs - a.lastTs)
    .slice(0, 60)
    .map(u => ({
      installId: u.id,
      idShort: u.id.slice(0, 8),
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
    totals: {
      installs: totalInstalls,
      newToday: newInstallsToday,
      activeToday, active7d: since7.size, active30d: since30.size,
      launches: events.filter(e => e.event === 'app_open' || e.event === 'install').length,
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

function exportPayload(events, type, days) {
  const now = Date.now();
  const since = days > 0 ? now - days * 86400000 : 0;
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
  const maxOpens = Math.max(1, ...s.series.map(x => x.opens));
  const bars = s.series.map(x => {
    const h = Math.max(2, Math.round(x.opens * 100 / maxOpens));
    return `<div class="col" title="${esc(x.day)}: запусків ${x.opens}, відповідей ${x.answers}, помилок ${x.errors}, токенів ${x.tokens}"><div class="bar" style="height:${h}%"></div><span>${esc(x.day.slice(5))}</span></div>`;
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
    mode: 'Режим', bubble_dp: 'Розмір зірки (dp)', bubble_alpha: 'Прозорість зірки',
    show_explanation: 'Пояснення', vibration: 'Вібрація', use_search: 'Веб-пошук (Exa)',
    answer_display: 'Вивід відповіді', answer_hold_sec: 'Тримати відповідь (с)',
    theme_mode: 'Тема', answer_lang: 'Мова відповіді', stealth_mode: 'Стелс-режим',
    app_icon: 'Іконка застосунку', bubble_color: 'Колір зірки', video_mode: 'Відеорежим'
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

  const banRows = (ac.bans || []).map(b => `<tr>
    <td title="${esc(b.installId)}">${esc((b.installId || '').slice(0, 8))}</td>
    <td>${b.banned ? '<span class="badge" style="color:#F87171;background:rgba(248,113,113,.13);border-color:#F8717144">Забанено</span>' : '<span class="muted">Ліміт</span>'}</td>
    <td>${esc(b.reason || '—')}</td>
    <td class="num">${b.dailyLimit ? b.dailyLimit + '/день' : '—'}</td>
    <td>${esc(fmtTime(b.updatedAt))}</td>
    <td><button class="mini" onclick="postAction({action:'unban',installId:'${esc(b.installId)}'})">Зняти бан</button>
    <button class="mini" onclick="postAction({action:'clear',installId:'${esc(b.installId)}'})">Прибрати</button></td>
  </tr>`).join('');

  const userSettingsShort = u => {
    const st = u.settings || {};
    const bits = [];
    if (st.mode) bits.push('режим: ' + st.mode);
    if (st.bubble_dp) bits.push('зірка: ' + st.bubble_dp + 'dp');
    if (st.use_search != null) bits.push('пошук: ' + (st.use_search === 'true' ? 'увімк' : 'вимк'));
    if (st.answer_display) bits.push('вивід: ' + st.answer_display);
    if (st.theme_mode) bits.push('тема: ' + st.theme_mode);
    return bits.join(' · ');
  };

  const normTxt = v => String(v || '').trim().toLowerCase();
  const letterBadge = q => q.answerLetter ? ` <span class="badge" style="color:#67E8F9;background:rgba(34,211,238,.13);border-color:rgba(34,211,238,.4)">${esc(q.answerLetter)}</span>` : '';

  const qaRows = (s.recentQuestions || []).map(q => `<tr data-dev="${esc((q.device || '') + ' ' + (q.installShort || ''))}">
    <td>${esc(fmtTime(q.ts))}</td>
    <td class="muted">${esc(q.device)}<br><a class="devlink" href="#dev-${esc(q.installShort || '')}">дії пристрою ↓</a></td>
    <td class="q">${esc(q.question || '(без тексту)')}</td>
    <td class="q">${(q.options && q.options.length)
      ? q.options.map((o, i) => {
          const chosen = normTxt(o) === normTxt(q.answerText);
          return `<div${chosen ? ' class="tl-answer"' : ''}>${('ABCD'[i] || String(i + 1)) + ')'} ${esc(o)}${chosen ? ' ✓' : ''}</div>`;
        }).join('')
      : '<span class="muted">без варіантів (письмова)</span>'}</td>
    <td class="q">${esc(q.answerText)}${letterBadge(q)}${q.explanation ? `<br><span class="muted">${esc(q.explanation)}</span>` : ''}</td>
    <td>${esc(q.key)}<br><span class="muted">${esc(q.mode)}</span></td>
    <td class="num">${q.confidence ? Math.round(q.confidence * 100) + '%' : '—'}</td>
    <td class="num">${q.tokens || '—'}</td>
  </tr>`).join('');

  const kindColors = {
    'Запуск': '#22D3EE', 'Помічник': '#A3E635', 'Дозвіл': '#A78BFA',
    'Відповідь': '#4ADE80', 'Помилка': '#F87171', 'Налаштування': '#FBBF24',
    'Перевір себе': '#F472B6'
  };
  const deviceDetailBlocks = (s.deviceDetails || []).map(d => {
    const settingsBits = Object.entries(d.settings || {})
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => `<span class="chip">${esc(settingLabels[k] || k)}: <b>${esc(v)}</b></span>`)
      .join(' ') || '<span class="muted">налаштувань ще немає</span>';
    const rows = (d.timeline || []).map(ev => {
      const color = kindColors[ev.kind] || '#94A3B8';
      const main = ev.kind === 'Налаштування'
        ? `<b>${esc(settingLabels[ev.title] || ev.title)}</b> → ${esc(ev.detail)}`
        : `<b>${esc(ev.title)}</b>`;
      const answerLine = ev.kind === 'Відповідь' && ev.ansText
        ? `<br><span class="tl-answer">→ ${esc(ev.ansLetter ? ev.ansLetter + ' · ' : '')}${esc(ev.ansText)} ✓</span>`
        : '';
      const meta = [
        ev.provider ? 'сервіс: ' + ev.provider : '',
        ev.confidence != null ? 'впевненість: ' + Math.round(ev.confidence * 100) + '%' : ''
      ].filter(Boolean).join(' · ');
      return `<tr>
        <td>${esc(fmtTime(ev.ts))}</td>
        <td><span class="badge" style="color:${color};background:${color}1F;border-color:${color}44">${esc(ev.kind)}</span></td>
        <td class="q">${main}${answerLine}${ev.detail && ev.kind !== 'Налаштування' ? `<br><span class="muted">${esc(ev.detail)}</span>` : ''}${meta ? `<br><span class="muted">${esc(meta)}</span>` : ''}</td>
      </tr>`;
    }).join('');
    return `<details class="panel" id="dev-${esc(d.idShort)}" style="margin-bottom:10px">
      <summary>${esc(d.device)} · ${esc(d.idShort)} · ${esc(d.country || '—')} · Android ${esc(d.android || '—')} · Solver v${esc(d.appVersion || '—')}</summary>
      <div class="muted" style="margin:10px 0">Перший візит: ${esc(d.firstSeen)} · Останній: ${esc(d.lastSeen)} · Запусків: ${d.launches} · Відповідей: ${d.answers} · Помилок: ${d.errors} · Токенів: ${d.tokens ? d.tokens.toLocaleString('uk-UA') : '—'}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${settingsBits}</div>
      <div class="scroll"><table>
      <thead><tr><th>Час</th><th>Тип</th><th>Що відбулося</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="3" class="muted">Подій ще немає</td></tr>'}</tbody>
      </table></div>
    </details>`;
  }).join('');

  const userRows = s.perUser.map(u => `<tr>
    <td>${esc(u.idShort)}<br><span class="muted">${esc(u.country)}</span><br><button class="mini" onclick="fillBan('${esc(u.idFull || '')}')">Бан / ліміт</button><br><a class="devlink" href="#dev-${esc(u.idShort)}">дії пристрою ↓</a></td>
    <td><b>${esc(u.device)}</b><br><span class="muted">${esc(u.manufacturer === 'Apple' ? 'iOS' : 'Android')} ${esc(u.android)} · Solver v${esc(u.appVersion)}</span></td>
    <td>${esc(u.firstSeen)}</td><td>${esc(u.lastSeen)}</td>
    <td class="num">${u.activeDays}</td><td class="num">${u.launches}</td><td class="num"><b>${u.answers}</b></td><td class="num">${u.errors}</td>
    <td class="num">${u.tokens ? u.tokens.toLocaleString('uk-UA') : '—'}</td>
    <td class="muted">${esc(userSettingsShort(u) || '—')}</td>
  </tr>`).join('');

  return `<!doctype html>
<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Solver — телеметрія власника</title>
<style>
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#05070D;color:#E6EDF7;font-variant-numeric:tabular-nums;
background-image:linear-gradient(rgba(56,189,248,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(56,189,248,.05) 1px,transparent 1px);
background-size:44px 44px}
.topbar{position:sticky;top:0;z-index:5;background:rgba(5,7,13,.92);backdrop-filter:blur(8px);border-bottom:1px solid #16233C}
.topin{max-width:1240px;margin:0 auto;padding:16px 24px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.mark{width:44px;height:44px;border:1px solid #22D3EE;border-radius:12px;color:#22D3EE;display:flex;align-items:center;justify-content:center;font-size:22px;box-shadow:0 0 18px rgba(34,211,238,.28) inset}
.brand-name{font-size:19px;font-weight:900;letter-spacing:.14em;color:#fff;text-transform:uppercase}
.brand-sub{font-size:11px;color:#7C8DB0;letter-spacing:.18em;text-transform:uppercase}
.topright{margin-left:auto;display:flex;gap:8px;flex-wrap:wrap}
.chip{border:1px solid #22345A;background:#0B1220;border-radius:999px;padding:7px 12px;font-size:12px;color:#AFC3E4}
.chip b{color:#fff}
.shell{max-width:1240px;margin:0 auto;padding:18px 24px 64px}
.nav{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 22px}
.nav a{color:#9FB2D4;text-decoration:none;border:1px solid #1C2A47;background:#0A101F;border-radius:10px;padding:8px 13px;font-size:12.5px;font-weight:700;letter-spacing:.04em}
.nav a:hover{color:#67E8F9;border-color:#22D3EE}
h1{font-size:25px;margin:6px 0 4px;letter-spacing:-.3px}
.lede{color:#7C8DB0;font-size:13.5px;margin:0 0 18px}
h2{font-size:13px;margin:34px 0 12px;letter-spacing:.18em;text-transform:uppercase;color:#67E8F9}
h3{font-size:14px;margin:0 0 8px;color:#C7D5EE}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(158px,1fr));gap:10px}
.card{background:linear-gradient(180deg,#0C1426,#080E1B);border:1px solid #1C2A47;border-top:3px solid #22D3EE;border-radius:14px;padding:15px}
.card.lime{border-top-color:#A3E635}.card.violet{border-top-color:#A78BFA}.card.amber{border-top-color:#FBBF24}.card.rose{border-top-color:#FB7185}
.card .n{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:27px;font-weight:800;color:#fff;letter-spacing:-.5px}
.card .l{color:#8FA3C4;font-size:11px;margin-top:4px;text-transform:uppercase;letter-spacing:.12em}
.card .s{color:#5F7396;font-size:11.5px;margin-top:2px}
.panel{background:#090F1D;border:1px solid #1C2A47;border-radius:16px;padding:18px}
.chart{display:flex;align-items:flex-end;gap:4px;height:150px}
.col{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%}
.col span{font-size:9px;color:#5F7396;margin-top:5px;font-family:ui-monospace,Consolas,monospace}
.bar{width:72%;background:linear-gradient(180deg,#67E8F9,#0891B2);border-radius:5px 5px 0 0;min-height:2px}
.frow{display:flex;align-items:center;gap:10px;margin:10px 0}
.flabel{width:210px;font-size:13px;flex-shrink:0;color:#C7D5EE}
.ftrack{flex:1;height:13px;background:#101A30;border:1px solid #1C2A47;border-radius:7px;overflow:hidden}
.ffill{height:100%;background:linear-gradient(90deg,#22D3EE,#A3E635)}
.fnum{width:120px;font-size:13px;text-align:right;flex-shrink:0;font-family:ui-monospace,Consolas,monospace;color:#8FA3C4}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px}
.grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}
.lrow{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid #12203C;font-size:13px}
.lrow b{font-family:ui-monospace,Consolas,monospace;color:#67E8F9}
.muted{color:#7286A8;font-size:12px}
.badge{display:inline-block;border:1px solid;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:700;vertical-align:middle;white-space:nowrap}
table{border-collapse:collapse;width:100%;font-size:12.5px}
th,td{padding:9px 8px;border-bottom:1px solid #12203C;text-align:left;vertical-align:top}
th{background:#0B1226;color:#7C8DB0;font-weight:700;white-space:nowrap;font-size:11px;text-transform:uppercase;letter-spacing:.08em}
td.num{font-family:ui-monospace,Consolas,monospace}
.scroll{overflow-x:auto}
.note{background:rgba(251,191,36,.07);border:1px solid rgba(251,191,36,.35);color:#FDE68A;border-radius:14px;padding:12px 16px;font-size:13px;line-height:1.55;margin-top:12px}
input,textarea{background:#0B1220;border:1px solid #26334D;border-radius:10px;color:#E6EDF7;padding:9px 11px;font-size:13px;font-family:inherit}
input:focus,textarea:focus{outline:2px solid rgba(34,211,238,.55);border-color:#22D3EE}
.btn{background:#22D3EE;color:#04202B;border:none;border-radius:10px;padding:9px 16px;font-size:13px;font-weight:800;cursor:pointer}
.btn:hover{background:#67E8F9}
.btn.ghost{background:transparent;color:#C7D5EE;border:1px solid #2A3B5F}
.btn.danger{background:#DC2626;color:#fff}
.btn.danger:hover{background:#EF4444}
.mini{background:rgba(248,113,113,.12);color:#FCA5A5;border:1px solid rgba(248,113,113,.4);border-radius:999px;padding:3px 10px;font-size:11px;font-weight:700;cursor:pointer;margin-top:4px}
.acform{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0}
.devlink{color:#67E8F9;font-size:12px;font-weight:700;text-decoration:none}
.devlink:hover{text-decoration:underline}
details.panel summary{cursor:pointer;font-weight:700;color:#E6EDF7;font-size:13.5px}
details.panel{margin-bottom:10px}
.tl-answer{color:#E6EDF7;font-weight:600}
.acform label{font-size:12px;color:#8FA3C4;font-weight:600}
@media(max-width:760px){.flabel{width:125px}.shell,.topin{padding-left:14px;padding-right:14px}}
</style></head><body>
<header class="topbar"><div class="topin">
  <div class="mark">✦</div>
  <div><div class="brand-name">Solver</div><div class="brand-sub">телеметрія власника</div></div>
  <div class="topright">
    <span class="chip">Android <b>${s.platform.android}</b></span>
    <span class="chip">iOS <b>${s.platform.ios}</b></span>
    <span class="chip">Оновлено <b>${esc(s.generatedAt.replace('T', ' ').slice(0, 16))} UTC</b></span>
  </div>
</div></header>

<div class="shell">
  <h1>Хто користується Solver</h1>
  <p class="lede">Встановлення, пристрої, активність і версії. Дані про зміст питань тут не показуються.</p>

  <nav class="nav">
    <a href="#overview">Огляд</a>
    <a href="#providers">Сервіси відповідей</a>
    <a href="#qa">Питання та відповіді</a>
    <a href="#settings">Налаштування</a>
    <a href="#access">Керування доступом</a>
    <a href="#users">Користувачі</a>
    <a href="#devicedetails">Дії пристроїв</a>
    <a href="#devices">Пристрої та версії</a>
  </nav>

  <div class="cards" id="overview">
    <div class="card"><div class="n">${t.installs}</div><div class="l">Встановлень усього</div><div class="s">нових сьогодні: ${t.newToday}</div></div>
    <div class="card lime"><div class="n">${t.activeToday}</div><div class="l">Активних сьогодні</div><div class="s">7 днів: ${t.active7d} · 30 днів: ${t.active30d}</div></div>
    <div class="card violet"><div class="n">${t.launches}</div><div class="l">Запусків застосунку</div><div class="s">Android ${s.platform.android} · iOS ${s.platform.ios}</div></div>
    <div class="card"><div class="n">${t.answers}</div><div class="l">Відповідей видано</div><div class="s">${t.avgAnswersPerUser} на користувача</div></div>
    <div class="card rose"><div class="n">${t.errors}</div><div class="l">Помилок</div><div class="s">частка від запитів: ${t.errorRatePct}%</div></div>
    <div class="card amber"><div class="n">${t.tokensTotal.toLocaleString('uk-UA')}</div><div class="l">Токенів витрачено</div><div class="s">усі сервіси разом · пошук спрацював ${t.searchUsedPct}% разів</div></div>
  </div>

  <h2>Активність за 14 днів</h2>
  <div class="panel"><div class="chart">${bars}</div>
  <div class="muted" style="margin-top:8px">Стовпчик = запуски за день. Наведи курсор: запуски, відповіді, помилки, токени.</div></div>

  <h2>Від встановлення до першої відповіді</h2>
  <div class="panel">
    ${funnelBar('Встановили', f.installs, 100)}
    ${funnelBar('Дозволили поверх вікон (Android)', f.overlay, f.overlayPct)}
    ${funnelBar('Запустили помічника', f.started, f.startedPct)}
    ${funnelBar('Отримали відповідь', f.answered, f.answeredPct)}
    <div class="muted" style="margin-top:8px">Повернення: на 2-й день лишаються ${s.retention.d1Pct}% (з ${s.retention.d1Base} установок віком від доби), на 7-й день — ${s.retention.d7Pct}% (з ${s.retention.d7Base}).</div>
  </div>

  <h2 id="providers">Сервіси відповідей</h2>
  <div class="panel scroll"><table>
  <thead><tr><th>Сервіс</th><th>Відповідей</th><th>Помилок</th><th>Пошук %</th><th>Токени (усього / запит / відповідь моделі)</th><th>Ліміт / залишок</th><th>Остання успішна</th><th>Остання помилка</th></tr></thead>
  <tbody>${keyRows || '<tr><td colspan="8" class="muted">Поки немає даних</td></tr>'}</tbody>
  </table>
  <div class="note"><b>Як це читати:</b> кожен рядок — один активний сервіс, у порядку ланцюжка. Закриті сервіси (старий шлюз) і службові записи з таблиці прибрано. Колонка «Ліміт / залишок» показує все, що провайдер віддає через API; де API залишок не показує — так і написано, а стан видно за останніми успіхами та помилками.</div>
  </div>

  <h2 id="qa">Питання та відповіді</h2>
  <div class="panel" style="margin-bottom:12px">
    <div class="muted" style="line-height:1.55">Кожне питання окремим рядком: текст питання, усі варіанти (обраний позначено ✓), відповідь моделі з літерою і пояснення. Файл для перевірки моделлю-аудитором: <span class="tabs" style="display:inline-flex;vertical-align:middle"><a href="/api/export?token=${encodeURIComponent(token)}&amp;type=answers&amp;format=json">JSON</a> <a href="/api/export?token=${encodeURIComponent(token)}&amp;type=answers&amp;format=json&amp;days=7">JSON за 7 днів</a> <a href="/api/export?token=${encodeURIComponent(token)}&amp;type=answers&amp;format=csv">CSV</a></span></div>
    <div style="margin-top:12px"><input id="qaFilter" type="text" placeholder="Фільтр: текст питання, відповіді або пристрою…" style="width:min(520px,100%)"></div>
  </div>
  <div class="panel scroll"><table id="qaTable">
  <thead><tr><th>Час</th><th>Пристрій</th><th>Питання</th><th>Варіанти</th><th>Відповідь</th><th>Сервіс / режим</th><th>Впевненість</th><th>Токени</th></tr></thead>
  <tbody>${qaRows || '<tr><td colspan="8" class="muted">Поки немає питань із текстом</td></tr>'}</tbody>
  </table></div>

  <h2 id="settings">Налаштування користувачів</h2>
  <div class="muted" style="margin-bottom:10px">Поточні значення в останніх установках. Знімок приходить при кожному запуску, зміни — одразу.</div>
  <div class="grid2">${settingDistPanels || '<div class="panel muted">Поки немає даних</div>'}</div>
  <h2>Останні зміни налаштувань</h2>
  <div class="panel scroll"><table>
  <thead><tr><th>Час</th><th>Установка</th><th>Налаштування</th><th>Нове значення</th><th>Пристрій</th></tr></thead>
  <tbody>${settingChangeRows || '<tr><td colspan="5" class="muted">Змін поки не зафіксовано</td></tr>'}</tbody>
  </table></div>

  <h2 id="access">Керування доступом</h2>
  <div class="panel">
    <div class="muted" style="line-height:1.55;margin-bottom:6px">Поточний стан: мінімальна версія — <b style="color:#67E8F9">${esc(ac.control.minVersionCode || 1)}</b> (versionCode), аварійна зупинка — <b style="color:#67E8F9">${ac.control.killSwitch ? 'УВІМКНЕНО (усі заблоковані)' : 'вимкнено'}</b>, забанено установок: <b style="color:#67E8F9">${(ac.bans || []).filter(b => b.banned).length}</b>. Застосунки 1.2.2 і новіші перевіряють це при кожному вході.</div>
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
    <div class="acform">
      <label>Установка (ID або перші 8 символів)</label>
      <input id="acInstall" type="text" placeholder="наприклад 1a2b3c4d" style="width:300px">
      <label>Причина</label>
      <input id="acReason" type="text" placeholder="причина бана (покажеться користувачу)" style="flex:1;min-width:220px">
      <button class="btn danger" onclick="postAction({action:'ban', installId: document.getElementById('acInstall').value, reason: document.getElementById('acReason').value})">Забанити</button>
      <button class="btn ghost" onclick="postAction({action:'unban', installId: document.getElementById('acInstall').value})">Зняти бан</button>
    </div>
    <div class="acform">
      <label>Ліміт відповідей на день для установки</label>
      <input id="acLimit" type="number" min="0" placeholder="0 = без ліміту" style="width:150px">
      <button class="btn" onclick="postAction({action:'set_limit', installId: document.getElementById('acInstall').value, dailyLimit: parseInt(document.getElementById('acLimit').value,10)||0})">Зберегти ліміт</button>
      <button class="btn ghost" onclick="fillFromUsers()">ID береться кнопкою «Бан / ліміт» у таблиці користувачів</button>
    </div>
  </div>
  <h3 style="margin-top:18px">Забанені та обмежені установки</h3>
  <div class="panel scroll"><table>
  <thead><tr><th>Установка</th><th>Статус</th><th>Причина</th><th>Ліміт</th><th>Оновлено</th><th>Дії</th></tr></thead>
  <tbody>${banRows || '<tr><td colspan="6" class="muted">Немає забанених чи обмежених установок</td></tr>'}</tbody>
  </table></div>

  <h2 id="users">Користувачі</h2>
  <div class="panel scroll"><table>
  <thead><tr><th>Установка</th><th>Телефон</th><th>Перший візит</th><th>Останній візит</th><th>Днів активності</th><th>Запусків</th><th>Відповідей</th><th>Помилок</th><th>Токенів</th><th>Налаштування зараз</th></tr></thead>
  <tbody>${userRows || '<tr><td colspan="10" class="muted">Поки порожньо</td></tr>'}</tbody>
  </table></div>

  <h2 id="devicedetails">Дії по пристроях</h2>
  <div class="muted" style="margin-bottom:10px">По кожному встановленню окремо: запуски, відповіді з питаннями та варіантами, зміни налаштувань і помилки — хронологією згори донизу. Відкривається також за посиланням «дії пристрою» у таблицях вище.</div>
  ${deviceDetailBlocks || '<div class="panel muted">Поки немає пристроїв</div>'}

  <div class="grid3" id="devices">
    <div><h2>Телефони</h2><div class="panel">${listHtml(topList(s.byDevice), 'Немає даних')}</div></div>
    <div><h2>Версії</h2><div class="panel">
      <div class="muted">Android:</div>
      ${listHtml(topList(s.byAndroid), 'Немає даних')}
      <div class="muted" style="margin-top:8px">Solver:</div>
      ${listHtml(topList(s.byVersion), '')}
    </div></div>
    <div><h2>Помилки</h2><div class="panel">${listHtml(topList(s.byError), 'Помилок не зафіксовано')}</div></div>
  </div>
</div>
<script>
const ADMIN_TOKEN = ${JSON.stringify(token)};
async function postAction(payload) {
  try {
    const resp = await fetch('/api/admin/control?token=' + encodeURIComponent(ADMIN_TOKEN), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { alert('Помилка: ' + (data.error || resp.status)); return; }
    location.reload();
  } catch (e) { alert('Помилка мережі: ' + e); }
}
const qaInput = document.getElementById('qaFilter');
if (qaInput) {
  qaInput.addEventListener('input', () => {
    const q = qaInput.value.trim().toLowerCase();
    document.querySelectorAll('#qaTable tbody tr').forEach(r => {
      r.style.display = !q || r.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
}
function fillBan(id) {
  const el = document.getElementById('acInstall');
  if (el && id) { el.value = id; el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); }
}
function fillFromUsers() {
  const el = document.getElementById('acInstall');
  if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); }
}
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
      try {
        await insertEvent(env, entry);
      } catch (e) {
        return json({ error: 'storage unavailable' }, 503);
      }
      if (event === 'install') {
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
