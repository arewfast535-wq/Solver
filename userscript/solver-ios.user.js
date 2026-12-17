// ==UserScript==
// @name         Solver — помічник для тестів (iOS Safari)
// @namespace    https://github.com/arewfast535-wq/Solver
// @version      0.5.2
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
  // Має збігатися з @version у шапці: сервер показує цю версію в адмінці й
  // може заблокувати старі скрипти, вимагаючи перевстановити актуальний.
  var SCRIPT_VERSION = '0.5.2';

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
          body: JSON.stringify({ installId: installId(), event: ev, version: SCRIPT_VERSION }),
          keepalive: true
        }).catch(function () {});
      }
    } catch (e) { /* stats must never break the script */ }
  }

  var LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  var btn, label, answerDetail, busy = false, revertTimer = null;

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
    var b = document.getElementById('solver-star-btn');
    var g = document.getElementById('solver-gear-btn');
    if (!pos) {
      if (b) { b.style.right = ''; b.style.bottom = ''; }
      if (g) { g.style.right = ''; g.style.bottom = ''; }
      return;
    }
    if (b) {
      b.style.right = pos.right + 'px';
      b.style.bottom = pos.bottom + 'px';
    }
    if (g) {
      g.style.right = (pos.right + 9) + 'px';
      g.style.bottom = (pos.bottom + 72) + 'px';
    }
  }

  function showToast(msg, ms) {
    var old = document.getElementById('solver-toast');
    if (old) old.remove();
    var t = document.createElement('div');
    t.id = 'solver-toast';
    t.className = 'solver-ui';
    var dot = document.createElement('span');
    dot.className = 'solver-toast-dot';
    var txt = document.createElement('span');
    txt.textContent = msg;
    t.appendChild(dot);
    t.appendChild(txt);
    document.body.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.remove(); }, ms || 4000);
  }

  var blockedNoticeTimer = null;
  var BLOCK_SNOOZE_KEY = 'solver_block_snooze_until';
  var BLOCK_SNOOZE_MS = 60 * 60 * 1000;
  function hideBlockedNotice() {
    var old = document.getElementById('solver-blocked-notice');
    if (old) old.remove();
    if (blockedNoticeTimer) { clearTimeout(blockedNoticeTimer); blockedNoticeTimer = null; }
  }
  function isBlockNoticeSnoozed() {
    try {
      var until = parseInt(localStorage.getItem(BLOCK_SNOOZE_KEY) || '0', 10) || 0;
      if (until > Date.now()) return true;
      if (until) localStorage.removeItem(BLOCK_SNOOZE_KEY);
    } catch (e) {}
    return false;
  }
  function snoozeBlockedNotice() {
    try { localStorage.setItem(BLOCK_SNOOZE_KEY, String(Date.now() + BLOCK_SNOOZE_MS)); } catch (e) {}
    hideBlockedNotice();
  }
  // Full-text notice for server blocks (kill switch, banned install, blocked
  // script version). Unlike showToast it never truncates the message to two
  // lines, so the user sees the server's text completely. "Потім" hides the
  // notice for an hour so it does not cover the test page.
  function showBlockedNotice(msg, code) {
    hideBlockedNotice();
    var box = document.createElement('div');
    box.id = 'solver-blocked-notice';
    box.className = 'solver-ui';
    box.setAttribute('role', 'alert');
    var title = (code === 'version_blocked' || code === 'outdated')
      ? 'Потрібне оновлення'
      : (code === 'kill_switch' ? 'Сервіс зупинено' : 'Доступ обмежено');
    var head = document.createElement('div');
    head.className = 'solver-blocked-head';
    var ico = document.createElement('span');
    ico.className = 'solver-blocked-ico';
    ico.innerHTML = ICON.shield;
    var titles = document.createElement('div');
    var tEl = document.createElement('div');
    tEl.className = 'solver-blocked-title';
    tEl.textContent = title;
    var sEl = document.createElement('div');
    sEl.className = 'solver-blocked-sub';
    sEl.textContent = 'Solver';
    titles.appendChild(tEl);
    titles.appendChild(sEl);
    head.appendChild(ico);
    head.appendChild(titles);
    var text = document.createElement('div');
    text.className = 'solver-blocked-text';
    text.textContent = msg;
    var later = document.createElement('button');
    later.type = 'button';
    later.className = 'solver-blocked-later';
    later.textContent = 'Потім';
    later.addEventListener('click', function (e) {
      e.stopPropagation();
      snoozeBlockedNotice();
    });
    var hint = document.createElement('div');
    hint.className = 'solver-blocked-hint';
    hint.textContent = 'Нагадаю через 1 годину';
    box.appendChild(head);
    box.appendChild(text);
    box.appendChild(later);
    box.appendChild(hint);
    box.addEventListener('click', function (e) { e.stopPropagation(); hideBlockedNotice(); });
    ['pointerdown', 'mousedown', 'touchstart'].forEach(function (ev) {
      box.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
    });
    document.body.appendChild(box);
    blockedNoticeTimer = setTimeout(hideBlockedNotice, 12000);
  }

  // Show the answer inside the floating control. `letter` is the answer
  // letter(s) ("B" or "B, C"); `text` is the option text (optional). For open
  // questions without a letter, the text itself becomes the main label.
  function setPill(letter, text) {
    if (!btn || !label) return;
    var letterVal = String(letter == null ? '' : letter).trim();
    var textVal = normalize(text || '');
    if (!letterVal && textVal) {
      // A text option that happens to start with a letter ("A ...", "B ...")
      // may arrive as `letter`; keep it readable instead of treating it as a letter.
      if (letterVal.length > 6 || (letterVal.length > 2 && !/^[A-H](?:\s*[,;]\s*[A-H])+$/i.test(letterVal))) {
        textVal = normalize(letterVal + (textVal ? ' ' + textVal : ''));
        letterVal = '';
      }
    }
    var textOnly = false;
    if (!letterVal && textVal) {
      letterVal = textVal.length > 44 ? textVal.slice(0, 42) + '…' : textVal;
      textVal = '';
      textOnly = true;
    }
    label.textContent = letterVal;
    if (answerDetail) {
      if (textVal && letterVal && !textOnly) {
        answerDetail.textContent = textVal.length > 64 ? textVal.slice(0, 62) + '…' : textVal;
        answerDetail.style.display = '';
      } else {
        answerDetail.textContent = '';
        answerDetail.style.display = 'none';
      }
    }
    btn.classList.remove('solver-busy');
    btn.classList.add('solver-pill');
    btn.classList.toggle('solver-text-only', textOnly);
    var len = letterVal.length;
    label.style.fontSize = textOnly ? '' : (len <= 2 ? '27px' : (len <= 6 ? '20px' : (len <= 14 ? '16px' : '14px')));
    btn.setAttribute('aria-label', 'Solver: відповідь ' + letterVal);
    applyGhost();
  }

  function revertPill() {
    if (label) { label.textContent = ''; label.style.fontSize = ''; }
    if (answerDetail) { answerDetail.textContent = ''; answerDetail.style.display = 'none'; }
    if (btn) {
      btn.classList.remove('solver-pill', 'solver-text-only');
      btn.setAttribute('aria-label', 'Solver: отримати відповідь');
    }
    if (revertTimer) { clearTimeout(revertTimer); revertTimer = null; }
    applyGhost();
  }

  function setBusy(on) {
    if (!btn) return;
    if (on) {
      btn.classList.remove('solver-pill', 'solver-text-only');
      btn.classList.add('solver-busy');
      btn.setAttribute('aria-busy', 'true');
      if (label) { label.textContent = ''; label.style.fontSize = ''; }
      if (answerDetail) { answerDetail.textContent = ''; answerDetail.style.display = 'none'; }
    } else {
      btn.classList.remove('solver-busy');
      btn.removeAttribute('aria-busy');
    }
    applyGhost();
  }

  function answerLetterOf(ans) {
    if (!ans) return '';
    var letter = typeof ans.letter === 'string' ? ans.letter : '';
    if (Array.isArray(ans.letters) && ans.letters.length) letter = ans.letters.join(', ');
    if (!letter && Array.isArray(ans.indexes) && ans.indexes.length) {
      letter = ans.indexes.filter(function (i) { return LETTERS[i]; }).map(function (i) { return LETTERS[i]; }).join(', ');
    }
    if (!letter && typeof ans.index === 'number' && LETTERS[ans.index]) letter = LETTERS[ans.index];
    return letter;
  }
  function autoRevertMs() {
    var v = 10;
    try {
      var stored = parseFloat(localStorage.getItem('solver_auto_hide') || '10');
      if (!isNaN(stored)) v = stored;
    } catch (e) {}
    if (v <= 0) return 0;
    return Math.max(5, Math.min(120, v)) * 1000;
  }
  function scheduleRevert() {
    if (revertTimer) { clearTimeout(revertTimer); revertTimer = null; }
    var ms = autoRevertMs();
    if (ms > 0) revertTimer = setTimeout(revertPill, ms);
  }

  var markedEls = [];
  function clearMarked() {
    markedEls.forEach(function (t) {
      t.style.outline = '';
      t.style.outlineOffset = '';
      t.style.background = '';
      t.style.boxShadow = '';
    });
    markedEls = [];
  }

  function markOption(options, answer) {
    if (!answer) return;
    if (ghostOn() && ghostFlag('solver_ghost_highlight', true)) return;
    clearMarked();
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
      target.style.outline = '2.5px solid #12B76A';
      target.style.outlineOffset = '2px';
      target.style.background = 'rgba(18,183,106,.14)';
      target.style.boxShadow = '0 0 0 6px rgba(18,183,106,.10)';
      if (i === 0 && target.scrollIntoView) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      markedEls.push(target);
    });
  }

  // ---- Optional own OpenRouter key (direct calls, bypasses our worker) ----
  var PRESETS = {
    gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', label: 'Ключ Google Gemini' },
    deepseek: { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', label: 'Ключ DeepSeek' },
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
        version: SCRIPT_VERSION,
        question: question,
        options: optionTexts,
        text: text,
        thinking: thinkingLevel()
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var err = new Error(j.error || ('Помилка сервера (' + r.status + ')'));
          err.code = j.code || '';
          throw err;
        }
        return j;
      });
    });
  }

  function solve() {
    if (busy) return;
    hideBlockedNotice();
    var options = extractOptions();
    var question = extractQuestion(options);
    var selectedText = getSelectedText();
    if (selectedText) question = selectedText;
    if ((!question || question.length < 15) && !options.length) {
      if (!ghostHideToast()) showToast('Не знайдено питання на сторінці');
      return;
    }
    busy = true;
    if (revertTimer) { clearTimeout(revertTimer); revertTimer = null; }
    clearMarked();
    setBusy(true);

    var optionTexts = options.map(function (o) { return o.text; });
    var sig = answerSignature(question, optionTexts);
    var cached = getCachedAnswer(sig);
    if (cached) {
      var cachedLetter = answerLetterOf(cached);
      var cachedText = cached.text ? normalize(cached.text) : '';
      if (cachedLetter || cachedText) {
        busy = false;
        setBusy(false);
        setPill(cachedLetter, cached.text || '');
        markOption(options, cached);
        if (!ghostHideToast()) showToast(cachedLetter ? ('Відповідь: ' + cachedLetter + (cachedText ? ' — ' + cachedText.slice(0, 80) : '')) : cachedText.slice(0, 120), 6000);
        scheduleRevert();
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
        var letter = answerLetterOf(ans);
        var text = ans && ans.text ? normalize(ans.text) : '';
        if (letter || text) {
          setPill(letter, ans.text || '');
          setCachedAnswer(sig, ans);
          markOption(options, ans);
          if (!ghostHideToast()) showToast(letter ? ('Відповідь: ' + letter + (text ? ' — ' + text.slice(0, 80) : '')) : text.slice(0, 120), 6000);
          scheduleRevert();
        } else {
          if (!ghostHideToast()) showToast('Не вдалося отримати відповідь');
          revertPill();
        }
      })
      .catch(function (e) {
        var blockCodes = { kill_switch: 1, version_blocked: 1, banned: 1, outdated: 1 };
        if (e && blockCodes[e.code]) {
          if (!isBlockNoticeSnoozed()) showBlockedNotice(e.message || 'Доступ обмежено', e.code);
        } else if (!ghostHideToast()) {
          showToast(e.message === 'Failed to fetch' ? 'Немає зв’язку із сервером' : e.message);
        }
        revertPill();
      })
      .finally(function () {
        busy = false;
        setBusy(false);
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
      label.textContent = preset ? preset.label : 'Ключ провайдера (необов’язково)';
    }
    if (urlInput) urlInput.value = cfg.url;
    if (modelInput) modelInput.value = cfg.model;
    refreshGhostControls(panel);
    refreshThinkingControls(panel);
    refreshAutoHideControls(panel);
    var mainView = panel.querySelector('#solver-main-view');
    var ghostView = panel.querySelector('#solver-ghost-view');
    var panelTitle = panel.querySelector('#solver-panel-title');
    var head = panel.querySelector('#solver-head');
    if (panelTitle) panelTitle.textContent = 'Налаштування';
    if (head) head.style.display = 'flex';
    if (mainView) mainView.style.display = 'block';
    if (ghostView) ghostView.style.display = 'none';
    var conn = panel.querySelector('#solver-connection');
    var connNote = panel.querySelector('#solver-connection-note');
    var serverNote = panel.querySelector('#solver-server-note');
    var isServer = prov === 'server';
    if (conn) conn.style.display = isServer ? 'none' : 'block';
    if (connNote) connNote.style.display = isServer ? 'none' : 'block';
    if (serverNote) serverNote.style.display = isServer ? 'block' : 'none';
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
      var op = on ? ghostOpacity() : 1;
      b.style.opacity = on ? String(op) : '';
      if (on) b.classList.add('solver-ghost');
      else b.classList.remove('solver-ghost');
      // When the resting button is almost invisible in Ghost Mode, keeping the
      // answer at that same 5–15% opacity makes it unreadable (opacity fades
      // the text together with the background, so contrast collapses). While
      // an answer is shown the control switches to a small neutral glass chip
      // with a readable floor of 72%; afterwards it returns to the chosen
      // low opacity. No toast and no highlight are shown in this mode.
      var answering = b.classList.contains('solver-pill') || b.classList.contains('solver-busy');
      if (on && answering) {
        b.style.opacity = String(Math.max(op, 0.72));
        b.classList.add('solver-ghost-answer');
      } else {
        b.classList.remove('solver-ghost-answer');
      }
    }
    var g = document.getElementById('solver-gear-btn');
    if (g) g.style.display = (on && ghostFlag('solver_ghost_gear', true)) ? 'none' : 'flex';
  }
  function refreshAutoHideControls(panel) {
    if (!panel) return;
    var cur = String(Math.round(autoRevertMs() / 1000));
    panel.querySelectorAll('[data-autohide]').forEach(function (chip) {
      if (chip.getAttribute('data-autohide') === cur) chip.classList.add('solver-chip-active');
      else chip.classList.remove('solver-chip-active');
    });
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
    if (stateEl) stateEl.textContent = ghostOn() ? ('Увімк. · ' + Math.round(ghostOpacity() * 100) + '%') : 'Вимк.';
  }
  function toggleGhost() {
    var now = !ghostOn();
    try { localStorage.setItem('solver_ghost', now ? '1' : '0'); } catch (e) {}
    applyGhost();
    if (!now) showToast('Ghost Mode вимкнено', 2000);
    else if (!ghostHideToast()) showToast('Ghost Mode увімкнено', 2000);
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
        ? 'Мінімум роздумів — швидка відповідь для легких питань.'
        : lvl === 'deep'
          ? 'Максимум роздумів — для складних задач; відповідь іде довше.'
          : 'Баланс швидкості й точності — на щодень.';
    }
  }

  var ICON = {
    spark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.1c.8 5.2 4.7 9.1 9.9 9.9v0c-5.2.8-9.1 4.7-9.9 9.9-.8-5.2-4.7-9.1-9.9-9.9 5.2-.8 9.1-4.7 9.9-9.9z"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5.2c0 4.5-2.9 8.1-7 9.8-4.1-1.7-7-5.3-7-9.8V6l7-3z"/><path d="M12 8.2v4.6"/><circle cx="12" cy="15.9" r=".9" fill="currentColor" stroke="none"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 7.5h9M17.5 7.5H20M4 16.5h2.5M11 16.5h9"/><circle cx="15.2" cy="7.5" r="2.3"/><circle cx="8.8" cy="16.5" r="2.3"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.6l4.4 4.4L19 7.4"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5.5l6.5 6.5L9 18.5"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5.5L8.5 12 15 18.5"/></svg>',
    cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.2 18.5h9.3a4 4 0 0 0 .7-7.94A5.6 5.6 0 0 0 6.3 9.6 4.5 4.5 0 0 0 7.2 18.5z"/></svg>',
    gem: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 4l5.5 8L12 20l-5.5-8L12 4z"/><path d="M6.5 12h11"/></svg>',
    wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 14.5c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3"/><path d="M4 9c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3"/></svg>',
    code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 9L5 12l3.5 3M15.5 9L19 12l-3.5 3M13.2 7l-2.4 10"/></svg>',
    ghost: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 20V11a6.5 6.5 0 0 1 13 0v9l-2.2-1.8L14.2 20l-2.2-1.8L9.8 20 7.7 18.2 5.5 20z"/><circle cx="9.6" cy="10.6" r="1.05" fill="currentColor" stroke="none"/><circle cx="14.4" cy="10.6" r="1.05" fill="currentColor" stroke="none"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7h14M9.5 7V5.2h5V7M7 7l.8 11.8h8.4L17 7M10.3 10.5v4.6M13.7 10.5v4.6"/></svg>'
  };

  function buildButton() {
    if (document.getElementById('solver-star-btn')) return;
    var style = document.createElement('style');
    style.textContent =
      '#solver-star-btn,#solver-gear-btn,#solver-settings-panel,#solver-toast,#solver-blocked-notice{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;-webkit-tap-highlight-color:transparent;}' +
      '#solver-star-btn,#solver-gear-btn,#solver-settings-panel,#solver-blocked-notice{box-sizing:border-box;}' +
      '#solver-settings-panel *,#solver-star-btn *,#solver-gear-btn *,#solver-blocked-notice *{box-sizing:border-box;}' +
      /* floating button */
      '#solver-star-btn{position:fixed;right:16px;bottom:calc(24px + env(safe-area-inset-bottom));width:60px;height:60px;padding:0;margin:0;border-radius:999px;border:1px solid rgba(255,255,255,.24);background:linear-gradient(155deg,rgba(48,57,86,.86),rgba(15,18,30,.92));color:#fff;display:flex;align-items:center;justify-content:center;gap:8px;z-index:2147483647;cursor:pointer;overflow:hidden;backdrop-filter:blur(20px) saturate(1.6);-webkit-backdrop-filter:blur(20px) saturate(1.6);box-shadow:0 14px 34px rgba(8,12,30,.36),0 2px 8px rgba(8,12,30,.20),inset 0 1px 0 rgba(255,255,255,.28),inset 0 -1px 0 rgba(255,255,255,.06);touch-action:none;user-select:none;-webkit-user-select:none;transition:transform .18s cubic-bezier(.3,1.4,.4,1),opacity .22s ease,width .22s ease,height .22s ease,border-radius .22s ease,background .2s ease,box-shadow .2s ease;}' +
      '#solver-star-btn:active{transform:scale(.93);}' +
      '#solver-star-btn .solver-mark{width:38px;height:38px;border-radius:50%;flex:0 0 38px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(145deg,#FF7A45,#FF3D6E);box-shadow:0 5px 14px rgba(255,80,90,.38),inset 0 1px 0 rgba(255,255,255,.45);transition:width .22s ease,height .22s ease,flex-basis .22s ease,background .2s ease,box-shadow .2s ease;}' +
      '#solver-star-btn .solver-mark svg{width:21px;height:21px;display:block;}' +
      '#solver-star-btn #solver-answer{display:none;flex-direction:column;align-items:flex-start;justify-content:center;min-width:0;text-align:left;}' +
      '#solver-label{font:800 27px/1 -apple-system,"SF Pro Display",system-ui,sans-serif;letter-spacing:.01em;color:#fff;}' +
      '#solver-answer-detail{display:none;margin-top:3px;font:600 11.5px/1.25 system-ui,sans-serif;color:rgba(255,255,255,.86);max-width:min(42vw,220px);overflow:hidden;}' +
      '#solver-star-btn.solver-pill #solver-answer-detail{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}' +
      '#solver-star-btn .solver-spinner{display:none;position:absolute;width:26px;height:26px;border-radius:50%;border:2.6px solid rgba(255,255,255,.22);border-top-color:#fff;animation:solverSpin .75s linear infinite;}' +
      /* answer pill */
      '#solver-star-btn.solver-pill{width:auto;height:auto;min-height:56px;padding:7px 17px 7px 9px;max-width:76vw;border-radius:999px;background:linear-gradient(135deg,#FF6A3D 0%,#FF3D6E 100%);border-color:rgba(255,255,255,.36);box-shadow:0 14px 32px rgba(255,75,95,.38),inset 0 1px 0 rgba(255,255,255,.42);}' +
      '#solver-star-btn.solver-pill #solver-answer{display:flex;}' +
      '#solver-star-btn.solver-pill .solver-mark{width:36px;height:36px;flex-basis:36px;background:rgba(255,255,255,.20);box-shadow:inset 0 1px 0 rgba(255,255,255,.42);}' +
      '#solver-star-btn.solver-pill .solver-mark svg{width:19px;height:19px;}' +
      '#solver-star-btn.solver-text-only{padding:11px 16px 11px 13px;max-width:70vw;}' +
      '#solver-star-btn.solver-text-only .solver-mark{display:none;}' +
      '#solver-star-btn.solver-text-only #solver-label{font:700 13.5px/1.28 system-ui,sans-serif;letter-spacing:0;white-space:normal;text-align:left;}' +
      /* busy */
      '#solver-star-btn.solver-busy .solver-mark{opacity:0;transform:scale(.6);}' +
      '#solver-star-btn.solver-busy .solver-spinner{display:block;}' +
      /* ghost (stealth) mode */
      '#solver-star-btn.solver-ghost{box-shadow:none;border-color:rgba(255,255,255,.26);transition:transform .18s cubic-bezier(.3,1.4,.4,1),opacity .22s ease,width .22s ease,height .22s ease,border-radius .22s ease,background .2s ease;}' +
      '#solver-star-btn.solver-ghost .solver-mark{box-shadow:none;}' +
      '#solver-star-btn.solver-ghost-answer.solver-pill,#solver-star-btn.solver-ghost-answer.solver-busy{background:linear-gradient(155deg,rgba(40,48,74,.82),rgba(13,16,26,.90));border-color:rgba(255,255,255,.22);backdrop-filter:blur(22px) saturate(1.5);-webkit-backdrop-filter:blur(22px) saturate(1.5);box-shadow:0 10px 26px rgba(8,12,30,.28),inset 0 1px 0 rgba(255,255,255,.20);}' +
      '#solver-star-btn.solver-ghost-answer.solver-pill .solver-mark{background:rgba(255,255,255,.16);box-shadow:none;color:rgba(255,255,255,.94);}' +
      '#solver-star-btn.solver-ghost-answer .solver-spinner{border-color:rgba(255,255,255,.18);border-top-color:rgba(255,255,255,.95);}' +
      /* gear */
      '#solver-gear-btn{position:fixed;right:25px;bottom:calc(96px + env(safe-area-inset-bottom));width:42px;height:42px;padding:0;margin:0;border-radius:50%;border:1px solid rgba(255,255,255,.18);background:linear-gradient(160deg,rgba(48,57,86,.76),rgba(15,18,30,.86));backdrop-filter:blur(18px) saturate(1.6);-webkit-backdrop-filter:blur(18px) saturate(1.6);color:#E4E9F7;display:flex;align-items:center;justify-content:center;z-index:2147483647;cursor:pointer;box-shadow:0 8px 22px rgba(8,12,30,.28),inset 0 1px 0 rgba(255,255,255,.22);touch-action:manipulation;transition:transform .16s ease;}' +
      '#solver-gear-btn svg{width:18px;height:18px;display:block;}' +
      '#solver-gear-btn:active{transform:scale(.92);}' +
      /* liquid-glass panel */
      '#solver-settings-panel{position:fixed;right:10px;left:auto;bottom:calc(148px + env(safe-area-inset-bottom));width:min(372px,calc(100vw - 20px));max-height:calc(100vh - 170px);max-height:calc(100dvh - 170px);overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-width:none;color:#fff;border-radius:30px;padding:17px 15px 15px;z-index:2147483647;background:radial-gradient(120% 58% at 100% 0%,rgba(255,120,85,.20),transparent 58%),radial-gradient(100% 55% at 0% 100%,rgba(92,140,255,.16),transparent 60%),linear-gradient(168deg,rgba(46,54,82,.975) 0%,rgba(24,28,44,.98) 48%,rgba(13,16,26,.985) 100%);backdrop-filter:blur(28px) saturate(1.7);-webkit-backdrop-filter:blur(28px) saturate(1.7);border:1px solid rgba(255,255,255,.16);box-shadow:0 28px 70px rgba(6,10,28,.48),0 4px 16px rgba(6,10,28,.26),inset 0 1px 0 rgba(255,255,255,.26),inset 0 -1px 0 rgba(255,255,255,.05);animation:solverPanelIn .30s cubic-bezier(.2,.9,.25,1.08);}' +
      '@media (max-width:340px){#solver-settings-panel{right:6px;width:calc(100vw - 12px);padding:14px 11px 12px;}.solver-providers{grid-template-columns:1fr;}}' +
      '#solver-settings-panel::-webkit-scrollbar{display:none;}' +
      '#solver-settings-panel:before{content:"";position:absolute;left:14%;right:14%;top:0;height:1px;background:linear-gradient(90deg,transparent,rgba(255,255,255,.75),transparent);pointer-events:none;}' +
      '@keyframes solverPanelIn{from{opacity:0;transform:translateY(16px) scale(.96);}to{opacity:1;transform:none;}}' +
      '@keyframes solverSpin{to{transform:rotate(360deg);}}' +
      '@keyframes solverPulse{0%,100%{transform:scale(1);opacity:1;}50%{transform:scale(.94);opacity:.82;}}' +
      '#solver-star-btn.solver-ghost.solver-busy{animation:solverPulse 1.1s ease-in-out infinite;}' +
      '#solver-settings-panel button{font-family:inherit;-webkit-appearance:none;appearance:none;}' +
      '.solver-head{display:flex;align-items:center;gap:12px;margin:0 2px 4px;}' +
      '.solver-logo{width:44px;height:44px;border-radius:15px;flex:0 0 44px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(145deg,#FF7A45,#FF3D6E);box-shadow:0 10px 22px rgba(255,80,90,.32),inset 0 1px 0 rgba(255,255,255,.45);}' +
      '.solver-logo svg{width:24px;height:24px;display:block;}' +
      '.solver-brand{font:800 19px/1.1 -apple-system,"SF Pro Display",system-ui,sans-serif;letter-spacing:-.2px;color:#fff;}' +
      '.solver-sub{font:500 12.5px/1.2 system-ui,sans-serif;color:rgba(214,222,242,.62);margin-top:3px;}' +
      '.solver-ver{margin-left:auto;padding:5px 10px;border-radius:999px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.12);font:600 11px system-ui,sans-serif;color:rgba(226,232,248,.78);}' +
      '.solver-sec{display:flex;align-items:center;gap:10px;margin:16px 4px 8px;font:700 10.5px system-ui,sans-serif;letter-spacing:.13em;text-transform:uppercase;color:rgba(190,202,228,.62);}' +
      '.solver-sec:after{content:"";flex:1;height:1px;background:rgba(255,255,255,.09);}' +
      '.solver-card{background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.09);border-radius:20px;overflow:hidden;box-shadow:inset 0 1px 0 rgba(255,255,255,.06);}' +
      '.solver-providers{display:grid;grid-template-columns:1fr 1fr;gap:8px;}' +
      '.solver-prov{position:relative;display:flex;align-items:center;gap:9px;padding:10px 11px;border-radius:16px;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.055);color:#D5DDEE;font:600 13px system-ui,sans-serif;text-align:left;cursor:pointer;box-shadow:inset 0 1px 0 rgba(255,255,255,.06);transition:background .16s,border-color .16s,box-shadow .16s,transform .12s;-webkit-tap-highlight-color:transparent;min-height:52px;}' +
      '.solver-prov:active{transform:scale(.97);}' +
      '.solver-prov-ico{width:30px;height:30px;border-radius:10px;flex:0 0 30px;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.08);}' +
      '.solver-prov-ico svg{width:17px;height:17px;display:block;}' +
      '.solver-prov-txt{flex:1;min-width:0;line-height:1.2;}' +
      '.solver-prov-check{width:16px;height:16px;flex:0 0 16px;color:#FFB18F;opacity:0;transition:opacity .16s;}' +
      '.solver-prov-check svg{width:16px;height:16px;display:block;}' +
      '.solver-prov.solver-chip-active{color:#fff;border-color:rgba(255,150,110,.66);background:linear-gradient(135deg,rgba(255,106,61,.24),rgba(255,61,110,.15));box-shadow:0 8px 20px rgba(255,80,80,.16),inset 0 1px 0 rgba(255,255,255,.16);}' +
      '.solver-prov.solver-chip-active .solver-prov-check{opacity:1;}' +
      '.solver-note{margin:8px 4px 0;font:500 12px/1.45 system-ui,sans-serif;color:rgba(196,206,228,.62);}' +
      '.solver-field{padding:11px 14px 12px;}' +
      '.solver-field + .solver-field{border-top:1px solid rgba(255,255,255,.06);}' +
      '.solver-field label{display:block;font:600 10px system-ui,sans-serif;letter-spacing:.09em;text-transform:uppercase;color:rgba(190,202,228,.62);margin-bottom:6px;}' +
      '#solver-settings-panel input{width:100%;padding:11px 12px;border-radius:13px;border:1px solid rgba(255,255,255,.11);background:rgba(8,10,20,.48);color:#fff;font:14px system-ui,sans-serif;outline:none;-webkit-appearance:none;appearance:none;transition:border-color .15s,box-shadow .15s;box-shadow:inset 0 1px 2px rgba(0,0,0,.25);}' +
      '#solver-settings-panel input::placeholder{color:rgba(190,202,228,.38);}' +
      '#solver-settings-panel input:focus{border-color:rgba(255,140,105,.8);box-shadow:0 0 0 3px rgba(255,120,85,.18);}' +
      '.solver-row{display:flex;align-items:center;gap:11px;width:100%;padding:13px 14px;background:transparent;border:none;color:#D5DDEE;font:600 14.5px system-ui,sans-serif;text-align:left;cursor:pointer;transition:background .15s;margin:0;}' +
      '.solver-row:active{background:rgba(255,255,255,.06);}' +
      '.solver-ico{width:30px;height:30px;border-radius:10px;flex:0 0 30px;display:flex;align-items:center;justify-content:center;background:rgba(167,139,250,.18);color:#C4B5FD;}' +
      '.solver-ico svg{width:17px;height:17px;display:block;}' +
      '#solver-ghost-state{margin-left:auto;font:600 12.5px system-ui,sans-serif;color:rgba(196,206,228,.66);}' +
      '.solver-chev{width:16px;height:16px;color:rgba(196,206,228,.42);display:flex;align-items:center;justify-content:center;}' +
      '.solver-chev svg{width:15px;height:15px;display:block;}' +
      '.solver-toggle-row{display:flex;align-items:center;gap:11px;width:100%;padding:13px 14px;background:transparent;border:none;color:#D5DDEE;font:500 14.5px system-ui,sans-serif;text-align:left;cursor:pointer;margin:0;}' +
      '.solver-toggle-row + .solver-toggle-row{border-top:1px solid rgba(255,255,255,.06);}' +
      '.solver-toggle-row:active{background:rgba(255,255,255,.06);}' +
      '.solver-switch{margin-left:auto;width:46px;height:28px;border-radius:999px;background:rgba(255,255,255,.15);position:relative;flex:0 0 46px;transition:background .2s;box-shadow:inset 0 1px 2px rgba(0,0,0,.22);}' +
      '.solver-switch-knob{position:absolute;top:2px;left:2px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.32);transition:transform .22s cubic-bezier(.3,1.2,.4,1);}' +
      '.solver-toggle-row.solver-chip-active .solver-switch{background:linear-gradient(135deg,#FF6A3D,#FF3D6E);}' +
      '.solver-toggle-row.solver-chip-active .solver-switch-knob{transform:translateX(18px);}' +
      '.solver-seg{display:flex;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.09);border-radius:15px;padding:3px;gap:3px;box-shadow:inset 0 1px 2px rgba(0,0,0,.16);}' +
      '.solver-seg-btn{flex:1;padding:9px 0;border-radius:12px;border:none;background:transparent;color:rgba(206,214,234,.72);font:600 12.5px system-ui,sans-serif;cursor:pointer;transition:all .18s;margin:0;}' +
      '.solver-seg-btn.solver-chip-active{background:linear-gradient(135deg,#FF6A3D,#FF3D6E);color:#fff;box-shadow:0 5px 14px rgba(255,80,90,.38),inset 0 1px 0 rgba(255,255,255,.28);}' +
      '#solver-thinking-hint{margin:8px 4px 0;font:500 12px/1.45 system-ui,sans-serif;color:rgba(196,206,228,.62);}' +
      '.solver-back{width:38px;height:38px;border-radius:50%;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.07);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;flex:0 0 38px;padding:0;}' +
      '.solver-back svg{width:19px;height:19px;display:block;}' +
      '.solver-back:active{transform:scale(.93);}' +
      '.solver-viewhead{display:flex;align-items:center;gap:12px;margin-bottom:2px;}' +
      '.solver-viewtitle{font:800 18px/1.1 -apple-system,"SF Pro Display",system-ui,sans-serif;color:#fff;}' +
      '.solver-viewsub{font:500 12px/1.2 system-ui,sans-serif;color:rgba(214,222,242,.6);margin-top:3px;}' +
      '.solver-ghost-hero{display:flex;align-items:center;gap:12px;margin-top:14px;padding:13px 14px;border-radius:20px;background:linear-gradient(135deg,rgba(255,255,255,.09),rgba(255,255,255,.035));border:1px solid rgba(255,255,255,.11);box-shadow:inset 0 1px 0 rgba(255,255,255,.10);}' +
      '.solver-ghost-preview{width:52px;height:52px;border-radius:50%;flex:0 0 52px;display:flex;align-items:center;justify-content:center;font:800 21px system-ui,sans-serif;color:rgba(255,255,255,.92);background:linear-gradient(155deg,rgba(48,57,86,.88),rgba(15,18,30,.94));border:1px solid rgba(255,255,255,.20);box-shadow:0 8px 18px rgba(8,12,30,.26),inset 0 1px 0 rgba(255,255,255,.2);}' +
      '.solver-ghost-hero-t{font:700 13.5px/1.25 system-ui,sans-serif;color:#fff;}' +
      '.solver-ghost-hero-d{font:500 12px/1.4 system-ui,sans-serif;color:rgba(200,210,232,.66);margin-top:3px;}' +
      '.solver-actions{display:flex;gap:8px;margin-top:14px;}' +
      '.solver-primary{flex:1.35;display:flex;align-items:center;justify-content:center;gap:7px;padding:13px;border-radius:16px;border:none;background:linear-gradient(135deg,#FF6A3D,#FF3D6E);color:#fff;font:700 15px system-ui,sans-serif;box-shadow:0 10px 24px rgba(255,80,90,.34),inset 0 1px 0 rgba(255,255,255,.30);cursor:pointer;transition:transform .15s;}' +
      '.solver-primary svg{width:17px;height:17px;display:block;}' +
      '.solver-primary:active{transform:scale(.97);}' +
      '.solver-secondary{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:13px 8px;border-radius:16px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.055);color:rgba(214,222,242,.82);font:600 13.5px system-ui,sans-serif;cursor:pointer;transition:transform .15s;}' +
      '.solver-secondary svg{width:16px;height:16px;display:block;}' +
      '.solver-secondary:active{transform:scale(.97);}' +
      /* toast */
      '#solver-toast{position:fixed;left:50%;bottom:calc(104px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;align-items:center;gap:9px;max-width:calc(100vw - 32px);padding:10px 16px 10px 12px;border-radius:999px;background:linear-gradient(160deg,rgba(44,52,80,.86),rgba(14,17,28,.93));backdrop-filter:blur(20px) saturate(1.6);-webkit-backdrop-filter:blur(20px) saturate(1.6);border:1px solid rgba(255,255,255,.16);box-shadow:0 16px 38px rgba(6,10,28,.40),inset 0 1px 0 rgba(255,255,255,.22);color:#fff;font:600 13.5px/1.32 system-ui,sans-serif;z-index:2147483647;animation:solverToastIn .24s cubic-bezier(.2,.9,.25,1.1);}' +
      '#solver-toast>span:last-child{overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;text-align:left;}' +
      '.solver-toast-dot{width:8px;height:8px;border-radius:50%;background:linear-gradient(135deg,#34D399,#10B981);flex:0 0 8px;box-shadow:0 0 10px rgba(52,211,153,.65);}' +
      /* blocking / access-closed notice */
      '#solver-blocked-notice{position:fixed;left:50%;bottom:calc(152px + env(safe-area-inset-bottom));transform:translateX(-50%);width:min(352px,calc(100vw - 28px));padding:15px 16px 12px;border-radius:24px;z-index:2147483647;background:radial-gradient(120% 80% at 100% 0%,rgba(255,107,107,.18),transparent 55%),linear-gradient(165deg,rgba(46,25,35,.985) 0%,rgba(16,11,19,.995) 100%);border:1px solid rgba(255,135,135,.48);box-shadow:0 22px 54px rgba(4,8,20,.55),inset 0 1px 0 rgba(255,255,255,.20);backdrop-filter:blur(24px) saturate(1.4);-webkit-backdrop-filter:blur(24px) saturate(1.4);color:#fff;animation:solverToastIn .24s cubic-bezier(.2,.9,.25,1.1);}' +
      '#solver-blocked-notice .solver-blocked-head{display:flex;align-items:center;gap:11px;margin-bottom:8px;}' +
      '#solver-blocked-notice .solver-blocked-ico{width:34px;height:34px;border-radius:12px;flex:0 0 34px;display:flex;align-items:center;justify-content:center;background:rgba(248,113,113,.22);border:1px solid rgba(255,140,140,.35);color:#FFA3A3;}' +
      '#solver-blocked-notice .solver-blocked-ico svg{width:19px;height:19px;display:block;}' +
      '#solver-blocked-notice .solver-blocked-title{font:800 15px/1.15 -apple-system,"SF Pro Display",system-ui,sans-serif;color:#fff;}' +
      '#solver-blocked-notice .solver-blocked-sub{font:700 10px/1.2 system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:rgba(255,190,190,.72);margin-top:3px;}' +
      '#solver-blocked-notice .solver-blocked-text{font:500 13.5px/1.45 system-ui,sans-serif;color:#FFF1F1;white-space:pre-line;overflow-wrap:anywhere;}' +
      '#solver-blocked-notice .solver-blocked-later{display:block;width:100%;margin-top:13px;padding:10px 14px;border-radius:14px;border:1px solid rgba(255,255,255,.20);background:rgba(255,255,255,.10);color:#FFF4F4;font:700 13.5px system-ui,sans-serif;cursor:pointer;text-align:center;-webkit-appearance:none;appearance:none;-webkit-tap-highlight-color:transparent;transition:transform .12s,background .12s;}' +
      '#solver-blocked-notice .solver-blocked-later:active{transform:scale(.98);background:rgba(255,255,255,.16);}' +
      '#solver-blocked-notice .solver-blocked-hint{margin-top:7px;font:500 10.5px system-ui,sans-serif;color:rgba(255,225,225,.52);text-align:center;}' +
      '@keyframes solverToastIn{from{opacity:0;transform:translate(-50%,10px) scale(.96);}to{opacity:1;transform:translate(-50%,0) scale(1);}}';
    document.head.appendChild(style);

    btn = document.createElement('button');
    btn.id = 'solver-star-btn';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Solver: отримати відповідь');
    var mark = document.createElement('span');
    mark.className = 'solver-mark';
    mark.innerHTML = ICON.spark;
    btn.appendChild(mark);
    var spinner = document.createElement('span');
    spinner.className = 'solver-spinner';
    btn.appendChild(spinner);
    var answerWrap = document.createElement('span');
    answerWrap.id = 'solver-answer';
    label = document.createElement('span');
    label.id = 'solver-label';
    answerDetail = document.createElement('span');
    answerDetail.id = 'solver-answer-detail';
    answerWrap.appendChild(label);
    answerWrap.appendChild(answerDetail);
    btn.appendChild(answerWrap);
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
      var nr = Math.max(8, Math.min(window.innerWidth - 68, dragStart.right - dx));
      var nb = Math.max(8, Math.min(window.innerHeight - 68, dragStart.bottom - dy));
      btn.style.right = nr + 'px';
      btn.style.bottom = nb + 'px';
      dragStart.curRight = nr;
      dragStart.curBottom = nb;
      var gearEl = document.getElementById('solver-gear-btn');
      if (gearEl) {
        gearEl.style.right = (nr + 9) + 'px';
        gearEl.style.bottom = (nb + 72) + 'px';
      }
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
    gear.innerHTML = ICON.sliders;
    gear.setAttribute('aria-label', 'Solver: налаштування');
    document.body.appendChild(gear);

    var panel = document.createElement('div');
    panel.id = 'solver-settings-panel';
    panel.className = 'solver-ui';
    panel.style.display = 'none';
    panel.innerHTML =
      '<div class="solver-head" id="solver-head">' +
        '<div class="solver-logo">' + ICON.spark + '</div>' +
        '<div><div class="solver-brand">Solver</div><div class="solver-sub" id="solver-panel-title">Налаштування</div></div>' +
        '<span class="solver-ver">v' + SCRIPT_VERSION + '</span>' +
      '</div>' +
      '<div id="solver-main-view">' +
        '<div class="solver-sec" style="margin-top:12px">Провайдер</div>' +
        '<div class="solver-providers">' +
          '<button type="button" data-provider="server" class="solver-prov"><span class="solver-prov-ico" style="color:#FF9A6B">' + ICON.cloud + '</span><span class="solver-prov-txt">Сервер</span><span class="solver-prov-check">' + ICON.check + '</span></button>' +
          '<button type="button" data-provider="gemini" class="solver-prov"><span class="solver-prov-ico" style="color:#5CC8FF">' + ICON.gem + '</span><span class="solver-prov-txt">Gemini</span><span class="solver-prov-check">' + ICON.check + '</span></button>' +
          '<button type="button" data-provider="deepseek" class="solver-prov"><span class="solver-prov-ico" style="color:#7AA2FF">' + ICON.wave + '</span><span class="solver-prov-txt">DeepSeek</span><span class="solver-prov-check">' + ICON.check + '</span></button>' +
          '<button type="button" data-provider="custom" class="solver-prov"><span class="solver-prov-ico" style="color:#FCD34D">' + ICON.code + '</span><span class="solver-prov-txt">Свій варіант</span><span class="solver-prov-check">' + ICON.check + '</span></button>' +
        '</div>' +
        '<div id="solver-connection">' +
          '<div class="solver-sec">Підключення</div>' +
          '<div class="solver-card">' +
            '<div class="solver-field"><label>Base URL провайдера</label><input id="solver-custom-url" type="text" placeholder="https://api.example.com/v1" autocapitalize="off" autocorrect="off" spellcheck="false"></div>' +
            '<div class="solver-field"><label>ID моделі</label><input id="solver-custom-model" type="text" placeholder="напр. meta/muse-ember-1.1:free" autocapitalize="off" autocorrect="off" spellcheck="false"></div>' +
            '<div class="solver-field"><label id="solver-key-label">Ключ провайдера (необов’язково)</label><input id="solver-or-key-input" type="password" placeholder="API key…" autocapitalize="off" autocorrect="off" spellcheck="false"></div>' +
          '</div>' +
          '<div class="solver-note" id="solver-connection-note">Зберігається лише на цьому пристрої. Якщо провайдер недоступний — автоматичний перехід на сервер Solver.</div>' +
        '</div>' +
        '<div class="solver-note" id="solver-server-note" style="display:none;margin-top:10px">Сервер Solver уже налаштований — ключ не потрібен. Обери інший провайдер, щоб вказати свій ключ.</div>' +
        '<div class="solver-sec">Автоприховування відповіді</div>' +
        '<div class="solver-seg">' +
          '<button type="button" data-autohide="0" class="solver-seg-btn">Не ховати</button>' +
          '<button type="button" data-autohide="10" class="solver-seg-btn">10 с</button>' +
          '<button type="button" data-autohide="25" class="solver-seg-btn">25 с</button>' +
          '<button type="button" data-autohide="60" class="solver-seg-btn">60 с</button>' +
        '</div>' +
        '<div class="solver-note" id="solver-autohide-hint">Відповідь зникає сама, щоб не висіти на екрані під час тесту — її можна показати знову одним тапом.</div>' +
        '<div class="solver-sec">Мислення</div>' +
        '<div class="solver-seg">' +
          '<button type="button" data-thinking="fast" class="solver-seg-btn">Швидкий</button>' +
          '<button type="button" data-thinking="standard" class="solver-seg-btn">Стандарт</button>' +
          '<button type="button" data-thinking="deep" class="solver-seg-btn">Глибокий</button>' +
        '</div>' +
        '<div id="solver-thinking-hint">Баланс швидкості й точності — на щодень.</div>' +
        '<div class="solver-sec">Режим для тестів</div>' +
        '<div class="solver-card">' +
          '<button type="button" data-open-ghost="1" class="solver-row"><span class="solver-ico">' + ICON.ghost + '</span><span>Ghost Mode</span><span id="solver-ghost-state">Вимк.</span><span class="solver-chev">' + ICON.chev + '</span></button>' +
        '</div>' +
        '<div class="solver-actions">' +
          '<button id="solver-save-key" type="button" class="solver-primary">' + ICON.check + '<span>Зберегти</span></button>' +
          '<button id="solver-delete-key" type="button" class="solver-secondary">' + ICON.trash + '<span>Видалити ключ</span></button>' +
        '</div>' +
      '</div>' +
      '<div id="solver-ghost-view" style="display:none">' +
        '<div class="solver-viewhead">' +
          '<button type="button" data-ghost-back="1" class="solver-back" aria-label="Назад">' + ICON.back + '</button>' +
          '<div><div class="solver-viewtitle">Ghost Mode</div><div class="solver-viewsub">Непомітний режим для тестів</div></div>' +
        '</div>' +
        '<div class="solver-ghost-hero">' +
          '<div class="solver-ghost-preview">B</div>' +
          '<div><div class="solver-ghost-hero-t">Відповідь видно, навіть коли кнопка майже невидима</div><div class="solver-ghost-hero-d">Кнопка ховається на звичайній прозорості, а під час відповіді стає читабельною — без яскравих блискітів і підказок.</div></div>' +
        '</div>' +
        '<div class="solver-sec">Приховати зайве</div>' +
        '<div class="solver-card">' +
          '<button type="button" data-ghost-toggle="on" class="solver-toggle-row"><span style="font-weight:650;color:#fff">Ghost Mode</span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
          '<button type="button" data-ghost-toggle="gear" class="solver-toggle-row"><span>Ховати кнопку налаштувань</span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
          '<button type="button" data-ghost-toggle="toast" class="solver-toggle-row"><span>Без спливаючих підказок</span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
          '<button type="button" data-ghost-toggle="highlight" class="solver-toggle-row"><span>Не підсвічувати відповіді</span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
        '</div>' +
        '<div class="solver-sec">Прозорість кнопки</div>' +
        '<div class="solver-seg">' +
          '<button type="button" data-ghost-opacity="1" class="solver-seg-btn">100%</button>' +
          '<button type="button" data-ghost-opacity="0.5" class="solver-seg-btn">50%</button>' +
          '<button type="button" data-ghost-opacity="0.3" class="solver-seg-btn">30%</button>' +
          '<button type="button" data-ghost-opacity="0.15" class="solver-seg-btn">15%</button>' +
          '<button type="button" data-ghost-opacity="0.05" class="solver-seg-btn">5%</button>' +
        '</div>' +
        '<div class="solver-note">Швидке перемикання: утримуй кнопку ~0,7 с. Під час відповіді прозорість автоматично підіймається до читабельної, потім кнопка знову стає тихою.</div>' +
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
        panel.scrollTop = 0;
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
        if (e.target && e.target.closest && e.target.closest('#solver-gear-btn')) return;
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
    panel.querySelectorAll('[data-autohide]').forEach(function (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        try { localStorage.setItem('solver_auto_hide', chip.getAttribute('data-autohide')); } catch (err) {}
        refreshAutoHideControls(panel);
      });
    });
    var openGhostBtn = panel.querySelector('[data-open-ghost]');
    if (openGhostBtn) openGhostBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var mainV = panel.querySelector('#solver-main-view');
      var ghostV = panel.querySelector('#solver-ghost-view');
      var headEl = panel.querySelector('#solver-head');
      if (mainV) mainV.style.display = 'none';
      if (headEl) headEl.style.display = 'none';
      if (ghostV) ghostV.style.display = 'block';
      refreshGhostControls(panel);
      panel.scrollTop = 0;
    });
    var backBtn = panel.querySelector('[data-ghost-back]');
    if (backBtn) backBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var mainV2 = panel.querySelector('#solver-main-view');
      var ghostV2 = panel.querySelector('#solver-ghost-view');
      var headEl2 = panel.querySelector('#solver-head');
      if (ghostV2) ghostV2.style.display = 'none';
      if (headEl2) headEl2.style.display = 'flex';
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
      showToast(prov === 'server' ? 'Використовується сервер Solver' : 'Провайдера збережено: ' + prov, 3500);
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
      showToast('Ключ провайдера видалено', 3000);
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
