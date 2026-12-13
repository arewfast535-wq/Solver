// Solver statistics backend (Cloudflare Worker + D1, free tier).
// Deploy: create a Worker, paste this file, bind a D1 database as DB,
// run schema.sql in the D1 console, set secrets:
//   ADMIN_TOKEN   - password for the dashboard (?token=...)
//   STATS_TOKEN   - optional shared token the app must send (X-Stats-Token)
//   TG_BOT_TOKEN / TG_CHAT_ID - optional, daily digest + install alerts
//
// Routes:
//   POST /event        collect one analytics event from the app
//   GET  /admin?token= dashboard HTML
//   GET  /api/summary?token=  dashboard data as JSON
//   GET  /health
//
// Without a DB binding it falls back to in-memory storage (local testing only;
// data is lost when the isolate restarts).

const memoryEvents = [];
const ALLOWED_EVENTS = new Set([
  'install', 'app_open', 'overlay_allowed', 'assistant_started',
  'answer_success', 'answer_error', 'prep_used', 'icon_changed',
  'bubble_color_changed', 'stealth_changed'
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

async function insertEvent(env, e) {
  if (env.DB) {
    await env.DB.prepare(
      'INSERT INTO events (install_id,event,ts,country,manufacturer,model,android,app_version,mode,duration_ms,confidence,search_used,error,key_index) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).bind(
      e.install_id, e.event, e.ts, e.country, e.manufacturer, e.model, e.android,
      e.app_version, e.mode, e.duration_ms, e.confidence, e.search_used, e.error, e.key_index
    ).run();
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
        hasOverlay: false, hasStarted: false, hasAnswer: false, keys: {}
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

  let answersTotal = 0, errorsTotal = 0;
  const modeCounts = {}, errorCounts = {}, keyCounts = {}, deviceCounts = {}, androidCounts = {}, versionCounts = {};
  const allDurations = [];
  for (const e of events) {
    if (e.event === 'answer_success') {
      answersTotal++;
      if (e.mode) modeCounts[e.mode] = (modeCounts[e.mode] || 0) + 1;
      if (e.duration_ms > 0) allDurations.push(e.duration_ms);
      if (typeof e.key_index === 'number' && e.key_index >= 0) keyCounts[e.key_index] = (keyCounts[e.key_index] || 0) + 1;
    }
    if (e.event === 'answer_error') {
      errorsTotal++;
      const k = e.error || 'error';
      errorCounts[k] = (errorCounts[k] || 0) + 1;
    }
  }
  for (const u of users) {
    const devKey = [u.manufacturer, u.model].filter(Boolean).join(' ') || 'unknown';
    deviceCounts[devKey] = (deviceCounts[devKey] || 0) + 1;
    if (u.android) androidCounts[u.android] = (androidCounts[u.android] || 0) + 1;
    if (u.appVersion) versionCounts[u.appVersion] = (versionCounts[u.appVersion] || 0) + 1;
  }

  const funnel = {
    installs: totalInstalls,
    overlay: users.filter(u => u.hasOverlay).length,
    started: users.filter(u => u.hasStarted).length,
    answered: users.filter(u => u.hasAnswer).length
  };
  const pct = (n, d) => d > 0 ? Math.round(n * 1000 / d) / 10 : 0;

  // Retention: share of installs old enough, active again on day+1 / day+7.
  let eligible1 = 0, retained1 = 0, eligible7 = 0, retained7 = 0;
  for (const u of users) {
    const d1 = dayDiff(u.firstTs, now);
    if (d1 >= 1) {
      eligible1++;
      const target = dayKey(u.firstTs + 86400000);
      if (u.activeDays.has(target)) retained1++;
    }
    if (d1 >= 7) {
      eligible7++;
      const target = dayKey(u.firstTs + 7 * 86400000);
      if (u.activeDays.has(target)) retained7++;
    }
  }

  // Last 14 days series
  const series = [];
  for (let i = 13; i >= 0; i--) {
    const day = dayKey(now - i * 86400000);
    let ans = 0, opens = 0, errs = 0;
    for (const e of events) {
      if (dayKey(e.ts) !== day) continue;
      if (e.event === 'answer_success') ans++;
      if (e.event === 'app_open' || e.event === 'install') opens++;
      if (e.event === 'answer_error') errs++;
    }
    series.push({ day, answers: ans, opens, errors: errs });
  }

  const perUser = users
    .map(u => ({
      idShort: u.id.slice(0, 8),
      country: u.country,
      manufacturer: u.manufacturer,
      device: [u.manufacturer, u.model].filter(Boolean).join(' ') || 'unknown',
      android: u.android,
      appVersion: u.appVersion,
      firstSeen: dayKey(u.firstTs),
      lastSeen: dayKey(u.lastTs),
      activeDays: u.activeDays.size,
      launches: u.launches,
      answers: u.answers,
      errors: u.errors,
      lastMode: u.lastMode,
      avgDurationMs: u.durations.length ? Math.round(u.durations.reduce((a, b) => a + b, 0) / u.durations.length) : 0
    }))
    .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
    .slice(0, 200);

  return {
    generatedAt: new Date(now).toISOString(),
    totals: {
      installs: totalInstalls,
      activeToday, active7d: since7.size, active30d: since30.size,
      launches: events.filter(e => e.event === 'app_open' || e.event === 'install').length,
      answers: answersTotal,
      errors: errorsTotal,
      errorRatePct: (answersTotal + errorsTotal) > 0 ? pct(errorsTotal, answersTotal + errorsTotal) : 0,
      avgAnswersPerUser: totalInstalls ? Math.round(answersTotal * 10 / totalInstalls) / 10 : 0,
      medianDurationMs: median(allDurations),
      avgDurationMs: allDurations.length ? Math.round(allDurations.reduce((a, b) => a + b, 0) / allDurations.length) : 0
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
    byMode: modeCounts,
    byError: errorCounts,
    byKey: keyCounts,
    byDevice: deviceCounts,
    byAndroid: androidCounts,
    byVersion: versionCounts,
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
    .slice(0, limit || 10);
}

function renderDashboard(s) {
  const t = s.totals;
  const f = s.funnel;
  const maxAns = Math.max(1, ...s.series.map(x => x.answers));
  const bars = s.series.map(x => {
    const h = Math.max(2, Math.round(x.answers * 100 / maxAns));
    return `<div class="col" title="${esc(x.day)}: відповідей ${x.answers}, запусків ${x.opens}, помилок ${x.errors}"><div class="bar" style="height:${h}%"></div><span>${esc(x.day.slice(5))}</span></div>`;
  }).join('');
  const funnelBar = (label, n, pctv) => `
    <div class="frow"><span class="flabel">${label}</span>
    <div class="ftrack"><div class="ffill" style="width:${Math.min(100, pctv)}%"></div></div>
    <span class="fnum">${n} (${pctv}%)</span></div>`;
  const listHtml = (items, empty) =>
    items.length
      ? items.map(([k, v]) => `<div class="lrow"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')
      : `<div class="muted">${empty}</div>`;
  const userRows = s.perUser.map(u => `<tr>
    <td>${esc(u.idShort)}<br><span class="muted">${esc(u.country)}</span></td>
    <td>${esc(u.device)}<br><span class="muted">${esc(u.manufacturer === 'Apple' ? 'iOS' : 'Android')} ${esc(u.android)} · v${esc(u.appVersion)}</span></td>
    <td>${esc(u.firstSeen)}</td><td>${esc(u.lastSeen)}</td>
    <td>${u.activeDays} дн.</td><td>${u.launches}</td><td><b>${u.answers}</b></td><td>${u.errors}</td>
    <td>${esc(u.lastMode)}</td><td>${u.avgDurationMs ? Math.round(u.avgDurationMs / 100) / 10 + ' c' : '—'}</td>
  </tr>`).join('');

  return `<!doctype html>
<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Solver — статистика</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0E0E11;color:#FAFAF7;margin:0;padding:20px 16px 40px}
.wrap{max-width:1080px;margin:0 auto}
h1{font-size:22px;margin:0 0 4px} .sub{color:#9B9BA4;font-size:13px;margin-bottom:20px}
h2{font-size:15px;margin:26px 0 10px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.card{background:#17171C;border:1px solid #26262E;border-radius:16px;padding:14px}
.card .n{font-size:26px;font-weight:800} .card .l{color:#9B9BA4;font-size:12px;margin-top:2px}
.panel{background:#17171C;border:1px solid #26262E;border-radius:16px;padding:16px}
.chart{display:flex;align-items:flex-end;gap:4px;height:150px}
.col{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%}
.col span{font-size:9px;color:#6E6E76;margin-top:4px}
.bar{width:70%;background:#FF4D2E;border-radius:4px 4px 0 0;min-height:2px}
.frow{display:flex;align-items:center;gap:10px;margin:8px 0}
.flabel{width:150px;font-size:13px} .ftrack{flex:1;height:16px;background:#212127;border-radius:8px;overflow:hidden}
.ffill{height:100%;background:#FF4D2E} .fnum{width:110px;font-size:13px;text-align:right}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px}
.lrow{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #212127;font-size:13px}
.muted{color:#6E6E76;font-size:12px}
table{border-collapse:collapse;width:100%;font-size:12.5px}
th,td{padding:8px 6px;border-bottom:1px solid #212127;text-align:left;vertical-align:top}
th{color:#9B9BA4;font-weight:600}
.scroll{overflow-x:auto}
</style></head><body><div class="wrap">
<h1>Solver — статистика</h1>
<div class="sub">Згенеровано ${esc(s.generatedAt.replace('T', ' ').slice(0, 16))} UTC · дані анонімні (номер установки, без особистих даних)</div>
<div class="cards">
  <div class="card"><div class="n">${t.installs}</div><div class="l">встановлень усього</div></div>
  <div class="card"><div class="n">${t.activeToday}</div><div class="l">активних сьогодні</div></div>
  <div class="card"><div class="n">${t.active7d}</div><div class="l">активних за 7 днів</div></div>
  <div class="card"><div class="n">${t.active30d}</div><div class="l">активних за 30 днів</div></div>
  <div class="card"><div class="n">${t.launches}</div><div class="l">запусків</div></div>
  <div class="card"><div class="n">${t.answers}</div><div class="l">відповідей отримано</div></div>
  <div class="card"><div class="n">${t.avgAnswersPerUser}</div><div class="l">відповідей на користувача</div></div>
  <div class="card"><div class="n">${t.errors} (${t.errorRatePct}%)</div><div class="l">помилок · частка від усіх запитів</div></div>
  <div class="card"><div class="n">${t.medianDurationMs ? (Math.round(t.medianDurationMs / 100) / 10) + ' c' : '—'}</div><div class="l">медіанний час відповіді</div></div>
</div>

<h2>Відповіді за останні 14 днів</h2>
<div class="panel"><div class="chart">${bars}</div></div>

<h2>Воронка: від встановлення до першої відповіді</h2>
<div class="panel">
  ${funnelBar('Встановили', f.installs, 100)}
  ${funnelBar('Дозволили поверх вікон', f.overlay, f.overlayPct)}
  ${funnelBar('Запустили помічника', f.started, f.startedPct)}
  ${funnelBar('Отримали відповідь', f.answered, f.answeredPct)}
  <div class="muted" style="margin-top:8px">Повернення: на 2-й день лишаються ${s.retention.d1Pct}% (з ${s.retention.d1Base} установок віком від доби), на 7-й день — ${s.retention.d7Pct}% (з ${s.retention.d7Base}).</div>
</div>

<div class="grid2">
  <div><h2>За режимами роботи</h2><div class="panel">${listHtml(topList(s.byMode), 'Поки немає відповідей')}</div></div>
  <div><h2>За ключами (1/2/3/4)</h2><div class="panel">${listHtml(topList(s.byKey).map(([k, v]) => ['ключ ' + (Number(k) + 1), v]), 'Поки немає відповідей')}</div></div>
  <div><h2>Пристрої</h2><div class="panel">${listHtml(topList(s.byDevice), 'Немає даних')}</div></div>
  <div><h2>Версії Android / застосунку</h2><div class="panel">
    ${listHtml(topList(s.byAndroid), 'Немає даних')}
    <div class="muted" style="margin-top:6px">Solver:</div>
    ${listHtml(topList(s.byVersion), '')}
  </div></div>
  <div><h2>Помилки</h2><div class="panel">${listHtml(topList(s.byError), 'Помилок не зафіксовано')}</div></div>
</div>

<h2>Користувачі (останні 200)</h2>
<div class="panel scroll"><table>
<thead><tr><th>Установка</th><th>Пристрій</th><th>Перший візит</th><th>Останній</th><th>Днів актив.</th><th>Запусків</th><th>Відповідей</th><th>Помилок</th><th>Режим</th><th>Середній час</th></tr></thead>
<tbody>${userRows || '<tr><td colspan="10" class="muted">Поки порожньо</td></tr>'}</tbody>
</table></div>
</div></body></html>`;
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
        key_index: typeof data.keyIndex === 'number' ? data.keyIndex : -1
      };
      try {
        await insertEvent(env, entry);
      } catch (e) {
        return json({ error: 'storage unavailable' }, 503);
      }
      // Owner alerts for the two moments that matter (app keeps its own TG too;
      // digest covers the rest). Avoid duplicates by only alerting on install.
      if (event === 'install') {
        await sendTelegram(env,
          'Новая установка Solver\ninstall: ' + installId.slice(0, 6) + '\n' +
          [entry.manufacturer, entry.model].filter(Boolean).join(' ') +
          ' · Android ' + entry.android + ' · v' + entry.app_version);
      }
      return json({ ok: true });
    }

    if (path === '/admin' || path === '/' || path === '/api/summary') {
      const gate = checkToken(request, env, 'x-admin-token', 'token');
      if (gate === 'not-configured') {
        return json({ error: 'ADMIN_TOKEN is not configured on the server' }, 503);
      }
      if (gate !== 'ok') return json({ error: 'unauthorized' }, 401);
      const summary = summarize(await loadEvents(env));
      if (path === '/api/summary') return json(summary);
      return new Response(renderDashboard(summary), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }

    return json({ error: 'not found' }, 404);
  },

  // Daily digest to the owner chat (configure a cron trigger 0 6 * * * UTC).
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
