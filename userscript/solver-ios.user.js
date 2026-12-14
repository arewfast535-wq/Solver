// ==UserScript==
// @name         Solver — помічник для тестів (iOS Safari)
// @namespace    https://github.com/arewfast535-wq/Solver
// @version      0.4.0
// @description  Плаваюча кнопка на сторінці тесту: читає питання і варіанти зі сторінки та показує літеру правильної відповіді.
// @match        https://naurok.com.ua/*
// @match        https://*.naurok.com.ua/*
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
        fetch(STATS_EVENT_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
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
      if (el.closest && el.closest('#solver-star-btn')) return;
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

  function showToast(msg, ms) {
    var old = document.getElementById('solver-toast');
    if (old) old.remove();
    var t = document.createElement('div');
    t.id = 'solver-toast';
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);' +
      'background:rgba(20,20,24,.92);color:#fff;font:500 14px system-ui,sans-serif;' +
      'padding:10px 16px;border-radius:999px;z-index:2147483647;max-width:88vw;text-align:center;';
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, ms || 4000);
  }

  function setPill(text) {
    label.textContent = text;
    btn.classList.add('solver-pill');
  }

  function revertPill() {
    label.textContent = '★';
    btn.classList.remove('solver-pill');
    if (revertTimer) { clearTimeout(revertTimer); revertTimer = null; }
  }

  function markOption(options, answer) {
    if (!answer) return;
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
    openai: { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', label: 'Свой ключ OpenAI' },
    anthropic: { url: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5', label: 'Свой ключ Anthropic' },
    gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', label: 'Свой ключ Google Gemini' },
    deepseek: { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', label: 'Свой ключ DeepSeek' },
    openrouter: { url: 'https://api.openrouter.ai/api/v1', model: '', label: 'Свой ключ OpenRouter' }
  };

  function apiKeysMap() {
    try { return JSON.parse(localStorage.getItem('solver_keys') || '{}') || {}; } catch (e) { return {}; }
  }
  function selectedProvider() {
    try { return localStorage.getItem('solver_provider') || 'server'; } catch (e) { return 'server'; }
  }
  function providerKey(prov) {
    var map = apiKeysMap();
    if (map[prov]) return String(map[prov]).trim();
    if (prov === 'custom') {
      try { return (localStorage.getItem('solver_custom_key') || '').trim(); } catch (e) {}
    }
    if (prov === 'openrouter') {
      try { return (localStorage.getItem('solver_or_key') || '').trim(); } catch (e) {}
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
    if (prov === 'openrouter' && !saved.model) {
      model = (Date.now() < OR_FREE_UNTIL) ? 'meta/muse-ember-1.1:free' : 'meta/muse-ember';
    }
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
    var body = {
      model: cfg.model,
      messages: buildMessages(question, optionTexts, text),
      stream: false,
      temperature: 0.2,
      max_tokens: 1200
    };
    var headers = {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + key
    };
    if (prov === 'anthropic') headers['anthropic-dangerous-direct-browser-access'] = 'true';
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
        text: text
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
    if ((!question || question.length < 15) && !options.length) {
      showToast('Не знайдено питання на сторінці');
      return;
    }
    busy = true;
    btn.classList.add('solver-busy');
    revertPill();
    label.textContent = '…';

    var optionTexts = options.map(function (o) { return o.text; });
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
          markOption(options, ans);
          showToast(letter ? ('Відповідь: ' + letter + (ans.text ? ' — ' + normalize(ans.text).slice(0, 80) : '')) : normalize(ans.text || '').slice(0, 120), 6000);
          revertTimer = setTimeout(revertPill, 10000);
        } else {
          showToast('Не вдалося отримати відповідь');
          revertPill();
        }
      })
      .catch(function (e) {
        showToast(e.message === 'Failed to fetch' ? 'Немає звʼязку із сервером' : e.message);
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
  }

  function buildButton() {
    if (document.getElementById('solver-star-btn')) return;
    var style = document.createElement('style');
    style.textContent =
      '#solver-star-btn{position:fixed;right:16px;bottom:calc(24px + env(safe-area-inset-bottom));' +
      'height:58px;min-width:58px;padding:0 16px;border-radius:999px;border:1.5px solid rgba(255,122,69,.85);' +
      'background:linear-gradient(150deg,rgba(58,58,70,.94),rgba(19,19,24,.94));backdrop-filter:blur(14px) saturate(1.5);-webkit-backdrop-filter:blur(14px) saturate(1.5);color:#fff;font:700 21px system-ui,sans-serif;' +
      'display:flex;align-items:center;justify-content:center;z-index:2147483647;cursor:pointer;' +
      'box-shadow:0 10px 28px rgba(0,0,0,.42),0 0 0 4px rgba(255,77,46,.14);touch-action:manipulation;user-select:none;-webkit-user-select:none;transition:transform .15s ease;}' +
      '#solver-star-btn:active{transform:scale(.93);}' +
      '#solver-star-btn.solver-pill{font-size:16px;letter-spacing:.02em;}' +
      '#solver-star-btn.solver-busy{animation:solverPulse .8s ease-in-out infinite alternate;}' +
      '#solver-gear-btn{position:fixed;right:16px;bottom:calc(98px + env(safe-area-inset-bottom));width:44px;height:44px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(24,24,32,.82);backdrop-filter:blur(14px) saturate(1.4);-webkit-backdrop-filter:blur(14px) saturate(1.4);color:#C9CEDA;font-size:18px;display:flex;align-items:center;justify-content:center;z-index:2147483647;cursor:pointer;box-shadow:0 8px 22px rgba(0,0,0,.35);touch-action:manipulation;transition:transform .15s ease;}' +
      '#solver-gear-btn:active{transform:scale(.92);}' +
      '#solver-settings-panel{position:fixed;right:16px;bottom:calc(156px + env(safe-area-inset-bottom));width:min(356px,90vw);background:rgba(22,22,30,.94);backdrop-filter:blur(20px) saturate(1.5);-webkit-backdrop-filter:blur(20px) saturate(1.5);color:#fff;border:1px solid rgba(255,255,255,.14);border-radius:26px;padding:20px;z-index:2147483647;box-shadow:0 24px 60px rgba(0,0,0,.5);animation:solverPanelIn .22s ease;max-height:calc(100dvh - 176px);overflow-y:auto;}' +
      '@keyframes solverPanelIn{from{opacity:0;transform:translateY(10px) scale(.98);}to{opacity:1;transform:none;}}' +
      '.solver-chip{display:flex;align-items:center;gap:7px;padding:10px 12px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#C9CEDA;font:600 13px system-ui,sans-serif;cursor:pointer;text-align:left;transition:all .15s ease;}' +
      '.solver-chip:active{transform:scale(.97);}' +
      '.solver-chip-active{background:linear-gradient(135deg,#FF4D2E,#FF7A45)!important;border-color:transparent!important;color:#fff!important;box-shadow:0 6px 18px rgba(255,77,46,.35);}' +
      '.solver-chip-dot{width:8px;height:8px;border-radius:999px;flex:0 0 8px;}' +
      '#solver-settings-panel input{outline:none;}' +
      '#solver-settings-panel input:focus{border-color:#FF7A45!important;box-shadow:0 0 0 3px rgba(255,122,69,.22);}' +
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
      solve();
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
      '<div style="display:flex;align-items:center;gap:11px;margin-bottom:16px">' +
      '<div style="width:38px;height:38px;border-radius:12px;background:linear-gradient(145deg,#34343F,#131318);border:1.5px solid rgba(255,122,69,.8);display:flex;align-items:center;justify-content:center;font-size:18px;color:#fff;flex:0 0 38px">★</div>' +
      '<div><div style="font:800 17px system-ui,sans-serif;line-height:1.15">Solver</div>' +
      '<div style="font:12px system-ui,sans-serif;color:#9AA3B5;margin-top:2px">Провайдер ответов</div></div></div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px">' +
      '<button type="button" data-provider="server" class="solver-chip" style="grid-column:1/-1"><span class="solver-chip-dot" style="background:#FF7A45"></span>Наш сервер Solver</button>' +
      '<button type="button" data-provider="openai" class="solver-chip"><span class="solver-chip-dot" style="background:#10B37F"></span>OpenAI</button>' +
      '<button type="button" data-provider="anthropic" class="solver-chip"><span class="solver-chip-dot" style="background:#D97757"></span>Anthropic</button>' +
      '<button type="button" data-provider="gemini" class="solver-chip"><span class="solver-chip-dot" style="background:#38BDF8"></span>Gemini</button>' +
      '<button type="button" data-provider="deepseek" class="solver-chip"><span class="solver-chip-dot" style="background:#5B8CFF"></span>DeepSeek</button>' +
      '<button type="button" data-provider="openrouter" class="solver-chip"><span class="solver-chip-dot" style="background:#A78BFA"></span>OpenRouter</button>' +
      '<button type="button" data-provider="custom" class="solver-chip"><span class="solver-chip-dot" style="background:#FBBF24"></span>Свой вариант</button>' +
      '</div>' +
      '<label style="display:block;font:600 11px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#8B94A7;margin-bottom:6px">Base URL провайдера</label>' +
      '<input id="solver-custom-url" type="text" placeholder="https://api.example.com/v1" style="width:100%;box-sizing:border-box;padding:11px 12px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;font:14px system-ui,sans-serif;margin-bottom:10px">' +
      '<label style="display:block;font:600 11px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#8B94A7;margin-bottom:6px">ID модели</label>' +
      '<input id="solver-custom-model" type="text" placeholder="напр. meta/muse-ember-1.1:free" style="width:100%;box-sizing:border-box;padding:11px 12px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;font:14px system-ui,sans-serif;margin-bottom:10px">' +
      '<label id="solver-key-label" style="display:block;font:600 11px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#8B94A7;margin-bottom:6px">Свой ключ провайдера (необязательно)</label>' +
      '<input id="solver-or-key-input" type="password" placeholder="API key..." style="width:100%;box-sizing:border-box;padding:11px 12px;border-radius:14px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#fff;font:14px system-ui,sans-serif">' +
      '<div style="font:12px system-ui,sans-serif;color:#8B94A7;line-height:1.5;margin:12px 0 14px">Укажите свои Base URL, ID модели и ключ любого OpenAI-совместимого провайдера. Данные хранятся только на этом устройстве. Если свой провайдер недоступен — автоматический переход на сервер Solver.</div>' +
      '<div style="display:flex;gap:8px"><button id="solver-save-key" type="button" style="flex:1.2;padding:12px;border-radius:999px;border:none;background:linear-gradient(135deg,#FF4D2E,#FF7A45);color:#fff;font:700 14px system-ui,sans-serif;box-shadow:0 8px 20px rgba(255,77,46,.35);cursor:pointer">Сохранить</button><button id="solver-delete-key" type="button" style="flex:1;padding:12px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:#C9CEDA;font:700 14px system-ui,sans-serif;cursor:pointer">Удалить ключ</button></div>';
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
    var saveBtn = panel.querySelector('#solver-save-key');
    var deleteBtn = panel.querySelector('#solver-delete-key');
    panel.querySelectorAll('[data-provider]').forEach(function (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        refreshSettingsPanel(panel, chip.getAttribute('data-provider'));
      });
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
        localStorage.setItem('solver_or_key', map.openrouter || '');
        localStorage.setItem('solver_use_own', prov === 'openrouter' ? '1' : '0');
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
  }

  statsPing();
  buildButton();
  // Деякі тести перебудовують сторінку без перезавантаження — повертаємо кнопку.
  new MutationObserver(function () {
    if (!document.getElementById('solver-star-btn')) buildButton();
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
