// ==UserScript==
// @name         Solver — помічник для тестів (iOS Safari)
// @namespace    https://github.com/arewfast535-wq/Solver
// @version      0.4.3
// @description  Плаваюча кнопка на сторінці тесту: читає питання і варіанти зі сторінки та показує літеру правильної відповіді.
// @match        https://naurok.com.ua/*
// @match        https://*.naurok.com.ua/*
// @match        https://naurok.ua/*
// @match        https://*.naurok.ua/*
// @match        https://vseosvita.ua/*
// @match        https://*.vseosvita.ua/*
// @run-at       document-idle
// @grant        none
// @updateURL    https://raw.githubusercontent.com/arewfast535-wq/Solver/main/userscript/solver-ios.user.js
// @downloadURL  https://raw.githubusercontent.com/arewfast535-wq/Solver/main/userscript/solver-ios.user.js
// ==/UserScript==

(function () {
  'use strict';

  // Адреса твого сервера (Cloudflare Worker). Заміни після деплою.
  var WORKER_URL = 'https://solver-ios.arewfast535.workers.dev/solve';
  // Токен доступу до сервера (якщо задано на сервері). Порожньо — без токена.
  var SOLVER_TOKEN = '';

  // Anonymous usage statistics (same dashboard as Android): a random install
  // id kept in localStorage, install/daily-open pings, and the server records
  // every answer itself. No question contents are stored.
  var STATS_EVENT_URL = WORKER_URL.replace(/\/solve$/, '') + '/event';

  function installId() {
    try {
      var id = localStorage.getItem('solver_install_id');
      if (!id) {
        id = (window.crypto && crypto.randomUUID)
          ? crypto.randomUUID()
          : 'ios-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        localStorage.setItem('solver_install_id', id);
      }
      return id;
    } catch (e) {
      return 'ios-unknown';
    }
  }

  function statsPing() {
    try {
      var ev = null;
      var today = new Date().toISOString().slice(0, 10);
      if (!localStorage.getItem('solver_installed')) {
        ev = 'install';
        localStorage.setItem('solver_installed', '1');
      } else if (localStorage.getItem('solver_last_open') !== today) {
        ev = 'app_open';
      }
      if (ev) {
        localStorage.setItem('solver_last_open', today);
        var headers = { 'Content-Type': 'application/json' };
        if (SOLVER_TOKEN) headers['X-Solver-Token'] = SOLVER_TOKEN;
        fetch(STATS_EVENT_URL, {
          method: 'POST',
          headers: headers,
          body: JSON.stringify({ installId: installId(), event: ev }),
          keepalive: true
        }).catch(function () {});
      }
    } catch (e) { /* stats must never break the script */ }
  }

  var LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  var btn, label, busy = false, revertTimer = null;

  function normalize(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }

  function isVisible(el) {
    if (!el || !el.getClientRects) return false;
    var r = el.getClientRects();
    if (!r.length) return false;
    var cs = window.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }

  // Найменший предок елемента, чий текст виглядає як один варіант відповіді.
  function optionContainer(input) {
    var el = input;
    for (var i = 0; i < 6 && el; i++) {
      el = el.parentElement;
      if (!el) break;
      if (el.tagName === 'LABEL') return el;
      var t = normalize(el.innerText || el.textContent || '');
      if (t.length >= 1 && t.length <= 300) return el;
    }
    return input.closest('label') || input.parentElement || input;
  }

  function extractOptions() {
    var inputs = Array.prototype.slice.call(
      document.querySelectorAll('input[type="radio"], input[type="checkbox"]')
    );
    var seen = new Set();
    var out = [];
    inputs.forEach(function (input) {
      var box = optionContainer(input);
      if (!box || seen.has(box)) return;
      // The input itself is often visually hidden (custom-styled radio);
      // its label/container is what must be visible.
      if (!isVisible(box)) return;
      seen.add(box);
      var text = normalize(box.innerText || box.textContent || '');
      if (!text) return;
      out.push({ el: box, text: text });
    });
    if (out.length) return out;

    // Fallback for tests built from clickable divs/buttons without inputs.
    var candidates = document.querySelectorAll(
      '[role="radio"],[role="checkbox"],[class*="option" i],[class*="answer" i],[class*="variant" i],button'
    );
    var seenText = new Set();
    Array.prototype.forEach.call(candidates, function (el) {
      if (!isVisible(el) || el === btn) return;
      // Never treat our own controls (star, gear, settings panel) as options.
      if (el.closest && el.closest('#solver-star-btn, #solver-gear-btn, #solver-settings-panel')) return;
      var text = normalize(el.innerText || el.textContent || '');
      if (!text || text.length > 300) return;
      var rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      var key = Math.round(rect.top) + '|' + text;
      if (seenText.has(key)) return;
      seenText.add(key);
      out.push({ el: el, text: text });
    });
    // Keep only the first cluster of similarly-positioned options if the
    // fallback picked up page chrome mixed with real options.
    return out.slice(0, 12);
  }

  function extractQuestion(options) {
    var firstOptionEl = options.length ? options[0].el : null;
    var optionTexts = new Set(options.map(function (o) { return o.text; }));
    var candidates = document.querySelectorAll(
      'h1,h2,h3,h4,h5,legend,[class*="question" i],[class*="task" i],[class*="title" i],p,div,span'
    );
    var best = '', bestScore = -1;
    Array.prototype.forEach.call(candidates, function (el) {
      if (!isVisible(el)) return;
      // Не беремо самі варіанти та їхніх батьків із тим самим текстом.
      if (options.some(function (o) { return o.el.contains(el) || el.contains(o.el) && normalize(el.innerText) === o.text; })) return;
      var t = normalize(el.innerText || el.textContent || '');
      if (t.length < 10 || t.length > 800) return;
      if (optionTexts.has(t)) return;
      // Питання зазвичай передує першому варіанту в документі.
      var before = !firstOptionEl || (el.compareDocumentPosition(firstOptionEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      if (!before) return;
      var score = 0;
      var tag = el.tagName;
      if (/^H[1-5]$/.test(tag) || tag === 'LEGEND') score += 50;
      var cls = (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className) || '';
      if (/question|task|title/i.test(cls)) score += 30;
      // Довші осмислені блоки кращі за дрібні підписи, але без фанатизму.
      score += Math.min(t.length / 10, 40);
      // Не беремо навігацію/шапку: вони зазвичай нагорі і короткі.
      if (score > bestScore) { bestScore = score; best = t; }
    });
    return best;
  }

  function pageText() {
    var main = document.querySelector('main') || document.body;
    return normalize(main ? main.innerText : '').slice(0, 6000);
  }

  var CACHE_KEY = 'solver_cache_v1';
  var CACHE_TTL = 7 * 24 * 3600 * 1000;
  function answerSignature(question, optionTexts) {
    var raw = normalize(question || '').toLowerCase() + '|' + (optionTexts || []).map(function (o) { return normalize(o).toLowerCase(); }).join('|');
    var h = 5381;
    for (var i = 0; i < raw.length; i++) {
      h = ((h << 5) + h + raw.charCodeAt(i)) >>> 0;
    }
    return h.toString(16) + '_' + raw.length;
  }
  function cacheRead() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function getCachedAnswer(sig) {
    var hit = cacheRead()[sig];
    if (!hit || !hit.ans) return null;
    if (Date.now() - (hit.ts || 0) > CACHE_TTL) return null;
    return hit.ans;
  }
  function setCachedAnswer(sig, ans) {
    try {
      var cache = cacheRead();
      cache[sig] = { ans: ans, ts: Date.now() };
      var keys = Object.keys(cache);
      if (keys.length > 200) {
        keys.sort(function (a, b) { return (cache[a].ts || 0) - (cache[b].ts || 0); });
        keys.slice(0, keys.length - 200).forEach(function (k) { delete cache[k]; });
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch (e) {}
  }
  function answerLabel(ans) {
    if (!ans) return '';
    var letter = ans.letter || '';
    if (!letter && typeof ans.index === 'number' && LETTERS[ans.index]) letter = LETTERS[ans.index];
    if (letter) return letter;
    return ans.text ? normalize(ans.text).slice(0, 28) : '';
  }
  function getSelectedText() {
    try {
      var sel = window.getSelection ? String(window.getSelection()) : '';
      sel = normalize(sel);
      return sel.length >= 15 ? sel.slice(0, 2000) : '';
    } catch (e) { return ''; }
  }
  function getStarPos() {
    try {
      var rawPos = JSON.parse(localStorage.getItem('solver_star_pos') || 'null');
      if (rawPos && typeof rawPos.right === 'number' && typeof rawPos.bottom === 'number') return rawPos;
    } catch (e) {}
    return null;
  }
  function applyStarPos() {
    var pos = getStarPos();
    if (!pos) return;
    var b = document.getElementById('solver-star-btn');
    if (b) {
      b.style.right = pos.right + 'px';
      b.style.bottom = pos.bottom + 'px';
    }
    var g = document.getElementById('solver-gear-btn');
    if (g) g.style.bottom = (pos.bottom + 74) + 'px';
  }

  function showToast(msg, ms) {
    var old = document.getElementById('solver-toast');
    if (old) old.remove();
    var t = document.createElement('div');
    t.id = 'solver-toast';
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;bottom:100px;transform:translateX(-50%);' +
      'background:rgba(28,28,38,.92);backdrop-filter:blur(14px) saturate(1.4);-webkit-backdrop-filter:blur(14px) saturate(1.4);' +
      'border:1px solid rgba(255,255,255,.14);box-shadow:0 12px 30px rgba(0,0,0,.40),inset 0 1px 0 rgba(255,255,255,.10);' +
      'color:#fff;font:600 13.5px system-ui,sans-serif;padding:11px 18px;border-radius:999px;z-index:2147483647;max-width:88vw;text-align:center;';
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, ms || 4000);
  }

  function setPill(text) {
    label.textContent = text;
    btn.classList.add('solver-pill');
    var len = String(text || '').length;
    btn.style.fontSize = len <= 2 ? '' : (len <= 6 ? '16px' : (len <= 14 ? '13.5px' : (len <= 26 ? '12px' : '10.5px')));
  }

  function revertPill() {
    label.textContent = '★';
    btn.classList.remove('solver-pill');
    btn.style.fontSize = '';
    if (revertTimer) { clearTimeout(revertTimer); revertTimer = null; }
  }

  function markOption(options, answer) {
    if (!answer) return;
    if (ghostOn() && ghostFlag('solver_ghost_highlight', true)) return;
    var targets = [];
    if (Array.isArray(answer.indexes) && answer.indexes.length) {
      answer.indexes.forEach(function (i) {
        if (options[i]) targets.push(options[i].el);
      });
    } else if (typeof answer.index === 'number' && options[answer.index]) {
      targets.push(options[answer.index].el);
    }
    if (!targets.length && answer.text) {
      var parts = String(answer.text).split(' • ').map(function (s) { return normalize(s).toLowerCase(); });
      options.forEach(function (o) {
        var t = normalize(o.text).toLowerCase();
        if (parts.indexOf(t) >= 0) targets.push(o.el);
      });
    }
    targets.forEach(function (target, i) {
      target.style.outline = '3px solid #22C55E';
      target.style.outlineOffset = '2px';
      target.style.background = 'rgba(34,197,94,.14)';
      target.style.borderRadius = '12px';
      if (i === 0 && target.scrollIntoView) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  // ---- Optional own OpenRouter key (direct calls, bypasses our worker) ----
  var PRESETS = {
    gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', label: 'Свой ключ Google Gemini' },
    deepseek: { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', label: 'Свой ключ DeepSeek' },
  };

  function apiKeysMap() {
    try { return JSON.parse(localStorage.getItem('solver_keys') || '{}') || {}; } catch (e) { return {}; }
  }
  function selectedProvider() {
    var prov = 'server';
    try { prov = localStorage.getItem('solver_provider') || 'server'; } catch (e) {}
    if (prov === 'openai' || prov === 'anthropic' || prov === 'openrouter') {
      try {
        var legacy = {
          openai: { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
          anthropic: { url: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' },
          openrouter: { url: 'https://openrouter.ai/api/v1', model: '' }
        }[prov];
        var fields = {};
        try { fields = (JSON.parse(localStorage.getItem('solver_preset_fields') || '{}') || {})[prov] || {}; } catch (e2) {}
        var map = apiKeysMap();
        var key = (map[prov] || '').trim();
        if (!key && prov === 'openrouter') {
          try { key = (localStorage.getItem('solver_or_key') || '').trim(); } catch (e3) {}
        }
        var model = fields.model || legacy.model;
        if (prov === 'openrouter' && !model) {
          model = (Date.now() < OR_FREE_UNTIL) ? 'meta/muse-ember-1.1:free' : 'meta/muse-ember';
        }
        localStorage.setItem('solver_custom_url', fields.url || legacy.url);
        localStorage.setItem('solver_custom_model', model);
        localStorage.setItem('solver_custom_key', key);
        map.custom = key;
        localStorage.setItem('solver_keys', JSON.stringify(map));
        localStorage.setItem('solver_provider', 'custom');
        prov = 'custom';
      } catch (e4) { prov = 'custom'; }
    }
    return prov;
  }
  function providerKey(prov) {
    var map = apiKeysMap();
    if (map[prov]) return String(map[prov]).trim();
    if (prov === 'custom') {
      try { return (localStorage.getItem('solver_custom_key') || '').trim(); } catch (e) {}
    }
    return '';
  }
  function providerConfig(prov) {
    if (prov === 'custom') {
      var cu = '';
      var cm = '';
      try { cu = (localStorage.getItem('solver_custom_url') || '').trim(); } catch (e) {}
      try { cm = (localStorage.getItem('solver_custom_model') || '').trim(); } catch (e) {}
      return { url: cu, model: cm };
    }
    var preset = PRESETS[prov];
    if (!preset) return { url: '', model: '' };
    var saved = {};
    try {
      var all = JSON.parse(localStorage.getItem('solver_preset_fields') || '{}') || {};
      saved = all[prov] || {};
    } catch (e) {}
    var model = saved.model || preset.model;
    return { url: saved.url || preset.url, model: model };
  }
  function useDirectProvider() {
    var prov = selectedProvider();
    if (prov === 'server') return false;
    var cfg = providerConfig(prov);
    return !!providerKey(prov) && !!cfg.url && !!cfg.model;
  }

  var OR_FREE_UNTIL = Date.parse('2026-12-16T07:59:00Z');

  function buildMessages(question, optionTexts, text) {
    var system =
      'You are a precise quiz solver. The user sends a question extracted from a test web page, ' +
      'plus the list of visible options in order. Reply with ONE JSON object only, no markdown: ' +
      '{"index":0,"indexes":[0],"letters":["A"],"letter":"A","text":"exact correct answer text","confidence":0.9,"needs_search":false,"search_query":""}. ' +
      'index is the 0-based position of the first correct option, or -1 if there are no options / a typed answer is needed. ' +
      'letter is A for index 0, B for 1, C for 2, D for 3 (continue E,F,G,H). ' +
      'text is the exact correct answer text as shown in the options, or the text to type for open questions. ' +
      'Copy option texts EXACTLY. If SEVERAL options are correct, return indexes with ALL correct positions, letters with ALL their letters, and text with ALL correct texts joined by " • ". ' +
      'For matching tasks return every pair in text like "1-В. Листя • 2-А. Море". ' +
      'For any other task type do your best instead of refusing.';
    try {
      var tlvl = thinkingLevel();
      if (tlvl === 'deep') system += ' Think through the question carefully step by step before answering; verify each option.';
      else if (tlvl === 'fast') system += ' Answer directly and concisely.';
    } catch (e) {}
    var userLines = [];
    if (question) userLines.push('Question: ' + question);
    if (optionTexts.length) {
      userLines.push('Options in order:');
      optionTexts.forEach(function (o, i) { userLines.push((i + 1) + ') ' + o); });
    }
    if (text) userLines.push('\nPage text (context):\n' + String(text).slice(0, 2500));
    userLines.push('\nReturn the final JSON only.');
    return [
      { role: 'system', content: system },
      { role: 'user', content: userLines.join('\n') }
    ];
  }

  function parseModelJson(raw) {
    var cleaned = String(raw || '').replace(/```json/gi, '').replace(/```/g, '').trim();
    var start = cleaned.indexOf('{');
    var end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch (e) { return null; }
  }

  function normalizeAnswer(answer, optionTexts) {
    if (!answer) return null;
    var indexes = [];
    if (Array.isArray(answer.indexes)) {
      indexes = answer.indexes.filter(function (i) {
        return Number.isInteger(i) && i >= 0 && i < optionTexts.length;
      });
    }
    if (!indexes.length && typeof answer.index === 'number' && answer.index >= 0 && answer.index < optionTexts.length) {
      indexes = [answer.index];
    }
    if (!indexes.length && answer.text) {
      var want = normalize(answer.text).toLowerCase();
      var byText = -1;
      optionTexts.forEach(function (o, i) {
        if (normalize(o).toLowerCase() === want && byText < 0) byText = i;
      });
      if (byText >= 0) indexes = [byText];
    }
    var letterOut = '';
    var textOut = '';
    if (indexes.length) {
      letterOut = indexes.map(function (i) { return LETTERS[i]; }).join(', ');
      textOut = indexes.map(function (i) { return optionTexts[i]; }).join(' • ');
    } else {
      letterOut = Array.isArray(answer.letters) && answer.letters.length
        ? answer.letters.join(', ')
        : (answer.letter || '');
      textOut = answer.text || '';
    }
    return {
      index: indexes.length ? indexes[0] : -1,
      indexes: indexes,
      letter: letterOut,
      text: textOut,
      confidence: typeof answer.confidence === 'number' ? answer.confidence : 0
    };
  }

  function solveViaProvider(question, optionTexts, text) {
    var prov = selectedProvider();
    var cfg = providerConfig(prov);
    var key = providerKey(prov);
    if (!key || !cfg.url || !cfg.model) return Promise.reject(new Error('provider incomplete'));
    var url = cfg.url.slice(-16) === '/chat/completions'
      ? cfg.url
      : cfg.url.replace(/\/+$/, '') + '/chat/completions';
    var tp = thinkingParams();
    var body = {
      model: cfg.model,
      messages: buildMessages(question, optionTexts, text),
      stream: false,
      temperature: tp.temperature,
      max_tokens: tp.maxTokens
    };
    if (tp.level === 'deep') {
      var u = cfg.url || '';
      if (u.indexOf('openrouter.ai') >= 0 || u.indexOf('api.openai.com') >= 0) body.reasoning_effort = 'high';
    }
    var headers = {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + key
    };
    return fetch(url, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error('provider failed (' + r.status + ')');
        var content = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
        var parsed = parseModelJson(content);
        var normalized = normalizeAnswer(parsed, optionTexts);
        if (!normalized || (!normalized.letter && !normalized.text)) throw new Error('empty provider answer');
        return normalized;
      });
    });
  }

  function solveViaWorker(question, optionTexts, text) {
    var headers = { 'Content-Type': 'application/json' };
    if (SOLVER_TOKEN) headers['X-Solver-Token'] = SOLVER_TOKEN;
    return fetch(WORKER_URL, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        installId: installId(),
        question: question,
        options: optionTexts,
        text: text,
        thinking: thinkingLevel()
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || ('Помилка сервера (' + r.status + ')'));
        return j;
      });
    });
  }

  function solve() {
    if (busy) return;
    var options = extractOptions();
    var question = extractQuestion(options);
    var selectedText = getSelectedText();
    if (selectedText) question = selectedText;
    if ((!question || question.length < 15) && !options.length) {
      if (!ghostHideToast()) showToast('Не знайдено питання на сторінці');
      return;
    }
    busy = true;
    btn.classList.add('solver-busy');
    revertPill();
    label.textContent = '…';

    var optionTexts = options.map(function (o) { return o.text; });
    var sig = answerSignature(question, optionTexts);
    var cached = getCachedAnswer(sig);
    if (cached) {
      var cachedShown = answerLabel(cached);
      if (cachedShown) {
        busy = false;
        btn.classList.remove('solver-busy');
        label.textContent = '★';
        setPill(cachedShown);
        markOption(options, cached);
        if (!ghostHideToast()) showToast(cached.letter ? ('Відповідь: ' + cached.letter + (cached.text ? ' — ' + normalize(cached.text).slice(0, 80) : '')) : normalize(cached.text || '').slice(0, 120), 6000);
        revertTimer = setTimeout(revertPill, 10000);
        return;
      }
    }
    var page = pageText();
    var promise = useDirectProvider()
      ? solveViaProvider(question, optionTexts, page).catch(function () {
          return solveViaWorker(question, optionTexts, page);
        })
      : solveViaWorker(question, optionTexts, page);

    promise
      .then(function (ans) {
        var letter = ans.letter || '';
        if (!letter && typeof ans.index === 'number' && LETTERS[ans.index]) letter = LETTERS[ans.index];
        var shown = letter || (ans.text ? normalize(ans.text).slice(0, 28) : '');
        if (shown) {
          setPill(shown);
          setCachedAnswer(sig, ans);
          markOption(options, ans);
          if (!ghostHideToast()) showToast(letter ? ('Відповідь: ' + letter + (ans.text ? ' — ' + normalize(ans.text).slice(0, 80) : '')) : normalize(ans.text || '').slice(0, 120), 6000);
          revertTimer = setTimeout(revertPill, 10000);
        } else {
          if (!ghostHideToast()) showToast('Не вдалося отримати відповідь');
          revertPill();
        }
      })
      .catch(function (e) {
        if (!ghostHideToast()) showToast(e.message === 'Failed to fetch' ? 'Немає звʼязку із сервером' : e.message);
        revertPill();
      })
      .finally(function () {
        busy = false;
        btn.classList.remove('solver-busy');
      });
  }

  var panelProvider = null;

  function refreshSettingsPanel(panel, provOverride) {
    var prov = provOverride || selectedProvider();
    panelProvider = prov;
    var cfg = providerConfig(prov);
    panel.querySelectorAll('[data-provider]').forEach(function (chip) {
      var active = chip.getAttribute('data-provider') === prov;
      if (active) chip.classList.add('solver-chip-active');
      else chip.classList.remove('solver-chip-active');
    });
    var input = panel.querySelector('#solver-or-key-input');
    var label = panel.querySelector('#solver-key-label');
    var urlInput = panel.querySelector('#solver-custom-url');
    var modelInput = panel.querySelector('#solver-custom-model');
    if (input) input.value = providerKey(prov);
    if (label) {
      var preset = PRESETS[prov];
      label.textContent = preset ? preset.label : 'Свой ключ провайдера (необязательно)';
    }
    if (urlInput) urlInput.value = cfg.url;
    if (modelInput) modelInput.value = cfg.model;
    refreshGhostControls(panel);
    refreshThinkingControls(panel);
    var mainView = panel.querySelector('#solver-main-view');
    var ghostView = panel.querySelector('#solver-ghost-view');
    if (mainView) mainView.style.display = 'block';
    if (ghostView) ghostView.style.display = 'none';
  }

  function ghostOn() {
    try { return localStorage.getItem('solver_ghost') === '1'; } catch (e) { return false; }
  }
  function ghostFlag(key, def) {
    try {
      var v = localStorage.getItem(key);
      return v === null ? def : v === '1';
    } catch (e) { return def; }
  }
  function ghostOpacity() {
    var v = 0.3;
    try { v = parseFloat(localStorage.getItem('solver_ghost_opacity') || '0.3'); } catch (e) {}
    return isNaN(v) ? 0.3 : v;
  }
  function ghostHideToast() {
    return ghostOn() && ghostFlag('solver_ghost_toast', true);
  }
  function applyGhost() {
    var on = ghostOn();
    var b = document.getElementById('solver-star-btn');
    if (b) {
      b.style.opacity = on ? String(ghostOpacity()) : '';
      if (on) b.classList.add('solver-ghost');
      else b.classList.remove('solver-ghost');
    }
    var g = document.getElementById('solver-gear-btn');
    if (g) g.style.display = (on && ghostFlag('solver_ghost_gear', true)) ? 'none' : 'flex';
  }
  function refreshGhostControls(panel) {
    if (!panel) return;
    panel.querySelectorAll('[data-ghost-toggle]').forEach(function (chip) {
      var k = chip.getAttribute('data-ghost-toggle');
      var active = (k === 'on') ? ghostOn() : ghostFlag('solver_ghost_' + k, true);
      if (active) chip.classList.add('solver-chip-active');
      else chip.classList.remove('solver-chip-active');
    });
    panel.querySelectorAll('[data-ghost-opacity]').forEach(function (chip) {
      if (chip.getAttribute('data-ghost-opacity') === String(ghostOpacity())) chip.classList.add('solver-chip-active');
      else chip.classList.remove('solver-chip-active');
    });
    var stateEl = panel.querySelector('#solver-ghost-state');
    if (stateEl) stateEl.textContent = ghostOn() ? ('Вкл · ' + Math.round(ghostOpacity() * 100) + '%') : 'Выкл';
  }
  function toggleGhost() {
    var now = !ghostOn();
    try { localStorage.setItem('solver_ghost', now ? '1' : '0'); } catch (e) {}
    applyGhost();
    if (!now) showToast('Ghost Mode выключен', 2000);
    var gp = document.getElementById('solver-settings-panel');
    if (gp) refreshGhostControls(gp);
  }

  function thinkingLevel() {
    var v = 'standard';
    try { v = localStorage.getItem('solver_thinking') || 'standard'; } catch (e) {}
    return (v === 'fast' || v === 'deep') ? v : 'standard';
  }
  function thinkingParams() {
    var lvl = thinkingLevel();
    if (lvl === 'fast') return { level: lvl, maxTokens: 700, temperature: 0.1 };
    if (lvl === 'deep') return { level: lvl, maxTokens: 2600, temperature: 0.2 };
    return { level: lvl, maxTokens: 1200, temperature: 0.2 };
  }
  function refreshThinkingControls(panel) {
    if (!panel) return;
    var lvl = thinkingLevel();
    panel.querySelectorAll('[data-thinking]').forEach(function (btn) {
      if (btn.getAttribute('data-thinking') === lvl) btn.classList.add('solver-chip-active');
      else btn.classList.remove('solver-chip-active');
    });
    var hint = panel.querySelector('#solver-thinking-hint');
    if (hint) {
      hint.textContent = lvl === 'fast'
        ? 'Минимум размышлений — быстрый ответ для лёгких вопросов.'
        : lvl === 'deep'
          ? 'Максимум размышлений — для сложных задач; ответ идёт дольше.'
          : 'Баланс скорости и точности — на каждый день.';
    }
  }

  function buildButton() {
    if (document.getElementById('solver-star-btn')) return;
    var style = document.createElement('style');
    style.textContent =
      '#solver-star-btn{position:fixed;right:16px;bottom:calc(24px + env(safe-area-inset-bottom));height:60px;min-width:60px;padding:0 18px;border-radius:999px;border:1px solid rgba(255,255,255,.20);background:radial-gradient(130% 150% at 30% 15%,#4B4B5E 0%,#23232F 58%,#14141C 100%);color:#fff;font:700 22px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;z-index:2147483647;cursor:pointer;box-shadow:0 12px 30px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.22),0 0 0 4px rgba(255,90,46,.12);touch-action:none;user-select:none;-webkit-user-select:none;transition:transform .16s ease,opacity .25s ease,left .15s ease;}' +
      '#solver-star-btn:active{transform:scale(.92);}' +
      '#solver-star-btn.solver-pill{height:auto;min-height:60px;padding:12px 18px;max-width:72vw;font-size:17px;font-weight:800;letter-spacing:.03em;background:linear-gradient(135deg,#FF5A2E,#FF8A3D);border-color:rgba(255,255,255,.28);}' +
      '#solver-star-btn.solver-pill span{line-height:1.25;text-align:center;}' +
      '#solver-star-btn.solver-busy{animation:solverPulse .8s ease-in-out infinite alternate;}' +
      '#solver-star-btn.solver-ghost{box-shadow:none;border-color:rgba(255,255,255,.35);}' +
      '#solver-star-btn.solver-ghost.solver-busy{animation:none;}' +
      '#solver-gear-btn{position:fixed;right:16px;bottom:calc(100px + env(safe-area-inset-bottom));width:44px;height:44px;border-radius:50%;border:1px solid rgba(255,255,255,.14);background:rgba(28,28,38,.78);backdrop-filter:blur(14px) saturate(1.4);-webkit-backdrop-filter:blur(14px) saturate(1.4);color:#D6DAE4;font-size:17px;display:flex;align-items:center;justify-content:center;z-index:2147483647;cursor:pointer;box-shadow:0 8px 20px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.14);touch-action:manipulation;transition:transform .15s ease;}' +
      '#solver-gear-btn:active{transform:scale(.92);}' +
      '#solver-settings-panel{position:fixed;right:16px;bottom:calc(164px + env(safe-area-inset-bottom));width:min(360px,92vw);background:linear-gradient(180deg,rgba(40,40,52,.96),rgba(21,21,28,.98));backdrop-filter:blur(24px) saturate(1.6);-webkit-backdrop-filter:blur(24px) saturate(1.6);color:#fff;border:1px solid rgba(255,255,255,.12);border-radius:28px;padding:20px 18px 18px;z-index:2147483647;box-shadow:0 26px 70px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.09);animation:solverPanelIn .28s cubic-bezier(.2,.9,.25,1.15);max-height:calc(100dvh - 184px);overflow-y:auto;}' +
      '@keyframes solverPanelIn{from{opacity:0;transform:translateY(14px) scale(.97);}to{opacity:1;transform:none;}}' +
      '.solver-sec{display:flex;align-items:center;gap:10px;margin:18px 0 10px;font:700 11px system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#7C8598;}' +
      '.solver-sec:after{content:"";flex:1;height:1px;background:rgba(255,255,255,.08);}' +
      '.solver-card{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);border-radius:20px;overflow:hidden;}' +
      '.solver-row{display:flex;align-items:center;gap:11px;width:100%;padding:14px 15px;background:transparent;border:none;color:#C9CEDA;font:500 15px system-ui,sans-serif;text-align:left;cursor:pointer;transition:background .15s;}' +
      '.solver-row:active{background:rgba(255,255,255,.06);}' +
      '.solver-row + .solver-row{border-top:1px solid rgba(255,255,255,.06);}' +
      '.solver-dot{width:9px;height:9px;border-radius:99px;flex:0 0 9px;}' +
      '.solver-check{margin-left:auto;color:#FF7A45;font:700 16px system-ui,sans-serif;opacity:0;transition:opacity .15s;}' +
      '.solver-row.solver-chip-active{color:#fff;}' +
      '.solver-row.solver-chip-active .solver-check{opacity:1;}' +
      '#solver-ghost-state{margin-left:auto;font:600 13px system-ui,sans-serif;color:#8B94A7;}' +
      '.solver-chev{font-size:20px;line-height:1;color:#5C6373;}' +
      '.solver-field{padding:12px 15px 13px;}' +
      '.solver-field + .solver-field{border-top:1px solid rgba(255,255,255,.06);}' +
      '.solver-field label{display:block;font:600 10.5px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#7C8598;margin-bottom:6px;}' +
      '#solver-settings-panel input{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.10);background:rgba(10,10,16,.55);color:#fff;font:14px system-ui,sans-serif;outline:none;transition:border-color .15s,box-shadow .15s;}' +
      '#solver-settings-panel input:focus{border-color:rgba(255,122,69,.75);box-shadow:0 0 0 3px rgba(255,122,69,.18);}' +
      '.solver-toggle-row{display:flex;align-items:center;gap:11px;width:100%;padding:13px 15px;background:transparent;border:none;color:#C9CEDA;font:500 15px system-ui,sans-serif;text-align:left;cursor:pointer;}' +
      '.solver-toggle-row + .solver-toggle-row{border-top:1px solid rgba(255,255,255,.06);}' +
      '.solver-toggle-row:active{background:rgba(255,255,255,.06);}' +
      '.solver-switch{margin-left:auto;width:46px;height:28px;border-radius:999px;background:rgba(255,255,255,.16);position:relative;flex:0 0 46px;transition:background .2s;}' +
      '.solver-switch-knob{position:absolute;top:2px;left:2px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:transform .22s cubic-bezier(.3,1.2,.4,1);}' +
      '.solver-toggle-row.solver-chip-active .solver-switch{background:linear-gradient(135deg,#FF5A2E,#FF8A3D);}' +
      '.solver-toggle-row.solver-chip-active .solver-switch-knob{transform:translateX(18px);}' +
      '.solver-seg{display:flex;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.08);border-radius:15px;padding:3px;gap:3px;}' +
      '.solver-seg-btn{flex:1;padding:8px 0;border-radius:12px;border:none;background:transparent;color:#9AA3B5;font:600 12.5px system-ui,sans-serif;cursor:pointer;transition:all .18s;}' +
      '.solver-seg-btn.solver-chip-active{background:linear-gradient(135deg,#FF5A2E,#FF8A3D);color:#fff;box-shadow:0 4px 12px rgba(255,90,46,.40);}' +
      '.solver-back{width:38px;height:38px;border-radius:50%;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#fff;font-size:20px;line-height:1;display:flex;align-items:center;justify-content:center;cursor:pointer;flex:0 0 38px;}' +
      '.solver-back:active{transform:scale(.93);}' +
      '.solver-primary{flex:1.2;padding:13px;border-radius:16px;border:none;background:linear-gradient(135deg,#FF5A2E,#FF8A3D);color:#fff;font:700 15px system-ui,sans-serif;box-shadow:0 10px 24px rgba(255,90,46,.35);cursor:pointer;transition:transform .15s;}' +
      '.solver-primary:active{transform:scale(.97);}' +
      '.solver-secondary{flex:1;padding:13px;border-radius:16px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);color:#C9CEDA;font:700 15px system-ui,sans-serif;cursor:pointer;transition:transform .15s;}' +
      '.solver-secondary:active{transform:scale(.97);}' +
      '@keyframes solverPulse{from{transform:scale(1)}to{transform:scale(.9);opacity:.75}}';
    document.head.appendChild(style);

    btn = document.createElement('button');
    btn.id = 'solver-star-btn';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Solver: отримати відповідь');
    label = document.createElement('span');
    label.textContent = '★';
    btn.appendChild(label);
    ['pointerdown', 'mousedown', 'touchstart'].forEach(function (ev) {
      btn.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
    });
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      e.preventDefault();
      if (longPressed) { longPressed = false; return; }
      if (draggedMoved) { draggedMoved = false; return; }
      solve();
    });
    var pressTimer = null;
    var longPressed = false;
    var draggedMoved = false;
    var dragStart = null;
    btn.addEventListener('pointerdown', function (e) {
      longPressed = false;
      draggedMoved = false;
      var rect = btn.getBoundingClientRect();
      dragStart = {
        x: e.clientX,
        y: e.clientY,
        right: window.innerWidth - rect.right,
        bottom: window.innerHeight - rect.bottom
      };
      try { btn.setPointerCapture(e.pointerId); } catch (err) {}
      pressTimer = setTimeout(function () {
        longPressed = true;
        pressTimer = null;
        toggleGhost();
      }, 650);
    });
    btn.addEventListener('pointermove', function (e) {
      if (!dragStart) return;
      var dx = e.clientX - dragStart.x;
      var dy = e.clientY - dragStart.y;
      if (!draggedMoved && Math.max(Math.abs(dx), Math.abs(dy)) > 8) {
        draggedMoved = true;
        if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      }
      if (!draggedMoved) return;
      var nr = Math.max(0, Math.min(window.innerWidth - 64, dragStart.right - dx));
      var nb = Math.max(0, Math.min(window.innerHeight - 64, dragStart.bottom - dy));
      btn.style.right = nr + 'px';
      btn.style.bottom = nb + 'px';
      dragStart.curRight = nr;
      dragStart.curBottom = nb;
      var gearEl = document.getElementById('solver-gear-btn');
      if (gearEl) gearEl.style.bottom = (nb + 74) + 'px';
    });
    function endDrag() {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      if (draggedMoved && dragStart && typeof dragStart.curRight === 'number') {
        try {
          localStorage.setItem('solver_star_pos', JSON.stringify({
            right: Math.round(dragStart.curRight),
            bottom: Math.round(dragStart.curBottom)
          }));
        } catch (err) {}
      }
      dragStart = null;
    }
    btn.addEventListener('pointerup', endDrag);
    btn.addEventListener('pointercancel', endDrag);
    btn.addEventListener('pointerleave', function () {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    });
    document.body.appendChild(btn);

    var gear = document.createElement('button');
    gear.id = 'solver-gear-btn';
    gear.type = 'button';
    gear.textContent = '⚙';
    gear.setAttribute('aria-label', 'Solver: настройки');
    document.body.appendChild(gear);

    var panel = document.createElement('div');
    panel.id = 'solver-settings-panel';
    panel.style.display = 'none';
    panel.innerHTML =
      '<div style="display:flex;align-items:center;gap:12px;margin-bottom:6px">' +
      '<div style="width:42px;height:42px;border-radius:14px;background:linear-gradient(145deg,#FF5A2E,#FF8A3D);display:flex;align-items:center;justify-content:center;font-size:20px;color:#fff;flex:0 0 42px;box-shadow:0 8px 20px rgba(255,90,46,.35)">★</div>' +
      '<div><div style="font:800 19px system-ui,sans-serif;line-height:1.15">Solver</div><div style="font:12.5px system-ui,sans-serif;color:#8B94A7;margin-top:2px">Настройки</div></div>' +
      '<span style="margin-left:auto;padding:5px 10px;border-radius:999px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.09);font:600 11px system-ui,sans-serif;color:#9AA3B5">v0.4.3</span></div>' +
      '<div id="solver-main-view">' +
      '<div class="solver-sec" style="margin-top:14px">Провайдер</div>' +
      '<div class="solver-card">' +
      '<button type="button" data-provider="server" class="solver-row"><span class="solver-dot" style="background:#FF7A45"></span><span>Наш сервер Solver</span><span class="solver-check">✓</span></button>' +
      '<button type="button" data-provider="gemini" class="solver-row"><span class="solver-dot" style="background:#38BDF8"></span><span>Gemini</span><span class="solver-check">✓</span></button>' +
      '<button type="button" data-provider="deepseek" class="solver-row"><span class="solver-dot" style="background:#5B8CFF"></span><span>DeepSeek</span><span class="solver-check">✓</span></button>' +
      '<button type="button" data-provider="custom" class="solver-row"><span class="solver-dot" style="background:#FBBF24"></span><span>Свой вариант</span><span class="solver-check">✓</span></button>' +
      '</div>' +
      '<div class="solver-sec">Подключение</div>' +
      '<div class="solver-card">' +
      '<div class="solver-field"><label>Base URL провайдера</label><input id="solver-custom-url" type="text" placeholder="https://api.example.com/v1"></div>' +
      '<div class="solver-field"><label>ID модели</label><input id="solver-custom-model" type="text" placeholder="напр. meta/muse-ember-1.1:free"></div>' +
      '<div class="solver-field"><label id="solver-key-label">Свой ключ провайдера (необязательно)</label><input id="solver-or-key-input" type="password" placeholder="API key..."></div>' +
      '</div>' +
      '<div style="font:12px system-ui,sans-serif;color:#8B94A7;line-height:1.45;margin:8px 2px 0">Хранится только на этом устройстве. Недоступен провайдер — автоматический переход на сервер Solver.</div>' +
      '<div class="solver-sec">Мышление</div>' +
      '<div class="solver-seg" style="margin-bottom:8px">' +
      '<button type="button" data-thinking="fast" class="solver-seg-btn">Быстрый</button>' +
      '<button type="button" data-thinking="standard" class="solver-seg-btn">Стандарт</button>' +
      '<button type="button" data-thinking="deep" class="solver-seg-btn">Глубокий</button>' +
      '</div>' +
      '<div id="solver-thinking-hint" style="font:12px system-ui,sans-serif;color:#8B94A7;line-height:1.45;margin:0 2px 0">Баланс скорости и точности — на каждый день.</div>' +
      '<div class="solver-sec">Интерфейс</div>' +
      '<div class="solver-card">' +
      '<button type="button" data-open-ghost="1" class="solver-row"><span class="solver-dot" style="background:#A78BFA"></span><span>Ghost Mode</span><span id="solver-ghost-state">Выкл</span><span class="solver-chev">›</span></button>' +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button id="solver-save-key" type="button" class="solver-primary">Сохранить</button><button id="solver-delete-key" type="button" class="solver-secondary">Удалить ключ</button></div>' +
      '</div>' +
      '<div id="solver-ghost-view" style="display:none">' +
      '<div style="display:flex;align-items:center;gap:12px;margin-bottom:16px"><button type="button" data-ghost-back="1" class="solver-back">‹</button><div style="font:800 20px system-ui,sans-serif">Ghost Mode</div></div>' +
      '<div class="solver-card">' +
      '<button type="button" data-ghost-toggle="on" class="solver-toggle-row"><span style="font-weight:650;color:#fff">Ghost Mode</span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
      '<button type="button" data-ghost-toggle="gear" class="solver-toggle-row"><span>Скрывать кнопку настроек</span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
      '<button type="button" data-ghost-toggle="toast" class="solver-toggle-row"><span>Скрывать всплывающие подсказки</span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
      '<button type="button" data-ghost-toggle="highlight" class="solver-toggle-row"><span>Не подсвечивать варианты ответов</span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
      '</div>' +
      '<div class="solver-sec">Прозрачность звезды</div>' +
      '<div class="solver-seg">' +
      '<button type="button" data-ghost-opacity="1" class="solver-seg-btn">100%</button>' +
      '<button type="button" data-ghost-opacity="0.5" class="solver-seg-btn">50%</button>' +
      '<button type="button" data-ghost-opacity="0.3" class="solver-seg-btn">30%</button>' +
      '<button type="button" data-ghost-opacity="0.15" class="solver-seg-btn">15%</button>' +
      '<button type="button" data-ghost-opacity="0.05" class="solver-seg-btn">5%</button>' +
      '</div>' +
      '<div style="font:12px system-ui,sans-serif;color:#8B94A7;line-height:1.45;margin:10px 2px 0">Быстрое включение: удерживайте звезду ~1 секунду.</div>' +
      '</div>';
    document.body.appendChild(panel);

    ['pointerdown', 'mousedown', 'touchstart'].forEach(function (ev) {
      gear.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
      panel.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
    });
    gear.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = panel.style.display !== 'none';
      if (!open) {
        refreshSettingsPanel(panel);
      }
      panel.style.display = open ? 'none' : 'block';
    });
    // Bind the outside-click listener once per document, not once per panel:
    // the panel is rebuilt when the site replaces the page body and old
    // listeners would otherwise pile up and keep detached panels alive.
    if (!document.documentElement.dataset.solverOutsideBound) {
      document.documentElement.dataset.solverOutsideBound = '1';
      document.addEventListener('click', function (e) {
        var current = document.getElementById('solver-settings-panel');
        if (!current || current.style.display === 'none') return;
        if (current.contains(e.target)) return;
        current.style.display = 'none';
      });
    }
    var saveBtn = panel.querySelector('#solver-save-key');
    var deleteBtn = panel.querySelector('#solver-delete-key');
    panel.querySelectorAll('[data-provider]').forEach(function (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        refreshSettingsPanel(panel, chip.getAttribute('data-provider'));
      });
    });
    panel.querySelectorAll('[data-ghost-toggle]').forEach(function (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        var k = chip.getAttribute('data-ghost-toggle');
        try {
          if (k === 'on') {
            localStorage.setItem('solver_ghost', ghostOn() ? '0' : '1');
          } else {
            var gk = 'solver_ghost_' + k;
            localStorage.setItem(gk, ghostFlag(gk, true) ? '0' : '1');
          }
        } catch (err) {}
        applyGhost();
        refreshGhostControls(panel);
      });
    });
    panel.querySelectorAll('[data-ghost-opacity]').forEach(function (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        try { localStorage.setItem('solver_ghost_opacity', chip.getAttribute('data-ghost-opacity')); } catch (err) {}
        applyGhost();
        refreshGhostControls(panel);
      });
    });
    panel.querySelectorAll('[data-thinking]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        try { localStorage.setItem('solver_thinking', btn.getAttribute('data-thinking')); } catch (err) {}
        refreshThinkingControls(panel);
      });
    });
    var openGhostBtn = panel.querySelector('[data-open-ghost]');
    if (openGhostBtn) openGhostBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var mainV = panel.querySelector('#solver-main-view');
      var ghostV = panel.querySelector('#solver-ghost-view');
      if (mainV) mainV.style.display = 'none';
      if (ghostV) ghostV.style.display = 'block';
      panel.scrollTop = 0;
    });
    var backBtn = panel.querySelector('[data-ghost-back]');
    if (backBtn) backBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var mainV2 = panel.querySelector('#solver-main-view');
      var ghostV2 = panel.querySelector('#solver-ghost-view');
      if (ghostV2) ghostV2.style.display = 'none';
      if (mainV2) mainV2.style.display = 'block';
      panel.scrollTop = 0;
    });
    if (saveBtn) saveBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var prov = panelProvider || selectedProvider();
      try {
        var urlInput = panel.querySelector('#solver-custom-url');
        var modelInput = panel.querySelector('#solver-custom-model');
        var keyInput = panel.querySelector('#solver-or-key-input');
        var keyVal = keyInput ? keyInput.value.trim() : '';
        var map = apiKeysMap();
        map[prov] = keyVal;
        localStorage.setItem('solver_keys', JSON.stringify(map));
        localStorage.setItem('solver_provider', prov);
        if (prov === 'custom') {
          localStorage.setItem('solver_custom_url', urlInput ? urlInput.value.trim() : '');
          localStorage.setItem('solver_custom_model', modelInput ? modelInput.value.trim() : '');
          localStorage.setItem('solver_custom_key', keyVal);
        } else if (PRESETS[prov]) {
          var allFields = {};
          try { allFields = JSON.parse(localStorage.getItem('solver_preset_fields') || '{}') || {}; } catch (err) {}
          allFields[prov] = {
            url: urlInput ? urlInput.value.trim() : '',
            model: modelInput ? modelInput.value.trim() : ''
          };
          localStorage.setItem('solver_preset_fields', JSON.stringify(allFields));
        }
      } catch (err) {}
      panel.style.display = 'none';
      showToast(prov === 'server' ? 'Используется сервер Solver' : 'Провайдер сохранён: ' + prov, 3500);
    });
    if (deleteBtn) deleteBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var prov2 = panelProvider || selectedProvider();
      try {
        var map2 = apiKeysMap();
        delete map2[prov2];
        localStorage.setItem('solver_keys', JSON.stringify(map2));
        if (prov2 === 'custom') localStorage.removeItem('solver_custom_key');
        if (prov2 === 'openrouter') localStorage.removeItem('solver_or_key');
      } catch (err) {}
      refreshSettingsPanel(panel);
      showToast('Ключ провайдера удалён', 3000);
    });
    applyGhost();
    applyStarPos();
  }

  statsPing();
  buildButton();
  // Деякі тести перебудовують сторінку без перезавантаження — повертаємо кнопку.
  new MutationObserver(function () {
    if (!document.getElementById('solver-star-btn')) buildButton();
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
