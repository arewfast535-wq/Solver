// ==UserScript==
// @name         Solver — помічник для тестів (iOS Safari)
// @namespace    https://github.com/arewfast535-wq/Solver
// @version      0.2.0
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

    var headers = { 'Content-Type': 'application/json' };
    if (SOLVER_TOKEN) headers['X-Solver-Token'] = SOLVER_TOKEN;

    fetch(WORKER_URL, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        installId: installId(),
        question: question,
        options: options.map(function (o) { return o.text; }),
        text: pageText()
      })
    })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error(j.error || ('Помилка сервера (' + r.status + ')'));
          return j;
        });
      })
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

  function buildButton() {
    if (document.getElementById('solver-star-btn')) return;
    var style = document.createElement('style');
    style.textContent =
      '#solver-star-btn{position:fixed;right:16px;bottom:calc(24px + env(safe-area-inset-bottom));' +
      'height:56px;min-width:56px;padding:0 14px;border-radius:999px;border:2px solid #FF4D2E;' +
      'background:linear-gradient(145deg,#34343F,#131318);color:#fff;font:700 20px system-ui,sans-serif;' +
      'display:flex;align-items:center;justify-content:center;z-index:2147483647;cursor:pointer;' +
      'box-shadow:0 6px 18px rgba(0,0,0,.35);touch-action:manipulation;user-select:none;-webkit-user-select:none;}' +
      '#solver-star-btn.solver-pill{font-size:16px;}' +
      '#solver-star-btn.solver-busy{animation:solverPulse .8s ease-in-out infinite alternate;}' +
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
  }

  statsPing();
  buildButton();
  // Деякі тести перебудовують сторінку без перезавантаження — повертаємо кнопку.
  new MutationObserver(function () {
    if (!document.getElementById('solver-star-btn')) buildButton();
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
