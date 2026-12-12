// Solver worker for the iOS Safari userscript.
// Deploy free on Cloudflare Workers. Secrets (Settings -> Variables):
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

function extractJson(raw) {
  const cleaned = String(raw || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { return null; }
}

async function callModel(env, messages, maxTokens) {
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
    try {
      const resp = await fetch(endpoint(env), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body
      });
      const text = await resp.text();
      if (resp.ok) {
        keyCursor = (keyCursor + i + 1) % keys.length;
        const data = JSON.parse(text);
        const content = data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content || '';
        const parsed = extractJson(content);
        if (!parsed) throw new Error('Empty model answer');
        return parsed;
      }
      lastError = 'Model error ' + resp.status;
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
    if (!payload || (!payload.question && !payload.text)) {
      return json({ error: 'No question provided' }, 400);
    }

    try {
      let answer = await callModel(env, buildPrompt(payload, ''), 500);
      // One optional verification round with web search, only when unsure.
      if (answer && answer.confidence < 0.75 && answer.needs_search && env.EXA_API_KEY) {
        const query = answer.search_query || payload.question || '';
        const searchText = await searchWeb(env, query);
        if (searchText) {
          const refined = await callModel(env, buildPrompt(payload, searchText), 700);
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
      return json({
        index: index >= 0 ? index : -1,
        letter: index >= 0 ? letters[index] : (answer.letter || ''),
        text: answer.text || (index >= 0 ? options[index] : ''),
        confidence: typeof answer.confidence === 'number' ? answer.confidence : 0
      });
    } catch (e) {
      console.error('solve failed:', e && e.message);
      return json({ error: 'Server error: ' + (e && e.message ? e.message : 'unknown') }, 502);
    }
  }
};
