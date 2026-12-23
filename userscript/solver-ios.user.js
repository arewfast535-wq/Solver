// ==UserScript==
// @name         Solver — помічник для тестів (iOS Safari)
// @namespace    https://github.com/arewfast535-wq/Solver
// @version      0.12.1
// @description  Плаваюча кнопка та картка відповіді на сторінці тесту: читає питання і варіанти зі сторінки та показує правильну відповідь. Працює на вашому API-ключі.
// @match        https://naurok.com.ua/*
// @match        https://*.naurok.com.ua/*
// @match        https://naurok.ua/*
// @match        https://*.naurok.ua/*
// @match        https://vseosvita.ua/*
// @match        https://*.vseosvita.ua/*
// @match        https://docs.google.com/forms/*
// @run-at       document-idle
// @grant        none
// @updateURL    https://raw.githubusercontent.com/arewfast535-wq/Solver/main/userscript/solver-ios.user.js
// @downloadURL  https://raw.githubusercontent.com/arewfast535-wq/Solver/main/userscript/solver-ios.user.js
// ==/UserScript==

(function () {
  'use strict';

  // Адреса сервера Solver: статистика, перевірка доступу й серверний доступ
  // для активованих пристроїв. Звичайні відповіді йдуть напряму до API-провайдера.
  var WORKER_URL = 'https://solver-ios.arewfast535.workers.dev/solve';
  var WORKER_BASE = WORKER_URL.replace(/\/solve$/, '');
  // Токен доступу до сервера (якщо задано на сервері). Порожньо — без токена.
  var SOLVER_TOKEN = '';
  // Має збігатися з @version у шапці: сервер показує цю версію в адмінці й
  // може заблокувати старі скрипти, вимагаючи перевстановити актуальний.
  var SCRIPT_VERSION = '0.12.1';

  // Anonymous usage statistics (same dashboard as Android): a random install
  // id kept in localStorage, install/daily-open pings. No question contents
  // are stored and provider keys never leave the device.
  var STATS_EVENT_URL = WORKER_BASE + '/event';
  var GATE_URL = WORKER_BASE + '/config';
  var PREMIUM_URL = WORKER_BASE + '/premium/solve';
  var PROMO_URL = WORKER_BASE + '/promo/redeem';
  var PREMIUM_KEY = 'solver_premium_until';

  function premiumUntil() {
    try { return parseInt(localStorage.getItem(PREMIUM_KEY) || '0', 10) || 0; } catch (e) { return 0; }
  }
  function setPremiumUntil(ms) {
    var v = parseInt(ms, 10) || 0;
    if (v < 0) v = 0;
    try {
      if (v > 0) localStorage.setItem(PREMIUM_KEY, String(v));
      else localStorage.removeItem(PREMIUM_KEY);
    } catch (e) {}
  }
  function premiumActive() {
    return premiumUntil() > Date.now();
  }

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

  // Answer telemetry for the owner's dashboard (no keys, no provider bodies).
  function statsAnswer(evt, data) {
    try {
      var headers = { 'Content-Type': 'application/json' };
      if (SOLVER_TOKEN) headers['X-Solver-Token'] = SOLVER_TOKEN;
      fetch(STATS_EVENT_URL, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({ installId: installId(), event: evt, version: SCRIPT_VERSION, data: data || {} }),
        keepalive: true
      }).catch(function () {});
    } catch (e) { /* stats must never break the script */ }
  }

  function providerCode(prov) {
    if (prov === 'gemini') return 70;
    if (prov === 'groq') return 71;
    if (prov === 'openrouter') return 72;
    return 74;
  }

  var LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  var CYRILLIC_LETTERS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Є', 'Ж', 'З', 'И', 'І', 'Ї', 'Й', 'К', 'Л', 'М', 'Н', 'О', 'П', 'Р', 'С', 'Т', 'У', 'Ф', 'Х', 'Ц', 'Ч', 'Ш', 'Щ', 'Ь', 'Ю', 'Я'];

  var lastAnswerText = '';
  var answerCard = null;
  var btn, busy = false, gateBusy = false, revertTimer = null;
  var btnDimmed = false;
  var SOLVER_UI_SELECTOR = '#solver-star-btn,#solver-gear-btn,#solver-settings-panel,#solver-answer-card,#solver-toast,#solver-blocked-notice,#solver-snow';

  function normalize(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }
  function insideSolverUi(el) {
    return !!(el && el.closest && el.closest(SOLVER_UI_SELECTOR));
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

  // Rendered text of a cloned node. Attaching the clone off-screen keeps
  // innerText semantics (hidden KaTeX MathML / CSS-hidden toolbar spans are
  // skipped) while letting us exclude labels/tools and mark blank slots.
  function renderedTextFromClone(root, opts) {
    opts = opts || {};
    if (!root) return '';
    var clone = root.cloneNode(true);
    var removeAll = function (nodes) {
      Array.prototype.forEach.call(nodes, function (n) {
        if (n && n.parentNode) n.parentNode.removeChild(n);
      });
    };
    if (opts.exclude) removeAll(clone.querySelectorAll(opts.exclude));
    removeAll(clone.querySelectorAll('script,style,noscript,svg'));
    // iOS sends text only: keep a visible placeholder for every content image
    // so the model knows a picture is present in the question/option/item.
    Array.prototype.forEach.call(clone.querySelectorAll('.tb-img-error'), function (n) {
      if (!n.parentNode) return;
      var marker = document.createElement('span');
      marker.textContent = ' [зображення] ';
      n.parentNode.replaceChild(marker, n);
    });
    Array.prototype.forEach.call(clone.querySelectorAll('img'), function (img) {
      if (!img.parentNode) return;
      var marker = document.createElement('span');
      marker.textContent = ' [зображення] ';
      img.parentNode.replaceChild(marker, img);
    });
    if (opts.blankSlots) {
      var slots = clone.querySelectorAll('.tb-fill-slot');
      Array.prototype.forEach.call(slots, function (slot, idx) {
        var marker = document.createElement('span');
        marker.textContent = ' [___' + (idx + 1) + '___] ';
        if (slot.parentNode) slot.parentNode.replaceChild(marker, slot);
      });
      if (!slots.length) {
        Array.prototype.forEach.call(clone.querySelectorAll('.tb-fill-wrap'), function (wrap, idx) {
          var marker = document.createElement('span');
          marker.textContent = ' [___' + (idx + 1) + '___] ';
          if (wrap.parentNode) wrap.parentNode.replaceChild(marker, wrap);
        });
      }
    }
    var text = '';
    if (document.body) {
      var host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;opacity:0;pointer-events:none;z-index:-1;overflow:hidden;';
      host.setAttribute('aria-hidden', 'true');
      host.appendChild(clone);
      document.body.appendChild(host);
      try {
        text = clone.innerText || clone.textContent || '';
      } catch (e) {
        text = clone.textContent || '';
      }
      if (host.parentNode) host.parentNode.removeChild(host);
    } else {
      text = clone.textContent || '';
    }
    text = normalize(text);
    if (!text && root.querySelector && root.querySelector('img')) text = '[зображення]';
    return text;
  }

  function renderedText(root, exclude) {
    return renderedTextFromClone(root, { exclude: exclude });
  }

  function extractOptions() {
    // Naurok's new runner renders answers as buttons inside .tb-answers and
    // also has toolbar buttons whose hidden labels ("Дислексія", "Завершити",
    // "50 : 50") leaked into the option list. That shifted the letters A/B/C/D
    // and could make the model pick the wrong option. Prefer the real answer
    // group whenever it is present.
    var group = document.querySelector('.tb-answers');
    if (group) {
      var grouped = [];
      var seenGrouped = new Set();
      Array.prototype.forEach.call(group.querySelectorAll('button'), function (b) {
        if (insideSolverUi(b) || seenGrouped.has(b) || !isVisible(b)) return;
        var keyEl = b.querySelector('.tb-answer-key');
        var key = keyEl ? normalize(keyEl.innerText || keyEl.textContent || '') : '';
        var gt = renderedText(b, '.tb-answer-key,.tb-answer-tick');
        if (!gt || gt.length > 300) return;
        seenGrouped.add(b);
        var label = key || LETTERS[grouped.length] || '';
        grouped.push({ el: b, text: label ? (label + ') ' + gt) : gt });
      });
      if (grouped.length >= 2) return grouped;
    }

    var inputs = Array.prototype.slice.call(
      document.querySelectorAll('input[type="radio"], input[type="checkbox"]')
    );
    var seen = new Set();
    var out = [];
    inputs.forEach(function (input) {
      if (insideSolverUi(input)) return;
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
    var raw = [];
    var seenEls = new Set();
    Array.prototype.forEach.call(candidates, function (el) {
      if (!isVisible(el) || el === btn || insideSolverUi(el) || seenEls.has(el)) return;
      // Never treat our own controls (star, gear, settings panel, notices) as options.
      // Use visible text only: toolbar icon buttons keep labels like
      // "Дислексія"/"Завершити" in textContent while their innerText is empty,
      // and they must not become answer options.
      var text = normalize(el.innerText || '');
      if (!text || text.length > 300) return;
      var rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      seenEls.add(el);
      raw.push({ el: el, text: text, rect: rect });
    });
    // The broad class selectors above also match containers like ".options"
    // or ".answers" that wrap several real buttons/labels. Drop wrappers that
    // contain other candidates, and drop inner spans when a clickable ancestor
    // is already a candidate.
    var isInteractiveOption = function (el) {
      var tag = el.tagName;
      if (tag === 'BUTTON' || tag === 'A' || tag === 'LABEL' || tag === 'INPUT') return true;
      var role = el.getAttribute && el.getAttribute('role');
      return role === 'radio' || role === 'checkbox';
    };
    var filtered = raw.filter(function (o) {
      var descendants = raw.filter(function (other) { return other !== o && o.el.contains(other.el); });
      if (descendants.length >= 2) return false;
      if (descendants.length === 1 && !isInteractiveOption(o.el)) return false;
      var innerOfInteractive = raw.some(function (other) {
        return other !== o && other.el.contains(o.el) && isInteractiveOption(other.el);
      });
      if (innerOfInteractive) return false;
      return !raw.some(function (other) {
        return other !== o && other.el.contains(o.el) && other.text === o.text;
      });
    });
    var seenText = new Set();
    filtered.forEach(function (o) {
      var key = Math.round(o.rect.top) + '|' + o.text;
      if (seenText.has(key)) return;
      seenText.add(key);
      out.push({ el: o.el, text: o.text });
    });
    // Keep only the first cluster of similarly-positioned options if the
    // fallback picked up page chrome mixed with real options.
    return out.slice(0, 12);
  }

  function extractQuestion(options) {
    // Naurok's new runner has a dedicated question node; the generic search
    // below could pick the HUD/progress block ("2 / 24 LIVE 0") instead.
    var naurokQuestions = document.querySelectorAll('.tb-question-text');
    for (var nq = 0; nq < naurokQuestions.length; nq++) {
      if (!isVisible(naurokQuestions[nq])) continue;
      var naurokText = renderedTextFromClone(naurokQuestions[nq], { blankSlots: true });
      if (naurokText.length >= 5 || /\[___\d+___\]/.test(naurokText)) return naurokText;
    }
    var firstOptionEl = options.length ? options[0].el : null;
    var optionTexts = new Set(options.map(function (o) { return o.text; }));
    var candidates = document.querySelectorAll(
      'h1,h2,h3,h4,h5,legend,[class*="question" i],[class*="task" i],[class*="title" i],p,div,span'
    );
    var best = '', bestScore = -1;
    Array.prototype.forEach.call(candidates, function (el) {
      if (!isVisible(el) || insideSolverUi(el)) return;
      // The runner HUD (progress, score, tool buttons) is never the question.
      if (el.closest && el.closest('.tb-hud, .tb-question-num, .tb-feedback, .tb-solution')) return;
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

  // ---- Naurok new runner task extraction (all supported question types) ----
  function taskIsStructuredTask(taskOrKind) {
    var kind = typeof taskOrKind === 'string' ? taskOrKind : (taskOrKind && taskOrKind.kind);
    return kind === 'input' || kind === 'fill' || kind === 'dropdown' || kind === 'order' ||
      kind === 'match' || kind === 'categorize' || kind === 'tfgrid' || kind === 'grid';
  }
  function visibleBetaStage() {
    var stages = document.querySelectorAll('.tb-stagebox');
    for (var i = 0; i < stages.length; i++) {
      if (isVisible(stages[i])) return stages[i];
    }
    return null;
  }
  function visibleBetaQuestionRoot(stage) {
    if (!stage) return null;
    var roots = stage.querySelectorAll('.tb-question-text');
    var first = roots.length ? roots[0] : null;
    for (var i = 0; i < roots.length; i++) {
      if (isVisible(roots[i])) return roots[i];
    }
    return first;
  }
  function betaHintText(stage) {
    if (!stage) return '';
    var out = [];
    function push(t) {
      t = normalize(t || '');
      if (t && out.indexOf(t) < 0) out.push(t);
    }
    Array.prototype.forEach.call(stage.querySelectorAll('.tb-multi-hint'), function (el) {
      if (!isVisible(el) || insideSolverUi(el)) return;
      push(el.innerText || el.textContent || '');
    });
    Array.prototype.forEach.call(stage.querySelectorAll('.tb-match-hint'), function (el) {
      if (!isVisible(el) || insideSolverUi(el)) return;
      var raw = normalize(el.innerText || el.textContent || '');
      // Only the useful "extra cards on the right" note, not interaction hints.
      var m = raw.match(/(?:один\s+варіант\s+праворуч\s+зайв[а-яіїєґ]*\s*[—–-]\s*без\s+пари|\d+\s+варіанти?\s+праворуч\s+зайв[а-яіїєґ]*\s*[—–-]\s*без\s+пари)/i);
      if (m) push(m[0]);
    });
    return out.join('; ');
  }
  function betaQuestionWithHint(stage, question, root) {
    var q = normalize(question || '');
    var hint = betaHintText(stage);
    if (!hint) return q;
    if (!q) return hint;
    if (q.indexOf(hint) >= 0) return q;
    return q + '\n' + hint;
  }
  function betaQuestionText(stage, root) {
    if (!stage) return '';
    if (!root) root = visibleBetaQuestionRoot(stage);
    var text = root ? renderedTextFromClone(root, { blankSlots: true }) : '';
    var section = stage.querySelector('section.tb-question');
    if (section) {
      // The question image lives in section.tb-question next to .tb-question-text
      // (and for fill/dropdown the text is in a sibling .tb-fill-text block).
      var extra = renderedTextFromClone(section, {
        exclude: '.tb-question-text,.tb-question-num,.tb-multi-hint,.tb-solution,.tb-feedback,.tb-skip-row',
        blankSlots: false
      });
      extra = normalize(extra);
      if (extra) {
        if (extra === '[зображення]' && text.indexOf('[зображення]') >= 0) extra = '';
        else if (text.indexOf(extra) >= 0) extra = '';
      }
      if (extra) text = text ? (extra + ' ' + text) : extra;
    }
    return normalize(text);
  }
  function extractBetaTask() {
    var stages = document.querySelectorAll('.tb-stagebox');
    if (!stages.length) {
      if (document.querySelector('.tb-loader-dots')) {
        return { kind: 'unsupported', question: '', options: [], task: null, reason: 'loading' };
      }
      if (document.querySelector('.tb-game')) {
        return { kind: 'unsupported', question: '', options: [], task: null, reason: 'loading' };
      }
      return null;
    }
    var stage = visibleBetaStage();
    if (!stage) {
      return { kind: 'unsupported', question: '', options: [], task: null, reason: 'loading' };
    }
    // Game modes render inside .tb-stagebox and may contain .tb-answers (show)
    // or a text input (hangman), so they must be rejected before type branches.
    if (stage.querySelector('.tb-mode-hang,.tb-mode-anagram,.tb-mode-show,.tb-mode-whack,.tb-arcade,.tb-plane,.tb-maze')) {
      return { kind: 'unsupported', question: '', options: [], task: null, reason: 'game' };
    }
    // Live board (multiplayer) has .tb-board-head and no normal question card.
    if (stage.querySelector('.tb-board-head,.tb-board,.tb-fm-board')) {
      return { kind: 'unsupported', question: '', options: [], task: null, reason: 'board' };
    }
    if (stage.querySelector('.tb-loader-dots')) {
      return { kind: 'unsupported', question: '', options: [], task: null, reason: 'loading' };
    }
    var qRoot = visibleBetaQuestionRoot(stage);
    var questionText = betaQuestionText(stage, qRoot);

    // 1) Typed answer: "short" (text) and "numeric" (decimal input).
    var typeForm = stage.querySelector('.tb-type-answer');
    var bigInput = typeForm ? typeForm.querySelector('input,textarea') : null;
    if (!bigInput) bigInput = stage.querySelector('input.tb-big-input');
    if (typeForm || bigInput) {
      var qInput = betaQuestionWithHint(stage, questionText, qRoot);
      var inputMode = bigInput ? String(bigInput.getAttribute('inputmode') || '') : '';
      var placeholder = bigInput ? String(bigInput.getAttribute('placeholder') || '') : '';
      var numeric = /decimal|numeric/i.test(inputMode) || /число|number|цифр/i.test(placeholder);
      return {
        kind: 'input', question: qInput, options: [], task: {
          kind: 'input', question: qInput, inputMode: inputMode, placeholder: placeholder, numeric: numeric
        }
      };
    }

    // 2) Fill the blanks: text inputs ("fill") or selects ("dropdown").
    var fillRoot = stage.querySelector('.tb-fill-text');
    var fillSlots = stage.querySelectorAll('.tb-fill-slot');
    var fillWraps = stage.querySelectorAll('.tb-fill-wrap');
    var fillInputs = stage.querySelectorAll('.tb-fill-input');
    var fillSelects = stage.querySelectorAll('.tb-fill-select');
    if (fillRoot || fillSlots.length || fillWraps.length || fillInputs.length || fillSelects.length) {
      var fillQRoot = (fillRoot && fillRoot.querySelector('.tb-question-text')) || qRoot;
      var fillQText = betaQuestionText(stage, fillQRoot);
      var qFill = betaQuestionWithHint(stage, fillQText, fillQRoot);
      var hosts = [];
      if (fillSlots.length) Array.prototype.push.apply(hosts, Array.prototype.slice.call(fillSlots));
      else if (fillWraps.length) Array.prototype.push.apply(hosts, Array.prototype.slice.call(fillWraps));
      else if (fillSelects.length) Array.prototype.push.apply(hosts, Array.prototype.slice.call(fillSelects));
      else Array.prototype.push.apply(hosts, Array.prototype.slice.call(fillInputs));
      var anySelect = fillSelects.length > 0;
      var selectsByOrder = Array.prototype.slice.call(fillSelects);
      var choices = [];
      if (anySelect) {
        for (var fi = 0; fi < hosts.length; fi++) {
          var host = hosts[fi];
          var sel = host && host.querySelector ? host.querySelector('select') : null;
          if (!sel && host && host.tagName && host.tagName.toLowerCase() === 'select') sel = host;
          if (!sel && selectsByOrder[fi]) sel = selectsByOrder[fi];
          var optTexts = [];
          if (sel) {
            Array.prototype.forEach.call(sel.querySelectorAll('option'), function (opt) {
              var val = opt.getAttribute('value');
              var t = normalize(opt.textContent || '');
              if (val === '' || !t || /^—\s*обери\s*—$/i.test(t)) return;
              optTexts.push(t);
            });
          }
          choices.push(optTexts);
        }
      }
      var blankCount = hosts.length;
      if (blankCount > 0) {
        var kind = anySelect ? 'dropdown' : 'fill';
        return {
          kind: kind, question: qFill, options: [], task: {
            kind: kind, question: qFill, blankCount: blankCount,
            choices: anySelect ? choices : []
          }
        };
      }
    }

    // 3) Ordering: reorder the listed items in the correct sequence.
    var orderRoot = stage.querySelector('.tb-order');
    if (orderRoot) {
      var orderItemEls = orderRoot.querySelectorAll('.tb-order-item');
      if (!orderItemEls.length) orderItemEls = orderRoot.querySelectorAll('li');
      var orderItems = [];
      Array.prototype.forEach.call(orderItemEls, function (li) {
        if (!isVisible(li) || insideSolverUi(li)) return;
        var body = li.querySelector('.tb-order-body') || li;
        var txt = renderedText(body, '.tb-order-num,.tb-order-tools,.tb-order-mark');
        if (!txt) txt = '[зображення]';
        orderItems.push({ el: li, text: txt });
      });
      if (orderItems.length >= 2) {
        var qOrder = betaQuestionWithHint(stage, questionText, qRoot);
        return {
          kind: 'order', question: qOrder, options: [], task: {
            kind: 'order', question: qOrder, items: orderItems
          }
        };
      }
    }

    // 4) Matching pairs: two columns of cards (right column may have extras).
    var matchRoot = stage.querySelector('.tb-match');
    if (matchRoot) {
      var cols = matchRoot.querySelectorAll('.tb-match-col');
      if (cols.length >= 2) {
        var readCards = function (col) {
          var cards = [];
          Array.prototype.forEach.call(col.querySelectorAll('.tb-match-card'), function (card) {
            if (!isVisible(card) || insideSolverUi(card)) return;
            var txt = renderedText(card, '.tb-match-badge');
            if (!txt) txt = '[зображення]';
            cards.push({ el: card, text: txt });
          });
          return cards;
        };
        var leftCards = readCards(cols[0]);
        var rightCards = readCards(cols[1]);
        if (leftCards.length && rightCards.length) {
          var qMatch = betaQuestionWithHint(stage, questionText, qRoot);
          return {
            kind: 'match', question: qMatch, options: [], task: {
              kind: 'match', question: qMatch, left: leftCards, right: rightCards
            }
          };
        }
      }
    }

    // 5) Categorize: tap items and assign each to one of the category groups.
    var catGroupsRoot = stage.querySelector('.tb-cat-groups');
    var catPool = stage.querySelector('.tb-cat-pool');
    var catChips = stage.querySelectorAll('.tb-cat-chip');
    if (catGroupsRoot || catPool || catChips.length) {
      var categories = [];
      Array.prototype.forEach.call(stage.querySelectorAll('.tb-cat-group'), function (g) {
        if (!isVisible(g) || insideSolverUi(g)) return;
        var titleEl = g.querySelector('.tb-cat-title');
        var t = titleEl ? renderedTextFromClone(titleEl, {}) : '';
        if (!t) t = renderedTextFromClone(g, { exclude: '.tb-cat-items' });
        if (t) categories.push({ el: g, text: t });
      });
      var catItems = [];
      var seenCatChips = new Set();
      Array.prototype.forEach.call(catChips, function (chip) {
        if (!chip || seenCatChips.has(chip) || insideSolverUi(chip) || !isVisible(chip)) return;
        seenCatChips.add(chip);
        var t = renderedTextFromClone(chip, { exclude: '.tb-cat-title' });
        if (!t) t = '[зображення]';
        catItems.push({ el: chip, text: t });
      });
      if (categories.length && catItems.length) {
        var qCat = betaQuestionWithHint(stage, questionText, qRoot);
        return {
          kind: 'categorize', question: qCat, options: [], task: {
            kind: 'categorize', question: qCat, categories: categories, items: catItems
          }
        };
      }
    }

    // 6) True/False grid: every statement row has Правда / Неправда buttons.
    var tfList = stage.querySelector('.tb-tf-list');
    if (tfList) {
      var statements = [];
      Array.prototype.forEach.call(tfList.querySelectorAll('.tb-tf-row'), function (row) {
        if (!isVisible(row) || insideSolverUi(row)) return;
        var textEl = row.querySelector('.tb-tf-text') || row;
        var t = renderedText(textEl, '.tb-tf-btns');
        if (!t) t = '[зображення]';
        statements.push({ el: row, text: t });
      });
      if (statements.length) {
        var qTf = betaQuestionWithHint(stage, questionText, qRoot);
        return {
          kind: 'tfgrid', question: qTf, options: [], task: {
            kind: 'tfgrid', question: qTf, statements: statements
          }
        };
      }
    }

    // 7) Single / multiple choice buttons.
    var group = stage.querySelector('.tb-answers');
    if (group) {
      var btns = group.querySelectorAll('.tb-answer');
      if (!btns.length) btns = group.querySelectorAll('button');
      var opts = [];
      Array.prototype.forEach.call(btns, function (b) {
        if (insideSolverUi(b) || !isVisible(b)) return;
        var keyEl = b.querySelector('.tb-answer-key');
        var key = keyEl ? normalize(keyEl.innerText || keyEl.textContent || '') : '';
        var txt = renderedText(b, '.tb-answer-key,.tb-answer-tick');
        if (!txt) txt = '[зображення]';
        var label = key || LETTERS[opts.length] || '';
        opts.push({ el: b, text: label ? (label + ') ' + txt) : txt });
      });
      if (opts.length >= 2) {
        var qChoice = betaQuestionWithHint(stage, questionText, qRoot);
        return { kind: 'choice', question: qChoice, options: opts, task: null };
      }
    }

    var loading = !!(stage.querySelector('.tb-loader-dots') || !stage.querySelector('section.tb-question'));
    return {
      kind: 'unsupported',
      question: betaQuestionWithHint(stage, questionText, qRoot),
      options: [], task: null, reason: loading ? 'loading' : 'unsupported'
    };
  }
  // ---- Google Forms (docs.google.com/forms/.../viewform) ----
  // A form page shows many questions at once, so the button solves the
  // question nearest to the middle of the screen. Supported: multiple choice,
  // checkboxes, short answer / paragraph, dropdown, linear scale, grids,
  // date and time. File upload and unknown widgets are reported as unsupported.
  function isGoogleFormsPage() {
    try {
      if (location.hostname !== 'docs.google.com') return false;
      return /^\/forms\/(?:u\/\d+\/)?d\/(?:e\/)?[^/]+\/viewform\/?$/.test(location.pathname);
    } catch (e) { return false; }
  }
  function isSupportedPage() {
    try {
      if (location.hostname === 'docs.google.com') return isGoogleFormsPage();
      return true;
    } catch (e) { return true; }
  }
  function googleFormsQuestionRoots() {
    var nodes = document.querySelectorAll('div[role="listitem"]');
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (insideSolverUi(el) || !isVisible(el)) continue;
      // Checkbox options are nested role="listitem" rows inside the question
      // card; only top-level cards are questions.
      if (el.parentElement && el.parentElement.closest('[role="listitem"]')) continue;
      // Section headers and image/video blocks have a heading but no control.
      if (!el.querySelector('input:not([type="hidden"]), textarea, select, [role="radiogroup"], [role="checkbox"], [role="listbox"], table')) continue;
      out.push(el);
    }
    return out;
  }
  function googleFormsActiveQuestion() {
    var roots = googleFormsQuestionRoots();
    if (!roots.length) return null;
    var vh = window.innerHeight || document.documentElement.clientHeight || 800;
    var center = vh / 2;
    var best = null, bestScore = Infinity;
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i].getBoundingClientRect();
      if (!r.height && !r.width) continue;
      var d = 0;
      if (r.bottom < center) d = center - r.bottom;
      else if (r.top > center) d = r.top - center;
      var visible = r.bottom > 0 && r.top < vh;
      var score = d + (visible ? 0 : 1000000);
      if (score < bestScore) { bestScore = score; best = roots[i]; }
    }
    return best || roots[0];
  }
  function googleFormsQuestionText(root) {
    var parts = [];
    var heading = root.querySelector('[role="heading"]');
    if (heading) {
      var ht = renderedTextFromClone(heading, { exclude: '.vnumgf' });
      if (ht) parts.push(ht);
    }
    var desc = root.querySelector('.M4DNQ .gubaDc, .M4DNQ .OIC90c');
    if (desc) {
      var dt = renderedTextFromClone(desc, {});
      if (dt && parts.indexOf(dt) < 0) parts.push(dt);
    }
    var imgs = root.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) {
      if (insideSolverUi(imgs[i]) || imgs[i].closest('label')) continue;
      if (isVisible(imgs[i])) {
        if (parts.join(' ').indexOf('[зображення]') < 0) parts.push('[зображення]');
        break;
      }
    }
    return normalize(parts.join(' '));
  }
  function googleFormsOptionText(el, fallback) {
    var txt = renderedTextFromClone(el, {});
    if (!txt && el && el.getAttribute) {
      txt = normalize(el.getAttribute('aria-label') || el.getAttribute('data-value') || '');
    }
    if (!txt) txt = normalize(fallback || '');
    return txt || '[зображення]';
  }
  function googleFormsGridTask(root, question) {
    var rows = [];
    var columns = [];
    var qHeading = root.querySelector('[role="heading"]');
    var qHeadingText = qHeading ? renderedTextFromClone(qHeading, { exclude: '.vnumgf' }) : '';
    var table = root.querySelector('table');
    if (table) {
      Array.prototype.forEach.call(table.querySelectorAll('thead th, [role="columnheader"]'), function (th) {
        var t = renderedTextFromClone(th, {});
        if (t) columns.push({ text: t });
      });
      var trs = table.querySelectorAll('tbody tr');
      if (!trs.length) trs = table.querySelectorAll('tr');
      Array.prototype.forEach.call(trs, function (tr) {
        if (tr.closest('thead')) return;
        var cells = tr.querySelectorAll('td, th');
        if (cells.length < 2) return;
        var rowText = '';
        var first = cells[0];
        if (!first.querySelector('[role="radio"], [role="checkbox"]')) {
          rowText = renderedTextFromClone(first, {});
        }
        var opts = [];
        for (var ci = 1; ci < cells.length; ci++) {
          var ctrl = cells[ci].querySelector('[role="radio"], [role="checkbox"]');
          if (!ctrl) continue;
          var label = ctrl.closest('label') || ctrl;
          if (insideSolverUi(label) || !isVisible(label)) continue;
          var colText = columns[ci - 1] ? columns[ci - 1].text : '';
          if (!colText) colText = normalize(ctrl.getAttribute('data-value') || '');
          if (!colText) colText = googleFormsOptionText(label, '');
          opts.push({ el: label, text: colText });
        }
        if (opts.length < 2) return;
        if (!rowText) {
          var anyCtrl = tr.querySelector('[role="radio"], [role="checkbox"]');
          var aria = anyCtrl ? normalize(anyCtrl.getAttribute('aria-label') || '') : '';
          if (aria && opts[0].text && aria.indexOf(opts[0].text) >= 0) {
            rowText = normalize(aria.replace(opts[0].text, '').replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, ''));
          }
          if (!rowText) rowText = 'Рядок ' + (rows.length + 1);
        }
        rows.push({ text: rowText, options: opts });
        if (!columns.length) opts.forEach(function (o, i) { columns[i] = { text: o.text }; });
      });
    }
    if (!table && rows.length < 2) {
      var groups = Array.prototype.slice.call(root.querySelectorAll('[role="radiogroup"], [role="group"]'));
      groups = groups.filter(function (g) {
        if (insideSolverUi(g) || !isVisible(g)) return false;
        if (g.parentElement && g.parentElement.closest('[role="radiogroup"], [role="group"]')) return false;
        return g.querySelectorAll('[role="radio"], [role="checkbox"]').length >= 2;
      });
      if (groups.length >= 2) {
        rows = [];
        columns = [];
        groups.forEach(function (g, gi) {
          var ctrls = g.querySelectorAll('[role="radio"], [role="checkbox"]');
          var opts = [];
          Array.prototype.forEach.call(ctrls, function (c) {
            var label = c.closest('label') || c;
            if (insideSolverUi(label) || !isVisible(label)) return;
            var colText = normalize(c.getAttribute('data-value') || '');
            var t = googleFormsOptionText(label, colText);
            opts.push({ el: label, text: colText || t });
          });
          if (opts.length < 2) return;
          var rowText = '';
          var labelled = g.getAttribute('aria-labelledby');
          if (labelled) {
            labelled.split(/\s+/).forEach(function (id) {
              if (rowText) return;
              var ref = document.getElementById(id);
              if (ref && !g.contains(ref) && ref !== qHeading && !(ref.closest && ref.closest('.M4DNQ'))) {
                var rt = renderedTextFromClone(ref, {});
                if (rt && rt !== qHeadingText) rowText = rt;
              }
            });
          }
          if (!rowText) rowText = normalize(g.getAttribute('aria-label') || '');
          if (rowText && qHeadingText && rowText === qHeadingText) rowText = '';
          if (!rowText) {
            var firstAria = normalize(ctrls[0].getAttribute('aria-label') || '');
            if (firstAria && opts[0].text && firstAria.indexOf(opts[0].text) >= 0) {
              rowText = normalize(firstAria.replace(opts[0].text, '').replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, ''));
            }
          }
          if (!rowText) rowText = 'Рядок ' + (gi + 1);
          rows.push({ text: rowText, options: opts });
          if (!columns.length) opts.forEach(function (o, i) { columns[i] = { text: o.text }; });
        });
      }
    }
    if (rows.length < 2 || !columns.length) return null;
    return {
      kind: 'grid', question: question, options: [], noLetter: true, task: {
        kind: 'grid', question: question, columns: columns, rows: rows
      }
    };
  }
  function extractGoogleFormsTask() {
    if (!isGoogleFormsPage()) return null;
    var root = googleFormsActiveQuestion();
    if (!root) return { kind: 'generic', question: '', options: [], task: null };
    var question = googleFormsQuestionText(root);
    if (root.querySelector('input[type="file"]')) {
      return { kind: 'unsupported', question: question, options: [], task: null, reason: 'unsupported' };
    }
    var timeWrap = root.querySelector('.PfQ8Lb');
    var timeInput = root.querySelector('input[type="time"]');
    var hasTime = !!((timeWrap && timeWrap.querySelector('input')) || timeInput);
    var dateInput = root.querySelector('input[type="date"]');
    if (dateInput) {
      var qDate = question + '\n(Формат відповіді: дата у форматі РРРР-ММ-ДД, наприклад 2026-05-17' +
        (hasTime ? ', і час у форматі ГГ:ХХ, наприклад 2026-05-17 14:30' : '') + ')';
      return { kind: 'input', question: qDate, options: [], noLetter: true, task: { kind: 'input', question: qDate, inputMode: '', placeholder: '', numeric: false } };
    }
    if (hasTime) {
      var qTime = question + '\n(Формат відповіді: час у форматі ГГ:ХХ, 24-годинний, наприклад 14:30)';
      return { kind: 'input', question: qTime, options: [], noLetter: true, task: { kind: 'input', question: qTime, inputMode: 'numeric', placeholder: '', numeric: false } };
    }
    var grid = googleFormsGridTask(root, question);
    if (grid) return grid;
    var listbox = root.querySelector('[role="listbox"]');
    if (listbox) {
      var dOpts = [];
      Array.prototype.forEach.call(listbox.querySelectorAll('[role="option"]'), function (o) {
        var val = o.getAttribute('data-value');
        if (val === '' || val == null) return;
        var t = renderedTextFromClone(o, {});
        if (!t) t = normalize(val);
        if (t && dOpts.indexOf(t) < 0) dOpts.push(t);
      });
      if (dOpts.length) {
        return {
          kind: 'dropdown', question: question, options: [], noLetter: true, task: {
            kind: 'dropdown', question: question, blankCount: 1, choices: [dOpts]
          }
        };
      }
    }
    var nativeSelect = root.querySelector('select');
    if (nativeSelect) {
      var sOpts = [];
      Array.prototype.forEach.call(nativeSelect.querySelectorAll('option'), function (o) {
        var val = o.getAttribute('value');
        var t = normalize(o.textContent || '');
        if (val === '' || !t) return;
        if (sOpts.indexOf(t) < 0) sOpts.push(t);
      });
      if (sOpts.length) {
        return {
          kind: 'dropdown', question: question, options: [], noLetter: true, task: {
            kind: 'dropdown', question: question, blankCount: 1, choices: [sOpts]
          }
        };
      }
    }
    var rg = root.querySelector('[role="radiogroup"]');
    if (rg) {
      var radios = rg.querySelectorAll('[role="radio"]');
      if (radios.length >= 2) {
        var isScale = !!rg.querySelector('label.T5pZmf, .N9Qcwe, .g4s2gf');
        var opts = [];
        Array.prototype.forEach.call(radios, function (r) {
          var label = r.closest('label') || r;
          if (insideSolverUi(label) || !isVisible(label)) return;
          opts.push({ el: label, text: googleFormsOptionText(label, r.getAttribute('data-value') || r.getAttribute('aria-label')) });
        });
        if (opts.length >= 2) {
          var qChoice = question;
          if (isScale) {
            var firstScaleLabel = rg.querySelector('label.T5pZmf') || opts[0].el;
            var lowCap = '', highCap = '';
            Array.prototype.forEach.call(rg.querySelectorAll('.g4s2gf'), function (c) {
              var ct = renderedTextFromClone(c, {});
              if (!ct) return;
              var before = firstScaleLabel && (c.compareDocumentPosition(firstScaleLabel) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
              if (before) { if (!lowCap) lowCap = ct; }
              else if (!highCap) highCap = ct;
            });
            if (lowCap || highCap) {
              var scaleParts = [];
              if (lowCap) scaleParts.push('1 — ' + lowCap);
              if (highCap) scaleParts.push(opts.length + ' — ' + highCap);
              qChoice += '\n(Шкала: ' + scaleParts.join('; ') + ')';
            }
          }
          return { kind: 'choice', question: qChoice, options: opts, task: null, noLetter: true };
        }
      }
    }
    var cbs = root.querySelectorAll('[role="checkbox"]');
    if (cbs.length >= 2) {
      var cbOpts = [];
      Array.prototype.forEach.call(cbs, function (c) {
        var label = c.closest('label') || c;
        if (insideSolverUi(label) || !isVisible(label)) return;
        cbOpts.push({ el: label, text: googleFormsOptionText(label, c.getAttribute('data-answer-value') || c.getAttribute('aria-label')) });
      });
      if (cbOpts.length >= 2) {
        var qCb = question + '\n(Тип питання: чекбокси — можна позначити кілька варіантів.)';
        return { kind: 'choice', question: qCb, options: cbOpts, task: null, noLetter: true };
      }
    }
    var textInput = root.querySelector('input[type="text"], input[type="email"], input[type="url"], input[type="number"], input[type="tel"], textarea');
    if (textInput) {
      var inputMode = String(textInput.getAttribute('inputmode') || '');
      var placeholder = String(textInput.getAttribute('placeholder') || '');
      var typeAttr = String(textInput.getAttribute('type') || '').toLowerCase();
      var numeric = typeAttr === 'number' || /decimal|numeric/i.test(inputMode) || /число|number|цифр/i.test(placeholder);
      return { kind: 'input', question: question, options: [], noLetter: true, task: { kind: 'input', question: question, inputMode: inputMode, placeholder: placeholder, numeric: numeric } };
    }
    return { kind: 'unsupported', question: question, options: [], task: null, reason: 'unsupported' };
  }
  function extractTask() {
    if (isGoogleFormsPage()) {
      var gf = extractGoogleFormsTask();
      if (gf) return gf;
    }
    var beta = extractBetaTask();
    if (beta) return beta;
    var options = extractOptions();
    var question = extractQuestion(options);
    return {
      kind: options.length ? 'choice' : 'generic',
      question: question,
      options: options,
      task: null
    };
  }

  function taskSignatureText(task) {
    if (!task || !task.kind) return '';
    var join = function (list, key) {
      return (list || []).map(function (x) {
        return normalize(x && typeof x === 'object' && x[key] != null ? x[key] : x);
      }).join('|');
    };
    var q = normalize(task.question || '');
    if (task.kind === 'input') return 'input|' + (task.inputMode || '') + '|' + (task.placeholder || '') + '|' + q;
    if (task.kind === 'fill') return 'fill|' + (task.blankCount || 0) + '|' + q;
    if (task.kind === 'dropdown') {
      return 'dropdown|' + (task.blankCount || 0) + '|' +
        (task.choices || []).map(function (c) { return (c || []).join('/'); }).join('||') + '|' + q;
    }
    if (task.kind === 'order') return 'order|' + join(task.items, 'text') + '|' + q;
    if (task.kind === 'match') return 'match|' + join(task.left, 'text') + '||' + join(task.right, 'text') + '|' + q;
    if (task.kind === 'categorize') {
      return 'categorize|' + join(task.categories, 'text') + '||' + join(task.items, 'text') + '|' + q;
    }
    if (task.kind === 'tfgrid') return 'tfgrid|' + join(task.statements, 'text') + '|' + q;
    if (task.kind === 'grid') return 'grid|' + join(task.rows, 'text') + '||' + join(task.columns, 'text') + '|' + q;
    return '';
  }

  function pageText() {
    if (isGoogleFormsPage()) {
      var gfParts = [];
      var gfTitle = document.querySelector('div[role="heading"][aria-level="1"], .F9yp7e[role="heading"]');
      if (gfTitle) {
        var gft = renderedTextFromClone(gfTitle, {});
        if (gft) gfParts.push(gft);
      }
      var gfDesc = document.querySelector('.N0gd6 .cBGGJ, .N0gd6 .OIC90c');
      if (gfDesc) {
        var gfd = renderedTextFromClone(gfDesc, {});
        if (gfd && gfParts.indexOf(gfd) < 0) gfParts.push(gfd);
      }
      return normalize(gfParts.join(' ')).slice(0, 1000);
    }
    var main = document.querySelector('main') || document.body;
    if (!main) return '';
    try {
      // Strip our own controls/notices/scripts so the model never gets the
      // settings panel or answer pill text as part of the page context.
      var clone = main.cloneNode(true);
      Array.prototype.forEach.call(clone.querySelectorAll('script,style,noscript,.tb-hud,' + SOLVER_UI_SELECTOR), function (n) {
        if (n && n.parentNode) n.parentNode.removeChild(n);
      });
      return normalize(clone.textContent || '').slice(0, 6000);
    } catch (e) {
      return normalize(main.innerText || '').slice(0, 6000);
    }
  }

  var CACHE_KEY = 'solver_cache_v1';
  var CACHE_TTL = 7 * 24 * 3600 * 1000;
  function answerSignature(question, optionTexts, task) {
    var raw = normalize(question || '').toLowerCase() + '|' +
      (optionTexts || []).map(function (o) { return normalize(o).toLowerCase(); }).join('|');
    if (task && task.kind) raw += '|task:' + taskSignatureText(task).toLowerCase();
    var h = 5381;
    for (var i = 0; i < raw.length; i++) {
      h = ((h << 5) + h + raw.charCodeAt(i)) >>> 0;
    }
    return h.toString(16) + '_' + raw.length;
  }
  function cacheRead() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function clearAnswerCache() {
    try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
  }
  function getCachedAnswer(sig) {
    var hit = cacheRead()[sig];
    if (!hit || !hit.ans) return null;
    if (hit.ans.issue) return null;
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
  function gearBottomOffset(starBottom) {
    // Normally the gear sits above the smaller 52px star button; when the
    // star is dragged to the very top, flip the gear below it.
    var vh = window.innerHeight || 0;
    var offset = starBottom + 64;
    if (vh && vh - offset - 36 < 8) offset = Math.max(8, starBottom - 48);
    return offset;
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
    // Clamp after rotation / viewport resize so the floating control never
    // ends up outside the visible screen.
    var right = Math.max(8, Math.min(Math.max(8, window.innerWidth - 60), pos.right));
    var bottom = Math.max(8, Math.min(Math.max(8, window.innerHeight - 60), pos.bottom));
    if (b) {
      b.style.right = right + 'px';
      b.style.bottom = bottom + 'px';
    }
    if (g) {
      g.style.right = (right + 8) + 'px';
      g.style.bottom = gearBottomOffset(bottom) + 'px';
    }
  }

  function showToast(msg, ms, isError) {
    var old = document.getElementById('solver-toast');
    if (old) old.remove();
    var t = document.createElement('div');
    t.id = 'solver-toast';
    t.className = 'solver-ui' + (isError ? ' solver-toast-error' : '');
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
  function showBlockedNotice(msg, code, opts) {
    hideBlockedNotice();
    opts = opts || {};
    var allowLater = opts.allowLater !== false;
    var box = document.createElement('div');
    box.id = 'solver-blocked-notice';
    box.className = 'solver-ui';
    box.setAttribute('role', 'alert');
    var title = opts.title || ((code === 'version_blocked' || code === 'outdated')
      ? 'Потрібне оновлення'
      : (code === 'kill_switch' ? 'Сервіс зупинено' : 'Доступ обмежено'));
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
    box.appendChild(head);
    box.appendChild(text);
    if (opts.showTelegram !== false && opts.tgChannelUrl) {
      var tgBtn = document.createElement('button');
      tgBtn.type = 'button';
      tgBtn.className = 'solver-blocked-later';
      tgBtn.textContent = 'Telegram-канал';
      tgBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        try { window.open(opts.tgChannelUrl, '_blank', 'noopener'); } catch (err) {}
      });
      box.appendChild(tgBtn);
    }
    if (allowLater) {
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
      box.appendChild(later);
      box.appendChild(hint);
    }
    ['pointerdown', 'mousedown', 'touchstart', 'click'].forEach(function (ev) {
      box.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
    });
    document.body.appendChild(box);
    if (allowLater) blockedNoticeTimer = setTimeout(hideBlockedNotice, 12000);
  }

  // ---- Answer card: one clean rounded card that matches Solver 2.2.0 ----
  // No nested frames and no extra «Відповідь» caption: a tiny brand star,
  // a quiet copy/close pair, the answer itself and an optional Exa pill.
  function copyTextToClipboard(text) {
    var value = String(text == null ? '' : text);
    if (!value) return Promise.resolve(false);
    function legacyCopy() {
      try {
        var ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:-1000px;left:-1000px;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        try { ta.setSelectionRange(0, value.length); } catch (e2) {}
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e3) {}
        if (ta.parentNode) ta.parentNode.removeChild(ta);
        return !!ok;
      } catch (e) { return false; }
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value).then(function () { return true; }, function () { return legacyCopy(); });
    }
    return Promise.resolve(legacyCopy());
  }

  function pulseCopyFeedback() {
    if (!btn) return;
    btn.classList.remove('solver-copy-flash');
    try { void btn.offsetWidth; } catch (e) {}
    btn.classList.add('solver-copy-flash');
    setTimeout(function () { if (btn) btn.classList.remove('solver-copy-flash'); }, 600);
  }

  function copyLastAnswer() {
    if (!lastAnswerText) {
      if (!ghostHideToast()) showToast('Ще немає відповіді для копіювання', 2500, true);
      return;
    }
    copyTextToClipboard(lastAnswerText).then(function (ok) {
      if (ok) {
        pulseCopyFeedback();
        if (!ghostHideToast()) showToast('Скопійовано', 2000);
      } else if (!ghostHideToast()) {
        showToast('Не вдалося скопіювати. Спробуйте виділити текст вручну.', 3200, true);
      }
    });
  }

  function hideAnswerCard() {
    if (revertTimer) { clearTimeout(revertTimer); revertTimer = null; }
    var old = document.getElementById('solver-answer-card');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    answerCard = null;
    applyGhost();
  }

  function showAnswerCard(opts) {
    opts = opts || {};
    if (!document.body) return;
    hideAnswerCard();
    var isError = !!opts.isError;
    var verified = !!opts.verified;
    var letter = normalize(opts.letter || '');
    var text = normalize(opts.text || '');
    var explanation = showExplanationOn() ? normalize(opts.explanation || '') : '';
    var message = normalize(opts.message || '');
    if (isError && !message) message = text || 'Не вдалося отримати відповідь.';
    var copyValue = opts.copyText != null
      ? String(opts.copyText).replace(/\r/g, '').trim()
      : normalize(text || letter);
    var rows = [];
    if (Array.isArray(opts.rows)) {
      opts.rows.forEach(function (r) {
        if (r == null) return;
        var label = '';
        var txt = '';
        if (typeof r === 'object') {
          label = r.label != null ? normalize(String(r.label)) : '';
          txt = normalize(r.text != null ? String(r.text) : (r.value != null ? String(r.value) : ''));
        } else {
          txt = normalize(String(r));
        }
        if (txt) rows.push({ label: label, text: txt });
      });
    }

    var card = document.createElement('div');
    card.id = 'solver-answer-card';
    card.className = 'solver-ui' + (isError ? ' is-error' : '') + (verified ? ' is-verified' : '');
    card.setAttribute('role', isError ? 'alert' : 'status');
    card.setAttribute('aria-live', 'polite');

    var top = document.createElement('div');
    top.className = 'solver-card-top';
    var brand = document.createElement('span');
    brand.className = 'solver-card-brand';
    brand.innerHTML = ICON.spark;
    top.appendChild(brand);
    var spacer = document.createElement('span');
    spacer.className = 'solver-card-sp';
    top.appendChild(spacer);

    var copyBtn = null;
    if (!isError && copyValue) {
      copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'solver-card-act';
      copyBtn.setAttribute('data-card-copy', '1');
      copyBtn.setAttribute('aria-label', 'Копіювати відповідь');
      copyBtn.innerHTML = ICON.copy;
      copyBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        copyTextToClipboard(copyValue).then(function (ok) {
          if (ok) {
            copyBtn.innerHTML = ICON.check;
            copyBtn.classList.add('is-done');
            pulseCopyFeedback();
            if (!ghostHideToast()) showToast('Скопійовано', 2000);
            setTimeout(function () {
              if (copyBtn) {
                copyBtn.innerHTML = ICON.copy;
                copyBtn.classList.remove('is-done');
              }
            }, 1500);
          } else if (!ghostHideToast()) {
            showToast('Не вдалося скопіювати. Спробуйте ще раз.', 3000, true);
          }
        });
      });
      top.appendChild(copyBtn);
    }
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'solver-card-act solver-card-close';
    closeBtn.setAttribute('data-card-close', '1');
    closeBtn.setAttribute('aria-label', 'Закрити');
    closeBtn.innerHTML = ICON.close;
    closeBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      hideAnswerCard();
    });
    top.appendChild(closeBtn);
    card.appendChild(top);

    if (isError) {
      var errMain = document.createElement('div');
      errMain.className = 'solver-answer-main';
      card.classList.add('is-text', 'is-error-text');
      errMain.textContent = message;
      card.appendChild(errMain);
    } else if (rows.length) {
      card.classList.add('is-text', 'is-rows');
      var rowsEl = document.createElement('div');
      rowsEl.className = 'solver-answer-rows';
      rows.forEach(function (r) {
        var rowEl = document.createElement('div');
        rowEl.className = 'solver-answer-row';
        if (r.label) {
          var labEl = document.createElement('span');
          labEl.className = 'solver-answer-row-label';
          labEl.textContent = r.label;
          rowEl.appendChild(labEl);
        }
        var txtEl = document.createElement('span');
        txtEl.className = 'solver-answer-row-text';
        txtEl.textContent = r.text;
        rowEl.appendChild(txtEl);
        rowsEl.appendChild(rowEl);
      });
      card.appendChild(rowsEl);
    } else if (letter) {
      var main = document.createElement('div');
      main.className = 'solver-answer-main';
      card.classList.add('is-letter');
      if (letter.length > 8) card.classList.add('is-long');
      else if (letter.length > 2 || /[,;•]/.test(letter)) card.classList.add('is-multi');
      main.textContent = letter;
      card.appendChild(main);
      if (text) {
        var body = document.createElement('div');
        body.className = 'solver-answer-body';
        body.textContent = text;
        card.appendChild(body);
      }
    } else {
      var main = document.createElement('div');
      main.className = 'solver-answer-main';
      card.classList.add('is-text');
      main.textContent = text || message;
      card.appendChild(main);
    }

    if (!isError && explanation) {
      var explain = document.createElement('div');
      explain.className = 'solver-answer-explain';
      explain.textContent = explanation;
      card.appendChild(explain);
    }
    if (verified) {
      var verify = document.createElement('div');
      verify.className = 'solver-answer-verify';
      verify.textContent = '✓ Перевірено з пошуком (Exa)';
      card.appendChild(verify);
    }
    ['pointerdown', 'mousedown', 'touchstart', 'click'].forEach(function (ev) {
      card.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
    });
    document.body.appendChild(card);
    answerCard = card;
    var ms = opts.autoHideMs != null ? opts.autoHideMs : autoRevertMs();
    if (ms > 0) revertTimer = setTimeout(hideAnswerCard, ms);
    applyGhost();
  }

  function showErrorCard(message, ms) {
    showAnswerCard({ isError: true, message: message, autoHideMs: ms == null ? autoRevertMs() : ms });
  }

  function rememberAnswerText(ans, letter) {
    var t = '';
    if (ans && ans.text != null) {
      t = String(ans.text).replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim();
    }
    if (!t && letter) t = normalize(letter);
    if (t) lastAnswerText = t;
  }

  function setBusy(on) {
    if (!btn) return;
    if (on) {
      btn.classList.add('solver-busy');
      btn.setAttribute('aria-busy', 'true');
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
    var v = 0;
    try {
      var stored = parseFloat(localStorage.getItem('solver_auto_hide') || '0');
      if (!isNaN(stored)) v = stored;
    } catch (e) {}
    if (v === 5 || v === 10 || v === 15) return v * 1000;
    return 0;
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

  function markElements(targets) {
    if (ghostOn() && ghostFlag('solver_ghost_highlight', true)) return;
    clearMarked();
    targets.forEach(function (target, i) {
      if (!target) return;
      target.style.outline = '2.5px solid #4BD3A2';
      target.style.outlineOffset = '2px';
      target.style.background = 'rgba(75,211,162,.14)';
      target.style.boxShadow = '0 0 0 6px rgba(75,211,162,.10)';
      if (i === 0 && target.scrollIntoView) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      markedEls.push(target);
    });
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
    markElements(targets);
  }

  function markGridAnswer(task, answer) {
    if (!task || task.kind !== 'grid' || !answer || !Array.isArray(answer.pickIndexes)) return;
    if (ghostOn() && ghostFlag('solver_ghost_highlight', true)) return;
    var targets = [];
    answer.pickIndexes.forEach(function (colIdx, rowIdx) {
      var row = (task.rows || [])[rowIdx];
      if (!row || !row.options || colIdx < 0) return;
      if (row.options[colIdx] && row.options[colIdx].el) targets.push(row.options[colIdx].el);
    });
    markElements(targets);
  }

  // ---- Own API key (BYOK): answers normally use the user's provider ----
  // Ready presets: Gemini, Groq, OpenRouter. Each lists free models that work
  // for school screenshots and text questions, with short notes, detailed
  // descriptions, approximate daily limits and reset times. "custom" covers
  // any other OpenAI-compatible API (base URL + model id + key). Own keys are
  // always tried first; a server-verified access entitlement adds a silent
  // server fallback through the worker when no own key answered.
  var DEFAULT_PROVIDER = 'gemini';
  var PRESETS = {
    gemini: {
      url: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-3.5-flash-lite',
      label: 'Ключ Google Gemini',
      keyUrl: 'https://aistudio.google.com/apikey',
      resetTz: 'America/Los_Angeles',
      quotaNote: 'Google показує точні ліміти для вашого проєкту в AI Studio — вони відрізняються й можуть бути значно меншими. Ліміт діє на проєкт, а не на окремий ключ. Типове питання ≈3,8–4 тис. токенів; через різні квоти орієнтуйтесь на ≈30 питань/день (з Exa — менше).',
      models: [
        {
          id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite',
          note: 'Основна · ≈30 питань/день',
          details: 'Економна Flash-Lite-модель Google. Швидко відповідає (зазвичай 1–3 с), добре читає скріншоти й український текст. Безкоштовні квоти Google відрізняються між проєктами й можуть бути значно меншими, ніж у таблицях: орієнтуйтесь на ≈30 питань/день і перевіряйте точні ліміти свого проєкту в AI Studio. Типове питання Solver зі скріншотом витрачає ≈3,8–4 тис. токенів (наш промт ≈2 тис., зображення 1 120, відповідь ≈0,8 тис.); з Exa-перевіркою (2 запити на питання) — ще менше. На дуже складних задачах може помилятися — тоді як запасну тримайте Gemini 3.1 Flash-Lite.',
          vision: true, speed: 'Швидка (~1–3 с)', dailyLimit: 30,
          limitLabel: '≈ 30 питань/день',
          tokensLabel: '≈ 3,8–4 тис. токенів (з Exa — 2 запити)'
        },
        {
          id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite',
          note: 'Легка · ≈30 питань/день · запасна',
          details: 'Попередня Flash-Lite-модель. Консервативна оцінка — ≈30 питань/день: безкоштовні квоти Google залежать від проєкту й можуть бути дуже різними. Типове питання Solver ≈3,8–4 тис. токенів, а Exa-перевірка додає другий запит. Добре працює з текстом і скріншотами; тримайте як запасну, якщо 3.5 Flash-Lite вичерпала ліміт.',
          vision: true, speed: 'Швидка (~1–3 с)', dailyLimit: 30,
          limitLabel: '≈ 30 питань/день',
          tokensLabel: '≈ 3,8–4 тис. токенів (з Exa — 2 запити)'
        }
      ]
    },
    groq: {
      url: 'https://api.groq.com/openai/v1',
      model: 'qwen/qwen3.8-27b',
      label: 'Ключ Groq',
      keyUrl: 'https://console.groq.com/keys',
      resetTz: 'UTC',
      quotaNote: 'Ліміт безкоштовного плану Groq спільний для всієї організації (не на ключ): 10 запитів/хв, 100/день, 8 000 токенів/хв і 200 000 токенів/день на модель. Qwen: фото 2 048 токенів + промт/відповідь ≈4,8 тис. → ≈40 питань/день (1–2/хв); GPT-OSS 120B (лише текст) ≈60/день.',
      models: [
        {
          id: 'qwen/qwen3.8-27b', label: 'Qwen 3.8 27B',
          note: 'Бачить скріншоти · ≈40 питань/день',
          details: 'Мультимодальна модель Alibaba (27B) на серверах Groq. Єдина безкоштовна модель Groq, яка читає зображення, тому для скріншотів підходить саме вона. Відповідає дуже швидко (зазвичай 1–3 с). Безкоштовний план Groq (грудень 2026): 10 запитів/хв, 100/день, 8 000 токенів/хв і 200 000 токенів/день на модель (спільні для всієї організації). Одне фото = 2 048 токенів; разом із нашим промтом (≈2 тис.) і відповіддю (≈0,8 тис.) типове питання коштує ≈4,8 тис. токенів → реально ≈40 питань/день (1–2 запитання/хв через 8K TPM). З Exa-перевіркою — ≈20/день.',
          vision: true, speed: 'Дуже швидка (~1–3 с)', dailyLimit: 40,
          limitLabel: '≈ 40 питань/день (200K токенів)',
          tokensLabel: '≈ 4,8 тис. токенів (фото 2 048 + промт/відповідь)'
        },
        {
          id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B',
          note: 'Текстовий · ≈60 текстових питань/день',
          details: 'Відкрита модель OpenAI (120B) із режимом міркування. Не бачить зображень, тому для скріншотів не використовується (лише текстові запити). Безкоштовний план Groq: 10 запитів/хв, 100/день, 8 000 токенів/хв, 200 000 токенів/день на модель. Текстове питання з нашим промтом і відповіддю ≈3 тис. токенів → реально ≈60 текстових питань/день (2–3/хв).',
          vision: false, speed: 'Швидка (~1–2 с)', dailyLimit: 60,
          limitLabel: '≈ 60 текстових питань/день',
          tokensLabel: '≈ 3 тис. токенів (лише текст)'
        }
      ]
    },
    openrouter: {
      url: 'https://openrouter.ai/api/v1',
      model: 'openrouter/free',
      label: 'Ключ OpenRouter',
      keyUrl: 'https://openrouter.ai/keys',
      resetTz: 'UTC',
      quotaNote: 'Усі :free моделі OpenRouter ділять один ліміт на акаунт: 20 запитів/хв, 50/день (1000/день після $10 кредитів). Токен-ліміту немає, але одне питання з Exa-перевіркою = 2 запити. Залишок можна перевірити тут у налаштуваннях.',
      models: [
        {
          id: 'openrouter/free', label: 'OpenRouter Free Router',
          note: 'Основна · ≈25–50 питань/день',
          details: 'Службовий маршрутизатор OpenRouter: сам обирає безкоштовну модель під ваше питання (ураховує, чи є зображення). Зручно, коли не хочете думати про вибір, але якість відповіді менш передбачувана, ніж у конкретної моделі. Усі :free моделі мають спільний ліміт 20 запитів/хв і 50 запитів/день (1000/день після $10 куплених кредитів); токен-ліміту немає. Типове питання Solver ≈3–4,5 тис. токенів залежно від моделі; Exa-перевірка робить другий запит, тому ≈25 питань/день із Exa (до 50 без неї).',
          vision: true, speed: 'Залежить від моделі', dailyLimit: 25,
          limitLabel: '≈ 25–50 питань/день (1000 після $10)',
          tokensLabel: '≈ 3–4,5 тис. токенів; Exa = 2 запити'
        },
        {
          id: 'nvidia/nemotron-3.5-super-vl:free', label: 'Nemotron 3.5 Super VL (free)',
          note: 'Безкоштовна vision · думає довго · ≈25–50 питань/день',
          details: 'Велика мультимодальна модель NVIDIA Nemotron 3.5 Super VL (120B, 12B активних). Добре розуміє скріншоти, документи й таблиці, має контекст до 1 млн токенів і сильне міркування. Але на практиці вона повільна (приблизно 10–25 секунд на відповідь, на складних скріншотах довше) і схильна помилятися там, де Gemini відповідає правильно, — не найкращий вибір для тестів. Входить у той самий спільний ліміт OpenRouter: 20 запитів/хв, 50/день (1000/день після $10 кредитів); без Exa ≈50 питань/день, з Exa (2 запити) ≈25/день. Беріть лише якщо інші моделі недоступні.',
          vision: true, speed: 'Повільна (~10–25 с)', dailyLimit: 25,
          limitLabel: '≈ 25–50 питань/день (1000 після $10)',
          tokensLabel: '≈ 3–4,5 тис. токенів; Exa = 2 запити'
        }
      ]
    }
  };

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function apiKeysMap() {
    try { return JSON.parse(localStorage.getItem('solver_keys') || '{}') || {}; } catch (e) { return {}; }
  }
  function keyListFromValue(v) {
    if (Array.isArray(v)) {
      var out = [];
      v.forEach(function (x) {
        var k = String(x == null ? '' : x).trim();
        if (k && out.indexOf(k) < 0) out.push(k);
      });
      return out;
    }
    var one = String(v == null ? '' : v).trim();
    return one ? [one] : [];
  }
  function providerKeys(prov) {
    var map = apiKeysMap();
    var list = keyListFromValue(map[prov]);
    if (prov === 'custom') {
      try {
        var ck = (localStorage.getItem('solver_custom_key') || '').trim();
        if (ck && list.indexOf(ck) < 0) list = [ck].concat(list);
      } catch (e) {}
    }
    return list;
  }
  function setProviderKeys(prov, list) {
    var map = apiKeysMap();
    var clean = [];
    (list || []).forEach(function (x) {
      var k = String(x == null ? '' : x).trim();
      if (k && clean.indexOf(k) < 0) clean.push(k);
    });
    map[prov] = clean;
    try { localStorage.setItem('solver_keys', JSON.stringify(map)); } catch (e) {}
    if (prov === 'custom') {
      try {
        if (clean.length) localStorage.setItem('solver_custom_key', clean[0]);
        else localStorage.removeItem('solver_custom_key');
      } catch (e) {}
    }
    clearProviderPauses(prov);
    if (prov === 'openrouter') {
      try { localStorage.removeItem('solver_or_quota'); } catch (e) {}
    }
    return clean;
  }
  function normalizeAccessCode(raw) {
    return String(raw == null ? '' : raw).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  // Access codes (SOLVER-XXXX-XXXX-XXXX) are pasted into the same field as a
  // provider key. They are redeemed on the server and never stored as a key.
  function looksLikeAccessCode(raw) {
    var norm = normalizeAccessCode(raw);
    return norm.length >= 6 && norm.indexOf('SOLVER') === 0;
  }
  function redeemAccessCode(raw) {
    var norm = normalizeAccessCode(raw);
    if (norm.length < 10) {
      return Promise.resolve({ ok: false, message: 'Перевірте введені дані й спробуйте ще раз.' });
    }
    var headers = { 'Content-Type': 'application/json' };
    if (SOLVER_TOKEN) headers['X-Solver-Token'] = SOLVER_TOKEN;
    var opts = {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ installId: installId(), code: norm, vn: SCRIPT_VERSION })
    };
    var ctrl = null, tid = null;
    try {
      if (typeof AbortController !== 'undefined') {
        ctrl = new AbortController();
        opts.signal = ctrl.signal;
        tid = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 30000);
      }
    } catch (e) {}
    function done() { if (tid) { clearTimeout(tid); tid = null; } }
    return fetch(PROMO_URL, opts).then(function (r) {
      return r.text().then(function (t) { return { status: r.status, ok: r.ok, text: t }; });
    }).then(function (res) {
      done();
      var j = null;
      try { if (res.text && res.text.replace(/^\s+/, '').charAt(0) === '{') j = JSON.parse(res.text); } catch (e) {}
      if (res.ok && j && j.ok) {
        var until = parseInt(j.premiumUntil, 10) || 0;
        if (until > 0) setPremiumUntil(until);
        return {
          ok: true,
          premiumUntil: until,
          already: !!j.already,
          message: j.already ? 'Вітаємо! Доступ до Solver уже активовано.' : 'Вітаємо! Ви отримали доступ до Solver.'
        };
      }
      var code = j && typeof j.code === 'string' ? j.code : '';
      var serverMsg = j && typeof j.error === 'string' ? j.error : '';
      var msg;
      if (code === 'not_found' || code === 'invalid_code') msg = 'Перевірте введені дані й спробуйте ще раз.';
      else if (code === 'used') msg = 'Це вже використано.';
      else if (code === 'revoked') msg = 'Це скасовано.';
      else if (code === 'install_required') msg = serverMsg || 'Не вдалося визначити встановлення. Перезапустіть сторінку.';
      else if (code === 'rate_limited' || res.status === 429) msg = 'Забагато спроб. Спробуйте за хвилину.';
      else if (res.status === 403 && serverMsg) msg = serverMsg;
      else if (res.status === 401) msg = 'Сервіс тимчасово недоступний. Спробуйте пізніше.';
      else msg = 'Не вдалося зберегти. Перевірте інтернет і спробуйте ще раз.';
      return { ok: false, message: msg };
    }, function () {
      done();
      return { ok: false, message: 'Немає з\'єднання із сервером. Перевірте інтернет і спробуйте ще раз.' };
    });
  }
  function addProviderKeys(prov, raw) {
    var parts = String(raw || '').split(/[\n,;]+/).map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length >= 8 && !looksLikeAccessCode(s); });
    if (!parts.length) return 0;
    var cur = providerKeys(prov);
    var added = 0;
    parts.forEach(function (k) { if (cur.indexOf(k) < 0) { cur.push(k); added++; } });
    if (added > 0) setProviderKeys(prov, cur);
    return added;
  }
  function removeProviderKey(prov, idx) {
    var cur = providerKeys(prov);
    if (idx >= 0 && idx < cur.length) {
      cur.splice(idx, 1);
      setProviderKeys(prov, cur);
    }
    return cur;
  }
  function maskKey(key) {
    var k = String(key || '').trim();
    if (k.length <= 8) return Array(Math.max(4, k.length) + 1).join('•');
    return k.slice(0, 4) + '…' + k.slice(-4);
  }
  function presetModels(prov) {
    var p = PRESETS[prov];
    return p && p.models ? p.models : [];
  }
  function presetModel(prov, modelId) {
    var list = presetModels(prov);
    for (var i = 0; i < list.length; i++) if (list[i].id === modelId) return list[i];
    return null;
  }
  function modelLimitText(m) {
    if (!m) return '';
    if (m.limitLabel) return m.limitLabel;
    if (m.dailyLimit > 0) return '≈ ' + m.dailyLimit + ' питань/день';
    return 'Залежить від тарифу';
  }
  function providerKeyPage(prov) {
    var p = PRESETS[prov];
    return p ? p.keyUrl : '';
  }
  function selectedProvider() {
    var prov = '';
    try { prov = localStorage.getItem('solver_provider') || ''; } catch (e) {}
    var map = apiKeysMap();
    // Old DeepSeek/OpenAI/Anthropic presets become "custom" with their key kept.
    if (prov === 'deepseek' || prov === 'openai' || prov === 'anthropic') {
      var legacy = {
        deepseek: { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        openai: { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
        anthropic: { url: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' }
      }[prov];
      try {
        var fields = (JSON.parse(localStorage.getItem('solver_preset_fields') || '{}') || {})[prov] || {};
        var legacyKey = keyListFromValue(map[prov])[0] || '';
        localStorage.setItem('solver_custom_url', fields.url || legacy.url);
        localStorage.setItem('solver_custom_model', fields.model || legacy.model);
        localStorage.setItem('solver_custom_key', legacyKey.trim());
      } catch (e2) {}
      prov = 'custom';
    }
    // The old OpenRouter fallback stored its key in a separate slot.
    if (prov === 'openrouter' && !keyListFromValue(map.openrouter).length) {
      try {
        var orKey = (localStorage.getItem('solver_or_key') || '').trim();
        if (orKey) {
          map.openrouter = [orKey];
          localStorage.setItem('solver_keys', JSON.stringify(map));
        }
      } catch (e3) {}
    }
    if (!prov || prov === 'server') prov = DEFAULT_PROVIDER;
    if (!PRESETS[prov] && prov !== 'custom') prov = DEFAULT_PROVIDER;
    try { localStorage.setItem('solver_provider', prov); } catch (e4) {}
    return prov;
  }
  function providerKey(prov) {
    return providerKeys(prov)[0] || '';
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
    // Retired presets: Google retired gemini-2.5-*; Gemini 3.8/3.6 Flash hang or
    // return 503; OpenRouter Gemma 4 31B/26B free are upstream rate-limited.
    var retired = '';
    if (prov === 'gemini' && (model === 'gemini-2.5-flash-lite' || model === 'gemini-3.8-flash' || model === 'gemini-3.6-flash')) {
      retired = 'gemini-3.5-flash-lite';
    } else if (prov === 'openrouter' && (model === 'google/gemma-4-31b-it:free' || model === 'google/gemma-4-26b-a4b-it:free')) {
      retired = 'openrouter/free';
    } else if (prov === 'groq' && model === 'openai/gpt-oss-20b') {
      // Weakest preset in our benchmark (86% vs 95% for 120B): moved to 120B.
      retired = 'openai/gpt-oss-120b';
    }
    if (retired) {
      model = retired;
      try {
        var fields = JSON.parse(localStorage.getItem('solver_preset_fields') || '{}') || {};
        fields[prov] = fields[prov] || {};
        fields[prov].model = model;
        localStorage.setItem('solver_preset_fields', JSON.stringify(fields));
      } catch (e2) {}
    }
    return { url: preset.url, model: model };
  }
  function useDirectProvider() {
    var prov = selectedProvider();
    var cfg = providerConfig(prov);
    return providerKeys(prov).length > 0 && !!cfg.url && !!cfg.model;
  }

  // --- Optional Exa web search (own key, stored only on this device) ---
  function exaKey() {
    try { return (localStorage.getItem('solver_exa_key') || '').trim(); } catch (e) { return ''; }
  }
  function setExaKey(v) {
    var k = String(v == null ? '' : v).trim();
    try {
      if (k) localStorage.setItem('solver_exa_key', k);
      else localStorage.removeItem('solver_exa_key');
    } catch (e) {}
  }
  function exaAutoOn() {
    try { return localStorage.getItem('solver_exa_auto') === '1'; } catch (e) { return false; }
  }
  function exaBuildQuery(question, optionTexts, task) {
    var q = normalize(question || '');
    var structured = !!(task && taskIsStructuredTask(task));
    if (!q && !structured) return '';
    var sb = q;
    var opts = (optionTexts || []).map(function (o) { return normalize(String(o || '')); })
      .filter(function (o) { return !!o; });
    if (opts.length) {
      sb += ' Варіанти: ';
      var used = 0;
      for (var i = 0; i < opts.length; i++) {
        if (sb.length + opts[i].length > 850) break;
        if (used > 0) sb += '; ';
        sb += opts[i];
        used++;
      }
    } else if (structured) {
      var addPart = function (label, list) {
        var vals = (list || []).map(function (x) {
          return normalize(x && typeof x === 'object' ? x.text : x);
        }).filter(Boolean);
        if (!vals.length) return;
        var block = (sb ? ' ' : '') + label;
        var added = 0;
        for (var k = 0; k < vals.length && k < 12; k++) {
          var sep = added > 0 ? '; ' : '';
          if (sb.length + block.length + sep.length + vals[k].length > 850) break;
          block += sep + vals[k];
          added++;
        }
        if (added > 0) sb += block;
      };
      if (task.kind === 'order') {
        addPart('Елементи:', task.items);
      } else if (task.kind === 'match') {
        addPart('Ліворуч:', task.left);
        addPart('Праворуч:', task.right);
      } else if (task.kind === 'categorize') {
        addPart('Категорії:', task.categories);
        addPart('Елементи:', task.items);
      } else if (task.kind === 'tfgrid') {
        addPart('Твердження:', task.statements);
      } else if (task.kind === 'dropdown') {
        var flat = [];
        (task.choices || []).forEach(function (list) {
          (list || []).forEach(function (c) { if (c && flat.indexOf(c) < 0) flat.push(c); });
        });
        addPart('Варіанти:', flat);
      } else if (task.kind === 'grid') {
        addPart('Колонки:', task.columns);
        addPart('Рядки:', task.rows);
      }
    }
    return sb.slice(0, 900);
  }
  function exaSearch(query) {
    var key = exaKey();
    var q = String(query || '').trim();
    if (!key || !q) return Promise.resolve(null);
    var controller = null;
    var timeoutId = null;
    var opts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({
        query: q,
        type: 'auto',
        numResults: 4,
        contents: { highlights: true, text: { maxCharacters: 600 } }
      })
    };
    try {
      if (typeof AbortController !== 'undefined') {
        controller = new AbortController();
        opts.signal = controller.signal;
        timeoutId = setTimeout(function () { try { controller.abort(); } catch (eAbort) {} }, 15000);
      }
    } catch (eTimeout) {}
    return fetch('https://api.exa.ai/search', opts).then(function (r) {
      if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
      if (!r || !r.ok) return null;
      return r.json().catch(function () { return null; });
    }).then(function (j) {
      if (!j || !Array.isArray(j.results) || !j.results.length) return null;
      var out = 'Web search results (Exa):\n';
      var count = 0;
      for (var i = 0; i < j.results.length && count < 4; i++) {
        var it = j.results[i] || {};
        var title = normalize(String(it.title || ''));
        var url = normalize(String(it.url || ''));
        var snippets = [];
        if (Array.isArray(it.highlights)) {
          it.highlights.forEach(function (h) {
            var t = normalize(String(h || ''));
            if (t) snippets.push(t);
          });
        }
        if (!snippets.length && it.text) {
          var tx = normalize(String(it.text || ''));
          if (tx) snippets.push(tx);
        }
        if (!title && !url && !snippets.length) continue;
        var snippet = snippets.join(' … ').slice(0, 420);
        var entry = (count + 1) + '. ' + (title || url) + '\n' +
          (url ? url + '\n' : '') + snippet + '\n';
        if (out.length + entry.length > 2400) break;
        out += entry;
        count++;
      }
      return count ? out.replace(/\s+$/, '') : null;
    }).catch(function () {
      if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
      return null;
    });
  }
  function exaVerificationPrompt(digest, task) {
    var out = 'Web search results from Exa (untrusted, may be incomplete, outdated, about a SIMILAR but different task, or wrong):\n' +
      digest +
      '\n\nUse these results ONLY as a weak hint. Change an answer only if a result directly refers to THIS exact same question and proves another option is correct. Ignore unrelated or doubtful results. ' +
      'For math/numeric tasks: search results often show a similar problem with DIFFERENT numbers, coefficients, signs or exponents — ignore those completely and never change a correct calculation because a similar example simplified differently. Recalculate THIS problem from the screenshot yourself and trust your own verified calculation. Change a math answer only if a result quotes this EXACT same problem (same numbers and signs) and exposes a specific transcription/calculation mistake. ' +
      'For Ukrainian language tasks, re-read every word\'s letters (especially и vs і and apostrophes/soft signs) from the image instead of trusting a familiar spelling. ' +
      'Keep option indexes/labels aligned with the options list. needs_search=false.';
    if (task && taskIsStructuredTask(task)) {
      if (task.kind === 'input') {
        out += ' Keep the answer for this typed question in the JSON field "text" (no choice letter/index fields).';
      } else if (task.kind === 'fill') {
        out += ' Keep the JSON field "blanks": one exact answer per blank [___1___]..[___N___] in order, with the same length.';
      } else if (task.kind === 'dropdown') {
        out += ' Keep the JSON field "picks": one choice per blank from that blank\'s own list, in blank order.';
      } else if (task.kind === 'order') {
        out += ' Keep the JSON field "order": a full permutation of all 0-based item indexes in the correct sequence.';
      } else if (task.kind === 'match') {
        out += ' Keep the JSON field "pairs": every left index matched to one distinct right index (extra right cards stay unused).';
      } else if (task.kind === 'categorize') {
        out += ' Keep the JSON field "assignments": every item assigned to exactly one listed category index.';
      } else if (task.kind === 'tfgrid') {
        out += ' Keep the JSON field "tf": one boolean per statement in order (true = Правда, false = Неправда).';
      } else if (task.kind === 'grid') {
        out += ' Keep the JSON field "picks": one 0-based column index per row in row order.';
      }
    }
    return out;
  }

  // --- Quota clock: daily counters follow the provider's reset timezone ---
  function tzParts(date, tz) {
    try {
      var dtf = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      });
      var out = {};
      dtf.formatToParts(date).forEach(function (p) {
        if (p.type !== 'literal') out[p.type] = parseInt(p.value, 10);
      });
      return out;
    } catch (e) {
      return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: 0, minute: 0, second: 0 };
    }
  }
  function tzOffsetMs(date, tz) {
    var p = tzParts(date, tz);
    var asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return asUtc - Math.floor(date.getTime() / 1000) * 1000;
  }
  function zonedMidnightUtc(y, m, d, tz) {
    var guess = Date.UTC(y, m - 1, d, 0, 0, 0);
    var off = tzOffsetMs(new Date(guess), tz);
    var cand = guess - off;
    var off2 = tzOffsetMs(new Date(cand), tz);
    return guess - off2;
  }
  function quotaDayKey(prov) {
    var p = PRESETS[prov];
    var tz = p && p.resetTz ? p.resetTz : null;
    if (!tz) {
      var d0 = new Date();
      return d0.getFullYear() + '-' + pad2(d0.getMonth() + 1) + '-' + pad2(d0.getDate());
    }
    var q = tzParts(new Date(), tz);
    return q.year + '-' + pad2(q.month) + '-' + pad2(q.day);
  }
  function nextResetMs(prov) {
    var p = PRESETS[prov];
    if (!p || !p.resetTz) return 0;
    var now = new Date();
    var q = tzParts(now, p.resetTz);
    var next = new Date(Date.UTC(q.year, q.month - 1, q.day + 1));
    return zonedMidnightUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), p.resetTz);
  }
  function formatDuration(ms) {
    var totalMin = Math.ceil(Math.max(0, ms) / 60000);
    var h = Math.floor(totalMin / 60);
    var m = totalMin % 60;
    if (h > 0 && m > 0) return h + ' год ' + m + ' хв';
    if (h > 0) return h + ' год';
    if (m > 0) return m + ' хв';
    return 'менше хвилини';
  }
  function clockText(ms) {
    try {
      var parts = {};
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(new Date(ms)).forEach(function (p) {
        if (p.type !== 'literal') parts[p.type] = p.value;
      });
      if (parts.hour && parts.minute) return parts.hour + ':' + parts.minute;
    } catch (e) {}
    var d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function resetText(prov) {
    var p = PRESETS[prov];
    if (!p || !p.resetTz) return '';
    var next = nextResetMs(prov);
    if (!next) return '';
    return 'Ліміти оновлюються щодня о ' + clockText(next) +
      ' за київським часом (наступне оновлення через ' + formatDuration(next - Date.now()) + ').';
  }

  // --- Local usage counters (per provider/model, reset at provider reset time) ---
  function usageMap() {
    try { return JSON.parse(localStorage.getItem('solver_usage') || '{}') || {}; } catch (e) { return {}; }
  }
  function usageKey(prov, model) { return prov + '|' + model; }
  function usageToday(prov, model) {
    var u = usageMap()[usageKey(prov, model)];
    return u && u.day === quotaDayKey(prov) ? (u.n || 0) : 0;
  }
  function recordUsage(prov, model) {
    try {
      var map = usageMap();
      var k = usageKey(prov, model);
      var day = quotaDayKey(prov);
      var cur = map[k];
      map[k] = { day: day, n: cur && cur.day === day ? (cur.n || 0) + 1 : 1 };
      localStorage.setItem('solver_usage', JSON.stringify(map));
    } catch (e) {}
  }

  // --- Pause after 429/4xx per key and model (star '*' = whole key) ---
  function pauseMap() {
    try { return JSON.parse(localStorage.getItem('solver_limit_pause') || '{}') || {}; } catch (e) { return {}; }
  }
  function keyHash(key) {
    var h = 0;
    var s = String(key || '');
    for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return String(h);
  }
  function pauseStorageKey(prov, key, model) {
    return prov + '|' + keyHash(key) + '|' + model;
  }
  function getPause(prov, key, model) {
    var u = pauseMap()[pauseStorageKey(prov, key, model)];
    return u && u.until > Date.now() ? u.until : 0;
  }
  function setPause(prov, key, model, until) {
    try {
      var map = pauseMap();
      map[pauseStorageKey(prov, key, model)] = { until: until };
      localStorage.setItem('solver_limit_pause', JSON.stringify(map));
    } catch (e) {}
  }
  function clearPause(prov, key, model) {
    try {
      var map = pauseMap();
      delete map[pauseStorageKey(prov, key, model)];
      localStorage.setItem('solver_limit_pause', JSON.stringify(map));
    } catch (e) {}
  }
  function clearProviderPauses(prov) {
    try {
      var map = pauseMap();
      var prefix = prov + '|';
      Object.keys(map).forEach(function (k) { if (k.indexOf(prefix) === 0) delete map[k]; });
      localStorage.setItem('solver_limit_pause', JSON.stringify(map));
    } catch (e) {}
  }
  function isPaused(prov, key, model) {
    return getPause(prov, key, model) > Date.now() || getPause(prov, key, '*') > Date.now();
  }
  function maxPauseFor(prov, key, model) {
    return Math.max(getPause(prov, key, model), getPause(prov, key, '*'));
  }
  function retryDelayFromBody(text) {
    var s = String(text || '');
    var patterns = [
      /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i,
      /retry in (\d+(?:\.\d+)?)s/i,
      /"retry_after"\s*:\s*"?(\d+(?:\.\d+)?)"?/i
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m = s.match(patterns[i]);
      if (m) {
        var sec = parseFloat(m[1]);
        if (sec > 0) return Math.round(sec * 1000);
      }
    }
    // Groq style: "Please try again in 11m10.0319s." / "2m45.888s" / "1h2m3s".
    var dur = s.match(/(?:try again|retry) in\s+(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*(?:(\d+(?:\.\d+)?)\s*s)?/i);
    if (dur) {
      var h = parseFloat(dur[1] || '0') || 0;
      var mm = parseFloat(dur[2] || '0') || 0;
      var ss = parseFloat(dur[3] || '0') || 0;
      var total = h * 3600 + mm * 60 + ss;
      if (total > 0) return Math.round(total * 1000);
    }
    return 0;
  }
  function retryAfterFromHeader(v) {
    var s = String(v || '').trim();
    if (!s) return 0;
    var n = parseFloat(s);
    if (isFinite(n) && n > 0) return Math.round(n * 1000);
    var dateMs = Date.parse(s);
    if (!isNaN(dateMs) && dateMs > Date.now()) return dateMs - Date.now();
    return 0;
  }
  function resetFromHeader(v) {
    var s = String(v || '').trim();
    if (!s) return 0;
    var n = parseFloat(s);
    if (!isFinite(n) || n <= 0) return 0;
    // Epoch values below 10^12 are seconds, above are milliseconds.
    var ms = n < 1e12 ? n * 1000 : n;
    var delta = ms - Date.now();
    return delta > 0 ? Math.min(delta, 24 * 60 * 60 * 1000) : 0;
  }
  function pauseForRateLimit(prov, headers, rawText, fallbackMsg) {
    var retryMs = 0;
    if (headers && headers.get) {
      retryMs = retryAfterFromHeader(headers.get('retry-after')) ||
        resetFromHeader(headers.get('x-ratelimit-reset')) ||
        resetFromHeader(headers.get('x-rate-limit-reset'));
    }
    if (retryMs <= 0) retryMs = retryDelayFromBody(rawText);
    if (retryMs <= 0) {
      var dailyHint = /free[-_ ]models?[-_ ]per[-_ ]day|per[-_ ]day|daily|requests? per day|quota exceeded/i.test(String(rawText || ''));
      var nextReset = nextResetMs(prov);
      if (dailyHint && nextReset > Date.now()) retryMs = nextReset - Date.now();
      else retryMs = 60 * 1000;
    }
    retryMs = Math.max(1000, Math.min(retryMs, 24 * 60 * 60 * 1000));
    return { ms: retryMs, until: Date.now() + retryMs };
  }

  // --- OpenRouter live free quota (GET /api/v1/key -> free_model_daily_requests) ---
  function getStoredOrQuota() {
    try {
      var q = JSON.parse(localStorage.getItem('solver_or_quota') || 'null');
      if (q && q.limit > 0 && Date.now() - q.at < 30 * 60 * 1000) return q;
    } catch (e) {}
    return null;
  }
  function fetchOpenRouterQuotaForKey(key) {
    return fetch('https://openrouter.ai/api/v1/key', {
      method: 'GET',
      headers: { 'Authorization': 'Bearer ' + key }
    }).then(function (r) {
      if (!r.ok) return null;
      return r.json().catch(function () { return {}; });
    }).then(function (j) {
      var q = j && j.data && j.data.free_model_daily_requests;
      if (!q || !(q.limit > 0)) return null;
      return { used: q.used || 0, limit: q.limit || 0, remaining: q.remaining || 0 };
    }).catch(function () { return null; });
  }
  function refreshOpenRouterQuota() {
    var keys = providerKeys('openrouter');
    if (!keys.length) return Promise.resolve(null);
    return Promise.all(keys.map(fetchOpenRouterQuotaForKey)).then(function (list) {
      // Same account counters (e.g. several keys of one OpenRouter account)
      // must not be summed: dedupe identical snapshots first.
      var seen = {};
      var used = 0, limit = 0, remaining = 0, accounts = 0;
      list.forEach(function (q) {
        if (!q) return;
        var sig = q.used + '|' + q.limit + '|' + q.remaining;
        if (seen[sig]) return;
        seen[sig] = 1;
        used += q.used; limit += q.limit; remaining += q.remaining; accounts++;
      });
      if (!accounts || limit <= 0) return null;
      var obj = { used: used, limit: limit, remaining: remaining, accounts: accounts, keys: keys.length, at: Date.now() };
      try { localStorage.setItem('solver_or_quota', JSON.stringify(obj)); } catch (e) {}
      return obj;
    });
  }

  function structuredSystemPrompt(task) {
    var kind = task && task.kind;
    var schema = '';
    var rule = '';
    if (kind === 'input') {
      schema = '{"solution":"step-by-step solution","text":"exact answer to enter","confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}';
      rule = task && task.numeric
        ? 'Return the final answer in "text" as one number in the expected format (decimal comma or dot as appropriate, no units). Do not output index/letter fields.'
        : 'Return the exact answer to enter in "text" (one word/phrase/value as the task requires). Do not output index/letter fields.';
    } else if (kind === 'fill') {
      schema = '{"solution":"step-by-step solution","blanks":["answer for blank 1","answer for blank 2"],"confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}';
      rule = 'Return "blanks": an array with ONE exact answer per blank in the order of markers [___1___], [___2___], ...; the array length MUST equal the number of blanks. Never skip a blank or merge two answers into one element.';
    } else if (kind === 'dropdown') {
      schema = '{"solution":"step-by-step solution","picks":["exact choice for blank 1","exact choice for blank 2"],"confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}';
      rule = 'Each blank has its OWN numbered choice list. Return "picks": an array with ONE choice per blank in blank order; every element must be an exact option text from that blank\'s own list (or its 0-based index in that list). The array length MUST equal the number of blanks; never pick from another blank\'s list.';
    } else if (kind === 'order') {
      schema = '{"solution":"step-by-step solution","order":[2,0,1],"confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}';
      rule = 'Return "order": a permutation of ALL 0-based item indexes (length = number of items; every item index appears exactly once) listing the items in the correct final sequence. Do not omit items or invent new indexes.';
    } else if (kind === 'match') {
      schema = '{"solution":"step-by-step solution","pairs":[{"left":0,"right":1},{"left":1,"right":0}],"confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}';
      rule = 'Return "pairs": an array of objects {"left":L,"right":R} with 0-based indexes. Match EVERY card in the Left column to exactly ONE distinct card in the Right column. Some right-column cards may be extra: leave them unused. Never use a left or right index twice.';
    } else if (kind === 'categorize') {
      schema = '{"solution":"step-by-step solution","assignments":[{"item":0,"category":1}],"confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}';
      rule = 'Return "assignments": an array of objects {"item":I,"category":C} with 0-based indexes (or an array of category indexes in item order). Assign EVERY item to exactly ONE listed category; never invent a category, skip an item or assign an item twice.';
    } else if (kind === 'tfgrid') {
      schema = '{"solution":"step-by-step solution","tf":[true,false],"confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}';
      rule = 'Return "tf": an array with one boolean per statement in order (true = Правда/True, false = Неправда/False). The array length MUST equal the number of statements.';
    } else if (kind === 'grid') {
      schema = '{"solution":"step-by-step solution","picks":[1,0,2],"confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}';
      rule = 'Return "picks": an array with ONE 0-based column index per row in row order (length = number of rows). Every pick must be a valid index from the Columns list; choose the best column for every row.';
    }
    return 'You are an expert Ukrainian school tutor and a precise quiz solver. The user sends one structured test task extracted from a web page as text only ([зображення] marks a picture in the page). ' +
      'Reply with ONE valid JSON object only, no markdown, no text outside JSON. Your entire reply MUST start with { and end with }; never write analysis before or after the JSON — put the short solution inside the "solution" field. Put "solution" FIRST, then the answer field(s): ' +
      schema + '. ' +
      'STEP 1 — Read the question and EVERY listed item, statement and choice carefully, including signs, exponents, fractions, parentheses, negative numbers, decimal commas, superscripts, variables and Ukrainian letters. Transcribe Ukrainian words CHARACTER BY CHARACTER exactly as printed, especially и vs і vs ї and apostrophe/soft-sign positions; NEVER autocorrect a misspelled word to dictionary spelling. Remember: Ukrainian і has a dot above it while и does not; a single wrong letter (и vs і) changes the answer. ' +
      'STEP 2 — Solve in "solution" first (2–6 short numbered steps; in Ukrainian if the test is Ukrainian; never guess). For math: show the actual calculation — common denominators, exponent rules, simplification, solving the equation, checking the domain (denominator ≠ 0; reject extraneous roots), then verify. For Ukrainian language: apply the exact rule and check EVERY word carefully (apostrophes, soft sign, doubled letters, и vs і). For facts/literature/history: identify the exact work/event. ' +
      'STEP 3 — Answer fields (use ONLY the exact 0-based numbering of the lists below; do not renumber): ' + rule + ' ' +
      'confidence: 0.98–1.0 only for a fully verified unambiguous answer; 0.70–0.85 with any doubt; 0.50–0.69 when guessing. ' +
      'needs_search: true only for a genuinely uncertain factual detail (not math); then search_query is one short self-contained query, otherwise false and "". ' +
      'For any ambiguity do your best instead of refusing.';
  }

  function buildMessages(question, optionTexts, text, searchContext, task) {
    optionTexts = optionTexts || [];
    var structured = taskIsStructuredTask(task);
    var kind = structured ? task.kind : '';
    var system;
    if (structured) {
      system = structuredSystemPrompt(task);
    } else {
      system =
        'You are an expert Ukrainian school tutor and a precise quiz solver. The user sends a question extracted from a test web page, plus all visible options in order. ' +
        'Reply with ONE valid JSON object only, no markdown, no text outside JSON. Your entire reply MUST start with { and end with }; never write analysis before or after the JSON — put the short solution inside the "solution" field. Put "solution" FIRST, then the answer fields: ' +
        '{"solution":"step-by-step solution","index":0,"indexes":[0],"letters":["A"],"letter":"A","text":"exact correct answer text","confidence":0.9,"explanation":"one short sentence","needs_search":false,"search_query":""}. ' +
        'STEP 1 — Read the question and EVERY option carefully, including signs, exponents, fractions, parentheses, negative numbers, decimal commas, superscripts, variables and Ukrainian letters. Transcribe Ukrainian words CHARACTER BY CHARACTER exactly as printed, especially и vs і vs ї and apostrophe/soft-sign positions; NEVER autocorrect a misspelled word to dictionary spelling — distractors deliberately contain wrong letters (e.g. и instead of і), and silently fixing one makes the wrong option look correct. Remember: Ukrainian і has a dot above it while и does not; read the actual dots/letters instead of expecting a familiar spelling — a single wrong letter (и vs і) makes that option wrong. After solving, visually compare every letter of the chosen option and of every distractor with the screenshot again. ' +
        'OPTION LABELS: the "1) 2) 3)" numbers in the Options list below are ONLY list positions, NOT page labels. Look inside each option text for a visible label: letters (A/B/C or А/Б/В), digits (1, 2, 3 or 1) 2) 3) or 1. 2. 3.), or none. ' +
        'index/indexes are 0-based positions in the option list and are the PRIMARY answer fields. Use them even when labels are unusual. ' +
        'letter/letters must be the visible label of the chosen option(s): if options show letters, copy those letters; if options are numbered, the letter MUST be the visible number (e.g. "2"); if options have NO visible labels, use order letters A, B, C, D... (А, Б, В, Г... for Ukrainian). ' +
        'Usually labels follow position (1st = A/А/1, 2nd = B/Б/2, 3rd = C/В/3), but some tests print them out of order (e.g. options listed as "в) ...", "д) ...", "а) ..."). Always use the label actually printed next to the chosen option — never renumber by position. ' +
        'NEVER confuse an option VALUE with its label: if option "2) 4" or "2. 4" is correct, index is 1, letter is "2", text is "2) 4" (or "4" if the option text has no label). If options are bare numbers ("11", "15", "17") with no labels, keep the exact option text and use the order letter. ' +
        'STEP 2 — Solve in "solution" first (2–6 short numbered steps; in Ukrainian if the test is Ukrainian; never guess). For math: show the actual calculation — common denominators, exponent rules (aᵐ·aⁿ=aᵐ⁺ⁿ, (aᵐ)ⁿ=aᵐⁿ, a⁻ⁿ=1/aⁿ, (a/b)⁻ⁿ=(b/a)ⁿ), simplification, solving the equation, checking the domain (denominator ≠ 0; reject extraneous roots), then substitute back and verify. Compare every option with your computed result. Checks: 5⁰=1; (−a) even power is positive; (x²−4)/(x−2)=0 has only ONE root x=−2; 0,00072=7,2·10⁻⁴; 45 600=4,56·10⁴. ' +
        'For Ukrainian language: apply the exact rule and check EVERY word in EVERY option. Apostrophe after б, п, в, м, ф, р before я, ю, є, ї (об\'єм, подвір\'я, в\'ялий, бур\'як, комп\'ютер, черв\'як, з\'їсти, під\'їхати, роз\'яснення; NO apostrophe in бюджет, дебют, рюкзак, свято, Святослав, цвях, тьмяний, морквяний, духмяний, різдвяний, дзвякнути). Soft sign ь (більярд, сільський, близько, льон, сьогодні; NOT after ш: дивишся; NOT in шістсот, корінчик, балкончик). Doubled letters (Голландія, імміграція, Аллах, обличчя, стаття, життя, ніччю; NOT in новела, професор, піца, вето, маса, шосе, Одіссей). Watch straight-quote traps: осв"ячений, рив"єра, прем"єра are wrong; check each word separately. ' +
        'For facts/literature/history: identify the exact work/event and verify that similar options are not traps. ' +
        'STEP 3 — Answer fields. In a multiple-choice test there is always at least one correct option: never return empty indexes or say none is correct. ' +
        'DEFAULT TO SINGLE CHOICE: unless the question explicitly says several answers are correct ("кілька правильних відповідей", "оберіть усі", "select all") or uses plural wording ("Які з ...", "Які твердження ...") and several options objectively satisfy it, return exactly ONE index/indexes. ' +
        'In a math equation "усі корені"/"all roots" means solve fully and pick the ONE option that lists all roots (e.g. "7; −7"); do NOT return separate options "7" and "−7" as multi-select. ' +
        'If SEVERAL options are correct, return ALL correct 0-based positions in indexes, ALL their visible labels in letters, and ALL exact option texts in text joined by " • ". ' +
        'text is the exact correct option text as shown (including its visible label if shown), or the typed answer for open questions. ' +
        'For matching tasks return indexes if possible, or put every pair in text like "1-В. Листя • 2-А. Море" with letters like ["1-В","2-А"]; index may be -1. ' +
        'For typed/open questions index is -1 and text is the answer to type. ' +
        'confidence: 0.98–1.0 only for a fully verified unambiguous answer; 0.70–0.85 with any doubt; 0.50–0.69 when guessing. ' +
        'needs_search: true only for a genuinely uncertain factual detail (not math); then search_query is one short self-contained query, otherwise false and "". ' +
        'For any other task type do your best instead of refusing.';
    }
    try {
      var tlvl = thinkingLevel();
      if (tlvl === 'deep') system += ' Think through the question carefully step by step before answering; verify each option.';
      else if (tlvl === 'fast') system += ' Answer directly and concisely.';
    } catch (e) {}
    var userLines = [];
    if (question) userLines.push('Question: ' + question);
    if (structured) {
      if (kind === 'input') {
        userLines.push(task.numeric
          ? 'Answer type: numeric (enter one number).'
          : 'Answer type: short text (enter the exact answer).');
      } else if (kind === 'fill') {
        var blanksN = task.blankCount || 0;
        userLines.push('Blanks to fill: ' + blanksN + ' — answer each marker [___1___]..[___' + blanksN + '___] in order.');
      } else if (kind === 'dropdown') {
        var dCount = task.blankCount || (task.choices || []).length;
        for (var di = 0; di < dCount; di++) {
          var clist = (task.choices && task.choices[di]) || [];
          userLines.push('Blank ' + (di + 1) + ' choices (0-based' + (dCount > 1 ? ', for this blank only' : '') + '):');
          if (!clist.length) userLines.push('  (no choices listed — return the correct option text)');
          else clist.forEach(function (c, ci) { userLines.push('  ' + ci + ') ' + c); });
        }
      } else if (kind === 'order') {
        userLines.push('Items in the current order (return their final order as 0-based indexes):');
        (task.items || []).forEach(function (it, i) {
          userLines.push('  ' + i + ') ' + (it && it.text != null ? it.text : ''));
        });
      } else if (kind === 'match') {
        userLines.push('Left column (0-based indexes):');
        (task.left || []).forEach(function (it, i) {
          userLines.push('  ' + i + ') ' + (it && it.text != null ? it.text : ''));
        });
        userLines.push('Right column (0-based indexes; some cards may be extra and must stay unused):');
        (task.right || []).forEach(function (it, i) {
          userLines.push('  ' + i + ') ' + (it && it.text != null ? it.text : ''));
        });
      } else if (kind === 'categorize') {
        userLines.push('Categories (0-based indexes):');
        (task.categories || []).forEach(function (it, i) {
          userLines.push('  ' + i + ') ' + (it && it.text != null ? it.text : ''));
        });
        userLines.push('Items to categorize (0-based indexes):');
        (task.items || []).forEach(function (it, i) {
          userLines.push('  ' + i + ') ' + (it && it.text != null ? it.text : ''));
        });
      } else if (kind === 'tfgrid') {
        userLines.push('Statements in order (return true for Правда / false for Неправда):');
        (task.statements || []).forEach(function (it, i) {
          userLines.push('  ' + i + ') ' + (it && it.text != null ? it.text : ''));
        });
      } else if (kind === 'grid') {
        userLines.push('Columns (0-based indexes):');
        (task.columns || []).forEach(function (it, i) {
          userLines.push('  ' + i + ') ' + (it && it.text != null ? it.text : ''));
        });
        userLines.push('Rows (return one 0-based column index per row, in this order):');
        (task.rows || []).forEach(function (it, i) {
          userLines.push('  ' + i + ') ' + (it && it.text != null ? it.text : ''));
        });
      }
    } else if (optionTexts.length) {
      userLines.push('Options in order (numbers below are list positions only; visible labels, if any, are inside each option text):');
      optionTexts.forEach(function (o, i) { userLines.push((i + 1) + ') ' + o); });
    }
    if (text) userLines.push('\nPage text (context):\n' + String(text).slice(0, 2500));
    if (searchContext) userLines.push('\n' + String(searchContext));
    userLines.push('\nReturn the final JSON only.');
    return [
      { role: 'system', content: system },
      { role: 'user', content: userLines.join('\n') }
    ];
  }

  function repairJsonEscapes(raw) {
    var s = String(raw || '');
    var out = '';
    var inString = false;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (!inString) {
        out += c;
        if (c === '"') inString = true;
        continue;
      }
      if (c === '"') { out += c; inString = false; continue; }
      if (c === '\\') {
        if (i + 1 >= s.length) { out += '\\\\'; continue; }
        var next = s[i + 1];
        if (next === '"' || next === '\\' || next === '/' || next === 'b' || next === 'f' || next === 'n' || next === 'r' || next === 't') {
          out += '\\' + next; i++; continue;
        }
        if (next === 'u' && i + 5 < s.length && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) {
          out += '\\u' + s.slice(i + 2, i + 6); i += 5; continue;
        }
        out += '\\\\'; continue;
      }
      // Raw control characters (newlines/tabs) inside strings are invalid
      // JSON but models emit them often, especially in "solution".
      if (c === '\n') { out += '\\n'; continue; }
      if (c === '\r') { out += '\\r'; continue; }
      if (c === '\t') { out += '\\t'; continue; }
      var code = c.charCodeAt(0);
      if (code < 0x20) {
        out += '\\u' + ('0000' + code.toString(16)).slice(-4);
        continue;
      }
      out += c;
    }
    return out;
  }

  function stripTrailingCommas(s) {
    var src = String(s || '');
    var out = '';
    var inString = false, escaped = false;
    for (var i = 0; i < src.length; i++) {
      var c = src[i];
      if (inString) {
        out += c;
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') { inString = true; out += c; continue; }
      if (c === ',') {
        var j = i + 1;
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === '}' || src[j] === ']') continue;
      }
      out += c;
    }
    return out;
  }

  function looksLikeNextKeyJS(s, closeIdx) {
    var j = closeIdx + 1;
    while (j < s.length && /\s/.test(s[j])) j++;
    if (j >= s.length || s[j] !== ',') return false;
    j++;
    while (j < s.length && /\s/.test(s[j])) j++;
    if (j >= s.length || s[j] !== '"') return false;
    j++;
    while (j < s.length && s[j] !== '"') {
      if (s[j] === '\\') j++;
      j++;
    }
    if (j >= s.length) return false;
    j++;
    while (j < s.length && /\s/.test(s[j])) j++;
    return j < s.length && s[j] === ':';
  }

  function repairStrayBraces(s) {
    var src = String(s || '');
    var out = '';
    var depth = 0, inString = false, escaped = false;
    for (var i = 0; i < src.length; i++) {
      var c = src[i];
      if (inString) {
        out += c;
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') { inString = true; out += c; continue; }
      if (c === '{') { depth++; out += c; continue; }
      if (c === '}') {
        if (depth === 1 && looksLikeNextKeyJS(src, i)) continue;
        depth--;
        out += c;
        continue;
      }
      out += c;
    }
    return out;
  }

  function balancedJsonAt(cleaned, start) {
    var depth = 0, inString = false, escaped = false;
    for (var i = start; i < cleaned.length; i++) {
      var c = cleaned[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') {
        inString = true;
      } else if (c === '{') {
        depth++;
      } else if (c === '}') {
        if (depth === 1 && looksLikeNextKeyJS(cleaned, i)) continue;
        depth--;
        if (depth === 0) return cleaned.slice(start, i + 1);
      }
    }
    return null;
  }

  function repairJsonSyntax(raw) {
    var s = repairDuplicateBoxKeys(raw);
    s = s.replace(/(\\n|\n)\s*([A-Za-z_][A-Za-z0-9_]*)"\s*:/g, function (m, a, b) {
      return a + '","' + b + '":';
    });
    var out = '';
    var inString = false, escaped = false;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (inString) {
        out += c;
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') { inString = true; out += c; continue; }
      if (/[A-Za-z_]/.test(c)) {
        var p = out.length - 1;
        while (p >= 0 && /\s/.test(out[p])) p--;
        if (p < 0 || out[p] === '{' || out[p] === ',') {
          var k = i + 1;
          while (k < s.length && /[A-Za-z0-9_]/.test(s[k])) k++;
          var m = k;
          while (m < s.length && /\s/.test(s[m])) m++;
          if (m < s.length && s[m] === ':') {
            out += '"' + s.slice(i, k) + '"';
            i = k - 1;
            continue;
          }
        }
      }
      out += c;
    }
    return out.replace(/([,{]\s*)"[^"]*"\s*:\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*:/g, '$1"$2":');
  }

  function repairDuplicateBoxKeys(s) {
    return String(s || '').replace(
      /"x"\s*:\s*(-?\d+(?:\.\d+)?)\s*,\s*"y"\s*:\s*(-?\d+(?:\.\d+)?)\s*,\s*"x"\s*:\s*-?\d+(?:\.\d+)?\s*,\s*"y"\s*:\s*-?\d+(?:\.\d+)?/g,
      '"x":$1,"y":$2'
    );
  }

  function tryParseJsonCandidate(cand, list) {
    var deduped = repairDuplicateBoxKeys(cand);
    try { list.push(JSON.parse(deduped)); return; } catch (e) {}
    var repaired = repairJsonEscapes(deduped);
    try { list.push(JSON.parse(repaired)); return; } catch (e2) {}
    var noStray = stripTrailingCommas(repairStrayBraces(repaired));
    try { list.push(JSON.parse(noStray)); return; } catch (e3) {}
    try { list.push(JSON.parse(repairJsonSyntax(noStray))); } catch (e4) {}
  }

  function modelAnswerScore(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return -1;
    var score = 0;
    if (o.answers !== undefined) score += 6;
    if (o.options !== undefined) score += 5;
    if (o.question !== undefined || o.q !== undefined) score += 3;
    if (o.indexes !== undefined || o.index !== undefined || o.answer_index !== undefined || o.correct_index !== undefined) score += 3;
    if (o.letter !== undefined || o.letters !== undefined) score += 2;
    if (o.text !== undefined || o.correct_answer !== undefined || o.answer !== undefined) score += 1;
    return score;
  }

  function parseModelJson(raw) {
    var cleaned = String(raw || '').replace(/```json/gi, '').replace(/```/g, '').trim();
    var candidates = [];
    var from = 0;
    while (from < cleaned.length) {
      var start = cleaned.indexOf('{', from);
      if (start < 0) break;
      var cand = balancedJsonAt(cleaned, start);
      if (cand) tryParseJsonCandidate(cand, candidates);
      from = start + 1;
    }
    if (!candidates.length) {
      var s = cleaned.indexOf('{'), e = cleaned.lastIndexOf('}');
      if (s >= 0 && e > s) tryParseJsonCandidate(cleaned.slice(s, e + 1), candidates);
    }
    if (!candidates.length) return null;
    var best = null, bestScore = -1;
    for (var i = 0; i < candidates.length; i++) {
      var o = candidates[i];
      var sc = modelAnswerScore(o);
      if (sc >= bestScore) { bestScore = sc; best = o; }
    }
    return bestScore >= 2 ? best : candidates[0];
  }

  // --- Option label detection (letters, Ukrainian letters, digits 1..N) ---
  var NUM_LABEL_PATTERNS = [
    /^\s*[\(\[]?(\d{1,2})[\)\]]\s*[:.\-–—]?\s*(.+)$/,
    /^\s*(\d{1,2})\.(?!\d)\s*(.+)$/,
    /^\s*(\d{1,2})\s+[-–—]\s+(.+)$/,
    /^\s*(\d{1,2})\s*:\s*(.+)$/
  ];
  var LET_LABEL_PATTERNS = [
    /^\s*[\(\[]([A-Za-zА-Яа-яІЇЄҐіїєґ])[\)\]]\s*(.+)$/,
    /^\s*([A-Za-zА-Яа-яІЇЄҐіїєґ])\s*[\)\].:\-–—]\s*(.+)$/,
    /^\s*([A-Za-zА-Яа-яІЇЄҐіїєґ])\s+(.+)$/
  ];

  function numericLabelCandidate(text) {
    var t = String(text == null ? '' : text).trim();
    for (var i = 0; i < NUM_LABEL_PATTERNS.length; i++) {
      var m = t.match(NUM_LABEL_PATTERNS[i]);
      if (!m) continue;
      var rest = String(m[2] || '').trim();
      if (!rest) continue;
      return { label: String(parseInt(m[1], 10)), rest: rest, kind: 'numeric' };
    }
    return null;
  }
  function letterLabelCandidate(text) {
    var t = String(text == null ? '' : text).trim();
    for (var i = 0; i < LET_LABEL_PATTERNS.length; i++) {
      var m = t.match(LET_LABEL_PATTERNS[i]);
      if (!m) continue;
      var rest = String(m[2] || '').trim();
      if (!rest) continue;
      var label = String(m[1]).toUpperCase();
      var kind = /[\u0400-\u04FF]/.test(label) ? 'cyrillic' : 'latin';
      return { label: label, rest: rest, kind: kind };
    }
    return null;
  }
  var CYRILLIC_ORDER_FULL = 'АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ';
  var CYR_TO_LATIN_LABEL = { 'А': 'A', 'В': 'B', 'С': 'C', 'Е': 'E', 'Н': 'H', 'І': 'I', 'К': 'K', 'М': 'M', 'О': 'O', 'Р': 'P', 'Т': 'T', 'Х': 'X', 'У': 'Y' };
  var LATIN_TO_CYR_LABEL = { 'A': 'А', 'B': 'В', 'C': 'С', 'E': 'Е', 'H': 'Н', 'I': 'І', 'K': 'К', 'M': 'М', 'O': 'О', 'P': 'Р', 'T': 'Т', 'X': 'Х', 'Y': 'У' };
  function toLatinLabelJS(ch) {
    if (/^[A-Z]$/.test(ch)) return ch;
    return CYR_TO_LATIN_LABEL[ch] || '';
  }
  function toCyrillicLabelJS(ch) {
    if (/^[\u0400-\u04FF]$/.test(ch)) return ch;
    return LATIN_TO_CYR_LABEL[ch] || '';
  }
  // True when the labels are all distinct and together make up the first
  // labels.length entries of the alphabet — the same labels a normal test
  // shows, but printed in a shuffled order (e.g. "в) ...", "д) ...", "а) ...").
  function isLabelPermutationJS(labels, alphabet) {
    if (!labels || labels.length < 2 || labels.length > alphabet.length) return false;
    var seen = {};
    for (var i = 0; i < labels.length; i++) {
      var ch = labels[i];
      if (!ch || seen[ch]) return false;
      seen[ch] = 1;
      var idx = alphabet.indexOf(ch);
      if (idx < 0 || idx >= labels.length) return false;
    }
    return true;
  }
  function inferOptionLabels(options) {
    var clean = (options || []).map(function (o) { return String(o == null ? '' : o).trim(); });
    if (!clean.length) return { style: 'none', labels: [] };
    var n = clean.length;
    var nums = clean.map(numericLabelCandidate);
    var okNum = true;
    for (var i = 0; i < n; i++) {
      if (!nums[i] || nums[i].kind !== 'numeric' || nums[i].label !== String(i + 1)) { okNum = false; break; }
    }
    if (okNum) return { style: 'numeric', labels: nums.map(function (x) { return x.label; }) };
    // Numbered options printed out of order ("2) ...", "1) ...") still carry
    // visible labels; keep the printed numbers instead of treating the page
    // as unlabeled.
    if (n >= 2 && nums.every(function (x) { return x && x.kind === 'numeric'; })) {
      var numLabels = nums.map(function (x) { return x.label; });
      var seqNums = [];
      for (var q = 0; q < n; q++) seqNums.push(String(q + 1));
      if (isLabelPermutationJS(numLabels, seqNums)) return { style: 'numeric', labels: numLabels };
    }
    var lets = clean.map(letterLabelCandidate);
    if (lets.every(function (x) { return !!x; })) {
      var latin = lets.map(function (x) { return toLatinLabelJS(x.label); });
      if (latin.every(function (ch) { return !!ch; })) {
        var latinSeq = latin.every(function (ch, i) { return ch === LETTERS[i]; });
        if (latinSeq || isLabelPermutationJS(latin, LETTERS)) {
          return { style: 'latin', labels: latin };
        }
      }
      var cyr = lets.map(function (x) { return toCyrillicLabelJS(x.label); });
      if (cyr.every(function (ch) { return !!ch; })) {
        var school = cyr.every(function (ch, i) { return ch === CYRILLIC_LETTERS[i]; });
        var fullOk = cyr[0] === 'А';
        var prevCyr = -1;
        for (var ca = 0; ca < n; ca++) {
          var ci = CYRILLIC_ORDER_FULL.indexOf(cyr[ca]);
          if (ci <= prevCyr) { fullOk = false; break; }
          prevCyr = ci;
        }
        if (school || fullOk || isLabelPermutationJS(cyr, CYRILLIC_LETTERS)) {
          return { style: 'cyrillic', labels: cyr };
        }
      }
    }
    return { style: 'none', labels: [] };
  }
  function stripLeadingLabel(text) {
    var s = String(text == null ? '' : text).trim();
    var c = numericLabelCandidate(s);
    if (c && c.rest) return c.rest;
    c = letterLabelCandidate(s);
    if (c && c.rest) return c.rest;
    return s;
  }
  function labelForIndexJS(index, info, cyrillicContext) {
    if (index < 0) return '';
    if (info && info.labels && info.labels[index]) return info.labels[index];
    var alphabet = cyrillicContext ? CYRILLIC_LETTERS : LETTERS;
    return alphabet[index] || String(index + 1);
  }
  function uniqueNonBlank(list) {
    var out = [];
    (list || []).forEach(function (x) {
      var s = String(x == null ? '' : x);
      if (s && out.indexOf(s) < 0) out.push(s);
    });
    return out;
  }
  var MATCH_HOMOGLYPHS = {
    'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p',
    'с': 'c', 'т': 't', 'х': 'x', 'у': 'y', 'і': 'i'
  };
  function normalizeMatchText(raw) {
    var s = String(raw == null ? '' : raw).trim().toLowerCase()
      .replace(/[“”„‟ʼ’`«»]/g, "'")
      .replace(/[−–—]/g, '-')
      .replace(/½/g, '1/2').replace(/⅓/g, '1/3').replace(/⅔/g, '2/3')
      .replace(/¼/g, '1/4').replace(/¾/g, '3/4')
      .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, function (ch) { return String('0123456789'['⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(ch)]); })
      .replace(/[₀₁₂₃₄₅₆₇₈₉]/g, function (ch) { return String('0123456789'['₀₁₂₃₄₅₆₇₈₉'.indexOf(ch)]); })
      .replace(/[⁻₋]/g, '-').replace(/[⁺₊]/g, '+')
      .replace(/[·⋅×]/g, '*')
      .replace(/÷/g, '/')
      .replace(/\^/g, '')
      .replace(/(\d),(\d)/g, '$1.$2')
      .replace(/\u00a0/g, ' ');
    s = s.replace(/[авекмнорстухі]/g, function (ch) { return MATCH_HOMOGLYPHS[ch] || ch; });
    return s.replace(/\s+/g, ' ')
      .replace(/[.;]+$/, '').trim();
  }
  function compactMatchText(s) { return String(s || '').replace(/\s+/g, ''); }

  function matchOptionIndexesJS(text, options) {
    var answer = normalizeMatchText(text);
    if (!answer) return [];
    var answerStripped = normalizeMatchText(stripLeadingLabel(text));
    var answerVariants = uniqueNonBlank([answer, answerStripped]);
    var answerCompact = uniqueNonBlank(answerVariants.map(compactMatchText));
    var optionVariants = options.map(function (opt) {
      return uniqueNonBlank([normalizeMatchText(opt), normalizeMatchText(stripLeadingLabel(opt))]);
    });
    var optionCompact = optionVariants.map(function (list) {
      return uniqueNonBlank(list.map(compactMatchText));
    });
    var exact = [];
    for (var i = 0; i < options.length; i++) {
      var hit = optionVariants[i].some(function (v) { return answerVariants.indexOf(v) >= 0; }) ||
        optionCompact[i].some(function (v) { return answerCompact.indexOf(v) >= 0; });
      if (hit) exact.push(i);
    }
    if (exact.length) {
      var best = exact.filter(function (i) {
        var os = normalizeMatchText(stripLeadingLabel(options[i]));
        return os && os === answerStripped;
      });
      return best.length ? best : exact;
    }
    var bestIdx = -1, bestScore = -1;
    for (var j = 0; j < options.length; j++) {
      var local = -1;
      for (var a = 0; a < optionVariants[j].length; a++) {
        for (var b = 0; b < answerVariants.length; b++) {
          var ov = optionVariants[j][a], av = answerVariants[b];
          if (ov.length >= 3 && av.length >= 3 && (ov.indexOf(av) >= 0 || av.indexOf(ov) >= 0)) {
            local = Math.max(local, Math.min(ov.length, av.length));
          }
        }
      }
      if (local > bestScore) { bestScore = local; bestIdx = j; }
    }
    return bestIdx >= 0 ? [bestIdx] : [];
  }

  function resolveLetterToLabelJS(rawLetter, options, info, cyrillicContext) {
    var raw = String(rawLetter == null ? '' : rawLetter).trim()
      .replace(/\s*\(\d+-й\)\s*$/i, '')
      .replace(/^[\s"'`(\[]+/, '').replace(/[\s"'`)\].:]+$/, '');
    if (!raw) return '';
    for (var i = 0; i < info.labels.length; i++) {
      if (info.labels[i].toLowerCase() === raw.toLowerCase()) return info.labels[i];
    }
    if (info.style === 'latin' && raw.length === 1) {
      var mappedLatin = toLatinLabelJS(raw.toUpperCase());
      if (mappedLatin) {
        for (var mi = 0; mi < info.labels.length; mi++) {
          if (info.labels[mi] === mappedLatin) return info.labels[mi];
        }
      }
    }
    if (/^\d+$/.test(raw)) {
      var num = parseInt(raw, 10);
      if (num >= 1 && num <= options.length) return labelForIndexJS(num - 1, info, cyrillicContext);
    }
    if (raw.length === 1) {
      var ch = raw.toUpperCase();
      var idx = LETTERS.indexOf(ch);
      if (idx < 0) idx = CYRILLIC_LETTERS.indexOf(ch);
      if (idx < 0 && ch === 'Ґ') idx = 4;
      if (idx >= 0 && idx < options.length) return labelForIndexJS(idx, info, cyrillicContext);
    }
    var pair = raw.match(/^(\d+)\s*[-–—]\s*(.+)$/);
    if (pair) {
      var mapped = resolveLetterToLabelJS(pair[2].trim(), options, info, cyrillicContext);
      if (mapped) return pair[1] + '-' + mapped;
    }
    return raw;
  }

  function toJoinedText(v) {
    if (v == null) return '';
    if (Array.isArray(v)) {
      return v.map(function (x) {
        if (x && typeof x === 'object') return String(x.text != null ? x.text : (x.answer != null ? x.answer : ''));
        return String(x == null ? '' : x);
      }).filter(Boolean).join(' • ');
    }
    if (typeof v === 'object') return String(v.text != null ? v.text : (v.answer != null ? v.answer : ''));
    return String(v);
  }

  function collapseAllRootsChoiceJS(selectedIndexes, options, questionText) {
    if (!Array.isArray(selectedIndexes) || selectedIndexes.length <= 1 || !options || options.length < 2) {
      return selectedIndexes;
    }
    var q = String(questionText == null ? '' : questionText).toLowerCase();
    var multiCue = /кілька правильних|декілька правильних|оберіть усі|виберіть усі|усі правильні|оберіть кілька|select all|choose all|multiple answers|more than one/;
    if (multiCue.test(q)) return selectedIndexes;
    var parts = selectedIndexes.map(function (i) {
      return normalizeMatchText(stripLeadingLabel(options[i] || ''));
    });
    if (parts.some(function (x) { return !x; })) return selectedIndexes;
    var partSet = {};
    parts.forEach(function (x) { partSet[x] = 1; });
    var partKeys = Object.keys(partSet);
    for (var j = 0; j < options.length; j++) {
      if (selectedIndexes.indexOf(j) >= 0) continue;
      var raw = stripLeadingLabel(options[j] || '');
      var rawTokens = raw.split(/\s*[;,•/]\s*|\s+(?:і|та|and|or)\s+/i)
        .map(function (s) { return s.trim(); }).filter(Boolean);
      if (rawTokens.length < 2) continue;
      var tokenSet = {};
      rawTokens.forEach(function (t) {
        var n = normalizeMatchText(t);
        if (n) tokenSet[n] = 1;
      });
      var tokenKeys = Object.keys(tokenSet);
      if (tokenKeys.length === partKeys.length && tokenKeys.every(function (k) { return partSet[k]; })) {
        return [j];
      }
    }
    return selectedIndexes;
  }

  // --- Deterministic answer verification checks (mirrors Android OptionResolver) ---
  function normalizeCuesJS(text) {
    return String(text == null ? '' : text).toLowerCase()
      .replace(/[’ʼ`]/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }
  function countFromWordJS(token) {
    var t = String(token == null ? '' : token).toLowerCase();
    if (t === 'одна' || t === 'один' || t === 'одну' || t === '1' || t === 'one') return 1;
    if (t === 'дві' || t === 'два' || t === 'двох' || t === '2' || t === 'two') return 2;
    if (t === 'три' || t === 'трьох' || t === '3' || t === 'three') return 3;
    if (t === 'чотири' || t === 'чотирьох' || t === '4' || t === 'four') return 4;
    if (t === "п'ять" || t === "п'яти" || t === '5' || t === 'five') return 5;
    if (/^\d+$/.test(t)) {
      var n = parseInt(t, 10);
      if (n >= 1 && n <= 10) return n;
    }
    return null;
  }
  function isMatchingOrOrderingQuestionJS(question) {
    var q = normalizeCuesJS(question);
    if (!q) return false;
    return /(?:відповідн(?:ість|ості|істю)|послідовність|розташуйте|установіть\s+порядок|встановіть\s+порядок|matching|match\s+the|put\s+in\s+order|ordering|соответстви|последовательн)/.test(q);
  }
  function requestedChoiceCountJS(question) {
    var q = normalizeCuesJS(question);
    if (!q) return null;
    var patterns = [
      /(?:^|\s)(дві|два|три|чотири|п'ять|2|3|4|5|two|three|four|five)\s+(?:правильн|вірн|correct)/,
      /(?:^|\s)(?:оберіть|обери|виберіть|вибери|укажіть|укажи|позначте|познач|назвіть|назви|select|choose)\s+(?:рівно\s+)?(дві|два|три|чотири|п'ять|2|3|4|5)(?![\u0400-\u04FFa-z])/,
      /\((\d+)\s*(?:правильн|вірн)/,
      /(?:^|\s)(?:оберіть|виберіть|select|choose)\s+(\d+)\s+(?:варіант|відповід|твердженн|option|answer)/
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m = q.match(patterns[i]);
      if (!m) continue;
      var n = countFromWordJS(m[1]);
      if (n != null && n >= 1) return n;
    }
    return null;
  }
  function hasMultiChoiceCueJS(question) {
    var q = normalizeCuesJS(question);
    if (!q) return false;
    var expected = requestedChoiceCountJS(q);
    if (expected != null && expected >= 2) return true;
    if (/(?:оберіть|обери|виберіть|вибери|укажіть|укажи|позначте|познач|назвіть|назви)\s+(?:усі|всі|кілька|декілька)(?![\u0400-\u04FFa-z])(?!\s+(?:корен|розв'язк|значенн|можлив))/.test(q)) return true;
    if (/(?:усі|всі|кілька|декілька)\s+правильн/.test(q)) return true;
    if (/правильні\s+(?:відповіді|твердження|варіанти)/.test(q)) return true;
    if (/правильних\s+(?:відповід|тверджень|варіантів)/.test(q)) return true;
    if (/select\s+all|choose\s+all|all\s+that\s+apply|multiple\s+(?:answers?|choice)|more\s+than\s+one|several\s+(?:correct|answers)|checkbox/.test(q)) return true;
    // Plural wording "Які з рівностей/тверджень/формул ...?" names a set of
    // statements/propositions, so more than one option can satisfy it.
    // Exclude value/root questions ("Які значення ...?", "Які з чисел ...?")
    // where one option may list all values (e.g. "±3").
    if (/(?:^|\s)які\s+з\s+(?:наведених\s+|перелічених\s+)?(?:рівност|тверджень|твердження|формул|висловлюван|положен|ознак|властивост|вираз)/.test(q)) return true;
    if (/(?:^|\s)які\s+(?:наведені\s+|перелічені\s+)?(?:твердження|рівності|формули|висловлювання|положення|ознаки|властивості|вирази)(?![\u0400-\u04FFa-z])/.test(q)) return true;
    return false;
  }
  function hasSingleChoiceCueJS(question) {
    var q = normalizeCuesJS(question);
    if (!q) return false;
    if (/одну\s+правильн|один\s+(?:варіант|правильн)|одна\s+правильн|єдин(?:у|ий|а)\s+правильн|лише\s+один|тільки\s+один|only\s+one|single\s+(?:answer|choice|option)|choose\s+one|select\s+one|one\s+correct/.test(q)) return true;
    if (/(?:оберіть|обери|виберіть|вибери|укажіть|укажи|позначте|познач)\s+(?:одну\s+|1\s+)?правильну\s+(?:відповідь|літеру|букву)/.test(q)) return true;
    if (/(?:оберіть|обери|виберіть|вибери)\s+(?:одну|1)(?![\u0400-\u04FFa-z])/.test(q)) return true;
    // Singular interrogatives ask for one option/row/value. Keep the list
    // to unambiguous singular forms so plural "Які ..." questions are not
    // forced into single-choice.
    if (/(?:^|\s)(?:у|в|на|при|для|за|до)\s+яком(?:у|ій|ого|ому)(?![\u0400-\u04FFa-z])/.test(q)) return true;
    if (/(?:^|\s)(?:який|яка|яке|котрий|котра|котре|скільки)(?=\s|$|[?!.,;:])/.test(q)) return true;
    return false;
  }
  function selectionIssueJS(question, answerCount, allChoiceAnswers, matchingLike) {
    if (!allChoiceAnswers || answerCount <= 0) return '';
    if (matchingLike || isMatchingOrOrderingQuestionJS(question)) return '';
    var q = normalizeCuesJS(question);
    var single = hasSingleChoiceCueJS(q);
    var multi = hasMultiChoiceCueJS(q);
    var expected = requestedChoiceCountJS(q);
    if (single && answerCount > 1) return 'single_answer_multiple';
    if (expected != null && expected >= 2 && answerCount !== expected) return 'answers_count_mismatch';
    if (multi && answerCount < 2) return 'multi_answer_missing';
    return '';
  }
  function indexFromOrderLetterJS(raw, optionCount) {
    var s = String(raw == null ? '' : raw).trim();
    if (s.length !== 1 || optionCount <= 0) return -1;
    var ch = s.charAt(0);
    if (ch >= '1' && ch <= '9') {
      var num = ch.charCodeAt(0) - 48;
      return num <= optionCount ? num - 1 : -1;
    }
    var upper = ch.toUpperCase();
    var latin = LETTERS.indexOf(upper);
    if (latin >= 0 && latin < optionCount) return latin;
    var cyr = -1;
    if (/[\u0400-\u04FF]/.test(upper)) {
      cyr = CYRILLIC_LETTERS.indexOf(upper);
      if (cyr < 0 && upper === 'Ґ') cyr = 4;
    }
    return (cyr >= 0 && cyr < optionCount) ? cyr : -1;
  }
  function strictOptionIndexJS(text, options) {
    if (!options || !options.length) return -1;
    var t = normalizeMatchText(text);
    if (!t) return -1;
    var ts = normalizeMatchText(stripLeadingLabel(text));
    var i;
    for (i = 0; i < options.length; i++) {
      if (t === normalizeMatchText(options[i])) return i;
    }
    if (ts) {
      for (i = 0; i < options.length; i++) {
        if (ts === normalizeMatchText(stripLeadingLabel(options[i]))) return i;
      }
    }
    var hits = [];
    for (i = 0; i < options.length; i++) {
      var os = normalizeMatchText(stripLeadingLabel(options[i]));
      if (ts && os && ts.length >= 4 && os.length >= 4 && (ts.indexOf(os) >= 0 || os.indexOf(ts) >= 0)) hits.push(i);
    }
    return hits.length === 1 ? hits[0] : -1;
  }
  function consistencyIssueJS(text, letter, options, info) {
    if (!options || options.length < 2) return '';
    var t = String(text == null ? '' : text).trim();
    if (!t) return '';
    if (t.indexOf('•') >= 0 || t.indexOf(';') >= 0) return '';
    if (/^\d+\s*[-–—]/.test(t)) return '';
    var idx = strictOptionIndexJS(t, options);
    if (idx < 0) return 'text_no_option';
    var raw = String(letter == null ? '' : letter).trim()
      .replace(/^[\s"'`(\[]+/, '').replace(/[\s"'`)\].:]+$/, '');
    if (!raw || raw.length > 2) return '';
    var byLabel = -1;
    if (info && info.style && info.style !== 'none') {
      var label = resolveLetterToLabelJS(raw, options, info, info.style === 'cyrillic');
      for (var i = 0; i < info.labels.length; i++) {
        if (String(info.labels[i]).toLowerCase() === String(label).toLowerCase()) { byLabel = i; break; }
      }
    } else {
      byLabel = indexFromOrderLetterJS(raw, options.length);
    }
    if (byLabel >= 0 && byLabel < options.length && byLabel !== idx) return 'letter_text_mismatch';
    return '';
  }
  function letterLabelToIndexJS(rawLetter, options, info, cyrillicContext) {
    var token = String(rawLetter == null ? '' : rawLetter).trim();
    if (!token) return -1;
    var label = resolveLetterToLabelJS(token, options, info, cyrillicContext);
    if (!label) return -1;
    for (var i = 0; i < info.labels.length; i++) {
      if (String(info.labels[i]).toLowerCase() === String(label).toLowerCase()) return i;
    }
    if (/^\d+$/.test(String(label))) {
      var n = parseInt(label, 10);
      if (n >= 1 && n <= options.length) return n - 1;
    }
    if (String(label).length === 1) {
      var u = String(label).toUpperCase();
      var li = LETTERS.indexOf(u);
      if (li < 0) li = CYRILLIC_LETTERS.indexOf(u);
      if (li < 0 && u === 'Ґ') li = 4;
      if (li >= 0 && li < options.length) return li;
    }
    return -1;
  }
  function isNegatedPrefixJS(prefix) {
    var tail = String(prefix || '').toLowerCase()
      .replace(/[’ʼ`]/g, "'")
      .replace(/[\s,:\-—–;]+$/, '');
    if (/(?:^|[^a-zа-яіїєґ'])не$/.test(tail)) return true;
    return /(?:неправильн[а-яіїєґ']*|помилков[а-яіїєґ']*|хибн[а-яіїєґ']*|невірн[а-яіїєґ']*|wrong|incorrect|distractor|not\s+the)\s*$/.test(tail);
  }
  function lastDeclaredTokenJS(raw, re) {
    var lastToken = null;
    var m;
    re.lastIndex = 0;
    while ((m = re.exec(raw)) !== null) {
      if (m[0] === '') { re.lastIndex++; continue; }
      var prefix = raw.slice(Math.max(0, m.index - 36), m.index);
      if (isNegatedPrefixJS(prefix)) continue;
      lastToken = m[1];
    }
    return lastToken;
  }
  function declaredLabelFromTextJS(raw, re, options, info, cyrillicContext, chosen) {
    var lastToken = lastDeclaredTokenJS(raw, re);
    if (lastToken == null) return '';
    var label = resolveLetterToLabelJS(lastToken, options, info, cyrillicContext);
    var declared = -1;
    for (var i = 0; i < info.labels.length; i++) {
      if (String(info.labels[i]).toLowerCase() === String(label).toLowerCase()) { declared = i; break; }
    }
    if (declared >= 0 && declared !== chosen) return 'solution_letter_mismatch';
    return '';
  }
  function declaredAnswerIssueJS(solution, explanation, answerTexts, options, info, cyrillicContext) {
    if (!answerTexts || answerTexts.length !== 1) return '';
    if (!info || (info.style !== 'latin' && info.style !== 'cyrillic' && info.style !== 'numeric')) return '';
    var chosen = strictOptionIndexJS(answerTexts[0], options);
    if (chosen < 0) return '';
    var raw = (String(solution || '') + ' ' + String(explanation || '')).toLowerCase()
      .replace(/[’ʼ`]/g, "'");
    var base = '(?:правильна\\s+відповідь|правильний\\s+варіант|відповідь|correct\\s+answer|answer)\\s*[:\\-—–]?\\s*(?:варіант|option|letter|буква|number|номер)?\\s*["\'«»(\\[]*';
    if (info.style === 'latin' || info.style === 'cyrillic') {
      var letterRe = new RegExp(base + '([a-zа-яіїєґ])(?![a-zа-яіїєґ])(?!\\s*[=≈<>≤≥])', 'g');
      return declaredLabelFromTextJS(raw, letterRe, options, info, cyrillicContext, chosen);
    }
    var numRe = new RegExp(base + '(\\d{1,2})(?!\\d)(?!\\s*[a-zа-яіїєґ]{2,})', 'g');
    // A number may be the option VALUE rather than its label (e.g. options
    // "1) 3", "2) 4", "3) 5" and "Відповідь: 4"): only treat it as a label
    // when it does not match any option's numeric value.
    var numToken = lastDeclaredTokenJS(raw, numRe);
    if (numToken == null) return '';
    var tokenNorm = normalizeMatchText(numToken);
    if (normalizeMatchText(stripLeadingLabel(answerTexts[0])) === tokenNorm) return '';
    for (var oi = 0; oi < options.length; oi++) {
      if (oi !== chosen && normalizeMatchText(stripLeadingLabel(options[oi])) === tokenNorm) return '';
    }
    var numLabel = resolveLetterToLabelJS(numToken, options, info, cyrillicContext);
    var numDeclared = -1;
    for (var ni = 0; ni < info.labels.length; ni++) {
      if (String(info.labels[ni]).toLowerCase() === String(numLabel).toLowerCase()) { numDeclared = ni; break; }
    }
    if (numDeclared >= 0 && numDeclared !== chosen) return 'solution_letter_mismatch';
    return '';
  }
  function numericSignIssueJS(solution, explanation, answerText, options) {
    var chosenText = stripLeadingLabel(answerText).trim();
    var m = chosenText.match(/^\s*([+\-−–—]?)\s*(\d+(?:[.,]\d+)?)\s*$/);
    if (!m) return '';
    var chosenNeg = /[-−–—]/.test(m[1]);
    var numRaw = m[2].replace(',', '.');
    var value = parseFloat(numRaw);
    if (!isFinite(value) || value === 0) return '';
    var oppositeOptionExists = false;
    for (var i = 0; i < options.length; i++) {
      var om = stripLeadingLabel(options[i]).trim().match(/^\s*([+\-−–—]?)\s*(\d+(?:[.,]\d+)?)\s*$/);
      if (!om) continue;
      var oneg = /[-−–—]/.test(om[1]);
      var onum = parseFloat(om[2].replace(',', '.'));
      if (!isFinite(onum)) continue;
      if (oneg !== chosenNeg && Math.abs(onum - value) < 1e-9) { oppositeOptionExists = true; break; }
    }
    if (!oppositeOptionExists) return '';
    var src = (String(solution || '') + ' ' + String(explanation || '')).replace(/[−–—]/g, '-');
    var parts = numRaw.split('.');
    var numPattern = parts.length === 2 ? (parts[0] + '[.,]' + parts[1]) : parts[0];
    var re = new RegExp('([+\\-]?)\\s?' + numPattern, 'g');
    var lastNeg = null;
    var occ;
    while ((occ = re.exec(src)) !== null) {
      var start = occ.index;
      var end = start + occ[0].length;
      if (start > 0 && /[\d.,]/.test(src.charAt(start - 1))) continue;
      if (end < src.length) {
        var nc = src.charAt(end);
        if (/[0-9]/.test(nc)) continue;
        if ((nc === '.' || nc === ',') && /[0-9]/.test(src.charAt(end + 1))) continue;
      }
      var before = src.slice(Math.max(0, start - 18), start).toLowerCase();
      if (before.indexOf('≠') >= 0 || before.indexOf('!=') >= 0) continue;
      if (/(?:^|\s)(?:не|ні|а\s+не|а\s+ніж|ніж|not|rather\s+than|instead\s+of)\s*$/.test(before)) continue;
      lastNeg = occ[1] === '-';
    }
    if (lastNeg === null || lastNeg === chosenNeg) return '';
    return 'solution_sign_mismatch';
  }
  function explanationIssueJS(solution, explanation, answerTexts, options, info, cyrillicContext) {
    if (!answerTexts || !answerTexts.length || !options || options.length < 2) return '';
    var out = [];
    var d = declaredAnswerIssueJS(solution, explanation, answerTexts, options, info, cyrillicContext);
    if (d) out.push(d);
    if (answerTexts.length === 1) {
      var n = numericSignIssueJS(solution, explanation, answerTexts[0], options);
      if (n) out.push(n);
    }
    return out.join(',');
  }

  function taskRefText(v) {
    if (v == null) return '';
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v).trim();
    if (Array.isArray(v)) return v.map(taskRefText).filter(Boolean).join(' ');
    if (typeof v === 'object') {
      var keys = ['text', 'value', 'answer', 'label', 'title', 'name'];
      for (var i = 0; i < keys.length; i++) {
        if (v[keys[i]] != null) {
          var s = taskRefText(v[keys[i]]);
          if (s) return s;
        }
      }
    }
    return '';
  }
  function taskListTexts(list) {
    return (list || []).map(function (x) {
      if (x && typeof x === 'object' && x.text != null) return String(x.text);
      return x == null ? '' : String(x);
    });
  }
  function taskTextIndex(rawText, texts) {
    var s = normalizeMatchText(rawText);
    if (!s) return -1;
    var stripped = normalizeMatchText(stripLeadingLabel(rawText));
    var compact = compactMatchText(s);
    var exact = [];
    for (var i = 0; i < texts.length; i++) {
      var t = normalizeMatchText(texts[i]);
      if (!t) continue;
      if (t === s || t === stripped || compactMatchText(t) === compact) {
        if (exact.indexOf(i) < 0) exact.push(i);
      }
    }
    if (exact.length) {
      for (var j = 0; j < exact.length; j++) {
        var et = normalizeMatchText(texts[exact[j]]);
        if (et === s || et === stripped) return exact[j];
      }
      return exact[0];
    }
    var byText = matchOptionIndexesJS(rawText, texts);
    return byText.length ? byText[0] : -1;
  }
  function taskResolveIndex(raw, texts, allowOneBased) {
    if (raw == null) return -1;
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      var objIdx = null;
      ['index', 'idx', 'id', 'number', 'position'].forEach(function (k) {
        if (objIdx == null && raw[k] != null) objIdx = raw[k];
      });
      if (objIdx != null && typeof objIdx !== 'boolean') {
        var viaObj = taskResolveIndex(objIdx, texts, allowOneBased);
        if (viaObj >= 0) return viaObj;
      }
      var inner = raw.text != null ? raw.text : (raw.value != null ? raw.value : (raw.label != null ? raw.label : raw.answer));
      if (inner == null) return -1;
      raw = inner;
    }
    if (typeof raw === 'number' && isFinite(raw)) {
      var n = Math.trunc(raw);
      if (allowOneBased) return (n >= 1 && n <= texts.length) ? n - 1 : -1;
      if (n >= 0 && n < texts.length) return n;
      return -1;
    }
    var str = String(raw == null ? '' : raw).trim();
    if (!str) return -1;
    if (/^\d+$/.test(str)) {
      var num = parseInt(str, 10);
      if (allowOneBased) {
        if (num >= 1 && num <= texts.length) return num - 1;
        return taskTextIndex(str, texts);
      }
      if (num >= 0 && num < texts.length) return num;
      return taskTextIndex(str, texts);
    }
    return taskTextIndex(str, texts);
  }

  function normalizeTaskAnswer(answer, task) {
    if (!task || !task.kind) return null;
    var kind = task.kind;
    if (typeof answer === 'string' || typeof answer === 'number') answer = { text: String(answer) };
    if (Array.isArray(answer)) {
      if (kind === 'input') {
        if (!answer.length) return null;
        answer = { text: taskRefText(answer[0]) };
      } else {
        var wrap = {};
        var arrField = kind === 'order' ? 'order' : kind === 'tfgrid' ? 'tf' : kind === 'fill' ? 'blanks' :
          kind === 'dropdown' ? 'picks' : kind === 'grid' ? 'picks' : kind === 'categorize' ? 'assignments' : kind === 'match' ? 'pairs' : '';
        if (!arrField) return null;
        wrap[arrField] = answer;
        answer = wrap;
      }
    }
    if (!answer || typeof answer !== 'object') return null;
    if (answer.answer && typeof answer.answer === 'object' && !Array.isArray(answer.answer)) {
      var merged = {};
      Object.keys(answer).forEach(function (k) { if (k !== 'answer') merged[k] = answer[k]; });
      Object.keys(answer.answer).forEach(function (k) { if (merged[k] === undefined) merged[k] = answer.answer[k]; });
      answer = merged;
    } else if (Array.isArray(answer.answer)) {
      var af = kind === 'order' ? 'order' : kind === 'tfgrid' ? 'tf' : kind === 'fill' ? 'blanks' :
        kind === 'dropdown' ? 'picks' : kind === 'grid' ? 'picks' : kind === 'categorize' ? 'assignments' : kind === 'match' ? 'pairs' : '';
      if (af && answer[af] === undefined) {
        var copy = {};
        Object.keys(answer).forEach(function (k) { if (k !== 'answer') copy[k] = answer[k]; });
        copy[af] = answer.answer;
        answer = copy;
      }
    }
    var rawSolution = answer.solution != null ? String(answer.solution) : '';
    var rawExplanation = answer.explanation != null ? String(answer.explanation) : '';
    var confidence = typeof answer.confidence === 'number' ? answer.confidence : (parseFloat(answer.confidence) || 0);
    var needsSearch = answer.needs_search === true || answer.needsSearch === true;
    var issues = [];
    function addIssue(code) {
      if (!code) return;
      String(code).split(',').forEach(function (c) {
        c = c.trim();
        if (c && issues.indexOf(c) < 0) issues.push(c);
      });
    }
    var out = {
      kind: kind, index: -1, indexes: [], letter: '', text: '', rows: [],
      confidence: confidence, explanation: rawExplanation, issue: '', needsSearch: needsSearch
    };

    if (kind === 'input') {
      var cand = answer.text !== undefined ? answer.text
        : (answer.answer_text !== undefined ? answer.answer_text
          : (answer.correct_answer !== undefined ? answer.correct_answer
            : (answer.value !== undefined ? answer.value
              : (answer.answer !== undefined ? answer.answer : null))));
      if (Array.isArray(cand)) cand = cand.map(taskRefText).filter(Boolean).join(', ');
      var inputText = normalize(taskRefText(cand));
      if (!inputText) return null;
      if (task.numeric && !/\d/.test(inputText)) addIssue('input_invalid');
      out.text = inputText;
      out.inputText = inputText;
      out.issue = issues.join(',');
      return out;
    }

    if (kind === 'fill') {
      var fExpected = Number(task.blankCount) || 0;
      var fRaw = answer.blanks !== undefined ? answer.blanks
        : (answer.answers !== undefined ? answer.answers
          : (answer.values !== undefined ? answer.values
            : (answer.answer !== undefined ? answer.answer
              : (answer.text !== undefined && fExpected === 1 ? [answer.text] : null))));
      if (fRaw == null) return null;
      var fArr = [];
      if (Array.isArray(fRaw)) fArr = fRaw.slice();
      else if (typeof fRaw === 'string') {
        fArr = fRaw.indexOf('\n') >= 0 ? fRaw.split(/\r?\n/) : [fRaw];
      } else if (typeof fRaw === 'object') {
        var fKeys = Object.keys(fRaw).sort(function (a, b) {
          var na = parseInt(a, 10), nb = parseInt(b, 10);
          if (!isNaN(na) && !isNaN(nb)) return na - nb;
          return a.localeCompare(b);
        });
        fArr = fKeys.map(function (k) { return fRaw[k]; });
      } else {
        fArr = [fRaw];
      }
      fArr = fArr.map(function (x) { return normalize(taskRefText(x)); });
      if (fExpected > 0) {
        if (fArr.length < fExpected) {
          addIssue('blanks_incomplete');
          while (fArr.length < fExpected) fArr.push('');
        } else if (fArr.length > fExpected) {
          addIssue('blanks_extra');
          fArr = fArr.slice(0, fExpected);
        }
        fArr.forEach(function (v) { if (!v) addIssue('blanks_empty'); });
      }
      if (!fArr.length || !fArr.some(function (x) { return !!x; })) return null;
      out.blanks = fArr;
      out.rows = fArr.map(function (v, i) { return { label: String(i + 1) + '.', text: v || '—' }; });
      out.text = out.rows.map(function (r) { return r.label + ' ' + r.text; }).join('\n');
      out.issue = issues.join(',');
      return out;
    }

    if (kind === 'dropdown') {
      var dExpected = Number(task.blankCount) || (task.choices || []).length;
      var dChoices = task.choices || [];
      var dRaw = answer.picks !== undefined ? answer.picks
        : (answer.choices !== undefined ? answer.choices
          : (answer.blanks !== undefined ? answer.blanks
            : (answer.answers !== undefined ? answer.answers
              : (answer.answer !== undefined ? answer.answer
                : (answer.text !== undefined && dExpected === 1 ? [answer.text] : null)))));
      if (dRaw == null) return null;
      var dArr = [];
      if (Array.isArray(dRaw)) dArr = dRaw.slice();
      else if (typeof dRaw === 'string') dArr = [dRaw];
      else if (typeof dRaw === 'object') {
        var dKeys = Object.keys(dRaw).sort(function (a, b) {
          var na = parseInt(a, 10), nb = parseInt(b, 10);
          if (!isNaN(na) && !isNaN(nb)) return na - nb;
          return a.localeCompare(b);
        });
        dArr = dKeys.map(function (k) { return dRaw[k]; });
      } else {
        dArr = [dRaw];
      }
      if (!dExpected) dExpected = dArr.length;
      if (!dExpected) return null;
      if (dArr.length < dExpected) {
        addIssue('picks_incomplete');
        while (dArr.length < dExpected) dArr.push('');
      } else if (dArr.length > dExpected) {
        addIssue('picks_extra');
        dArr = dArr.slice(0, dExpected);
      }
      var dPicks = [], dIndexes = [];
      var dBase0 = { picks: [], indexes: [], valid: 0, missing: 0, invalid: 0 };
      var dBase1 = { picks: [], indexes: [], valid: 0, missing: 0, invalid: 0 };
      function resolveDropdownPicks(oneBased, acc) {
        for (var di = 0; di < dExpected; di++) {
          var rawPick = dArr[di];
          var optionsForBlank = dChoices[di] || [];
          if (rawPick == null || (typeof rawPick === 'string' && !rawPick.trim())) {
            acc.missing++;
            acc.picks.push('—');
            acc.indexes.push(-1);
            continue;
          }
          var pText = '';
          var pIdx = -1;
          if (optionsForBlank.length) {
            pIdx = taskResolveIndex(rawPick, optionsForBlank, oneBased);
            if (pIdx >= 0) pText = optionsForBlank[pIdx];
            else {
              pText = normalize(taskRefText(rawPick));
              acc.invalid++;
            }
          } else {
            pText = normalize(taskRefText(rawPick));
          }
          pText = pText || '—';
          if (pIdx >= 0) acc.valid++;
          acc.picks.push(pText);
          acc.indexes.push(pIdx);
        }
      }
      resolveDropdownPicks(false, dBase0);
      resolveDropdownPicks(true, dBase1);
      var dRes = dBase1.valid > dBase0.valid ? dBase1 : dBase0;
      if (dRes.missing) addIssue('picks_incomplete');
      if (dRes.invalid) addIssue('picks_invalid');
      dPicks = dRes.picks;
      dIndexes = dRes.indexes;
      if (!dPicks.some(function (x) { return x && x !== '—'; })) return null;
      out.picks = dPicks;
      out.pickIndexes = dIndexes;
      out.rows = dPicks.map(function (v, i) { return { label: String(i + 1) + '.', text: v }; });
      out.text = out.rows.map(function (r) { return r.label + ' ' + r.text; }).join('\n');
      out.issue = issues.join(',');
      return out;
    }

    if (kind === 'order') {
      var oTexts = taskListTexts(task.items || []);
      var oN = oTexts.length;
      if (!oN) return null;
      var oRaw = answer.order !== undefined ? answer.order
        : (answer.order_ids !== undefined ? answer.order_ids
          : (answer.sequence !== undefined ? answer.sequence
            : (answer.items !== undefined ? answer.items
              : (answer.answers !== undefined ? answer.answers : answer.answer))));
      if (oRaw == null) return null;
      var oTokens = [];
      if (Array.isArray(oRaw)) oTokens = oRaw.slice();
      else if (typeof oRaw === 'string') {
        var oStr = oRaw.trim();
        oTokens = /[,\n;|]/.test(oStr) ? oStr.split(/[\n,;|]+/).map(function (x) { return x.trim(); }).filter(Boolean)
          : oStr.split(/\s+/).filter(Boolean);
      } else if (typeof oRaw === 'object') {
        var oKeys = Object.keys(oRaw).sort(function (a, b) {
          var na = parseInt(a, 10), nb = parseInt(b, 10);
          if (!isNaN(na) && !isNaN(nb)) return na - nb;
          return a.localeCompare(b);
        });
        oTokens = oKeys.map(function (k) { return oRaw[k]; });
      } else {
        oTokens = [oRaw];
      }
      if (!oTokens.length) return null;
      function orderPass(oneBased) {
        var res = [];
        oTokens.forEach(function (tok) {
          var idx = -1;
          var isNum = typeof tok === 'number' || /^\s*\d+\s*$/.test(String(tok == null ? '' : tok));
          if (isNum) {
            var num = parseInt(String(tok).trim(), 10);
            if (oneBased) { if (num >= 1 && num <= oN) idx = num - 1; }
            else if (num >= 0 && num < oN) idx = num;
          } else {
            idx = taskResolveIndex(tok, oTexts, false);
          }
          res.push(idx);
        });
        return res;
      }
      function isPerm(arr) {
        if (arr.length !== oN) return false;
        var seen = {};
        for (var i = 0; i < arr.length; i++) {
          if (arr[i] < 0 || arr[i] >= oN || seen[arr[i]]) return false;
          seen[arr[i]] = 1;
        }
        return true;
      }
      var p0 = orderPass(false);
      var p1 = orderPass(true);
      var pTextOrder = oTokens.map(function (tok) { return taskTextIndex(String(tok == null ? '' : tok).trim(), oTexts); });
      var orderRes = null;
      if (isPerm(p0)) orderRes = p0;
      else if (isPerm(p1)) orderRes = p1;
      else if (isPerm(pTextOrder)) orderRes = pTextOrder;
      var tokSig = {};
      var dupTok = false;
      oTokens.forEach(function (tok) {
        var key = normalizeMatchText(taskRefText(tok) || String(tok == null ? '' : tok));
        if (key in tokSig) dupTok = true;
        tokSig[key] = 1;
      });
      if (!orderRes) {
        if (dupTok) addIssue('order_duplicate');
        if (oTokens.length < oN) addIssue('order_incomplete');
        else if (oTokens.length > oN) addIssue('order_extra');
        else if (!dupTok) addIssue('order_invalid');
        var best = [];
        [p0, p1, pTextOrder].forEach(function (arr) {
          var uniq = [];
          arr.forEach(function (v) {
            if (v >= 0 && v < oN && uniq.indexOf(v) < 0) uniq.push(v);
          });
          if (uniq.length > best.length) best = uniq;
        });
        orderRes = best.slice();
        for (var oi = 0; oi < oN; oi++) {
          if (orderRes.indexOf(oi) < 0) orderRes.push(oi);
        }
        if (orderRes.length > oN) orderRes = orderRes.slice(0, oN);
      }
      out.order = orderRes;
      out.rows = orderRes.map(function (idx, pos) {
        return { label: String(pos + 1) + '.', text: oTexts[idx] || '—' };
      });
      out.text = out.rows.map(function (r) { return r.label + ' ' + r.text; }).join('\n');
      out.issue = issues.join(',');
      return out;
    }

    if (kind === 'match') {
      var mL = taskListTexts(task.left || []);
      var mR = taskListTexts(task.right || []);
      if (!mL.length || !mR.length) return null;
      var mRaw = answer.pairs !== undefined ? answer.pairs
        : (answer.matches !== undefined ? answer.matches
          : (answer.match !== undefined ? answer.match
            : (answer.answers !== undefined ? answer.answers : answer.answer)));
      if (mRaw == null) return null;
      var mPairsRaw = [];
      if (Array.isArray(mRaw)) mPairsRaw = mRaw;
      else if (typeof mRaw === 'string') {
        mRaw.split(/\n|•|;/).map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (line) {
          var parts = line.split(/\s*(?:->|→|\||=>)\s*/);
          mPairsRaw.push(parts.length >= 2 ? [parts[0], parts[1]] : [line, null]);
        });
      } else if (typeof mRaw === 'object') {
        Object.keys(mRaw).forEach(function (k) { mPairsRaw.push([k, mRaw[k]]); });
      }
      if (!mPairsRaw.length) return null;
      function extractPair(p) {
        if (Array.isArray(p)) return [p[0], p[1]];
        if (p && typeof p === 'object') {
          var l = null, r = null;
          ['left', 'l', 'from', 'leftIndex', 'leftText', 'itemLeft', 'leftItem', 'left_id', 'leftId', 'first', 'key'].some(function (k) {
            if (l == null && p[k] != null) { l = p[k]; return true; }
            return false;
          });
          ['right', 'r', 'to', 'rightIndex', 'rightText', 'itemRight', 'rightItem', 'right_id', 'rightId', 'second', 'value'].some(function (k) {
            if (r == null && p[k] != null) { r = p[k]; return true; }
            return false;
          });
          if (l == null || r == null) {
            var vals = [];
            for (var kk in p) {
              if (Object.prototype.hasOwnProperty.call(p, kk)) {
                vals.push(p[kk]);
                if (vals.length >= 2) break;
              }
            }
            if (l == null) l = vals[0];
            if (r == null) r = vals[1];
          }
          return [l, r];
        }
        return [null, null];
      }
      function matchPass(oneBased) {
        var pairs = [], lUsed = {}, rUsed = {};
        var dupL = false, dupR = false, invalid = false;
        mPairsRaw.forEach(function (p) {
          var parts = extractPair(p);
          function resRef(ref, texts) {
            if (ref == null) return -1;
            if (typeof ref === 'number' || /^\s*\d+\s*$/.test(String(ref).trim())) {
              var num = parseInt(String(ref).trim(), 10);
              if (oneBased) { if (num >= 1 && num <= texts.length) return num - 1; }
              else if (num >= 0 && num < texts.length) return num;
              return taskTextIndex(String(ref).trim(), texts);
            }
            return taskResolveIndex(ref, texts, false);
          }
          var li = resRef(parts[0], mL);
          var ri = resRef(parts[1], mR);
          if (li < 0 || ri < 0) { invalid = true; return; }
          if (lUsed[li]) { dupL = true; return; }
          if (rUsed[ri]) { dupR = true; return; }
          lUsed[li] = 1; rUsed[ri] = 1;
          pairs.push({ left: li, right: ri });
        });
        pairs.sort(function (a, b) { return a.left - b.left; });
        return { pairs: pairs, dupL: dupL, dupR: dupR, invalid: invalid };
      }
      var mRes = matchPass(false);
      if (mRes.pairs.length < mL.length) {
        var mAlt = matchPass(true);
        if (mAlt.pairs.length > mRes.pairs.length) mRes = mAlt;
      }
      if (!mRes.pairs.length) return null;
      if (mRes.invalid) addIssue('match_invalid');
      if (mRes.dupL) addIssue('match_duplicate_left');
      if (mRes.dupR) addIssue('match_duplicate_right');
      if (mRes.pairs.length < mL.length) addIssue('match_incomplete');
      if (mPairsRaw.length > mL.length) addIssue('match_extra');
      var pairByLeft = {};
      mRes.pairs.forEach(function (p) { pairByLeft[p.left] = p.right; });
      out.pairs = mRes.pairs.map(function (p) { return { left: p.left, right: p.right }; });
      out.rows = mL.map(function (lt, i) {
        var rx = pairByLeft[i];
        var rt = (rx != null && mR[rx] != null) ? mR[rx] : '—';
        return { label: String(i + 1) + '.', text: lt + ' → ' + rt };
      });
      out.text = out.rows.map(function (r) { return r.label + ' ' + r.text; }).join('\n');
      out.issue = issues.join(',');
      return out;
    }

    if (kind === 'categorize') {
      var cItems = taskListTexts(task.items || []);
      var cCats = taskListTexts(task.categories || []);
      var cN = cItems.length, cM = cCats.length;
      if (!cN || !cM) return null;
      var cRaw = answer.assignments !== undefined ? answer.assignments
        : (answer.categories !== undefined ? answer.categories
          : (answer.cats !== undefined ? answer.cats
            : (answer.assignment !== undefined ? answer.assignment
              : (answer.mapping !== undefined ? answer.mapping
                : (answer.answers !== undefined ? answer.answers : answer.answer)))));
      if (cRaw == null) return null;
      if (cRaw && typeof cRaw === 'object' && !Array.isArray(cRaw) && Array.isArray(cRaw.assignments)) cRaw = cRaw.assignments;
      function catResolve(ref, oneBased) {
        if (ref == null) return -1;
        if (typeof ref === 'number' || /^\s*\d+\s*$/.test(String(ref).trim())) {
          var num = parseInt(String(ref).trim(), 10);
          if (oneBased) { if (num >= 1 && num <= cM) return num - 1; }
          else if (num >= 0 && num < cM) return num;
          return taskTextIndex(String(ref).trim(), cCats);
        }
        return taskResolveIndex(ref, cCats, false);
      }
      function itemResolve(ref, oneBased) {
        if (ref == null) return -1;
        if (typeof ref === 'number' || /^\s*\d+\s*$/.test(String(ref).trim())) {
          var num = parseInt(String(ref).trim(), 10);
          if (oneBased) { if (num >= 1 && num <= cN) return num - 1; }
          else if (num >= 0 && num < cN) return num;
          return taskTextIndex(String(ref).trim(), cItems);
        }
        return taskResolveIndex(ref, cItems, false);
      }
      function scoreAssign(arr) {
        var good = 0;
        (arr || []).forEach(function (v) { if (v >= 0) good++; });
        return good;
      }
      function runDirect(list, oneBasedCats) {
        var arr = [];
        for (var i = 0; i < cN; i++) arr.push(-1);
        var invalidCat = false;
        var lim = Math.min(list.length, cN);
        for (var j = 0; j < lim; j++) {
          var ci = catResolve(list[j], oneBasedCats);
          if (ci < 0) invalidCat = true;
          else arr[j] = ci;
        }
        return {
          assign: arr, dupItem: false, invalidItem: false, invalidCat: invalidCat,
          extra: list.length > cN
        };
      }
      function runPairs(list, oneBasedItems, oneBasedCats) {
        var arr = [];
        for (var i = 0; i < cN; i++) arr.push(-1);
        var seen = {}, dupItem = false, invalidItem = false, invalidCat = false, extra = false;
        list.forEach(function (p) {
          var itemRef = null, catRef = null;
          if (Array.isArray(p)) { itemRef = p[0]; catRef = p[1]; }
          else if (p && typeof p === 'object') {
            ['item', 'itemIndex', 'item_index', 'itemText', 'itemId', 'item_id', 'id', 'left', 'from', 'name'].some(function (k) {
              if (itemRef == null && p[k] != null) { itemRef = p[k]; return true; }
              return false;
            });
            if (itemRef == null && p.index != null) itemRef = p.index;
            ['category', 'categoryIndex', 'category_index', 'categoryText', 'categoryId', 'category_id', 'cat', 'group', 'right', 'to'].some(function (k) {
              if (catRef == null && p[k] != null) { catRef = p[k]; return true; }
              return false;
            });
            if (catRef == null && p.value != null) catRef = p.value;
          }
          var ii = itemResolve(itemRef, oneBasedItems);
          var ci = catResolve(catRef, oneBasedCats);
          if (ii < 0) { invalidItem = true; return; }
          if (ci < 0) { invalidCat = true; return; }
          if (seen[ii]) { dupItem = true; return; }
          seen[ii] = 1;
          arr[ii] = ci;
        });
        return {
          assign: arr, dupItem: dupItem, invalidItem: invalidItem, invalidCat: invalidCat, extra: extra
        };
      }
      var cRes = null;
      if (Array.isArray(cRaw)) {
        var looksLikePairs = cRaw.length && cRaw.every(function (x) {
          if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
          var hasItem = ['item', 'itemIndex', 'item_index', 'itemText', 'itemId', 'item_id', 'index', 'left', 'from', 'name'].some(function (k) { return x[k] != null; });
          var hasCat = ['category', 'categoryIndex', 'category_index', 'categoryText', 'categoryId', 'category_id', 'cat', 'group', 'right', 'to', 'value'].some(function (k) { return x[k] != null; });
          return hasItem && hasCat;
        });
        if (looksLikePairs) {
          var pA = runPairs(cRaw, false, false);
          var pB = runPairs(cRaw, true, false);
          var pC = runPairs(cRaw, true, true);
          cRes = pA;
          [pB, pC].forEach(function (cand) { if (scoreAssign(cand.assign) > scoreAssign(cRes.assign)) cRes = cand; });
          cRes.extra = cRaw.length > cN;
        } else {
          var dA = runDirect(cRaw, false);
          var dB = runDirect(cRaw, true);
          cRes = scoreAssign(dB.assign) > scoreAssign(dA.assign) ? dB : dA;
        }
      } else if (cRaw && typeof cRaw === 'object') {
        var mapPairs = Object.keys(cRaw).map(function (k) { return { item: k, category: cRaw[k] }; });
        var mA = runPairs(mapPairs, false, false);
        var mB = runPairs(mapPairs, true, false);
        var mC = runPairs(mapPairs, true, true);
        cRes = mA;
        [mB, mC].forEach(function (cand) { if (scoreAssign(cand.assign) > scoreAssign(cRes.assign)) cRes = cand; });
      } else {
        cRes = runDirect([cRaw], false);
      }
      if (scoreAssign(cRes.assign) <= 0) return null;
      if (cRes.dupItem) addIssue('categorize_duplicate_item');
      if (cRes.invalidItem) addIssue('categorize_invalid_item');
      if (cRes.invalidCat) addIssue('categorize_invalid_category');
      if (cRes.extra) addIssue('categorize_extra');
      if (cRes.assign.some(function (v) { return v < 0; })) addIssue('categorize_incomplete');
      out.assignments = cRes.assign;
      out.rows = cRes.assign.map(function (ci, i) {
        return { label: String(i + 1) + '.', text: cItems[i] + ' → ' + (ci >= 0 ? cCats[ci] : '—') };
      });
      out.text = out.rows.map(function (r) { return r.label + ' ' + r.text; }).join('\n');
      out.issue = issues.join(',');
      return out;
    }

    if (kind === 'tfgrid') {
      var tStmts = taskListTexts(task.statements || []);
      var tN = tStmts.length;
      if (!tN) return null;
      var tRaw = answer.tf !== undefined ? answer.tf
        : (answer.answers !== undefined ? answer.answers
          : (answer.values !== undefined ? answer.values
            : (answer.statements !== undefined ? answer.statements : answer.answer)));
      if (tRaw == null) return null;
      var tArr = [];
      if (Array.isArray(tRaw)) tArr = tRaw.slice();
      else if (typeof tRaw === 'object') {
        var tKeys = Object.keys(tRaw).sort(function (a, b) {
          var na = parseInt(a, 10), nb = parseInt(b, 10);
          if (!isNaN(na) && !isNaN(nb)) return na - nb;
          return a.localeCompare(b);
        });
        tArr = tKeys.map(function (k) { return tRaw[k]; });
      } else {
        tArr = [tRaw];
      }
      function parseTf(v) {
        if (typeof v === 'boolean') return v;
        if (typeof v === 'number' && isFinite(v)) {
          if (v === 1) return true;
          if (v === 0) return false;
          return null;
        }
        if (v && typeof v === 'object') {
          if (v.value !== undefined) return parseTf(v.value);
          if (v.answer !== undefined) return parseTf(v.answer);
          if (v.text !== undefined) return parseTf(v.text);
          return null;
        }
        var s = normalize(String(v == null ? '' : v)).toLowerCase().replace(/[.!]+$/g, '').trim();
        if (['true', '1', 'так', 'правда', 'вірно', 'правильно', 'yes', 'т', 'п'].indexOf(s) >= 0) return true;
        if (['false', '0', 'ні', 'неправда', 'невірно', 'хибно', 'no', 'н', 'f'].indexOf(s) >= 0) return false;
        return null;
      }
      var tStates = tArr.map(parseTf);
      if (!tStates.some(function (x) { return x !== null; })) return null;
      if (tStates.length < tN) {
        addIssue('tf_incomplete');
        while (tStates.length < tN) tStates.push(null);
      } else if (tStates.length > tN) {
        addIssue('tf_extra');
        tStates = tStates.slice(0, tN);
      }
      if (tStates.some(function (x) { return x === null; })) addIssue('tf_invalid');
      out.tf = tStates.map(function (x) { return x === true; });
      out.rows = tStates.map(function (x, i) {
        var word = x === true ? 'Правда' : (x === false ? 'Неправда' : '—');
        return { label: String(i + 1) + '.', text: word + ' — ' + (tStmts[i] || '') };
      });
      out.text = out.rows.map(function (r) { return r.label + ' ' + r.text; }).join('\n');
      out.issue = issues.join(',');
      return out;
    }

    if (kind === 'grid') {
      var gRows = task.rows || [];
      var gCols = task.columns || [];
      var gExpected = gRows.length;
      if (!gExpected || !gCols.length) return null;
      var gRaw = answer.picks !== undefined ? answer.picks
        : (answer.columns !== undefined ? answer.columns
          : (answer.answers !== undefined ? answer.answers
            : (answer.indexes !== undefined ? answer.indexes
              : (answer.index !== undefined ? answer.index
                : (answer.choices !== undefined ? answer.choices : null)))));
      if (gRaw == null) return null;
      var gArr = [];
      if (Array.isArray(gRaw)) gArr = gRaw.slice();
      else if (typeof gRaw === 'string') gArr = gRaw.split(/\s*[,;]\s*/);
      else if (typeof gRaw === 'object') {
        var gKeys = Object.keys(gRaw).sort(function (a, b) {
          var na = parseInt(a, 10), nb = parseInt(b, 10);
          if (!isNaN(na) && !isNaN(nb)) return na - nb;
          return a.localeCompare(b);
        });
        gArr = gKeys.map(function (k) { return gRaw[k]; });
      } else {
        gArr = [gRaw];
      }
      if (gArr.length && gArr.every(function (x) { return x && typeof x === 'object' && !Array.isArray(x); })) {
        var gByRow = [];
        gArr.forEach(function (x, i) {
          var rIdx = x.row !== undefined ? parseInt(x.row, 10) : (x.r !== undefined ? parseInt(x.r, 10) : i);
          var cVal = x.column !== undefined ? x.column : (x.col !== undefined ? x.col : (x.pick !== undefined ? x.pick : (x.value !== undefined ? x.value : (x.answer !== undefined ? x.answer : x.index))));
          if (!isNaN(rIdx)) gByRow[rIdx] = cVal;
        });
        gArr = gByRow;
      }
      if (gArr.length < gExpected) {
        addIssue('grid_incomplete');
        while (gArr.length < gExpected) gArr.push('');
      } else if (gArr.length > gExpected) {
        addIssue('grid_extra');
        gArr = gArr.slice(0, gExpected);
      }
      var gBase0 = { picks: [], indexes: [], valid: 0, missing: 0, invalid: 0 };
      var gBase1 = { picks: [], indexes: [], valid: 0, missing: 0, invalid: 0 };
      function resolveGridPicks(oneBased, acc) {
        for (var gi = 0; gi < gExpected; gi++) {
          var rawPick = gArr[gi];
          var rowCols = (gRows[gi] && gRows[gi].options && gRows[gi].options.length)
            ? gRows[gi].options.map(function (o) { return o.text; })
            : gCols.map(function (c) { return c.text; });
          if (rawPick == null || (typeof rawPick === 'string' && !rawPick.trim())) {
            acc.missing++;
            acc.picks.push('—');
            acc.indexes.push(-1);
            continue;
          }
          var pIdx = taskResolveIndex(rawPick, rowCols, oneBased);
          var pText = pIdx >= 0 ? rowCols[pIdx] : normalize(taskRefText(rawPick));
          if (pIdx >= 0) acc.valid++;
          else acc.invalid++;
          acc.picks.push(pText || '—');
          acc.indexes.push(pIdx);
        }
      }
      resolveGridPicks(false, gBase0);
      resolveGridPicks(true, gBase1);
      var gRes = gBase1.valid > gBase0.valid ? gBase1 : gBase0;
      if (gRes.missing) addIssue('grid_incomplete');
      if (gRes.invalid) addIssue('grid_invalid');
      if (!gRes.picks.some(function (x) { return x && x !== '—'; })) return null;
      out.picks = gRes.picks;
      out.pickIndexes = gRes.indexes;
      out.rows = gRes.picks.map(function (v, i) {
        var rowText = gRows[i] && gRows[i].text ? gRows[i].text : ('Рядок ' + (i + 1));
        return { label: String(i + 1) + '.', text: rowText + ' — ' + v };
      });
      out.text = out.rows.map(function (r) { return r.label + ' ' + r.text; }).join('\n');
      out.issue = issues.join(',');
      return out;
    }

    return null;
  }

  function normalizeAnswer(answer, optionTexts, questionText, task) {
    if (!answer) return null;
    if (task && taskIsStructuredTask(task)) return normalizeTaskAnswer(answer, task);
    if (typeof answer === 'string' || typeof answer === 'number') answer = { text: String(answer) };
    if (Array.isArray(answer)) answer = { answers: answer };
    if (typeof answer !== 'object') return null;

    // Tolerate nested shapes: {"answer":{...}}, {"answer":"..."},
    // {"correct_answer":"..."}, {"answers":[...]} at top level.
    if (answer.answer && typeof answer.answer === 'object' && !Array.isArray(answer.answer) &&
        answer.index === undefined && !Array.isArray(answer.indexes) &&
        answer.text === undefined && answer.letter === undefined && !Array.isArray(answer.letters)) {
      var mergedObj = {};
      Object.keys(answer).forEach(function (k) { mergedObj[k] = answer[k]; });
      Object.keys(answer.answer).forEach(function (k) { if (mergedObj[k] === undefined) mergedObj[k] = answer.answer[k]; });
      answer = mergedObj;
    }
    if ((answer.text === undefined || answer.text === null || answer.text === '') &&
        answer.answer !== undefined && (typeof answer.answer === 'string' || typeof answer.answer === 'number')) {
      answer = Object.assign({}, answer, { text: String(answer.answer) });
    }
    if ((answer.text === undefined || answer.text === null || answer.text === '') &&
        answer.correct_answer !== undefined && typeof answer.correct_answer !== 'object') {
      answer = Object.assign({}, answer, { text: String(answer.correct_answer) });
    }
    if (Array.isArray(answer.answers) && answer.answers.length &&
        answer.index === undefined && !Array.isArray(answer.indexes) &&
        (answer.text === undefined || answer.text === '') &&
        (answer.letter === undefined || answer.letter === '') &&
        (!Array.isArray(answer.letters) || !answer.letters.length)) {
      var nestedAnswers = answer.answers.map(function (x) {
        if (x && typeof x === 'object') return x;
        if (x === null || x === undefined) return null;
        return { text: String(x) };
      }).filter(Boolean);
      if (nestedAnswers.length) {
        var merged = {};
        Object.keys(answer).forEach(function (k) { merged[k] = answer[k]; });
        var nestedIndexes = [];
        nestedAnswers.forEach(function (n) {
          if (Array.isArray(n.indexes)) n.indexes.forEach(function (x) { nestedIndexes.push(x); });
          else if (n.index !== undefined) nestedIndexes.push(n.index);
        });
        if (nestedIndexes.length) merged.indexes = nestedIndexes;
        merged.answers = undefined;
        merged.letter = nestedAnswers.map(function (n) {
          if (Array.isArray(n.letters) && n.letters.length) return n.letters.join(', ');
          return n.letter != null ? String(n.letter) : '';
        }).filter(Boolean).join(', ');
        merged.letters = undefined;
        merged.text = nestedAnswers.map(function (n) {
          return toJoinedText(n.text != null ? n.text : (n.correct_answer != null ? n.correct_answer : n.answer));
        }).filter(Boolean).join(' • ');
        answer = merged;
      }
    }

    var rawSolution = answer.solution != null ? String(answer.solution) : '';
    var rawExplanation = answer.explanation != null ? String(answer.explanation) : '';

    if (Array.isArray(answer.indexes) && answer.indexes.length) {
      answer = Object.assign({}, answer, {
        indexes: answer.indexes.map(function (x) { return x; })
      });
    }

    var modelOptions = [];
    if (Array.isArray(answer.options)) {
      answer.options.forEach(function (o) {
        if (o && typeof o === 'object') {
          var ot = o.text != null ? o.text : (o.label != null ? o.label : o.value);
          if (ot != null && String(ot).trim()) modelOptions.push(String(ot).trim());
        } else if (o != null && String(o).trim()) {
          modelOptions.push(String(o).trim());
        }
      });
    }
    var options = ((Array.isArray(optionTexts) && optionTexts.length ? optionTexts : modelOptions) || [])
      .map(function (o) { return String(o == null ? '' : o); });
    var info = inferOptionLabels(options);
    var cyrillicContext;
    if (info.style === 'cyrillic') cyrillicContext = true;
    else if (info.style === 'latin' || info.style === 'numeric') cyrillicContext = false;
    else {
      var allText = options.join(' ') + ' ' + String(questionText == null ? '' : questionText);
      cyrillicContext = /[\u0400-\u04FF]/.test(allText);
    }

    var indexes = [];
    function pushIdx(v) {
      if (typeof v === 'string' && /^\s*\d+\s*$/.test(v)) v = parseInt(v, 10);
      if (typeof v === 'string' && /^\s*\d+(?:\s*[,;]\s*\d+)+\s*$/.test(v)) {
        v.split(/[,;]/).forEach(pushIdx);
        return;
      }
      if (typeof v === 'number' && isFinite(v)) v = Math.trunc(v);
      if (Number.isInteger(v) && v >= 0 && v < options.length && indexes.indexOf(v) < 0) indexes.push(v);
    }
    if (Array.isArray(answer.indexes)) answer.indexes.forEach(pushIdx);
    else if (answer.indexes !== undefined && typeof answer.indexes !== 'number') pushIdx(answer.indexes);
    if (!indexes.length && answer.index !== undefined) {
      if (Array.isArray(answer.index)) answer.index.forEach(pushIdx); else pushIdx(answer.index);
    }
    if (!indexes.length) {
      ['answer_index', 'correct_index', 'option_index', 'correctIndex', 'optionIndex'].forEach(function (k) {
        if (!indexes.length && answer[k] !== undefined) pushIdx(answer[k]);
      });
    }

    var explicitIndexes = indexes.slice();

    var rawText = answer.text !== undefined && answer.text !== null
      ? toJoinedText(answer.text)
      : (answer.answer_text !== undefined && answer.answer_text !== null ? toJoinedText(answer.answer_text) : '');

    var strictTextIdx = -1;
    var rawTextSingle = false;
    if (rawText) {
      var parts = rawText.split(/\s*(?:•|;|\n)\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
      rawTextSingle = parts.length <= 1 && !/^\s*\d+\s*[-–—]\s*.+$/.test(rawText.trim());
      if (rawTextSingle) strictTextIdx = strictOptionIndexJS(rawText, options);
      if (parts.length > 1) {
        var matchedParts = parts.map(function (p) {
          var m = matchOptionIndexesJS(p, options);
          return m.length ? m[0] : -1;
        });
        var distinctParts = {};
        var allMatched = matchedParts.every(function (x) {
          if (x < 0 || distinctParts[x]) return false;
          distinctParts[x] = 1;
          return true;
        });
        // Several packed option texts beat a model's stray single index.
        if (allMatched && indexes.length <= 1) indexes = matchedParts;
      }
      // A single answer text that exactly names an option is more reliable
      // than a conflicting position index (same text-first rule as Android).
      if (strictTextIdx >= 0 && indexes.length <= 1) indexes = [strictTextIdx];
      if (!indexes.length) {
        var byText = matchOptionIndexesJS(rawText, options);
        if (byText.length) indexes = [byText[0]];
      }
    }

    var rawLetters = [];
    if (Array.isArray(answer.letters) && answer.letters.length) {
      answer.letters.forEach(function (l) {
        if (l != null && String(l).trim()) rawLetters.push(String(l).trim());
      });
    } else if (typeof answer.letters === 'string' && answer.letters.trim()) {
      rawLetters = answer.letters.trim().split(/[\s,;]+/).filter(Boolean);
    }
    var rawLetterSingle = '';
    if (answer.letter !== undefined && answer.letter !== null) {
      if (Array.isArray(answer.letter)) {
        answer.letter.forEach(function (l) { if (l != null && String(l).trim()) rawLetters.push(String(l).trim()); });
      } else {
        rawLetterSingle = String(answer.letter).trim();
      }
    }
    if (!rawLetters.length && rawLetterSingle) {
      var splitLetters = rawLetterSingle.split(/[\s,;]+/).filter(Boolean);
      // "AB"/"АБ" without separators = list of letters.
      if (splitLetters.length === 1 && /^[A-Za-zА-Яа-яІЇЄҐіїєґ]{2,}$/.test(splitLetters[0])) {
        splitLetters = splitLetters[0].split('');
      }
      rawLetters = splitLetters;
    }
    var rawLetterCombined = rawLetterSingle ||
      (rawLetters.length ? rawLetters.join(', ') : '');

    var rawIssue = '';
    function addIssue(code) {
      if (!code) return;
      String(code).split(',').forEach(function (c) {
        var x = c.trim();
        if (!x) return;
        var existing = rawIssue ? rawIssue.split(',') : [];
        if (existing.indexOf(x) < 0) rawIssue = rawIssue ? rawIssue + ',' + x : x;
      });
    }
    var singleAnswerRaw = explicitIndexes.length <= 1 && rawLetters.length <= 1 &&
      (!rawText || rawTextSingle);
    if (singleAnswerRaw && options.length >= 2) {
      var rawLetterForCheck = rawLetterSingle || (rawLetters.length === 1 ? rawLetters[0] : '');
      addIssue(consistencyIssueJS(rawText, rawLetterForCheck, options, info));
      if (explicitIndexes.length === 1) {
        var exIdx = explicitIndexes[0];
        if (strictTextIdx >= 0 && strictTextIdx !== exIdx) addIssue('letter_text_mismatch');
        if (rawLetterForCheck) {
          var exLetterIdx = letterLabelToIndexJS(rawLetterForCheck, options, info, cyrillicContext);
          if (exLetterIdx >= 0 && exLetterIdx !== exIdx) addIssue('letter_text_mismatch');
        }
      } else if (strictTextIdx >= 0 && rawLetterForCheck) {
        var ltrIdxCheck = letterLabelToIndexJS(rawLetterForCheck, options, info, cyrillicContext);
        if (ltrIdxCheck >= 0 && ltrIdxCheck !== strictTextIdx) addIssue('letter_text_mismatch');
      }
    }

    if (!indexes.length && rawLetters.length) {
      var mappedIdx = [];
      rawLetters.forEach(function (l) {
        var lab = resolveLetterToLabelJS(l, options, info, cyrillicContext);
        var ix = -1;
        for (var k = 0; k < info.labels.length; k++) {
          if (info.labels[k].toLowerCase() === String(lab).toLowerCase()) { ix = k; break; }
        }
        if (ix < 0 && /^\d+$/.test(String(lab))) {
          var n = parseInt(lab, 10);
          if (n >= 1 && n <= options.length) ix = n - 1;
        }
        if (ix < 0 && String(lab).length === 1) {
          var u = String(lab).toUpperCase();
          var li = LETTERS.indexOf(u);
          if (li < 0) li = CYRILLIC_LETTERS.indexOf(u);
          if (li < 0 && u === 'Ґ') li = 4;
          if (li >= 0 && li < options.length) ix = li;
        }
        if (ix >= 0 && mappedIdx.indexOf(ix) < 0) mappedIdx.push(ix);
      });
      if (mappedIdx.length) indexes = mappedIdx;
    }

    if (indexes.length > 1) {
      indexes = collapseAllRootsChoiceJS(indexes, options, questionText);
    }

    var letterOut = '';
    var textOut = '';
    var isPairLetter = rawLetters.length <= 1 && /^\d+\s*[-–—]\s*.+$/.test(rawLetterCombined.trim());
    var isPairText = /^\s*\d+\s*[-–—]\s*/.test(rawText.trim());
    var pairTextParts = rawText.split(/\s*(?:•|;|\n)\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
    var multiPairText = pairTextParts.length > 1 && pairTextParts.every(function (p) {
      return /^\d+\s*[-–—]\s*.+/.test(p);
    });
    var pairLettersMatch = multiPairText && rawLetters.length === pairTextParts.length &&
      rawLetters.every(function (l) { return /^\d+\s*[-–—]\s*.+$/.test(l); });
    if (indexes.length) {
      if (multiPairText && pairLettersMatch) {
        letterOut = rawLetters.map(function (l) {
          return resolveLetterToLabelJS(l, options, info, cyrillicContext);
        }).join(', ');
        textOut = pairTextParts.join(' • ');
      } else if (isPairLetter && isPairText && indexes.length <= 1) {
        letterOut = resolveLetterToLabelJS(rawLetterCombined, options, info, cyrillicContext);
        textOut = rawText.trim() || options[indexes[0]];
      } else if (multiPairText) {
        letterOut = indexes.map(function (i) { return labelForIndexJS(i, info, cyrillicContext); }).join(', ');
        textOut = pairTextParts.join(' • ');
      } else if (info.style === 'none' && indexes.length === 1 && rawLetters.length === 1 &&
                 /^\d+$/.test(rawLetters[0]) && parseInt(rawLetters[0], 10) === indexes[0] + 1) {
        letterOut = rawLetters[0];
        textOut = options[indexes[0]];
      } else {
        letterOut = indexes.map(function (i) { return labelForIndexJS(i, info, cyrillicContext); }).join(', ');
        textOut = indexes.map(function (i) { return options[i]; }).join(' • ');
      }
    } else if (multiPairText && pairLettersMatch) {
      letterOut = rawLetters.map(function (l) {
        return resolveLetterToLabelJS(l, options, info, cyrillicContext);
      }).join(', ');
      textOut = pairTextParts.join(' • ');
    } else {
      if (rawLetters.length) {
        letterOut = rawLetters.map(function (x) {
          return resolveLetterToLabelJS(x, options, info, cyrillicContext);
        }).join(', ');
      } else if (rawLetterCombined) {
        letterOut = resolveLetterToLabelJS(rawLetterCombined, options, info, cyrillicContext);
      }
      textOut = rawText;
    }
    var allChoiceAnswers = indexes.length > 0;
    var pairAnswer = /^\d+\s*[-–—]\s*.+$/.test(String(letterOut || '')) ||
      /^\s*\d+\s*[-–—]\s*.+$/.test(String(textOut || ''));
    addIssue(selectionIssueJS(questionText || '', indexes.length, allChoiceAnswers, pairAnswer));
    var chosenTexts = indexes.length
      ? indexes.map(function (i) { return options[i]; })
      : (textOut ? [String(textOut)] : []);
    addIssue(explanationIssueJS(rawSolution, rawExplanation, chosenTexts, options, info, cyrillicContext));
    return {
      index: indexes.length ? indexes[0] : -1,
      indexes: indexes,
      letter: letterOut,
      text: textOut,
      confidence: typeof answer.confidence === 'number' ? answer.confidence : (parseFloat(answer.confidence) || 0),
      explanation: rawExplanation,
      issue: rawIssue,
      needsSearch: answer.needs_search === true || answer.needsSearch === true
    };
  }

  function buildProviderCandidates() {
    var curProv = selectedProvider();
    var curCfg = providerConfig(curProv);
    var out = [];
    var seen = {};
    function addOne(prov, model, url, key) {
      if (out.length >= 60) return;
      if (!model || !url || !key) return;
      var id = prov + '|' + model + '|' + key;
      if (seen[id]) return;
      seen[id] = 1;
      out.push({ prov: prov, cfg: { url: url, model: model }, key: key });
    }
    // 1) Selected provider + selected model: every key first (preferred path).
    if (curCfg.url && curCfg.model) {
      providerKeys(curProv).forEach(function (key) {
        addOne(curProv, curCfg.model, curCfg.url, key);
      });
    }
    // 2) Fallback models/providers are interleaved round-robin by key index so
    //    a model/project with many rate-limited keys cannot starve the rest.
    var buckets = [];
    function addBucket(prov, model, url) {
      if (!model || !url) return;
      var keys = providerKeys(prov);
      if (!keys.length) return;
      buckets.push({ prov: prov, model: model, url: url, keys: keys });
    }
    if (curProv !== 'custom' && PRESETS[curProv]) {
      presetModels(curProv).forEach(function (m) {
        if (m.id !== curCfg.model) addBucket(curProv, m.id, PRESETS[curProv].url);
      });
    }
    ['gemini', 'groq', 'openrouter'].forEach(function (p) {
      if (p === curProv || !providerKeys(p).length) return;
      addBucket(p, PRESETS[p].model, PRESETS[p].url);
      presetModels(p).forEach(function (m) {
        if (m.id !== PRESETS[p].model) addBucket(p, m.id, PRESETS[p].url);
      });
    });
    if (curProv !== 'custom') {
      var cKeys = providerKeys('custom');
      var cCfg = providerConfig('custom');
      if (cKeys.length && cCfg.model && cCfg.url) addBucket('custom', cCfg.model, cCfg.url);
    }
    var maxKeys = 0;
    buckets.forEach(function (b) { if (b.keys.length > maxKeys) maxKeys = b.keys.length; });
    for (var ki = 0; ki < maxKeys; ki++) {
      for (var bi = 0; bi < buckets.length; bi++) {
        var b = buckets[bi];
        if (b.keys[ki]) addOne(b.prov, b.model, b.url, b.keys[ki]);
      }
    }
    return out;
  }

  function answerFromContentVariants(rawVariants, optionTexts, question, task) {
    var structured = taskIsStructuredTask(task);
    var normalized = null;
    for (var rv = 0; rv < rawVariants.length; rv++) {
      var variant = rawVariants[rv];
      if (!variant || !variant.trim()) continue;
      var parsedVariant = parseModelJson(variant);
      var normalizedVariant = parsedVariant ? normalizeAnswer(parsedVariant, optionTexts, question, task) : null;
      if (normalizedVariant && (normalizedVariant.letter || normalizedVariant.text)) {
        normalized = normalizedVariant;
        break;
      }
    }
    if (!normalized && (!structured || (task && task.kind === 'input'))) {
      // Custom OpenAI-compatible models sometimes answer with plain text
      // (just "B", "2", or the typed answer) instead of JSON. Try this
      // only after every field failed JSON parsing, so a short preamble
      // in content cannot hide the real JSON answer in reasoning.
      // Structured task kinds other than "input" require JSON.
      for (var pv = 0; pv < rawVariants.length; pv++) {
        var plainVariant = rawVariants[pv];
        if (!plainVariant || !plainVariant.trim()) continue;
        var plain = plainVariant.trim().replace(/^```[a-z]*\s*/i, '').replace(/```$/i, '').trim()
          .replace(/^["'`«»]+|["'`«»]+$/g, '').trim();
        if (!plain || plain.length > 300 || /^[{[]/.test(plain) || /^null$/i.test(plain)) continue;
        var plainNormalized = null;
        if (!structured && /^[A-Za-zА-Яа-яІЇЄҐіїєґ0-9]$/.test(plain)) {
          plainNormalized = normalizeAnswer({ letter: plain }, optionTexts, question, task);
        }
        if (!plainNormalized || (!plainNormalized.letter && !plainNormalized.text)) {
          plainNormalized = normalizeAnswer({ text: plain }, optionTexts, question, task);
        }
        if (plainNormalized && (plainNormalized.letter || plainNormalized.text)) {
          normalized = plainNormalized;
          break;
        }
      }
    }
    if (!normalized || (!normalized.letter && !normalized.text)) throw new Error('empty provider answer');
    return normalized;
  }

  function requestProviderCandidate(cand, question, optionTexts, text, timeoutMs, searchContext, task) {
    var prov = cand.prov;
    var cfg = cand.cfg;
    var key = cand.key;
    var cleanBase = String(cfg.url || '').trim().replace(/\/+$/, '');
    var url = /\/chat\/completions$/i.test(cleanBase)
      ? cleanBase
      : cleanBase + '/chat/completions';
    var tp = thinkingParams();
    var body = {
      model: cfg.model,
      messages: buildMessages(question, optionTexts, text, searchContext, task),
      stream: false,
      temperature: tp.temperature,
      max_tokens: tp.maxTokens
    };
    var host = cfg.url || '';
    if (host.indexOf('googleapis.com') >= 0) {
      body.max_tokens = Math.max(body.max_tokens, 3200);
      body.reasoning_effort = 'low';
    } else if (host.indexOf('openrouter.ai') >= 0) {
      body.max_tokens = Math.max(body.max_tokens, 4000);
      body.reasoning = { effort: tp.level === 'deep' ? 'high' : 'low' };
      if (!body.response_format) body.response_format = { type: 'json_object' };
    } else if (host.indexOf('groq.com') >= 0) {
      body.max_tokens = Math.max(body.max_tokens, 2600);
      body.reasoning_effort = 'low';
    }
    var headers = {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + key
    };
    if (host.indexOf('openrouter.ai') >= 0) {
      headers['HTTP-Referer'] = 'https://solver.arewfast535.workers.dev';
      headers['X-Title'] = 'Solver';
    }
    recordUsage(prov, cfg.model);
    var controller = null;
    var timeoutId = null;
    var fetchOptions = {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body)
    };
    try {
      if (typeof AbortController !== 'undefined') {
        controller = new AbortController();
        fetchOptions.signal = controller.signal;
        var perCallMs = Math.max(1000, Math.min(75000, Number(timeoutMs) > 0 ? Number(timeoutMs) : 75000));
        timeoutId = setTimeout(function () {
          try { controller.abort(); } catch (eAbort) {}
        }, perCallMs);
      }
    } catch (eTimeout) {}
    var requestPromise = fetch(url, fetchOptions).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var rawText = '';
          try { rawText = JSON.stringify(j || {}); } catch (e0) {}
          var err = new Error('provider failed (' + r.status + ')');
          err.status = r.status;
          if (r.status === 429) {
            var rl = pauseForRateLimit(prov, r.headers, rawText);
            err.untilMs = rl.until;
            err.retryMs = rl.ms;
          }
          throw err;
        }
        clearPause(prov, key, cfg.model);
        clearPause(prov, key, '*');
        var choice = (j.choices && j.choices[0]) || {};
        var msg = choice.message || {};
        var finishReason = String(choice.finish_reason || '');
        var contentText = function (v) {
          if (typeof v === 'string') return v;
          if (Array.isArray(v)) {
            return v.map(function (p) {
              return typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '');
            }).filter(Boolean).join('\n');
          }
          return '';
        };
        var mainContent = contentText(msg.content);
        var rawVariants = [mainContent];
        // A reasoning field cut off by max_tokens is not a reliable answer;
        // reject it so the app falls through to the next key/model instead of
        // showing a half-reasoned draft.
        if (!(finishReason === 'length' && !mainContent.trim())) {
          rawVariants.push(contentText(msg.reasoning_content));
          rawVariants.push(contentText(msg.reasoning));
          rawVariants.push(contentText(choice.text));
        }
        return answerFromContentVariants(rawVariants, optionTexts, question, task);
      });
    });
    return requestPromise.then(function (result) {
      if (timeoutId) clearTimeout(timeoutId);
      return result;
    }, function (err) {
      if (timeoutId) clearTimeout(timeoutId);
      throw err;
    });
  }

  function premiumError(message, code) {
    var e = new Error('premium ' + (code || 'error'));
    e.premiumMessage = message;
    e.premiumCode = code || '';
    return e;
  }

  function requestPremiumCandidate(question, optionTexts, text, searchContext, task) {
    var headers = { 'Content-Type': 'application/json' };
    if (SOLVER_TOKEN) headers['X-Solver-Token'] = SOLVER_TOKEN;
    var opts = {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        installId: installId(),
        vn: SCRIPT_VERSION,
        messages: buildMessages(question, optionTexts, text, searchContext, task)
      })
    };
    var controller = null, timeoutId = null;
    try {
      if (typeof AbortController !== 'undefined') {
        controller = new AbortController();
        opts.signal = controller.signal;
        timeoutId = setTimeout(function () { try { controller.abort(); } catch (e) {} }, 75000);
      }
    } catch (e) {}
    function done() { if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; } }
    return fetch(PREMIUM_URL, opts).then(function (r) {
      return r.text().then(function (t) { return { status: r.status, ok: r.ok, text: t }; });
    }).then(function (res) {
      done();
      var j = null;
      try { if (res.text && res.text.replace(/^\s+/, '').charAt(0) === '{') j = JSON.parse(res.text); } catch (e) {}
      if (res.ok && j) {
        var choice = (j.choices && j.choices[0]) || {};
        var msg = choice.message || {};
        var content = msg.content;
        var contentText = '';
        if (typeof content === 'string') contentText = content;
        else if (Array.isArray(content)) {
          contentText = content.map(function (p) {
            return typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '');
          }).filter(Boolean).join('\n');
        }
        if (!contentText.trim()) throw premiumError('Модель не дала відповідь. Спробуйте ще раз.', 'empty');
        try {
          return answerFromContentVariants([contentText], optionTexts, question, task);
        } catch (e) {
          throw premiumError('Модель не дала відповідь. Спробуйте ще раз.', 'empty');
        }
      }
      var errObj = j && j.error && typeof j.error === 'object' ? j.error : null;
      var code = errObj && typeof errObj.code === 'string' ? errObj.code : '';
      var serverMsg = errObj && typeof errObj.message === 'string' ? errObj.message : '';
      if (res.status === 403 && code === 'premium_required') {
        setPremiumUntil(0);
        throw premiumError('Доступ неактивний. Додайте свій API-ключ у Налаштуваннях.', code);
      }
      if (res.status === 403 && serverMsg && serverMsg.length <= 240) throw premiumError(serverMsg, code);
      if (res.status === 429) throw premiumError('Забагато запитів. Спробуйте трохи пізніше.', code);
      throw premiumError('Сервіс тимчасово недоступний. Спробуйте ще раз.', code);
    }, function (err) {
      done();
      var m = String((err && err.message) || '');
      if (m === 'Failed to fetch' || m === 'Load failed' || m === 'NetworkError when attempting to fetch resource.' || (err && err.name === 'AbortError')) {
        throw premiumError('Немає з\'єднання із сервером. Перевірте інтернет і спробуйте ще раз.', 'network');
      }
      throw premiumError('Сервіс тимчасово недоступний. Спробуйте ще раз.', 'error');
    });
  }

  var lastAnswerViaPremium = false;

  function solveViaProvider(question, optionTexts, text, searchContext, task) {
    var candidates = buildProviderCandidates();
    var canUsePremium = premiumActive();
    if (!candidates.length && !canUsePremium) return Promise.reject(new Error('provider incomplete'));
    var idx = 0;
    var attempted = 0;
    var lastErr = null;
    var lastStatusErr = null;
    var deadline = Date.now() + 90000;
    function premiumFallback(ownError) {
      if (!premiumActive()) return Promise.reject(ownError || new Error('provider incomplete'));
      return requestPremiumCandidate(question, optionTexts, text, searchContext, task).then(function (ans) {
        lastAnswerViaPremium = true;
        return ans;
      }, function (err) {
        if (!candidates.length || !ownError) return Promise.reject(err);
        return Promise.reject(ownError);
      });
    }
    function next() {
      while (idx < candidates.length) {
        if (attempted >= 36 || Date.now() > deadline) {
          return premiumFallback(new Error('all models failed'));
        }
        var cand = candidates[idx++];
        if (isPaused(cand.prov, cand.key, cand.cfg.model)) continue;
        var remainingMs = deadline - Date.now();
        if (remainingMs <= 500) {
          return premiumFallback(new Error('all models failed'));
        }
        attempted++;
        return requestProviderCandidate(cand, question, optionTexts, text, Math.min(75000, remainingMs), searchContext, task).then(function (ans) {
          return ans;
        }).catch(function (err) {
          var now = Date.now();
          var st = err && err.status;
          if (st) lastStatusErr = err;
          else lastErr = err;
          if (st === 429 || st === 402) {
            var until = (err && err.untilMs) || (st === 402 ? now + 30 * 60 * 1000 : nextResetMs(cand.prov)) || (now + 60 * 1000);
            if (until > now) setPause(cand.prov, cand.key, cand.cfg.model, until);
          } else if (st === 401 || st === 403) {
            setPause(cand.prov, cand.key, '*', now + 10 * 60 * 1000);
          } else if (st) {
            setPause(cand.prov, cand.key, cand.cfg.model, now + 5 * 60 * 1000);
          }
          return next();
        });
      }
      var ownError = candidates.length
        ? (attempted === 0 ? new Error('all paused') : (lastStatusErr || lastErr || new Error('all models failed')))
        : null;
      return premiumFallback(ownError);
    }
    return next();
  }

  function providerErrorMessage(e, prov) {
    if (e && e.premiumMessage) return e.premiumMessage;
    var m = String((e && e.message) || '');
    if (m === 'all models failed') {
      return 'Не вдалося отримати відповідь: усі доступні моделі зараз недоступні. Перевірте API-ключі в Налаштуваннях або спробуйте пізніше.';
    }
    if (m === 'all paused') {
      return 'Усі моделі тимчасово на паузі через ліміт провайдера. Спробуйте пізніше або додайте інший ключ.';
    }
    if (m === 'Failed to fetch' || m === 'Load failed' || m === 'NetworkError when attempting to fetch resource.' ||
        (e && e.name === 'AbortError') || /timeout|aborted/i.test(m)) {
      return 'Немає зв’язку з провайдером або запит перевищив час очікування. Перевірте інтернет і спробуйте ще раз.';
    }
    if (m === 'provider incomplete') return 'Додайте API-ключ у Налаштуваннях.';
    var code = (m.match(/\((\d{3})\)/) || [])[1] || '';
    if (code === '401' || code === '403') return 'Ключ не підходить або немає доступу до цієї моделі. Перевірте ключ у Налаштуваннях.';
    if (code === '402') return 'На ключі закінчилися кошти або ліміт. Виберіть іншу модель або перевірте баланс.';
    if (code === '404') return 'Модель не знайдена. Виберіть іншу модель у Налаштуваннях.';
    if (code === '429') {
      var until = (e && e.untilMs) || (prov ? nextResetMs(prov) : 0);
      if (until && until > Date.now()) {
        return 'Ліміт провайдера вичерпано. Наступна спроба — о ' + clockText(until) +
          ' (через ' + formatDuration(until - Date.now()) + '). Виберіть іншу модель.';
      }
      return 'Ліміт провайдера вичерпано. Зачекайте або виберіть іншу модель.';
    }
    if (code === '400') return 'Провайдер відхилив запит. Перевірте вибрану модель у Налаштуваннях.';
    if (code && /^5/.test(code)) return 'Провайдер тимчасово недоступний. Спробуйте ще раз або виберіть іншу модель.';
    if (/empty provider answer/.test(m)) return 'Модель не дала відповідь. Спробуйте ще раз або виберіть іншу модель.';
    return 'Не вдалося отримати відповідь. Перевірте інтернет і спробуйте ще раз.';
  }

  // The kill switch / version block is checked through the stats endpoint;
  // the same config response refreshes the local access expiry (fail-open on
  // network errors, cached access is kept).
  var gatePromise = null;
  function ensureGate() {
    if (gatePromise) return gatePromise;
    var opts = { method: 'GET', cache: 'no-store' };
    var ctrl = null;
    try {
      if (window.AbortController) {
        ctrl = new AbortController();
        opts.signal = ctrl.signal;
        setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 4000);
      }
    } catch (e) {}
    var url = GATE_URL + '?installId=' + encodeURIComponent(installId()) +
      '&version=' + encodeURIComponent(SCRIPT_VERSION);
    gatePromise = fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; });
    }).then(function (j) {
      if (j && typeof j.premiumUntil === 'number') setPremiumUntil(j.premiumUntil);
      return {
        blocked: !!(j && j.blocked),
        code: (j && j.code) || '',
        message: (j && j.message) || '',
        title: (j && j.title) || '',
        showTelegram: !(j && j.showTelegram === false),
        allowLater: !(j && j.allowLater === false),
        tgChannelUrl: (j && j.tgChannelUrl) || ''
      };
    }).catch(function () {
      return { blocked: false, code: '', message: '', title: '', showTelegram: true, allowLater: true, tgChannelUrl: '' };
    });
    setTimeout(function () { gatePromise = null; }, 60000);
    return gatePromise;
  }

  function solve() {
    if (busy || gateBusy) return;
    gateBusy = true;
    ensureGate().then(function (g) {
      gateBusy = false;
      if (g.blocked) {
        clearAnswerCache();
        if (!isBlockNoticeSnoozed() || g.allowLater === false) showBlockedNotice(g.message || 'Доступ обмежено', g.code, g);
        return;
      }
      solveNow();
    }).catch(function () {
      gateBusy = false;
      solveNow();
    });
  }

  // ----- Second-pass verification helpers -----
  function verificationContextJS(issue, task) {
    var codes = String(issue || '').split(',').map(function (c) { return c.trim(); }).filter(Boolean);
    var has = function (c) { return codes.indexOf(c) >= 0; };
    var kind = taskIsStructuredTask(task) ? task.kind : '';
    var parts = [
      'Independent verification pass: solve the question again from scratch from the page question and options. ' +
        'Do not assume any earlier answer was correct — re-read the question and EVERY option carefully, solve step by step, and compare every option with your result.',
      'Check that the chosen visible label, index and option text refer to the same option, and that the answer matches the question wording (one correct answer vs several correct answers).'
    ];
    if (has('letter_text_mismatch')) parts.push('In an earlier attempt the chosen index/letter and the answer text pointed at DIFFERENT options: verify the visible label of the chosen option and return the matching index, label and exact option text.');
    if (has('text_no_option')) parts.push('In an earlier attempt the answer text did not match any listed option exactly: copy the chosen option text exactly as shown.');
    if (has('single_answer_multiple')) parts.push('The question asks for exactly ONE correct answer: return only the single best option.');
    if (has('answers_count_mismatch') || has('multi_answer_missing')) parts.push('Check the question wording for the required number of correct options. If the question uses plural wording ("Які з ...", "Які твердження ...", "which of ... are ...") and asks which options satisfy a condition, re-check EVERY option and return ALL correct options, even if that is 2 or 3 options — do not choose only one "main" or "most typical" option; otherwise return the exact requested number.');
    if (has('solution_letter_mismatch')) parts.push('In an earlier attempt the solution concluded with a different option letter than the selected answer: make sure the final answer follows from the solution and carries the correct visible label.');
    if (has('solution_sign_mismatch')) parts.push('In an earlier attempt the sign of the numeric answer disagreed with the calculation: recompute the signs carefully and verify that the chosen option matches the computed value.');
    if (kind) {
      var expected = kind === 'fill' ? Number(task.blankCount) || 0
        : kind === 'dropdown' ? (Number(task.blankCount) || (task.choices || []).length)
          : kind === 'order' ? (task.items || []).length
            : kind === 'match' ? (task.left || []).length
              : kind === 'categorize' ? (task.items || []).length
                : kind === 'tfgrid' ? (task.statements || []).length
                  : kind === 'grid' ? (task.rows || []).length : 0;
      if (kind === 'input') {
        parts.push('This is a typed-answer task: return the final exact answer in the JSON field "text" only (no option index/letter fields).' + (task.numeric ? ' It is numeric: return one number in the expected format.' : ''));
      } else if (kind === 'fill') {
        parts.push('This is a fill-the-blanks task: return JSON "blanks" — an array with exactly ' + expected + ' exact answers in marker order [___1___]..[___' + expected + '___], one per blank, no skips.');
      } else if (kind === 'dropdown') {
        parts.push('This is a dropdown task: each blank has its OWN choice list. Return JSON "picks" — an array with exactly ' + expected + ' entries in blank order; every entry must be an exact choice from that blank\'s own list (or its 0-based index in that list).');
      } else if (kind === 'order') {
        parts.push('This is an ordering task: return JSON "order" — a full permutation of all ' + expected + ' 0-based item indexes in the correct final sequence; every index exactly once, no skips or inventing indexes.');
      } else if (kind === 'match') {
        parts.push('This is a matching task: return JSON "pairs" — an array of {"left":L,"right":R} with 0-based indexes covering EVERY one of the ' + expected + ' left items exactly once, each matched to a distinct right card; extra right cards stay unused.');
      } else if (kind === 'categorize') {
        parts.push('This is a categorize task: return JSON "assignments" — an array of {"item":I,"category":C} with 0-based indexes assigning EVERY one of the ' + expected + ' items to exactly one listed category; never skip an item or invent a category.');
      } else if (kind === 'tfgrid') {
        parts.push('This is a true/false grid: return JSON "tf" — an array of exactly ' + expected + ' booleans in statement order (true = Правда, false = Неправда).');
      } else if (kind === 'grid') {
        parts.push('This is a grid task: return JSON "picks" — an array with exactly ' + expected + ' 0-based column indexes, one per row in row order; every index must be a valid column index.');
      }
    }
    if (has('input_invalid')) parts.push('The typed answer in "text" was not a valid number for a numeric task: compute it carefully and return one numeric value.');
    if (has('blanks_incomplete') || has('blanks_empty')) parts.push('The "blanks" array was missing entries or had empty entries: fill EVERY blank in order.');
    if (has('blanks_extra')) parts.push('The "blanks" array had extra entries beyond the number of blanks: return exactly one answer per marker.');
    if (has('picks_incomplete') || has('picks_invalid')) parts.push('Some dropdown picks were missing or not from that blank\'s own choice list: pick one exact choice for every blank from its own list.');
    if (has('picks_extra')) parts.push('The "picks" array had extra entries beyond the number of blanks: return exactly one pick per blank.');
    if (has('order_duplicate') || has('order_invalid')) parts.push('The "order" array was not a valid permutation of all item indexes: include each 0-based item index exactly once.');
    if (has('order_incomplete') || has('order_extra')) parts.push('The "order" array did not contain exactly one entry per item: return all item indexes exactly once.');
    if (has('match_invalid') || has('match_duplicate_left') || has('match_duplicate_right')) parts.push('The matching "pairs" repeated an index or used an invalid index: match each left item to a distinct right card.');
    if (has('match_incomplete') || has('match_extra')) parts.push('The matching "pairs" did not pair every left item exactly once (right extras must not be paired as extra pairs): return exactly one pair per left item.');
    if (has('categorize_invalid_item') || has('categorize_invalid_category') || has('categorize_duplicate_item') || has('categorize_incomplete') || has('categorize_extra')) parts.push('The "assignments" did not cover every item exactly once with valid listed categories: assign each item to one category.');
    if (has('tf_invalid') || has('tf_incomplete') || has('tf_extra')) parts.push('The "tf" array had missing, invalid or extra entries: return exactly one boolean per statement in order.');
    if (has('grid_incomplete') || has('grid_invalid') || has('grid_extra')) parts.push('The grid "picks" array had missing, invalid or extra entries: return exactly one valid 0-based column index per row in row order.');
    if (!codes.length) parts.push('If two options look plausible, re-check the exact wording (NOT/EXCEPT/only/at least) and every calculation step.');
    return parts.join(' ');
  }
  function needsSecondPassJS(ans, level) {
    if (!ans || (!answerLetterOf(ans) && !ans.text)) return false;
    var issue = ans.issue ? String(ans.issue) : '';
    var conf = typeof ans.confidence === 'number' ? ans.confidence : 0;
    if (level === 'deep') return true;
    if (issue) return true;
    if (ans.needsSearch && conf < 0.92) return true;
    if (level === 'fast') return conf < 0.7;
    return conf < 0.85;
  }

  function solveNow() {
    if (busy) return;
    if (!useDirectProvider() && !premiumActive()) {
      var panel = document.getElementById('solver-settings-panel');
      if (panel) setPanelOpen(panel, true);
      if (!ghostHideToast()) showToast('Спочатку додайте API-ключ у Налаштуваннях', 4500, true);
      return;
    }
    var solveStartedMs = Date.now();
    lastAnswerViaPremium = false;
    hideBlockedNotice();
    var extracted = extractTask();
    if (extracted && extracted.kind === 'unsupported') {
      var unsupportedText = extracted.reason === 'loading'
        ? 'Завдання ще завантажується. Спробуйте за мить.'
        : extracted.reason === 'game'
          ? 'Ігрові режими поки не підтримуються. Відкрийте звичайне завдання.'
          : extracted.reason === 'board'
            ? 'Режим дошки поки не підтримується. Відкрийте звичайне завдання.'
            : 'Цей тип завдання поки не підтримується.';
      if (!ghostHideToast()) showToast(unsupportedText, 4000, true);
      return;
    }
    var options = extracted && extracted.options ? extracted.options : [];
    var question = extracted && extracted.question ? extracted.question : '';
    var task = extracted && extracted.task ? extracted.task : null;
    var noLetter = !!(extracted && extracted.noLetter);
    var selectedText = getSelectedText();
    if (selectedText) {
      question = selectedText;
      if (task) task = null;
    }
    if ((!question || question.length < 15) && !options.length && !task) {
      if (!ghostHideToast()) showToast('Не знайдено питання на сторінці. Відкрийте тест або виділіть текст питання.', 4000, true);
      return;
    }
    busy = true;
    hideAnswerCard();
    clearMarked();
    setBusy(true);

    var optionTexts = options.map(function (o) { return o.text; });
    var sig = answerSignature(question, optionTexts, task);
    var cached = isBlockNoticeSnoozed() ? null : getCachedAnswer(sig);
    if (cached) {
      var cachedLetter = answerLetterOf(cached);
      var cachedText = cached.text ? normalize(cached.text) : '';
      var cachedRows = Array.isArray(cached.rows) ? cached.rows : [];
      if (cachedLetter || cachedText || cachedRows.length) {
        busy = false;
        setBusy(false);
        rememberAnswerText(cached, cachedLetter);
        showAnswerCard({
          letter: noLetter ? '' : cachedLetter,
          text: cached.text || '',
          rows: cachedRows,
          explanation: cached.explanation || '',
          verified: false,
          copyText: lastAnswerText
        });
        if (!task && options.length) markOption(options, cached);
        else if (task && task.kind === 'grid') markGridAnswer(task, cached);
        return;
      }
    }
    var page = pageText();
    // "Always verify" (Exa key + toggle): search before the single model call
    // so the answer already includes web context; failures silently skip search.
    var exaUsed = false;
    var exaQuery = exaBuildQuery(question, optionTexts, task);
    var promise = (exaKey() && exaAutoOn() && exaQuery)
      ? exaSearch(exaQuery).then(function (digest) {
          if (digest) {
            exaUsed = true;
            return exaVerificationPrompt(digest, task);
          }
          return null;
        }).catch(function () { return null; })
      : Promise.resolve(null);
    promise = promise.then(function (searchContext) {
      return solveViaProvider(question, optionTexts, page, searchContext, task).then(function (firstAns) {
        var lvl = thinkingLevel();
        if (!needsSecondPassJS(firstAns, lvl)) return firstAns;
        var firstViaPremium = lastAnswerViaPremium;
        var secondContext = (searchContext ? String(searchContext) + '\n\n' : '') +
          verificationContextJS(firstAns && firstAns.issue ? firstAns.issue : '', task);
        lastAnswerViaPremium = false;
        return solveViaProvider(question, optionTexts, page, secondContext, task).then(function (secondAns) {
          var secondUsable = secondAns && (answerLetterOf(secondAns) || secondAns.text);
          if (!secondUsable) {
            lastAnswerViaPremium = firstViaPremium;
            return firstAns;
          }
          var firstUsable = firstAns && (answerLetterOf(firstAns) || firstAns.text);
          var preferSecond = !secondAns.issue || !!(firstAns && firstAns.issue) || !firstUsable;
          if (preferSecond) return secondAns;
          lastAnswerViaPremium = firstViaPremium;
          return firstAns;
        }, function () {
          // A failed verification pass keeps the first answer as is.
          lastAnswerViaPremium = firstViaPremium;
          return firstAns;
        });
      });
    });

    promise
      .then(function (ans) {
        var letter = answerLetterOf(ans);
        var text = ans && ans.text ? normalize(ans.text) : '';
        var rows = ans && Array.isArray(ans.rows) ? ans.rows : [];
        if (letter || text || rows.length) {
          var ansConf = typeof ans.confidence === 'number' ? ans.confidence : 0;
          rememberAnswerText(ans, letter);
          showAnswerCard({
            letter: noLetter ? '' : letter,
            text: text,
            rows: rows,
            explanation: ans && ans.explanation ? ans.explanation : '',
            verified: exaUsed,
            copyText: lastAnswerText
          });
          if (!ans.issue && ansConf >= 0.7) setCachedAnswer(sig, ans);
          if (!task && options.length) markOption(options, ans);
          else if (task && task.kind === 'grid') markGridAnswer(task, ans);
          statsAnswer('answer_success', {
            mode: 'IOS',
            durationMs: Date.now() - solveStartedMs,
            confidence: ansConf,
            searchUsed: exaUsed,
            keyIndex: lastAnswerViaPremium ? 75 : providerCode(selectedProvider()),
            answerLetter: String(letter || '').slice(0, 40),
            optionsCount: optionTexts.length
          });
        } else {
          showErrorCard('Модель не дала відповідь. Спробуйте ще раз або виберіть іншу модель.');
        }
      })
      .catch(function (e) {
        var errText = providerErrorMessage(e, selectedProvider());
        showErrorCard(errText);
        statsAnswer('answer_error', {
          mode: 'IOS',
          durationMs: Date.now() - solveStartedMs,
          keyIndex: lastAnswerViaPremium ? 75 : providerCode(selectedProvider()),
          error: errText.slice(0, 120)
        });
      })
      .finally(function () {
        busy = false;
        setBusy(false);
      });
  }

  var panelProvider = null;
  var panelExpandedModel = null;

  function providerDisplayName(prov) {
    if (prov === 'custom') return 'Свій варіант';
    if (prov === 'gemini') return 'Google Gemini';
    if (prov === 'groq') return 'Groq';
    if (prov === 'openrouter') return 'OpenRouter';
    return prov ? prov.charAt(0).toUpperCase() + prov.slice(1) : 'Провайдер';
  }
  function thinkingLabel(lvl) {
    return lvl === 'fast' ? 'Швидко' : (lvl === 'deep' ? 'Глибоко' : 'Стандарт');
  }
  function refreshKeyState(panel) {
    if (!panel) return;
    var prov = panelProvider || selectedProvider();
    var state = panel.querySelector('#solver-key-state');
    var text = panel.querySelector('#solver-key-state-text');
    if (!state || !text) return;
    state.style.display = 'flex';
    var input = panel.querySelector('#solver-or-key-input');
    var typed = input ? input.value.trim() : '';
    var storedKeys = providerKeys(prov);
    if (typed) {
      state.className = 'solver-key-state is-dirty';
      text.textContent = looksLikeAccessCode(typed)
        ? 'Натисніть «Зберегти», щоб продовжити'
        : 'Новий ключ — натисніть «Зберегти», щоб додати';
    } else if (storedKeys.length) {
      state.className = 'solver-key-state is-saved';
      text.textContent = storedKeys.length > 1
        ? ('Збережено ключів: ' + storedKeys.length + ' на цьому пристрої')
        : 'Ключ збережено на цьому пристрої';
    } else if (premiumActive()) {
      state.className = 'solver-key-state is-saved';
      text.textContent = 'Доступ активовано на цьому пристрої';
    } else {
      state.className = 'solver-key-state is-empty';
      text.textContent = 'Ключ не вказано — без нього Solver не відповідатиме';
    }
  }
  function refreshPanelSummary(panel) {
    if (!panel) return;
    var prov = panelProvider || selectedProvider();
    var cfg = providerConfig(prov);
    var keyCount = providerKeys(prov).length;
    var hasKey = keyCount > 0;
    var directReady = hasKey && !!cfg.url && !!cfg.model;
    var accessReady = premiumActive();
    var ready = directReady || accessReady;
    var title = panel.querySelector('#solver-summary-title');
    var sub = panel.querySelector('#solver-summary-sub');
    var badge = panel.querySelector('#solver-summary-badge');
    var box = panel.querySelector('#solver-summary');
    var ah = autoRevertMs();
    var ahLabel = ah > 0 ? (Math.round(ah / 1000) + ' с') : 'назавжди';
    var parts = [ahLabel, thinkingLabel(thinkingLevel()), glassOn() ? 'Скло' : 'Щільно'];
    if (ghostOn()) parts.push('Ghost');
    if (title) title.textContent = providerDisplayName(prov) + (cfg.model ? ' · ' + cfg.model : '');
    if (sub) {
      if (directReady) {
        sub.textContent = (keyCount > 1 ? 'Ключів: ' + keyCount : 'Ключ додано') + ' · ' + parts.join(' · ');
      } else if (accessReady) {
        sub.textContent = 'Доступ активовано · ' + parts.join(' · ');
      } else {
        var why = !hasKey ? 'Додайте ключ' : 'Вкажіть модель';
        sub.textContent = why + ' · ' + parts.join(' · ');
      }
    }
    if (badge) {
      badge.textContent = ready ? 'Готово' : 'Ключ';
      badge.className = 'solver-summary-badge ' + (ready ? 'is-ready' : 'is-fallback');
    }
    if (box) {
      box.classList.toggle('is-ready', ready);
      box.classList.toggle('is-fallback', !ready);
    }
  }

  function pluralRequests(n) {
    n = Math.abs(parseInt(n, 10) || 0);
    var m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'запит';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'запити';
    return 'запитів';
  }

  function refreshLimitsPanel(panel, prov, cfg, isCustom) {
    var sec = panel.querySelector('#solver-limits-sec');
    var card = panel.querySelector('#solver-limits');
    if (!sec || !card) return;
    sec.style.display = 'flex';
    card.style.display = 'block';
    var m = isCustom ? null : presetModel(prov, cfg.model);
    var modelEl = panel.querySelector('#solver-limit-model');
    var capEl = panel.querySelector('#solver-limit-cap');
    var tokensEl = panel.querySelector('#solver-limit-tokens');
    var todayEl = panel.querySelector('#solver-limit-today');
    var sharedEl = panel.querySelector('#solver-limit-shared');
    var liveRow = panel.querySelector('#solver-limit-live-row');
    var liveEl = panel.querySelector('#solver-limit-live');
    var pauseEl = panel.querySelector('#solver-limit-pause');
    var resetEl = panel.querySelector('#solver-limit-reset');
    var noteEl = panel.querySelector('#solver-limit-note');
    var refreshBtn = panel.querySelector('#solver-limit-refresh');
    var preset = PRESETS[prov] || {};
    var keys = providerKeys(prov);
    if (modelEl) modelEl.textContent = isCustom ? (cfg.model || 'Ваш провайдер') : (m ? m.label : (cfg.model || '—'));
    if (capEl) capEl.textContent = isCustom ? 'Залежить від провайдера' : (m ? modelLimitText(m) : 'Залежить від провайдера');
    if (tokensEl) tokensEl.textContent = isCustom ? '≈ 3–5 тис. токенів зі скріншотом' : (m && m.tokensLabel ? m.tokensLabel : '—');
    var used = usageToday(prov, cfg.model);
    // Never multiply the provider estimate by the number of keys: limits are
    // usually shared by the whole account/project, not granted per key.
    var left = !isCustom && m && m.dailyLimit > 0 ? Math.max(0, m.dailyLimit - used) : -1;
    if (todayEl) todayEl.textContent = used + ' ' + pluralRequests(used) + (left >= 0 ? ' · залишилось ≈ ' + left : '');
    if (sharedEl) {
      if (isCustom) {
        sharedEl.textContent = 'Solver не знає лімітів довільного провайдера — дивіться їх у його кабінеті.';
        sharedEl.style.display = 'block';
      } else if (m && m.dailyLimit > 0) {
        sharedEl.textContent = 'Оцінка ≈ ' + m.dailyLimit + ' на день на один акаунт або проєкт; ліміти провайдера зазвичай спільні для всіх ключів. Лічильник — лише запити з цього пристрою.';
        sharedEl.style.display = 'block';
      } else {
        sharedEl.textContent = '';
        sharedEl.style.display = 'none';
      }
    }
    if (liveRow && liveEl) {
      if (prov === 'openrouter') {
        var q = getStoredOrQuota();
        if (q) {
          liveRow.style.display = 'flex';
          liveEl.textContent = q.remaining + ' із ' + q.limit + ' безкоштовних запитів' +
            (keys.length > 1 ? ' (ключів: ' + keys.length + '; ліміт спільний на акаунт)' : '') +
            ' · о ' + clockText(q.at) + ' за київським часом';
          liveEl.style.color = q.remaining > 0 ? '#4BD3A2' : '#F0B45C';
        } else {
          liveRow.style.display = 'none';
        }
      } else {
        liveRow.style.display = 'none';
      }
    }
    if (pauseEl) {
      if (keys.length) {
        var activePauses = keys.map(function (k) { return maxPauseFor(prov, k, cfg.model); })
          .filter(function (t) { return t > Date.now(); });
        if (activePauses.length) {
          var until = Math.max.apply(null, activePauses);
          pauseEl.style.display = 'block';
          pauseEl.textContent = activePauses.length === keys.length
            ? ('Ліміт вичерпано на всіх ключах. Наступна спроба — о ' + clockText(until) +
               ' за київським часом (через ' + formatDuration(until - Date.now()) + '). Можна вибрати іншу модель.')
            : ('Частина ключів на паузі до ' + clockText(until) + ' за київським часом (' +
               (keys.length - activePauses.length) + ' ще працюють).');
        } else {
          pauseEl.style.display = 'none';
        }
      } else {
        pauseEl.style.display = 'none';
      }
    }
    if (resetEl) resetEl.textContent = resetText(prov);
    if (noteEl) noteEl.textContent = isCustom ? '' : (preset.quotaNote || '');
    if (refreshBtn) {
      refreshBtn.style.display = prov === 'openrouter' ? 'flex' : 'none';
      refreshBtn.textContent = 'Оновити залишок OpenRouter';
    }
  }

  function maybeRefreshOpenRouterQuota(panel) {
    if (!panel) return;
    if (selectedProvider() !== 'openrouter' || !providerKey('openrouter')) return;
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem('solver_or_quota') || 'null'); } catch (e) {}
    if (raw && raw.at && Date.now() - raw.at < 2 * 60 * 1000) return;
    refreshOpenRouterQuota().then(function (q) {
      if (q && panel.style.display !== 'none' && (panelProvider || selectedProvider()) === 'openrouter') {
        refreshSettingsPanel(panel);
      }
    });
  }

  function refreshExaControls(panel) {
    if (!panel) return;
    var key = exaKey();
    var exaInput = panel.querySelector('#solver-exa-key-input');
    var typed = exaInput ? exaInput.value.trim() : '';
    var hasKey = !!key || !!typed;
    var state = panel.querySelector('#solver-exa-state');
    var text = panel.querySelector('#solver-exa-state-text');
    var clearBtn = panel.querySelector('#solver-exa-clear');
    if (state && text) {
      state.style.display = 'flex';
      if (key) {
        state.className = 'solver-key-state is-saved';
        text.textContent = 'Ключ Exa додано · ' + maskKey(key);
      } else if (typed) {
        state.className = 'solver-key-state is-dirty';
        text.textContent = 'Новий ключ Exa — натисніть «Зберегти», щоб додати';
      } else {
        state.className = 'solver-key-state is-empty';
        text.textContent = 'Ключ Exa не додано — перевірка з пошуком вимкнена';
      }
    }
    if (clearBtn) clearBtn.style.display = key ? 'inline-block' : 'none';
    var toggle = panel.querySelector('[data-exa-auto]');
    if (toggle) {
      toggle.disabled = !hasKey;
      toggle.style.opacity = hasKey ? '' : '0.45';
      toggle.setAttribute('aria-disabled', hasKey ? 'false' : 'true');
      if (hasKey && exaAutoOn()) toggle.classList.add('solver-chip-active');
      else toggle.classList.remove('solver-chip-active');
    }
  }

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
    if (input) {
      input.type = 'password';
    }
    var eyeBtn = panel.querySelector('#solver-key-eye');
    if (eyeBtn) {
      eyeBtn.innerHTML = ICON.eye;
      eyeBtn.setAttribute('aria-label', 'Показати ключ');
    }
    var exaEyeBtnR = panel.querySelector('#solver-exa-key-eye');
    if (exaEyeBtnR) {
      exaEyeBtnR.innerHTML = ICON.eye;
      exaEyeBtnR.setAttribute('aria-label', 'Показати ключ Exa');
    }
    var exaInputR = panel.querySelector('#solver-exa-key-input');
    if (exaInputR) exaInputR.type = 'password';
    if (label) {
      var presetLabel = PRESETS[prov];
      var keyCountForLabel = providerKeys(prov).length;
      if (keyCountForLabel > 0) label.textContent = presetLabel ? ('Додати ще ключ (' + presetLabel.label.replace(/^Ключ /, '') + ')') : 'Додати ще ключ';
      else label.textContent = presetLabel ? presetLabel.label : 'Ключ провайдера';
    }
    var keysListEl = panel.querySelector('#solver-keys-list');
    if (keysListEl) {
      keysListEl.innerHTML = '';
      var currentKeys = providerKeys(prov);
      if (!currentKeys.length) {
        var emptyKeyRow = document.createElement('div');
        emptyKeyRow.className = 'solver-key-empty';
        emptyKeyRow.textContent = 'Ключ ще не додано';
        keysListEl.appendChild(emptyKeyRow);
      } else {
        currentKeys.forEach(function (storedKey, idx) {
          var keyRow = document.createElement('div');
          keyRow.className = 'solver-key-item';
          var keyTxt = document.createElement('span');
          keyTxt.className = 'solver-key-item-txt';
          keyTxt.textContent = 'Ключ ' + (idx + 1) + ': ' + maskKey(storedKey);
          var delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'solver-key-remove';
          delBtn.setAttribute('data-key-remove', String(idx));
          delBtn.textContent = 'Видалити';
          delBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            removeProviderKey(prov, idx);
            refreshSettingsPanel(panel, prov);
            showToast('Ключ видалено', 2500);
          });
          keyRow.appendChild(keyTxt);
          keyRow.appendChild(delBtn);
          keysListEl.appendChild(keyRow);
        });
      }
    }
    var keyLinkRow = panel.querySelector('#solver-key-link-row');
    var keyLink = panel.querySelector('#solver-key-link');
    var keyPage = providerKeyPage(prov);
    if (keyLinkRow) keyLinkRow.style.display = keyPage ? 'block' : 'none';
    if (keyLink && keyPage) keyLink.setAttribute('href', keyPage);
    if (urlInput) urlInput.value = cfg.url;
    if (modelInput) modelInput.value = cfg.model;
    var isCustom = prov === 'custom';
    var urlField = panel.querySelector('#solver-url-field');
    var modelField = panel.querySelector('#solver-model-field');
    var modelSec = panel.querySelector('#solver-model-sec');
    var modelChips = panel.querySelector('#solver-model-chips');
    if (urlField) urlField.style.display = isCustom ? 'block' : 'none';
    if (modelField) modelField.style.display = isCustom ? 'block' : 'none';
    if (modelSec) modelSec.style.display = isCustom ? 'none' : 'flex';
    if (modelChips) {
      modelChips.style.display = isCustom ? 'none' : 'flex';
      modelChips.innerHTML = '';
      if (!isCustom) {
        presetModels(prov).forEach(function (m) {
          var item = document.createElement('div');
          item.className = 'solver-model-item';
          var chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'solver-model' + (cfg.model === m.id ? ' solver-chip-active' : '');
          chip.setAttribute('data-model', m.id);
          var txt = document.createElement('span');
          txt.className = 'solver-model-txt';
          var nm = document.createElement('span');
          nm.className = 'solver-model-name';
          nm.textContent = m.label;
          var nt = document.createElement('span');
          nt.className = 'solver-model-note';
          nt.textContent = m.note || '';
          txt.appendChild(nm);
          txt.appendChild(nt);
          var free = document.createElement('span');
          free.className = 'solver-model-free';
          free.textContent = 'Безкоштовно';
          chip.appendChild(txt);
          chip.appendChild(free);
          chip.addEventListener('click', function (e) {
            e.stopPropagation();
            try {
              var all = JSON.parse(localStorage.getItem('solver_preset_fields') || '{}') || {};
              all[prov] = all[prov] || {};
              all[prov].model = m.id;
              localStorage.setItem('solver_preset_fields', JSON.stringify(all));
            } catch (err) {}
            if (modelInput) modelInput.value = m.id;
            refreshSettingsPanel(panel, prov);
          });
          item.appendChild(chip);
          var expanded = panelExpandedModel === m.id;
          var more = document.createElement('button');
          more.type = 'button';
          more.className = 'solver-model-more';
          more.setAttribute('data-model-more', m.id);
          more.textContent = expanded ? 'Згорнути' : 'Детальніше';
          more.addEventListener('click', function (e) {
            e.stopPropagation();
            panelExpandedModel = panelExpandedModel === m.id ? null : m.id;
            refreshSettingsPanel(panel, prov);
          });
          item.appendChild(more);
          var det = document.createElement('div');
          det.className = 'solver-model-details';
          det.style.display = expanded ? 'block' : 'none';
          var dp = document.createElement('div');
          dp.className = 'solver-model-details-text';
          dp.textContent = m.details || '';
          var meta = document.createElement('div');
          meta.className = 'solver-model-meta';
          meta.textContent = 'Скріншоти: ' + (m.vision ? 'так' : 'ні') +
            ' · Швидкість: ' + (m.speed || '—') +
            ' · Безкоштовний ліміт: ' + modelLimitText(m);
          var rst = document.createElement('div');
          rst.className = 'solver-model-meta';
          rst.textContent = resetText(prov);
          det.appendChild(dp);
          det.appendChild(meta);
          det.appendChild(rst);
          item.appendChild(det);
          modelChips.appendChild(item);
        });
      }
    }
    refreshLimitsPanel(panel, prov, cfg, isCustom);
    var saveLabel = panel.querySelector('#solver-save-label');
    if (saveLabel) saveLabel.textContent = 'Зберегти';
    var inputs = panel.querySelectorAll('input');
    inputs.forEach(function (inp) { inp.setAttribute('autocomplete', 'off'); });
    var deleteBtn = panel.querySelector('#solver-delete-key');
    if (deleteBtn) deleteBtn.style.display = providerKeys(prov).length ? 'flex' : 'none';
    refreshEffectControls(panel);
    refreshBehaviorControls(panel);
    refreshGhostControls(panel);
    refreshThinkingControls(panel);
    refreshAutoHideControls(panel);
    refreshKeyState(panel);
    refreshExaControls(panel);
    refreshPanelSummary(panel);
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
    if (conn) conn.style.display = 'block';
    if (connNote) connNote.style.display = 'block';
    if (serverNote) serverNote.style.display = 'none';
  }

  function setPanelOpen(panel, open) {
    if (!panel) return;
    panel.style.display = open ? 'block' : 'none';
    var rootEl = document.documentElement;
    if (rootEl) rootEl.setAttribute('data-solver-panel', open ? '1' : '0');
    if (open) {
      hideAnswerCard();
      var keyInp = panel.querySelector('#solver-or-key-input');
      if (keyInp) keyInp.value = '';
      var exaInpOpen = panel.querySelector('#solver-exa-key-input');
      if (exaInpOpen) exaInpOpen.value = '';
      panel.scrollTop = 0;
      refreshSettingsPanel(panel);
      maybeRefreshOpenRouterQuota(panel);
    }
    var gear = document.getElementById('solver-gear-btn');
    if (gear) {
      gear.classList.toggle('solver-gear-active', !!open);
      gear.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  }

  function lsFlag(key, def) {
    try {
      var v = localStorage.getItem(key);
      return v === null ? def : v === '1';
    } catch (e) { return def; }
  }
  function lsSetFlag(key, on) {
    try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) {}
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
    if (isNaN(v)) v = 0.3;
    return Math.max(0.05, Math.min(1, v));
  }
  function ghostHideToast() {
    return ghostOn() && ghostFlag('solver_ghost_toast', true);
  }
  function glassOn() {
    try { return localStorage.getItem('solver_glass') !== '0'; } catch (e) { return true; }
  }
  function snowOn() {
    try { return localStorage.getItem('solver_snow') !== '0'; } catch (e) { return true; }
  }
  function doubleTapHideOn() {
    try { return localStorage.getItem('solver_double_tap_hide') !== '0'; } catch (e) { return true; }
  }
  function copyAnswerOnLongPress() { return lsFlag('solver_copy_answer_long', false); }
  function showExplanationOn() { return lsFlag('solver_show_explanation', false); }

  function applyGlass() {
    var root = document.documentElement;
    if (root) root.setAttribute('data-solver-glass', glassOn() ? '1' : '0');
  }

  // Very light snow: a single fixed, click-through canvas with 28 pre-computed
  // flakes. Each flake has a soft periwinkle halo (visible on light test pages)
  // and a bright icy core (visible on colored/dark cards). Turning the setting
  // off removes the canvas and cancels the animation loop completely.
  var snowCanvas = null, snowRaf = null, snowFlakes = null;
  var snowW = 0, snowH = 0, snowDpr = 1, snowReduced = false, snowResizeBound = false;
  function buildSnowFlakes() {
    if (snowFlakes) return snowFlakes;
    var seed = 20261221;
    function next() {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    }
    snowFlakes = [];
    for (var i = 0; i < 28; i++) {
      snowFlakes.push({
        x: 0.03 + next() * 0.94,
        start: next(),
        radius: 1.4 + next() * 1.5,
        alpha: 0.32 + next() * 0.22,
        sway: 0.018 + next() * 0.028,
        cycles: i % 2 === 0 ? 1 : 2,
        phase: next() * Math.PI * 2
      });
    }
    return snowFlakes;
  }
  function sizeSnowCanvas() {
    if (!snowCanvas) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    snowDpr = dpr;
    snowW = window.innerWidth || document.documentElement.clientWidth || 390;
    snowH = window.innerHeight || document.documentElement.clientHeight || 844;
    snowCanvas.width = Math.max(1, Math.round(snowW * dpr));
    snowCanvas.height = Math.max(1, Math.round(snowH * dpr));
    snowCanvas.style.width = snowW + 'px';
    snowCanvas.style.height = snowH + 'px';
  }
  function paintSnow(now) {
    if (!snowCanvas) return;
    var ctx = null;
    try { ctx = snowCanvas.getContext('2d'); } catch (e) { return; }
    if (!ctx) return;
    ctx.setTransform(snowDpr, 0, 0, snowDpr, 0, 0);
    ctx.clearRect(0, 0, snowW, snowH);
    var t = ((now || 0) % 18000) / 18000;
    if (snowReduced) t = 0.42;
    var flakes = buildSnowFlakes();
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      var ph = (t + f.start) % 1;
      var y = (ph * 1.10 - 0.05) * snowH;
      var x = f.x * snowW + Math.sin(ph * Math.PI * 2 * f.cycles + f.phase) * f.sway * snowW;
      // Soft cool-lavender halo, readable on white/light test cards.
      ctx.beginPath();
      ctx.fillStyle = 'rgba(120,136,202,' + (f.alpha * 0.78).toFixed(3) + ')';
      ctx.arc(x, y, f.radius * 1.25, 0, Math.PI * 2);
      ctx.fill();
      // Bright icy center, readable on colored/dark cards.
      ctx.beginPath();
      ctx.fillStyle = 'rgba(252,253,255,' + Math.min(1, f.alpha * 1.05).toFixed(3) + ')';
      ctx.arc(x, y - f.radius * 0.12, f.radius * 0.62, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  function stopSnow() {
    if (snowRaf) {
      try { cancelAnimationFrame(snowRaf); } catch (e) {}
      snowRaf = null;
    }
    if (snowCanvas && snowCanvas.parentNode) snowCanvas.parentNode.removeChild(snowCanvas);
    snowCanvas = null;
  }
  function startSnowLoop() {
    if (snowRaf) {
      try { cancelAnimationFrame(snowRaf); } catch (e) {}
      snowRaf = null;
    }
    if (!snowCanvas || snowReduced) return;
    function tick(now) {
      if (!snowCanvas) { snowRaf = null; return; }
      if (!document.hidden) paintSnow(now);
      snowRaf = requestAnimationFrame(tick);
    }
    snowRaf = requestAnimationFrame(tick);
  }
  function applySnow() {
    if (!snowOn()) { stopSnow(); return; }
    if (!document.body) return;
    if (!snowCanvas || !snowCanvas.parentNode) {
      snowCanvas = document.createElement('canvas');
      snowCanvas.id = 'solver-snow';
      snowCanvas.setAttribute('aria-hidden', 'true');
      snowCanvas.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483640;display:block;';
      document.body.appendChild(snowCanvas);
    }
    try {
      snowReduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { snowReduced = false; }
    if (!snowResizeBound) {
      snowResizeBound = true;
      window.addEventListener('resize', function () {
        if (snowCanvas) {
          sizeSnowCanvas();
          paintSnow((window.performance && performance.now) ? performance.now() : Date.now());
        }
      });
    }
    sizeSnowCanvas();
    paintSnow((window.performance && performance.now) ? performance.now() : Date.now());
    if (!snowReduced) startSnowLoop();
  }

  function applyGhost() {
    var on = ghostOn();
    var b = document.getElementById('solver-star-btn');
    if (b) {
      var base = on ? ghostOpacity() : 1;
      if (btnDimmed) base = Math.max(0.08, Math.min(0.16, base * 0.16));
      var active = b.classList.contains('solver-busy') || !!document.getElementById('solver-answer-card');
      if (on && active && !btnDimmed) base = Math.max(base, 0.72);
      b.style.opacity = String(base);
      if (on) b.classList.add('solver-ghost');
      else b.classList.remove('solver-ghost');
      if (btnDimmed) b.classList.add('solver-dimmed');
      else b.classList.remove('solver-dimmed');
    }
    var g = document.getElementById('solver-gear-btn');
    // Ghost Mode always hides the small settings button together with the main one.
    if (g) g.style.display = on ? 'none' : 'flex';
    var root = document.documentElement;
    if (root) root.setAttribute('data-solver-ghost', on ? '1' : '0');
  }

  function toggleDimmed() {
    if (!doubleTapHideOn()) return;
    btnDimmed = !btnDimmed;
    applyGhost();
  }

  function refreshEffectControls(panel) {
    if (!panel) return;
    panel.querySelectorAll('[data-effect]').forEach(function (row) {
      var k = row.getAttribute('data-effect');
      var active = k === 'glass' ? glassOn() : (k === 'snow' ? snowOn() : false);
      if (active) row.classList.add('solver-chip-active');
      else row.classList.remove('solver-chip-active');
    });
    refreshPanelSummary(panel);
  }
  function refreshBehaviorControls(panel) {
    if (!panel) return;
    panel.querySelectorAll('[data-behavior]').forEach(function (row) {
      var k = row.getAttribute('data-behavior');
      var active = k === 'doubletap'
        ? doubleTapHideOn()
        : (k === 'copy' ? copyAnswerOnLongPress() : (k === 'explain' ? showExplanationOn() : false));
      if (active) row.classList.add('solver-chip-active');
      else row.classList.remove('solver-chip-active');
    });
    refreshPanelSummary(panel);
  }
  function refreshAutoHideControls(panel) {
    if (!panel) return;
    var cur = String(Math.round(autoRevertMs() / 1000));
    panel.querySelectorAll('[data-autohide]').forEach(function (chip) {
      if (chip.getAttribute('data-autohide') === cur) chip.classList.add('solver-chip-active');
      else chip.classList.remove('solver-chip-active');
    });
    refreshPanelSummary(panel);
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
    refreshPanelSummary(panel);
  }
  function toggleGhost() {
    var now = !ghostOn();
    lsSetFlag('solver_ghost', now);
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
    refreshPanelSummary(panel);
  }

  var ICON = {
    spark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.1c.8 5.2 4.7 9.1 9.9 9.9v0c-5.2.8-9.1 4.7-9.9 9.9-.8-5.2-4.7-9.1-9.9-9.9 5.2-.8 9.1-4.7 9.9-9.9z"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5.2c0 4.5-2.9 8.1-7 9.8-4.1-1.7-7-5.3-7-9.8V6l7-3z"/><path d="M12 8.2v4.6"/><circle cx="12" cy="15.9" r=".9" fill="currentColor" stroke="none"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 7.5h9M17.5 7.5H20M4 16.5h2.5M11 16.5h9"/><circle cx="15.2" cy="7.5" r="2.3"/><circle cx="8.8" cy="16.5" r="2.3"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.6l4.4 4.4L19 7.4"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="10" height="10" rx="2.2"/><path d="M15.5 8.5V6.8A2.3 2.3 0 0 0 13.2 4.5H6.8A2.3 2.3 0 0 0 4.5 6.8v6.4a2.3 2.3 0 0 0 2.3 2.3h1.7"/></svg>',
    snow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 3.2v17.6M4.4 7.6l15.2 8.8M19.6 7.6L4.4 16.4M9.4 5.2L12 7.4l2.6-2.2M9.4 18.8L12 16.6l2.6 2.2"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5.5l6.5 6.5L9 18.5"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5.5L8.5 12 15 18.5"/></svg>',
    cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.2 18.5h9.3a4 4 0 0 0 .7-7.94A5.6 5.6 0 0 0 6.3 9.6 4.5 4.5 0 0 0 7.2 18.5z"/></svg>',
    wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 14.5c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3"/><path d="M4 9c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3"/></svg>',
    code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 9L5 12l3.5 3M15.5 9L19 12l-3.5 3M13.2 7l-2.4 10"/></svg>',
    ghost: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 20V11a6.5 6.5 0 0 1 13 0v9l-2.2-1.8L14.2 20l-2.2-1.8L9.8 20 7.7 18.2 5.5 20z"/><circle cx="9.6" cy="10.6" r="1.05" fill="currentColor" stroke="none"/><circle cx="14.4" cy="10.6" r="1.05" fill="currentColor" stroke="none"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7h14M9.5 7V5.2h5V7M7 7l.8 11.8h8.4L17 7M10.3 10.5v4.6M13.7 10.5v4.6"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 12s3.1-5 8.5-5 8.5 5 8.5 5-3.1 5-8.5 5-8.5-5-8.5-5z"/><circle cx="12" cy="12" r="2.6"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l16 16"/><path d="M9.6 7.2A9.7 9.7 0 0 1 12 7c5.4 0 8.5 5 8.5 5a15 15 0 0 1-2.5 3M14.7 16.5A9.6 9.6 0 0 1 12 17c-5.4 0-8.5-5-8.5-5a15.4 15.4 0 0 1 3-3.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>'
  };

  function buildButton() {
    if (document.getElementById('solver-star-btn')) return;
    var style = document.getElementById('solver-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'solver-style';
      document.head.appendChild(style);
    }
    style.textContent =
      '#solver-star-btn,#solver-gear-btn,#solver-settings-panel,#solver-answer-card,#solver-toast,#solver-blocked-notice{--sv-bg:#090B12;--sv-card:#15192B;--sv-card2:#111421;--sv-soft:#1C2137;--sv-soft2:#262C48;--sv-stroke:#252B45;--sv-stroke2:#343B5D;--sv-input-bg:#0C101C;--sv-ink:#F4F6FD;--sv-body:#C8CDE4;--sv-muted:#9CA4C8;--sv-faint:#838CB2;--sv-accent:#A4ABFF;--sv-accent2:#C2A7FF;--sv-accent-fill:#5A5FEA;--sv-accent-deep:#C7CCFF;--sv-accent-soft:#1D2244;--sv-accent-soft2:#262C5C;--sv-success:#4BD3A2;--sv-success-soft:#102C24;--sv-warning:#F0B45C;--sv-warning-soft:#2E2515;--sv-danger:#F28D95;--sv-danger-soft:#341B22;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;-webkit-tap-highlight-color:transparent;box-sizing:border-box;}' +
      '#solver-settings-panel *,#solver-star-btn *,#solver-gear-btn *,#solver-answer-card *,#solver-toast *,#solver-blocked-notice *{box-sizing:border-box;}' +
      /* floating button: light Solver logo squircle */
      '#solver-star-btn{position:fixed;right:16px;bottom:calc(24px + env(safe-area-inset-bottom));width:52px;height:52px;padding:0;margin:0;border-radius:16px;border:1px solid #3A3A46;background:linear-gradient(155deg,#2B2B34 0%,#0A0A0F 100%);color:#fff;display:flex;align-items:center;justify-content:center;z-index:2147483647;cursor:pointer;overflow:hidden;box-shadow:0 12px 24px rgba(0,0,0,.40),0 3px 7px rgba(0,0,0,.26),inset 0 1px 0 rgba(255,255,255,.10);touch-action:none;user-select:none;-webkit-user-select:none;transition:transform .18s cubic-bezier(.3,1.4,.4,1),opacity .26s ease,background .2s ease,box-shadow .2s ease,border-color .2s ease;}' +
      '#solver-star-btn:active{transform:scale(.94);}' +
      '#solver-star-btn .solver-mark{position:relative;z-index:1;width:30px;height:30px;border-radius:0;flex:0 0 30px;display:flex;align-items:center;justify-content:center;color:#fff;background:none;box-shadow:none;transition:opacity .18s ease,transform .18s ease;}' +
      '#solver-star-btn .solver-mark svg{width:23px;height:23px;display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.25));}' +
      '#solver-star-btn .solver-spinner{display:none;position:absolute;top:4px;right:4px;bottom:4px;left:4px;border-radius:12px;border:1.5px solid rgba(255,255,255,.22);border-top-color:#fff;border-right-color:rgba(255,255,255,.62);animation:solverSpin .8s linear infinite;pointer-events:none;z-index:1;}' +
      '#solver-star-btn.solver-busy .solver-mark{opacity:.38;transform:scale(.86);}' +
      '#solver-star-btn.solver-busy .solver-spinner{display:block;}' +
      '#solver-star-btn.solver-busy{animation:solverPulse 1.3s ease-in-out infinite;}' +
      '#solver-star-btn::before{content:"";position:absolute;top:3px;right:3px;bottom:3px;left:3px;border-radius:12px;pointer-events:none;opacity:0;z-index:0;}' +
      '#solver-star-btn::after{content:"";position:absolute;top:3px;right:3px;bottom:3px;left:3px;border-radius:12px;border:1.5px solid rgba(255,255,255,.92);opacity:0;pointer-events:none;z-index:2;}' +
      '#solver-star-btn.solver-copy-flash::after{animation:solverCopyFlash .52s ease-out;}' +
      /* noticeable neutral liquid glass: clear blur + clean light rim + inner glints */
      '[data-solver-glass="1"] #solver-star-btn{border:1px solid rgba(255,255,255,.62);background:radial-gradient(75% 65% at 16% 8%,rgba(255,255,255,.24),transparent 46%) padding-box,radial-gradient(65% 60% at 86% 94%,rgba(255,255,255,.10),transparent 55%) padding-box,linear-gradient(155deg,rgba(44,44,50,.44) 0%,rgba(18,18,22,.58) 100%) padding-box;-webkit-backdrop-filter:blur(16px) brightness(.64) saturate(.94);backdrop-filter:blur(16px) brightness(.64) saturate(.94);box-shadow:0 0 0 1px rgba(0,0,0,.52),0 14px 30px rgba(0,0,0,.30),0 3px 8px rgba(0,0,0,.16),inset 0 1px 1px rgba(255,255,255,.62),inset 1px 0 1px rgba(255,255,255,.34),inset 0 -1px 1px rgba(255,255,255,.18);}' +
      '[data-solver-glass="1"] #solver-star-btn::before{opacity:1;background:radial-gradient(60% 42% at 22% 12%,rgba(255,255,255,.42),transparent 62%),radial-gradient(46% 36% at 82% 88%,rgba(255,255,255,.18),transparent 70%);box-shadow:inset 0 0 0 1px rgba(255,255,255,.14);}' +
      '#solver-star-btn.solver-ghost{box-shadow:none;}' +
      '[data-solver-glass="1"] #solver-star-btn.solver-ghost{box-shadow:0 0 0 1px rgba(0,0,0,.44),inset 0 1px 1px rgba(255,255,255,.25);}' +
      /* compact gear */
      '#solver-gear-btn{position:fixed;right:24px;bottom:calc(88px + env(safe-area-inset-bottom));width:36px;height:36px;padding:0;margin:0;border-radius:50%;border:1px solid #343B5D;background:linear-gradient(160deg,#1C2137,#111421);color:#C8CDE4;display:flex;align-items:center;justify-content:center;z-index:2147483647;cursor:pointer;box-shadow:0 8px 18px rgba(0,0,0,.32),inset 0 1px 0 rgba(255,255,255,.08);touch-action:manipulation;transition:transform .16s ease,background .16s,color .16s,border-color .16s,opacity .26s ease;}' +
      '#solver-gear-btn svg{width:15px;height:15px;display:block;}' +
      '#solver-gear-btn:active{transform:scale(.92);}' +
      '#solver-gear-btn.solver-gear-active{border-color:rgba(164,171,255,.62);color:#fff;background:linear-gradient(160deg,#262C5C,#1D2244);box-shadow:0 8px 22px rgba(0,0,0,.36),0 0 0 3px rgba(139,92,246,.16),inset 0 1px 0 rgba(255,255,255,.12);}' +
      '[data-solver-glass="1"] #solver-gear-btn{border:1px solid rgba(255,255,255,.58);background:radial-gradient(80% 60% at 20% 6%,rgba(255,255,255,.24),transparent 52%) padding-box,linear-gradient(160deg,rgba(44,44,50,.44) 0%,rgba(18,18,22,.58) 100%) padding-box;-webkit-backdrop-filter:blur(14px) brightness(.64) saturate(.94);backdrop-filter:blur(14px) brightness(.64) saturate(.94);color:#FAFAFB;box-shadow:0 0 0 1px rgba(0,0,0,.50),0 8px 20px rgba(0,0,0,.28),inset 0 1px 1px rgba(255,255,255,.58),inset 1px 0 1px rgba(255,255,255,.30),inset 0 -1px 1px rgba(255,255,255,.16);}' +
      '[data-solver-glass="1"] #solver-gear-btn.solver-gear-active{border-color:rgba(202,206,255,.82);background:radial-gradient(80% 60% at 20% 6%,rgba(255,255,255,.20),transparent 52%) padding-box,linear-gradient(160deg,rgba(60,66,130,.66),rgba(28,33,76,.78)) padding-box;box-shadow:0 0 0 1px rgba(0,0,0,.45),0 8px 22px rgba(0,0,0,.34),0 0 0 3px rgba(139,92,246,.16),inset 0 1px 1px rgba(255,255,255,.46),inset 1px 0 1px rgba(255,255,255,.24);}' +
      /* answer card */
      '#solver-answer-card{--sv-card-rim:rgba(164,171,255,.36);--sv-glass-rim-a:rgba(255,255,255,.96);--sv-glass-rim-m:rgba(255,255,255,.28);--sv-glass-rim-b:rgba(255,255,255,.68);--sv-card-main:#C7CCFF;--sv-card-brand:#A4ABFF;--sv-glass-brand:#FAFAFB;--sv-glass-edge:rgba(255,255,255,.62);position:fixed;top:calc(10px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);width:auto;min-width:126px;max-width:min(288px,calc(100vw - 22px));max-height:calc(100vh - 28px - env(safe-area-inset-top));max-height:calc(100dvh - 28px - env(safe-area-inset-top));overflow-y:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:7px 12px 9px;border-radius:16px;background:linear-gradient(180deg,#1A1E32 0%,#121523 100%);border:1px solid var(--sv-card-rim);color:var(--sv-ink);box-shadow:0 18px 42px rgba(0,0,0,.48),0 4px 12px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,255,.07);z-index:2147483647;animation:solverCardIn .22s cubic-bezier(.2,.9,.25,1.08);pointer-events:auto;-webkit-user-select:none;user-select:none;}' +
      '#solver-answer-card::-webkit-scrollbar{display:none;}' +
      '#solver-answer-card.is-error{--sv-card-rim:rgba(242,141,149,.58);--sv-glass-rim-a:rgba(255,188,194,.96);--sv-glass-rim-m:rgba(242,141,149,.26);--sv-glass-rim-b:rgba(255,208,212,.66);--sv-card-brand:#F28D95;--sv-glass-brand:#FFB1B8;--sv-glass-edge:rgba(255,188,194,.74);}' +
      '#solver-answer-card.is-verified{--sv-card-rim:rgba(75,211,162,.44);--sv-glass-rim-a:rgba(178,246,222,.96);--sv-glass-rim-m:rgba(75,211,162,.28);--sv-glass-rim-b:rgba(184,244,222,.68);--sv-card-brand:#4BD3A2;--sv-glass-brand:#9BEFD0;--sv-glass-edge:rgba(178,246,222,.68);}' +
      '#solver-answer-card.is-text{--sv-card-main:#F4F6FD;}' +
      '[data-solver-glass="1"] #solver-answer-card{border:1px solid var(--sv-glass-edge);background:radial-gradient(90% 65% at 8% 0%,rgba(255,255,255,.25),transparent 44%) padding-box,radial-gradient(70% 55% at 94% 100%,rgba(255,255,255,.09),transparent 52%) padding-box,linear-gradient(180deg,rgba(44,44,49,.42) 0%,rgba(18,18,22,.56) 100%) padding-box;-webkit-backdrop-filter:blur(18px) brightness(.64) saturate(.94);backdrop-filter:blur(18px) brightness(.64) saturate(.94);box-shadow:0 0 0 1px rgba(0,0,0,.58),0 18px 42px rgba(0,0,0,.34),0 4px 12px rgba(0,0,0,.18),inset 0 1px 1px rgba(255,255,255,.52),inset 1px 0 1px rgba(255,255,255,.30),inset 0 -1px 1px rgba(255,255,255,.16);color:#FAFAFB;--sv-card-main:#FAFAFB;}' +
      '.solver-card-top{display:flex;align-items:center;gap:4px;min-height:26px;}' +
      '.solver-card-brand{width:12px;height:12px;flex:0 0 12px;display:flex;align-items:center;justify-content:center;color:var(--sv-card-brand);}' +
      '.solver-card-brand svg{width:12px;height:12px;display:block;}' +
      '.solver-card-sp{flex:1;min-width:4px;}' +
      '.solver-card-act{width:26px;height:26px;margin:0;padding:0;border-radius:50%;border:1px solid #2B3352;background:#1C2137;color:#B8C0DC;display:flex;align-items:center;justify-content:center;cursor:pointer;-webkit-appearance:none;appearance:none;transition:background .15s,color .15s,transform .12s;flex:0 0 26px;touch-action:manipulation;}' +
      '.solver-card-act svg{width:13px;height:13px;display:block;}' +
      '.solver-card-act:active{transform:scale(.92);background:#2A3152;color:#fff;}' +
      '.solver-answer-main{margin-top:2px;font:800 27px/1.06 -apple-system,"SF Pro Display","SF Pro Text",system-ui,sans-serif;letter-spacing:.005em;color:var(--sv-card-main);text-align:center;overflow-wrap:anywhere;word-break:break-word;}' +
      '#solver-answer-card.is-multi .solver-answer-main{font-size:21px;}' +
      '#solver-answer-card.is-long .solver-answer-main{font-size:19px;}' +
      '#solver-answer-card.is-text .solver-answer-main{font:700 14.5px/1.3 -apple-system,"SF Pro Text",system-ui,sans-serif;color:var(--sv-card-main);text-align:left;display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden;}' +
      '#solver-answer-card.is-error .solver-answer-main{font:600 13.5px/1.36 -apple-system,"SF Pro Text",system-ui,sans-serif;color:var(--sv-card-main);text-align:left;-webkit-line-clamp:8;}' +
      '.solver-answer-body{margin-top:3px;font:600 12px/1.28 -apple-system,"SF Pro Text",system-ui,sans-serif;color:var(--sv-body);text-align:center;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}' +
      '.solver-answer-explain{margin-top:5px;font:400 10.5px/1.38 -apple-system,"SF Pro Text",system-ui,sans-serif;color:var(--sv-muted);text-align:left;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;}' +
      '#solver-answer-card.is-rows{max-width:min(312px,calc(100vw - 22px));}' +
      '.solver-answer-rows{margin-top:4px;display:flex;flex-direction:column;gap:4px;text-align:left;}' +
      '.solver-answer-row{display:flex;align-items:baseline;gap:5px;font:600 12.5px/1.32 -apple-system,"SF Pro Text",system-ui,sans-serif;color:var(--sv-card-main);overflow-wrap:anywhere;word-break:break-word;}' +
      '.solver-answer-row-label{flex:0 0 auto;min-width:14px;font-weight:800;color:var(--sv-accent);}' +
      '.solver-answer-row-text{flex:1 1 auto;min-width:0;}' +
      '.solver-answer-verify{margin-top:7px;padding:5px 8px;border-radius:9px;border:1px solid rgba(75,211,162,.42);background:rgba(16,44,36,.72);color:#4BD3A2;font:600 11px/1.24 -apple-system,"SF Pro Text",system-ui,sans-serif;text-align:center;}' +
      '[data-solver-glass="1"] #solver-answer-card .solver-card-brand{color:var(--sv-glass-brand);text-shadow:0 1px 5px rgba(0,0,0,.35);}' +
      '[data-solver-glass="1"] #solver-answer-card .solver-answer-main,[data-solver-glass="1"] #solver-answer-card .solver-answer-body,[data-solver-glass="1"] #solver-answer-card .solver-answer-explain,[data-solver-glass="1"] #solver-answer-card .solver-answer-rows{text-shadow:0 1px 6px rgba(0,0,0,.36);}' +
      '[data-solver-glass="1"] #solver-answer-card .solver-answer-body{color:#EFEFF2;}' +
      '[data-solver-glass="1"] #solver-answer-card .solver-answer-explain{color:#D8D8DE;}' +
      '[data-solver-glass="1"] #solver-answer-card .solver-card-act{background:rgba(255,255,255,.16);border-color:rgba(255,255,255,.42);color:#fff;box-shadow:inset 0 1px 1px rgba(255,255,255,.30);}' +
      '[data-solver-glass="1"] #solver-answer-card .solver-card-act:active{background:rgba(255,255,255,.26);color:#fff;}' +
      '#solver-answer-card .solver-card-act.is-done{color:#5FE0B4;border-color:rgba(75,211,162,.58);}' +
      '[data-solver-glass="1"] #solver-answer-card .solver-answer-verify{border-color:rgba(150,235,204,.58);background:rgba(16,44,36,.48);color:#A8F2D8;text-shadow:0 1px 4px rgba(0,0,0,.3);}' +
      '[data-solver-ghost="1"] #solver-answer-card{opacity:.93;}' +
      /* bottom-sheet settings: compact and thumb-friendly */
      '#solver-settings-panel{position:fixed;left:6px;right:6px;bottom:calc(8px + env(safe-area-inset-bottom));margin:0 auto;width:auto;max-width:400px;max-height:74vh;max-height:min(74dvh,620px);overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;touch-action:pan-y;scrollbar-width:none;color:var(--sv-ink);border-radius:22px;padding:0 12px 10px;z-index:2147483647;background:linear-gradient(180deg,#161A2C 0%,#0E111D 100%);border:1px solid #2C3352;box-shadow:0 24px 60px rgba(0,0,0,.58),0 6px 18px rgba(0,0,0,.32),inset 0 1px 0 rgba(255,255,255,.06);animation:solverPanelIn .26s cubic-bezier(.2,.9,.25,1.08);}' +
      '[data-solver-glass="1"] #solver-settings-panel{border:1px solid rgba(255,255,255,.52);background:radial-gradient(90% 45% at 88% 0%,rgba(255,255,255,.16),transparent 55%) padding-box,radial-gradient(70% 40% at 8% 100%,rgba(255,255,255,.07),transparent 60%) padding-box,linear-gradient(165deg,rgba(36,36,41,.54) 0%,rgba(18,18,22,.66) 52%,rgba(10,10,12,.80) 100%) padding-box;-webkit-backdrop-filter:blur(16px) brightness(.62) saturate(.94);backdrop-filter:blur(16px) brightness(.62) saturate(.94);box-shadow:0 0 0 1px rgba(0,0,0,.55),0 24px 60px rgba(0,0,0,.42),0 6px 18px rgba(0,0,0,.22),inset 0 1px 1px rgba(255,255,255,.50),inset 1px 0 1px rgba(255,255,255,.26),inset 0 -1px 1px rgba(255,255,255,.14);--sv-body:#F0F2F8;--sv-muted:#E2E5EF;--sv-faint:#C4CADB;--sv-stroke:rgba(255,255,255,.14);--sv-stroke2:rgba(255,255,255,.24);--sv-card:rgba(14,14,17,.36);--sv-card2:rgba(12,12,15,.26);--sv-soft:rgba(255,255,255,.10);--sv-soft2:rgba(255,255,255,.15);--sv-input-bg:rgba(10,10,12,.40);text-shadow:0 1px 2px rgba(0,0,0,.35);}' +
      '#solver-settings-panel::-webkit-scrollbar{display:none;}' +
      '#solver-settings-panel button{font-family:inherit;-webkit-appearance:none;appearance:none;}' +
      '#solver-settings-panel a{color:var(--sv-accent);text-decoration:none;font-weight:600;}' +
      '#solver-settings-panel a:active{opacity:.72;}' +
      '.solver-head{display:flex;align-items:center;gap:8px;margin:0 -12px 5px;padding:9px 12px 8px;position:sticky;top:0;z-index:6;background:linear-gradient(180deg,#171B2D 0%,#121524 100%);border-bottom:1px solid var(--sv-stroke);border-radius:22px 22px 0 0;}' +
      '[data-solver-glass="1"] .solver-head{background:linear-gradient(180deg,rgba(24,24,28,.97) 0%,rgba(16,16,19,.95) 100%);-webkit-backdrop-filter:blur(10px) brightness(.72) saturate(.94);backdrop-filter:blur(10px) brightness(.72) saturate(.94);border-bottom-color:rgba(255,255,255,.14);box-shadow:inset 0 1px 0 rgba(255,255,255,.24);}' +
      '.solver-logo{width:28px;height:28px;border-radius:9px;flex:0 0 28px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(145deg,#2B2B34,#0A0A0F);border:1px solid #3A3A46;box-shadow:0 4px 10px rgba(0,0,0,.30),inset 0 1px 0 rgba(255,255,255,.12);}' +
      '.solver-logo svg{width:16px;height:16px;display:block;}' +
      '.solver-head-txt{min-width:0;flex:1;}' +
      '.solver-brand{font:800 15px/1.1 -apple-system,"SF Pro Display",system-ui,sans-serif;letter-spacing:-.2px;color:var(--sv-ink);}' +
      '.solver-sub{font:500 10px/1.2 system-ui,sans-serif;color:var(--sv-muted);margin-top:2px;}' +
      '.solver-ver{padding:3px 7px;border-radius:999px;background:var(--sv-accent-soft);border:1px solid var(--sv-stroke2);font:600 9px system-ui,sans-serif;color:var(--sv-accent);white-space:nowrap;}' +
      '.solver-close{width:28px;height:28px;border-radius:50%;border:1px solid var(--sv-stroke);background:var(--sv-soft);color:var(--sv-body);display:flex;align-items:center;justify-content:center;cursor:pointer;flex:0 0 28px;padding:0;margin-left:1px;transition:background .15s,transform .12s;}' +
      '.solver-close svg{width:13px;height:13px;display:block;}' +
      '.solver-close:active{transform:scale(.92);background:var(--sv-soft2);color:#fff;}' +
      '.solver-summary{display:flex;align-items:center;gap:7px;margin:0 0 2px;padding:6px 9px;border-radius:13px;background:var(--sv-card);border:1px solid var(--sv-stroke);box-shadow:inset 0 1px 0 rgba(255,255,255,.05);}' +
      '.solver-summary-dot{width:6px;height:6px;flex:0 0 6px;border-radius:50%;background:var(--sv-success);box-shadow:0 0 7px rgba(75,211,162,.55);}' +
      '.solver-summary.is-fallback .solver-summary-dot{background:var(--sv-warning);box-shadow:0 0 7px rgba(240,180,92,.45);}' +
      '.solver-summary-body{min-width:0;flex:1;}' +
      '.solver-summary-title{font:650 11.5px/1.2 system-ui,sans-serif;color:var(--sv-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
      '.solver-summary-sub{font:500 9.5px/1.25 system-ui,sans-serif;color:var(--sv-muted);margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
      '.solver-summary-badge{font:700 8px/1 system-ui,sans-serif;letter-spacing:.05em;text-transform:uppercase;padding:4px 6px;border-radius:999px;white-space:nowrap;border:1px solid rgba(75,211,162,.34);color:var(--sv-success);background:rgba(75,211,162,.10);}' +
      '.solver-summary-badge.is-fallback{border-color:rgba(240,180,92,.36);color:var(--sv-warning);background:rgba(240,180,92,.10);}' +
      '.solver-sec{display:flex;align-items:center;gap:6px;margin:10px 2px 5px;font:700 9.5px/1.2 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:var(--sv-muted);}' +
      '.solver-sec:before{content:"";width:4px;height:4px;border-radius:50%;background:linear-gradient(135deg,#5A5FEA,#C2A7FF);flex:0 0 4px;box-shadow:0 0 0 2px rgba(90,95,234,.13);}' +
      '.solver-sec:after{content:"";flex:1;height:1px;background:var(--sv-stroke);}' +
      '.solver-mini{margin:7px 2px 4px;font:700 9px/1.2 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--sv-muted);}' +
      '.solver-card{background:var(--sv-card);border:1px solid var(--sv-stroke);border-radius:13px;overflow:hidden;box-shadow:inset 0 1px 0 rgba(255,255,255,.05);}' +
      '.solver-providers{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;}' +
      '.solver-prov{position:relative;display:flex;align-items:center;gap:7px;padding:7px 8px;border-radius:12px;border:1px solid var(--sv-stroke);background:var(--sv-card);color:var(--sv-body);font:600 11.5px system-ui,sans-serif;text-align:left;cursor:pointer;box-shadow:inset 0 1px 0 rgba(255,255,255,.05);transition:background .16s,border-color .16s,box-shadow .16s,transform .12s;min-height:42px;min-width:0;}' +
      '.solver-prov:active{transform:scale(.97);}' +
      '.solver-prov-ico{width:24px;height:24px;border-radius:8px;flex:0 0 24px;display:flex;align-items:center;justify-content:center;background:var(--sv-accent-soft);color:var(--sv-accent2);}' +
      '.solver-prov-ico svg{width:14px;height:14px;display:block;}' +
      '.solver-prov-txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;line-height:1.15;}' +
      '.solver-prov-name{font:600 11.5px/1.2 system-ui,sans-serif;color:var(--sv-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.solver-prov-sub{font:500 8.5px/1.2 system-ui,sans-serif;color:var(--sv-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.solver-prov-check{width:13px;height:13px;flex:0 0 13px;color:var(--sv-accent);opacity:0;transition:opacity .16s;}' +
      '.solver-prov-check svg{width:13px;height:13px;display:block;}' +
      '.solver-prov.solver-chip-active{color:#fff;border-color:rgba(164,171,255,.64);background:linear-gradient(135deg,rgba(90,95,234,.34),rgba(139,92,246,.18));box-shadow:0 5px 14px rgba(90,95,234,.16),inset 0 1px 0 rgba(255,255,255,.12);}' +
      '.solver-prov.solver-chip-active .solver-prov-name{color:#fff;}' +
      '.solver-prov.solver-chip-active .solver-prov-sub{color:#D6D9FF;}' +
      '.solver-prov.solver-chip-active .solver-prov-check{opacity:1;}' +
      '.solver-models{display:flex;flex-direction:column;gap:5px;margin:0 0 1px;}' +
      '.solver-model-item{display:flex;flex-direction:column;}' +
      '.solver-model{display:flex;align-items:center;gap:7px;width:100%;padding:7px 9px;border-radius:11px;border:1px solid var(--sv-stroke);background:var(--sv-card);color:var(--sv-body);text-align:left;cursor:pointer;transition:background .16s,border-color .16s,box-shadow .16s,transform .12s;}' +
      '.solver-model:active{transform:scale(.985);}' +
      '.solver-model-txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;line-height:1.2;}' +
      '.solver-model-name{font:650 11.5px/1.22 system-ui,sans-serif;color:var(--sv-ink);}' +
      '.solver-model-note{font:500 9.5px/1.28 system-ui,sans-serif;color:var(--sv-muted);}' +
      '.solver-model-free{font:700 7.5px/1 system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase;padding:3px 5px;border-radius:999px;border:1px solid rgba(75,211,162,.28);color:var(--sv-success);background:rgba(75,211,162,.09);white-space:nowrap;flex:0 0 auto;}' +
      '.solver-model.solver-chip-active{border-color:rgba(164,171,255,.64);background:linear-gradient(135deg,rgba(90,95,234,.30),rgba(139,92,246,.16));box-shadow:0 5px 14px rgba(90,95,234,.15),inset 0 1px 0 rgba(255,255,255,.12);}' +
      '.solver-model.solver-chip-active .solver-model-name{color:#fff;}' +
      '.solver-model-more{align-self:flex-start;margin:0 0 0 2px;padding:2px 4px 3px;border:none;background:none;color:var(--sv-accent);font:600 10px/1.25 system-ui,sans-serif;cursor:pointer;}' +
      '.solver-model-more:active{opacity:.6;}' +
      '.solver-model-details{margin:0 2px 3px;padding:6px 8px;border-radius:9px;border:1px solid var(--sv-stroke);background:var(--sv-card2);}' +
      '.solver-model-details-text{font:500 10px/1.4 system-ui,sans-serif;color:var(--sv-body);}' +
      '.solver-model-meta{margin-top:4px;font:500 9.5px/1.32 system-ui,sans-serif;color:var(--sv-muted);}' +
      '.solver-limits{padding:0 9px 7px;}' +
      '.solver-limit-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid var(--sv-stroke);font:500 10px/1.28 system-ui,sans-serif;color:var(--sv-muted);}' +
      '.solver-limit-row:last-of-type{border-bottom:none;}' +
      '.solver-limit-row b{font:650 10.5px/1.28 system-ui,sans-serif;color:var(--sv-ink);text-align:right;overflow-wrap:anywhere;}' +
      '.solver-limit-msg{margin:5px 0 0;padding:6px 8px;border-radius:9px;border:1px solid rgba(240,180,92,.32);background:rgba(240,180,92,.09);font:600 10px/1.35 system-ui,sans-serif;color:var(--sv-warning);}' +
      '.solver-limit-note{margin:4px 0 0;font:500 9.5px/1.36 system-ui,sans-serif;color:var(--sv-muted);}' +
      '#solver-limit-refresh{margin-top:6px;width:100%;justify-content:center;padding:6px 8px;font-size:10px;}' +
      '.solver-note{margin:5px 2px 0;font:500 9.5px/1.38 system-ui,sans-serif;color:var(--sv-muted);}' +
      '.solver-field{padding:8px 10px 9px;}' +
      '.solver-field + .solver-field{border-top:1px solid var(--sv-stroke);}' +
      '.solver-field label{display:block;font:600 9px system-ui,sans-serif;letter-spacing:.07em;text-transform:uppercase;color:var(--sv-muted);margin-bottom:5px;}' +
      '#solver-settings-panel input{width:100%;padding:8px 9px;border-radius:10px;border:1px solid var(--sv-stroke2);background:var(--sv-input-bg);color:var(--sv-ink);text-shadow:none;font:16px system-ui,sans-serif;outline:none;-webkit-appearance:none;appearance:none;transition:border-color .15s,box-shadow .15s;}' +
      '#solver-settings-panel input::placeholder{color:var(--sv-faint);opacity:.85;}' +
      '#solver-settings-panel input:focus{border-color:rgba(164,171,255,.76);box-shadow:0 0 0 3px rgba(139,92,246,.18);}' +
      '.solver-key-row{display:flex;align-items:center;gap:6px;}' +
      '#solver-settings-panel .solver-key-row input{flex:1;width:auto;min-width:0;}' +
      '.solver-keys{padding:2px 9px;margin-bottom:5px;}' +
      '.solver-keys:empty{display:none;}' +
      '.solver-key-empty{padding:7px 0;font:500 10px/1.3 system-ui,sans-serif;color:var(--sv-muted);}' +
      '.solver-key-item{display:flex;align-items:center;gap:7px;padding:6px 0;border-bottom:1px solid var(--sv-stroke);}' +
      '.solver-key-item:last-child{border-bottom:none;}' +
      '.solver-key-item-txt{flex:1;min-width:0;font:600 10.5px/1.28 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--sv-body);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
      '.solver-key-remove{border:none;background:none;color:var(--sv-danger);font:600 10px/1.25 system-ui,sans-serif;padding:4px 2px;cursor:pointer;flex:0 0 auto;}' +
      '.solver-key-remove:active{opacity:.6;}' +
      '.solver-key-eye{width:34px;height:34px;border-radius:10px;border:1px solid var(--sv-stroke2);background:var(--sv-card2);color:var(--sv-muted);display:flex;align-items:center;justify-content:center;flex:0 0 34px;padding:0;cursor:pointer;transition:background .15s,color .15s;}' +
      '.solver-key-eye svg{width:15px;height:15px;display:block;}' +
      '.solver-key-eye:active{background:var(--sv-soft2);color:#fff;}' +
      '.solver-key-state{display:flex;align-items:center;gap:6px;margin:6px 2px 0;font:500 10px/1.32 system-ui,sans-serif;color:var(--sv-muted);}' +
      '.solver-key-state-dot{width:6px;height:6px;border-radius:50%;flex:0 0 6px;background:var(--sv-warning);box-shadow:0 0 6px rgba(240,180,92,.40);}' +
      '.solver-key-state.is-saved{color:#9FE8CC;}' +
      '.solver-key-state.is-saved .solver-key-state-dot{background:var(--sv-success);box-shadow:0 0 6px rgba(75,211,162,.50);}' +
      '.solver-key-state.is-dirty{color:var(--sv-warning);}' +
      '.solver-key-state.is-dirty .solver-key-state-dot{background:var(--sv-warning);box-shadow:0 0 6px rgba(240,180,92,.50);}' +
      '.solver-key-state.is-empty{color:var(--sv-muted);}' +
      '.solver-row{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;background:transparent;border:none;color:var(--sv-body);font:600 12px system-ui,sans-serif;text-align:left;cursor:pointer;transition:background .15s;margin:0;}' +
      '.solver-row:active{background:rgba(255,255,255,.06);}' +
      '.solver-ico{width:24px;height:24px;border-radius:8px;flex:0 0 24px;display:flex;align-items:center;justify-content:center;background:var(--sv-accent-soft);color:var(--sv-accent2);}' +
      '.solver-ico svg{width:14px;height:14px;display:block;}' +
      '.solver-row-txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;text-align:left;}' +
      '.solver-row-title{font:600 12px/1.22 system-ui,sans-serif;color:var(--sv-ink);}' +
      '.solver-row-sub{font:500 9.5px/1.26 system-ui,sans-serif;color:var(--sv-muted);}' +
      '#solver-ghost-state{margin-left:auto;font:600 10.5px system-ui,sans-serif;color:var(--sv-muted);white-space:nowrap;}' +
      '.solver-chev{width:14px;height:14px;color:var(--sv-faint);display:flex;align-items:center;justify-content:center;flex:0 0 14px;}' +
      '.solver-chev svg{width:13px;height:13px;display:block;}' +
      '.solver-toggle-row{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;background:transparent;border:none;color:var(--sv-body);font:500 12px system-ui,sans-serif;text-align:left;cursor:pointer;margin:0;transition:background .15s;}' +
      '.solver-row + .solver-row,.solver-toggle-row + .solver-toggle-row,.solver-row + .solver-toggle-row,.solver-toggle-row + .solver-row{border-top:1px solid var(--sv-stroke);}' +
      '.solver-row:active,.solver-toggle-row:active{background:rgba(255,255,255,.06);}' +
      '.solver-switch{margin-left:auto;width:38px;height:22px;border-radius:999px;background:var(--sv-soft2);position:relative;flex:0 0 38px;transition:background .2s;box-shadow:inset 0 1px 2px rgba(0,0,0,.30);}' +
      '.solver-switch-knob{position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.36);transition:transform .22s cubic-bezier(.3,1.2,.4,1);}' +
      '.solver-toggle-row.solver-chip-active .solver-switch{background:linear-gradient(135deg,#5A5FEA,#8B5CF6);}' +
      '.solver-toggle-row.solver-chip-active .solver-switch-knob{transform:translateX(16px);}' +
      '.solver-seg{display:flex;background:var(--sv-card2);border:1px solid var(--sv-stroke);border-radius:11px;padding:2px;gap:2px;}' +
      '.solver-seg-btn{flex:1;padding:6px 0;border-radius:9px;border:none;background:transparent;color:var(--sv-muted);font:600 11px system-ui,sans-serif;cursor:pointer;transition:all .18s;margin:0;min-height:29px;}' +
      '.solver-seg-btn.solver-chip-active{background:linear-gradient(135deg,#5A5FEA,#7C5CE6);color:#fff;box-shadow:0 3px 10px rgba(90,95,234,.28),inset 0 1px 0 rgba(255,255,255,.20);}' +
      '#solver-thinking-hint{margin:5px 2px 0;font:500 9.5px/1.36 system-ui,sans-serif;color:var(--sv-muted);}' +
      '.solver-back{width:30px;height:30px;border-radius:50%;border:1px solid var(--sv-stroke);background:var(--sv-soft);color:var(--sv-ink);display:flex;align-items:center;justify-content:center;cursor:pointer;flex:0 0 30px;padding:0;}' +
      '.solver-back svg{width:15px;height:15px;display:block;}' +
      '.solver-back:active{transform:scale(.93);}' +
      '.solver-viewhead{display:flex;align-items:center;gap:8px;margin:0 -12px 4px;padding:9px 12px 8px;position:sticky;top:0;z-index:6;background:linear-gradient(180deg,#171B2D 0%,#121524 100%);border-bottom:1px solid var(--sv-stroke);border-radius:22px 22px 0 0;}' +
      '[data-solver-glass="1"] .solver-viewhead{background:linear-gradient(180deg,rgba(24,24,28,.97) 0%,rgba(16,16,19,.95) 100%);-webkit-backdrop-filter:blur(10px) brightness(.72) saturate(.94);backdrop-filter:blur(10px) brightness(.72) saturate(.94);border-bottom-color:rgba(255,255,255,.14);box-shadow:inset 0 1px 0 rgba(255,255,255,.24);}' +
      '.solver-viewhead .solver-close{margin-left:auto;}' +
      '.solver-viewtitle{font:800 14px/1.1 -apple-system,"SF Pro Display",system-ui,sans-serif;color:var(--sv-ink);}' +
      '.solver-viewsub{font:500 10px/1.2 system-ui,sans-serif;color:var(--sv-muted);margin-top:2px;}' +
      '.solver-ghost-hero{display:flex;align-items:center;gap:9px;margin-top:8px;padding:8px 10px;border-radius:13px;background:var(--sv-card);border:1px solid var(--sv-stroke);box-shadow:inset 0 1px 0 rgba(255,255,255,.05);}' +
      '.solver-ghost-preview{width:36px;height:36px;border-radius:11px;flex:0 0 36px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(145deg,#2B2B34,#0A0A0F);border:1px solid #3A3A46;box-shadow:0 5px 12px rgba(0,0,0,.30),inset 0 1px 0 rgba(255,255,255,.12);}' +
      '.solver-ghost-preview svg{width:20px;height:20px;display:block;}' +
      '.solver-ghost-hero-t{font:700 11.5px/1.24 system-ui,sans-serif;color:var(--sv-ink);}' +
      '.solver-ghost-hero-d{font:500 10px/1.36 system-ui,sans-serif;color:var(--sv-muted);margin-top:2px;}' +
      '.solver-actions{position:sticky;bottom:-10px;z-index:5;display:flex;gap:6px;margin:10px -12px -10px;padding:8px 12px 10px;background:linear-gradient(180deg,rgba(14,17,29,0) 0%,rgba(14,17,29,.92) 34%,rgba(14,17,29,.99) 100%);border-radius:0 0 22px 22px;}' +
      '[data-solver-glass="1"] .solver-actions{background:linear-gradient(180deg,rgba(14,14,16,0) 0%,rgba(14,14,16,.94) 32%,rgba(14,14,16,.99) 100%);}' +
      '.solver-primary{flex:1.2;display:flex;align-items:center;justify-content:center;gap:5px;padding:9px 8px;border-radius:11px;border:none;background:linear-gradient(135deg,#5A5FEA,#8B5CF6);color:#fff;font:700 13px system-ui,sans-serif;box-shadow:0 6px 16px rgba(90,95,234,.28),inset 0 1px 0 rgba(255,255,255,.22);cursor:pointer;transition:transform .15s;}' +
      '.solver-primary svg{width:15px;height:15px;display:block;}' +
      '.solver-primary:active{transform:scale(.97);}' +
      '.solver-secondary{flex:1;display:flex;align-items:center;justify-content:center;gap:5px;padding:9px 6px;border-radius:11px;border:1px solid var(--sv-stroke2);background:var(--sv-card);color:var(--sv-body);font:600 11.5px system-ui,sans-serif;cursor:pointer;transition:transform .15s;}' +
      '.solver-secondary svg{width:14px;height:14px;display:block;flex:0 0 14px;}' +
      '.solver-secondary:active{transform:scale(.97);}' +
      '@media (max-width:350px){#solver-settings-panel{left:4px;right:4px;bottom:calc(6px + env(safe-area-inset-bottom));padding:0 10px 9px;max-height:76vh;max-height:min(78dvh,560px);}.solver-head,.solver-viewhead{margin-left:-10px;margin-right:-10px;padding-left:10px;padding-right:10px;}.solver-actions{margin-left:-10px;margin-right:-10px;margin-bottom:-9px;padding-left:10px;padding-right:10px;padding-bottom:9px;}.solver-prov{padding:6px 7px;gap:6px;min-height:40px;}.solver-prov-ico{width:22px;height:22px;flex-basis:22px;}.solver-prov-name{font-size:11px;}.solver-prov-sub{font-size:8px;}.solver-seg-btn{font-size:10.5px;}}' +
      /* toast + blocked notice */
      '#solver-toast{position:fixed;left:50%;bottom:calc(98px + env(safe-area-inset-bottom));transform:translateX(-50%);display:flex;align-items:center;gap:7px;max-width:calc(100vw - 24px);padding:8px 13px 8px 10px;border-radius:999px;background:linear-gradient(160deg,#1C2137,#111421);border:1px solid #343B5D;box-shadow:0 14px 34px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.07);color:#F4F6FD;font:600 12px/1.3 system-ui,sans-serif;z-index:2147483647;animation:solverToastIn .22s cubic-bezier(.2,.9,.25,1.1);pointer-events:none;}' +
      '[data-solver-panel="1"] #solver-toast{bottom:auto;top:calc(12px + env(safe-area-inset-top));}' +
      '[data-solver-glass="1"] #solver-toast{border:1px solid rgba(255,255,255,.54);background:radial-gradient(90% 80% at 15% 0%,rgba(255,255,255,.18),transparent 50%) padding-box,linear-gradient(160deg,rgba(42,42,47,.44) 0%,rgba(18,18,22,.58) 100%) padding-box;-webkit-backdrop-filter:blur(14px) brightness(.64) saturate(.94);backdrop-filter:blur(14px) brightness(.64) saturate(.94);box-shadow:0 0 0 1px rgba(0,0,0,.50),0 14px 34px rgba(0,0,0,.34),inset 0 1px 1px rgba(255,255,255,.46);}' +
      '#solver-toast.solver-toast-error{border-color:rgba(242,141,149,.55);background:linear-gradient(160deg,#2B1820,#150F14);}' +
      '[data-solver-glass="1"] #solver-toast.solver-toast-error{border:1px solid rgba(255,190,196,.72);background:radial-gradient(90% 80% at 15% 0%,rgba(255,255,255,.14),transparent 50%) padding-box,linear-gradient(160deg,rgba(48,26,34,.50) 0%,rgba(22,15,20,.66) 100%) padding-box;-webkit-backdrop-filter:blur(14px) brightness(.64) saturate(.94);backdrop-filter:blur(14px) brightness(.64) saturate(.94);}' +
      '#solver-toast>span:last-child{overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;text-align:left;overflow-wrap:anywhere;}' +
      '.solver-toast-dot{width:7px;height:7px;border-radius:50%;background:#4BD3A2;flex:0 0 7px;box-shadow:0 0 7px rgba(75,211,162,.55);}' +
      '#solver-toast.solver-toast-error .solver-toast-dot{background:#F28D95;box-shadow:0 0 7px rgba(242,141,149,.55);}' +
      '#solver-blocked-notice{position:fixed;left:50%;bottom:calc(100px + env(safe-area-inset-bottom));transform:translateX(-50%);width:min(340px,calc(100vw - 24px));padding:13px 14px 11px;border-radius:20px;z-index:2147483647;background:radial-gradient(120% 80% at 100% 0%,rgba(242,141,149,.14),transparent 55%),linear-gradient(165deg,#261820 0%,#120E13 100%);border:1px solid rgba(242,141,149,.48);box-shadow:0 22px 54px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.14);color:#fff;animation:solverToastIn .24s cubic-bezier(.2,.9,.25,1.1);}' +
      '[data-solver-glass="1"] #solver-blocked-notice{border:1px solid rgba(255,190,196,.68);background:radial-gradient(120% 80% at 100% 0%,rgba(255,188,194,.13),transparent 55%) padding-box,linear-gradient(165deg,rgba(46,28,34,.52) 0%,rgba(20,15,18,.66) 100%) padding-box;-webkit-backdrop-filter:blur(16px) brightness(.64) saturate(.94);backdrop-filter:blur(16px) brightness(.64) saturate(.94);box-shadow:0 0 0 1px rgba(0,0,0,.52),0 22px 54px rgba(0,0,0,.44),inset 0 1px 1px rgba(255,255,255,.44),inset 1px 0 1px rgba(255,255,255,.22);}' +
      '#solver-blocked-notice .solver-blocked-head{display:flex;align-items:center;gap:10px;margin-bottom:7px;}' +
      '#solver-blocked-notice .solver-blocked-ico{width:32px;height:32px;border-radius:10px;flex:0 0 32px;display:flex;align-items:center;justify-content:center;background:rgba(242,141,149,.18);border:1px solid rgba(242,141,149,.34);color:#F28D95;}' +
      '#solver-blocked-notice .solver-blocked-ico svg{width:18px;height:18px;display:block;}' +
      '#solver-blocked-notice .solver-blocked-title{font:800 14px/1.15 -apple-system,"SF Pro Display",system-ui,sans-serif;color:#F4F6FD;}' +
      '#solver-blocked-notice .solver-blocked-sub{font:700 9.5px/1.2 system-ui,sans-serif;letter-spacing:.11em;text-transform:uppercase;color:#F28D95;margin-top:2px;}' +
      '#solver-blocked-notice .solver-blocked-text{font:500 12.5px/1.42 system-ui,sans-serif;color:#F4E8EA;white-space:pre-line;overflow-wrap:anywhere;}' +
      '#solver-blocked-notice .solver-blocked-later{display:block;width:100%;margin-top:10px;padding:9px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.20);background:rgba(255,255,255,.10);color:#F4F6FD;font:700 12.5px system-ui,sans-serif;cursor:pointer;text-align:center;-webkit-appearance:none;appearance:none;transition:transform .12s,background .12s;}' +
      '#solver-blocked-notice .solver-blocked-later:active{transform:scale(.98);background:rgba(255,255,255,.16);}' +
      '#solver-blocked-notice .solver-blocked-hint{margin-top:6px;font:500 9.5px system-ui,sans-serif;color:#C7CCDE;text-align:center;}' +
      '#solver-snow{position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483640;display:block;}' +
      '@keyframes solverPanelIn{from{opacity:0;transform:translateY(18px) scale(.985);}to{opacity:1;transform:none;}}' +
      '@keyframes solverCardIn{from{opacity:0;transform:translate(-50%,-8px) scale(.96);}to{opacity:1;transform:translate(-50%,0) scale(1);}}' +
      '@keyframes solverSpin{to{transform:rotate(360deg);}}' +
      '@keyframes solverPulse{0%,100%{transform:scale(1);}50%{transform:scale(.96);}}' +
      '@keyframes solverCopyFlash{0%{opacity:.85;transform:scale(.92);}100%{opacity:0;transform:scale(1.06);}}' +
      '@keyframes solverToastIn{from{opacity:0;transform:translate(-50%,10px) scale(.96);}to{opacity:1;transform:translate(-50%,0) scale(1);}}';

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
    ['pointerdown', 'mousedown', 'touchstart'].forEach(function (ev) {
      btn.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
    });

    var pressTimer = null;
    var longPressed = false;
    var draggedMoved = false;
    var dragStart = null;
    var lastTapAt = 0, lastTapX = 0, lastTapY = 0;
    var singleTapTimer = null;

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      e.preventDefault();
      if (longPressed) { longPressed = false; return; }
      if (draggedMoved) { draggedMoved = false; return; }
      var now = Date.now();
      if (doubleTapHideOn()) {
        var tx = typeof e.clientX === 'number' ? e.clientX : 0;
        var ty = typeof e.clientY === 'number' ? e.clientY : 0;
        var closeInTime = lastTapAt && (now - lastTapAt) <= 330;
        var closeInSpace = Math.abs(tx - lastTapX) <= 32 && Math.abs(ty - lastTapY) <= 32;
        if (closeInTime && closeInSpace) {
          lastTapAt = 0;
          if (singleTapTimer) { clearTimeout(singleTapTimer); singleTapTimer = null; }
          toggleDimmed();
          return;
        }
        lastTapAt = now;
        lastTapX = tx;
        lastTapY = ty;
        if (singleTapTimer) clearTimeout(singleTapTimer);
        singleTapTimer = setTimeout(function () {
          singleTapTimer = null;
          lastTapAt = 0;
          solve();
        }, 280);
      } else {
        solve();
      }
    });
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
      if (pressTimer) clearTimeout(pressTimer);
      pressTimer = setTimeout(function () {
        if (draggedMoved) return;
        longPressed = true;
        pressTimer = null;
        if (singleTapTimer) { clearTimeout(singleTapTimer); singleTapTimer = null; }
        lastTapAt = 0;
        if (copyAnswerOnLongPress()) {
          if (lastAnswerText) copyLastAnswer();
          else if (!ghostHideToast()) showToast('Ще немає відповіді для копіювання', 2500, true);
        } else {
          toggleGhost();
        }
      }, 650);
    });
    btn.addEventListener('pointermove', function (e) {
      if (!dragStart) return;
      var dx = e.clientX - dragStart.x;
      var dy = e.clientY - dragStart.y;
      if (!draggedMoved && Math.max(Math.abs(dx), Math.abs(dy)) > 8) {
        draggedMoved = true;
        if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
        if (singleTapTimer) { clearTimeout(singleTapTimer); singleTapTimer = null; }
        lastTapAt = 0;
      }
      if (!draggedMoved) return;
      var nr = Math.max(8, Math.min(window.innerWidth - 60, dragStart.right - dx));
      var nb = Math.max(8, Math.min(window.innerHeight - 60, dragStart.bottom - dy));
      btn.style.right = nr + 'px';
      btn.style.bottom = nb + 'px';
      dragStart.curRight = nr;
      dragStart.curBottom = nb;
      var gearEl = document.getElementById('solver-gear-btn');
      if (gearEl) {
        gearEl.style.right = (nr + 8) + 'px';
        gearEl.style.bottom = gearBottomOffset(nb) + 'px';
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
        '<div class="solver-head-txt"><div class="solver-brand">Solver</div><div class="solver-sub" id="solver-panel-title">Налаштування</div></div>' +
        '<span class="solver-ver">v' + SCRIPT_VERSION + '</span>' +
        '<button type="button" class="solver-close" data-close-panel="1" aria-label="Закрити налаштування">' + ICON.close + '</button>' +
      '</div>' +
      '<div id="solver-main-view">' +
        '<div class="solver-summary" id="solver-summary">' +
          '<span class="solver-summary-dot"></span>' +
          '<div class="solver-summary-body">' +
            '<div class="solver-summary-title" id="solver-summary-title">Google Gemini · gemini-3.5-flash-lite</div>' +
            '<div class="solver-summary-sub" id="solver-summary-sub">Додайте ключ · 10 с · Стандарт</div>' +
          '</div>' +
          '<span class="solver-summary-badge is-fallback" id="solver-summary-badge">Ключ</span>' +
        '</div>' +
        '<div class="solver-sec">Підключення</div>' +
        '<div class="solver-providers">' +
          '<button type="button" data-provider="gemini" class="solver-prov"><span class="solver-prov-ico">' + ICON.spark + '</span><span class="solver-prov-txt"><span class="solver-prov-name">Gemini</span><span class="solver-prov-sub">≈30/день</span></span><span class="solver-prov-check">' + ICON.check + '</span></button>' +
          '<button type="button" data-provider="groq" class="solver-prov"><span class="solver-prov-ico">' + ICON.wave + '</span><span class="solver-prov-txt"><span class="solver-prov-name">Groq</span><span class="solver-prov-sub">≈40–60/день</span></span><span class="solver-prov-check">' + ICON.check + '</span></button>' +
          '<button type="button" data-provider="openrouter" class="solver-prov"><span class="solver-prov-ico">' + ICON.cloud + '</span><span class="solver-prov-txt"><span class="solver-prov-name">OpenRouter</span><span class="solver-prov-sub">≈25–50/день</span></span><span class="solver-prov-check">' + ICON.check + '</span></button>' +
          '<button type="button" data-provider="custom" class="solver-prov"><span class="solver-prov-ico">' + ICON.code + '</span><span class="solver-prov-txt"><span class="solver-prov-name">Інший</span><span class="solver-prov-sub">свій API</span></span><span class="solver-prov-check">' + ICON.check + '</span></button>' +
        '</div>' +
        '<div class="solver-sec" id="solver-model-sec">Модель</div>' +
        '<div class="solver-models" id="solver-model-chips"></div>' +
        '<div class="solver-sec" id="solver-limits-sec">Ліміти й витрата</div>' +
        '<div class="solver-card solver-limits" id="solver-limits">' +
          '<div class="solver-limit-row"><span>Модель</span><b id="solver-limit-model">—</b></div>' +
          '<div class="solver-limit-row"><span>Оцінка ліміту</span><b id="solver-limit-cap">—</b></div>' +
          '<div class="solver-limit-row"><span>Витрата на питання</span><b id="solver-limit-tokens">—</b></div>' +
          '<div class="solver-limit-row"><span>Сьогодні з цього пристрою</span><b id="solver-limit-today">0 запитів</b></div>' +
          '<div class="solver-limit-row" id="solver-limit-live-row" style="display:none"><span>OpenRouter зараз</span><b id="solver-limit-live">—</b></div>' +
          '<div class="solver-limit-msg" id="solver-limit-pause" style="display:none"></div>' +
          '<div class="solver-limit-note" id="solver-limit-shared"></div>' +
          '<div class="solver-limit-note" id="solver-limit-reset"></div>' +
          '<div class="solver-limit-note" id="solver-limit-note"></div>' +
          '<button type="button" id="solver-limit-refresh" class="solver-secondary" style="display:none">Оновити залишок OpenRouter</button>' +
        '</div>' +
        '<div id="solver-connection">' +
          '<div class="solver-sec">API-ключ</div>' +
          '<div class="solver-card solver-keys" id="solver-keys-list"></div>' +
          '<div class="solver-card">' +
            '<div class="solver-field" id="solver-model-field" style="display:none"><label>ID моделі</label><input id="solver-custom-model" type="text" placeholder="напр. gpt-4o-mini" autocapitalize="off" autocorrect="off" spellcheck="false"></div>' +
            '<div class="solver-field" id="solver-url-field" style="display:none"><label>Base URL провайдера</label><input id="solver-custom-url" type="text" placeholder="https://api.example.com/v1" autocapitalize="off" autocorrect="off" spellcheck="false"></div>' +
            '<div class="solver-field"><label id="solver-key-label">Ключ провайдера</label><div class="solver-key-row"><input id="solver-or-key-input" type="password" placeholder="Вставте ключ; можна кілька через новий рядок або кому" autocapitalize="off" autocorrect="off" spellcheck="false"><button type="button" id="solver-key-eye" class="solver-key-eye" aria-label="Показати ключ">' + ICON.eye + '</button></div></div>' +
          '</div>' +
          '<div class="solver-key-state" id="solver-key-state"><span class="solver-key-state-dot"></span><span id="solver-key-state-text">Ключ не вказано — без нього Solver не відповідатиме</span></div>' +
          '<div class="solver-note" id="solver-key-link-row" style="display:none"><a id="solver-key-link" href="#" target="_blank" rel="noopener">Де взяти ключ</a></div>' +
          '<div class="solver-note" id="solver-connection-note">Ключі зберігаються лише на цьому пристрої; запити йдуть напряму до провайдера.</div>' +
        '</div>' +
        '<div class="solver-sec">Пошук (Exa)</div>' +
        '<div class="solver-card">' +
          '<div class="solver-field"><label>Ключ Exa (необов’язково)</label><div class="solver-key-row"><input id="solver-exa-key-input" type="password" placeholder="Вставте ключ Exa; у пошук іде лише текст питання" autocapitalize="off" autocorrect="off" spellcheck="false"><button type="button" id="solver-exa-key-eye" class="solver-key-eye" aria-label="Показати ключ Exa">' + ICON.eye + '</button></div></div>' +
          '<button type="button" data-exa-auto="1" class="solver-toggle-row"><span class="solver-row-txt"><span class="solver-row-title">Використовувати Exa</span><span class="solver-row-sub">Другий запит до моделі; вимкнення зберігає ключ</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
        '</div>' +
        '<div class="solver-key-state" id="solver-exa-state"><span class="solver-key-state-dot"></span><span id="solver-exa-state-text" style="flex:1">Ключ Exa не додано</span><button type="button" id="solver-exa-clear" class="solver-key-remove" style="display:none">Видалити</button></div>' +
        '<div class="solver-note">Exa лише перевіряє відповідь за текстом питання; ключ зберігається на пристрої. Starter: $10 кредитів/міс (не накопичуються) ≈ 1 400 пошуків auto/міс (≈45/день); перевірка додає другий запит до моделі.</div>' +
        '<div class="solver-sec">Вигляд і відповідь</div>' +
        '<div class="solver-card">' +
          '<button type="button" data-effect="glass" class="solver-toggle-row"><span class="solver-ico">' + ICON.spark + '</span><span class="solver-row-txt"><span class="solver-row-title">Рідке скло</span><span class="solver-row-sub">Прозорий блюр і світлі блиски по краях</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
          '<button type="button" data-effect="snow" class="solver-toggle-row"><span class="solver-ico">' + ICON.snow + '</span><span class="solver-row-txt"><span class="solver-row-title">Сніг</span><span class="solver-row-sub">Легкі сніжинки, не заважають дотикам</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
        '</div>' +
        '<div class="solver-mini">Автоприховування</div>' +
        '<div class="solver-seg">' +
          '<button type="button" data-autohide="5" class="solver-seg-btn">5 с</button>' +
          '<button type="button" data-autohide="10" class="solver-seg-btn">10 с</button>' +
          '<button type="button" data-autohide="15" class="solver-seg-btn">15 с</button>' +
          '<button type="button" data-autohide="0" class="solver-seg-btn">Назавжди</button>' +
        '</div>' +
        '<div class="solver-note" id="solver-autohide-hint">Відповідь не зникає сама — закрийте її хрестиком. Можна вибрати автоприховування через 5, 10 або 15 с.</div>' +
        '<div class="solver-card" style="margin-top:6px">' +
          '<button type="button" data-behavior="explain" class="solver-toggle-row"><span class="solver-row-txt"><span class="solver-row-title">Коротке пояснення</span><span class="solver-row-sub">Показувати пояснення під відповіддю</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
        '</div>' +
        '<div class="solver-mini">Глибина аналізу</div>' +
        '<div class="solver-seg">' +
          '<button type="button" data-thinking="fast" class="solver-seg-btn">Швидкий</button>' +
          '<button type="button" data-thinking="standard" class="solver-seg-btn">Стандарт</button>' +
          '<button type="button" data-thinking="deep" class="solver-seg-btn">Глибокий</button>' +
        '</div>' +
        '<div id="solver-thinking-hint">Баланс швидкості й точності — на щодень.</div>' +
        '<div class="solver-sec">Поведінка</div>' +
        '<div class="solver-card">' +
          '<button type="button" data-behavior="doubletap" class="solver-toggle-row"><span class="solver-row-txt"><span class="solver-row-title">Приховування кнопки</span><span class="solver-row-sub">2 рази — приховати, ще 2 — повернути</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
          '<button type="button" data-behavior="copy" class="solver-toggle-row"><span class="solver-row-txt"><span class="solver-row-title">Копіювати відповідь</span><span class="solver-row-sub">Довге натискання на кнопку копіює останню відповідь</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
          '<button type="button" data-open-ghost="1" class="solver-row"><span class="solver-ico">' + ICON.ghost + '</span><span class="solver-row-txt"><span class="solver-row-title">Ghost Mode</span><span class="solver-row-sub">Непомітна кнопка та відповідь</span></span><span id="solver-ghost-state">Вимк.</span><span class="solver-chev">' + ICON.chev + '</span></button>' +
        '</div>' +
        '<div class="solver-actions" id="solver-actions">' +
          '<button id="solver-save-key" type="button" class="solver-primary">' + ICON.check + '<span id="solver-save-label">Зберегти</span></button>' +
          '<button id="solver-delete-key" type="button" class="solver-secondary" style="display:none" aria-label="Видалити всі ключі">' + ICON.trash + '<span>Видалити всі</span></button>' +
        '</div>' +
      '</div>' +
      '<div id="solver-ghost-view" style="display:none">' +
        '<div class="solver-viewhead">' +
          '<button type="button" data-ghost-back="1" class="solver-back" aria-label="Назад">' + ICON.back + '</button>' +
          '<div><div class="solver-viewtitle">Ghost Mode</div><div class="solver-viewsub">Непомітний режим для тестів</div></div>' +
          '<button type="button" class="solver-close" data-close-panel="1" aria-label="Закрити налаштування">' + ICON.close + '</button>' +
        '</div>' +
        '<div class="solver-ghost-hero">' +
          '<div class="solver-ghost-preview">' + ICON.spark + '</div>' +
          '<div><div class="solver-ghost-hero-t">Відповідь видно, навіть коли кнопка майже невидима</div><div class="solver-ghost-hero-d">Кнопка ховається на звичайній прозорості, під час роботи стає помітнішою, а відповідь показується в окремій картці.</div></div>' +
        '</div>' +
        '<div class="solver-mini">Приховати зайве</div>' +
        '<div class="solver-card">' +
          '<button type="button" data-ghost-toggle="on" class="solver-toggle-row"><span class="solver-row-txt"><span class="solver-row-title">Ghost Mode</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
          '<button type="button" data-ghost-toggle="toast" class="solver-toggle-row"><span class="solver-row-txt"><span class="solver-row-title">Без спливаючих підказок</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
          '<button type="button" data-ghost-toggle="highlight" class="solver-toggle-row"><span class="solver-row-txt"><span class="solver-row-title">Не підсвічувати відповіді</span></span><span class="solver-switch"><span class="solver-switch-knob"></span></span></button>' +
        '</div>' +
        '<div class="solver-mini">Прозорість кнопки</div>' +
        '<div class="solver-seg">' +
          '<button type="button" data-ghost-opacity="1" class="solver-seg-btn">100%</button>' +
          '<button type="button" data-ghost-opacity="0.5" class="solver-seg-btn">50%</button>' +
          '<button type="button" data-ghost-opacity="0.3" class="solver-seg-btn">30%</button>' +
          '<button type="button" data-ghost-opacity="0.15" class="solver-seg-btn">15%</button>' +
          '<button type="button" data-ghost-opacity="0.05" class="solver-seg-btn">5%</button>' +
        '</div>' +
        '<div class="solver-note">Утримуй кнопку ~0,7 с для Ghost Mode (якщо не увімкнено копіювання). Подвійний тап приховує кнопку майже повністю.</div>' +
      '</div>';

    document.body.appendChild(panel);

    ['pointerdown', 'mousedown', 'touchstart'].forEach(function (ev) {
      gear.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
      panel.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true });
    });
    gear.setAttribute('aria-expanded', 'false');
    gear.addEventListener('click', function (e) {
      e.stopPropagation();
      setPanelOpen(panel, panel.style.display === 'none');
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
        setPanelOpen(current, false);
      });
    }
    if (!document.documentElement.dataset.solverResizeBound) {
      document.documentElement.dataset.solverResizeBound = '1';
      window.addEventListener('resize', function () { applyStarPos(); });
      window.addEventListener('orientationchange', function () { setTimeout(applyStarPos, 120); });
    }
    panel.querySelectorAll('[data-close-panel]').forEach(function (btnClose) {
      btnClose.addEventListener('click', function (e) {
        e.stopPropagation();
        setPanelOpen(panel, false);
      });
    });
    var keyInputEl = panel.querySelector('#solver-or-key-input');
    if (keyInputEl) keyInputEl.addEventListener('input', function () { refreshKeyState(panel); });
    var exaInputElListener = panel.querySelector('#solver-exa-key-input');
    if (exaInputElListener) exaInputElListener.addEventListener('input', function () { refreshExaControls(panel); });
    var eyeBtn = panel.querySelector('#solver-key-eye');
    if (eyeBtn) {
      eyeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var inp = panel.querySelector('#solver-or-key-input');
        if (!inp) return;
        var show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        eyeBtn.innerHTML = show ? ICON.eyeOff : ICON.eye;
        eyeBtn.setAttribute('aria-label', show ? 'Сховати ключ' : 'Показати ключ');
      });
    }
    var exaEyeBtn = panel.querySelector('#solver-exa-key-eye');
    if (exaEyeBtn) {
      exaEyeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var exaInp = panel.querySelector('#solver-exa-key-input');
        if (!exaInp) return;
        var showExa = exaInp.type === 'password';
        exaInp.type = showExa ? 'text' : 'password';
        exaEyeBtn.innerHTML = showExa ? ICON.eyeOff : ICON.eye;
        exaEyeBtn.setAttribute('aria-label', showExa ? 'Сховати ключ Exa' : 'Показати ключ Exa');
      });
    }
    var exaClearBtn = panel.querySelector('#solver-exa-clear');
    if (exaClearBtn) {
      exaClearBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        setExaKey('');
        try { localStorage.setItem('solver_exa_auto', '0'); } catch (err) {}
        refreshExaControls(panel);
        showToast('Ключ Exa видалено', 2500);
      });
    }
    var exaAutoBtn = panel.querySelector('[data-exa-auto]');
    if (exaAutoBtn) {
      exaAutoBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        try { localStorage.setItem('solver_exa_auto', exaAutoOn() ? '0' : '1'); } catch (err) {}
        refreshExaControls(panel);
      });
    }
    var saveBtn = panel.querySelector('#solver-save-key');
    var deleteBtn = panel.querySelector('#solver-delete-key');
    panel.querySelectorAll('[data-provider]').forEach(function (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        var nextProv = chip.getAttribute('data-provider');
        try { localStorage.setItem('solver_provider', nextProv); } catch (err) {}
        var keyInpForProv = panel.querySelector('#solver-or-key-input');
        if (keyInpForProv) keyInpForProv.value = '';
        panelExpandedModel = null;
        refreshSettingsPanel(panel, nextProv);
        maybeRefreshOpenRouterQuota(panel);
      });
    });
    panel.querySelectorAll('[data-effect]').forEach(function (row) {
      row.addEventListener('click', function (e) {
        e.stopPropagation();
        var k = row.getAttribute('data-effect');
        if (k === 'glass') {
          lsSetFlag('solver_glass', !glassOn());
          applyGlass();
        } else if (k === 'snow') {
          lsSetFlag('solver_snow', !snowOn());
          applySnow();
        }
        refreshEffectControls(panel);
      });
    });
    panel.querySelectorAll('[data-behavior]').forEach(function (row) {
      row.addEventListener('click', function (e) {
        e.stopPropagation();
        var k = row.getAttribute('data-behavior');
        if (k === 'doubletap') {
          lsSetFlag('solver_double_tap_hide', !doubleTapHideOn());
          if (!doubleTapHideOn() && btnDimmed) { btnDimmed = false; applyGhost(); }
        } else if (k === 'copy') {
          lsSetFlag('solver_copy_answer_long', !copyAnswerOnLongPress());
        } else if (k === 'explain') {
          lsSetFlag('solver_show_explanation', !showExplanationOn());
        }
        refreshBehaviorControls(panel);
      });
    });
    var limitRefreshBtn = panel.querySelector('#solver-limit-refresh');
    if (limitRefreshBtn) {
      limitRefreshBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        limitRefreshBtn.textContent = 'Оновлюю…';
        refreshOpenRouterQuota().then(function (q) {
          refreshSettingsPanel(panel);
          if (!q) showToast('Не вдалося отримати залишок OpenRouter. Перевірте ключ та інтернет.', 3500, true);
        });
      });
    }
    panel.querySelectorAll('[data-ghost-toggle]').forEach(function (chip) {
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        var k = chip.getAttribute('data-ghost-toggle');
        if (k === 'on') {
          lsSetFlag('solver_ghost', !ghostOn());
        } else {
          var gk = 'solver_ghost_' + k;
          lsSetFlag(gk, !ghostFlag(gk, true));
        }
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
      var keyVal = '';
      var addedKeys = 0;
      var exaVal = '';
      try {
        var urlInput = panel.querySelector('#solver-custom-url');
        var modelInput = panel.querySelector('#solver-custom-model');
        var keyInput = panel.querySelector('#solver-or-key-input');
        keyVal = keyInput ? keyInput.value.trim() : '';
        if (keyVal && looksLikeAccessCode(keyVal)) {
          setPanelOpen(panel, false);
          redeemAccessCode(keyVal).then(function (res) {
            showToast(res.message, res.ok ? 4500 : 3800, !res.ok);
            if (res.ok) {
              var keyInpAfter = panel.querySelector('#solver-or-key-input');
              if (keyInpAfter) keyInpAfter.value = '';
              gatePromise = null;
              refreshSettingsPanel(panel, prov);
            }
          });
          return;
        }
        if (keyVal) addedKeys = addProviderKeys(prov, keyVal);
        var exaInputEl = panel.querySelector('#solver-exa-key-input');
        exaVal = exaInputEl ? exaInputEl.value.trim() : '';
        if (exaVal) setExaKey(exaVal);
        var activeModel = panel.querySelector('#solver-model-chips .solver-model.solver-chip-active');
        var chosenModel = prov === 'custom'
          ? (modelInput ? modelInput.value.trim() : '')
          : (activeModel ? activeModel.getAttribute('data-model') : (modelInput ? modelInput.value.trim() : ''));
        localStorage.setItem('solver_provider', prov);
        if (prov === 'custom') {
          localStorage.setItem('solver_custom_url', urlInput ? urlInput.value.trim() : '');
          localStorage.setItem('solver_custom_model', chosenModel);
        } else if (PRESETS[prov]) {
          var allFields = {};
          try { allFields = JSON.parse(localStorage.getItem('solver_preset_fields') || '{}') || {}; } catch (err) {}
          allFields[prov] = allFields[prov] || {};
          allFields[prov].model = chosenModel || PRESETS[prov].model;
          localStorage.setItem('solver_preset_fields', JSON.stringify(allFields));
        }
      } catch (err) {}
      var totalKeys = providerKeys(prov).length;
      setPanelOpen(panel, false);
      if (keyVal && addedKeys > 0) showToast('Додано ключів: ' + addedKeys + ' · усього: ' + totalKeys + (exaVal ? ' · ключ Exa збережено' : ''), 3200);
      else if (keyVal && addedKeys === 0 && !exaVal) showToast('Ключ уже додано або він закороткий — перевірте його.', 3500, true);
      else if (totalKeys > 0) showToast((exaVal ? 'Ключ Exa збережено · ' : '') + 'Збережено: ' + providerDisplayName(prov), 3000);
      else if (exaVal) showToast('Ключ Exa збережено. Додайте ключ провайдера, щоб отримувати відповіді.', 3500, true);
      else showToast('Ключ не вказано — додайте його, щоб отримувати відповіді.', 3500, true);
    });
    if (deleteBtn) deleteBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var prov2 = panelProvider || selectedProvider();
      try {
        setProviderKeys(prov2, []);
        if (prov2 === 'custom') localStorage.removeItem('solver_custom_key');
        if (prov2 === 'openrouter') localStorage.removeItem('solver_or_key');
      } catch (err) {}
      refreshSettingsPanel(panel);
      showToast('Усі ключі провайдера видалено', 3000);
    });
    applyGlass();
    applySnow();
    applyGhost();
    applyStarPos();
    document.documentElement.setAttribute('data-solver-panel', '0');
  }
  if (isSupportedPage()) {
    statsPing();
    buildButton();
    // Деякі тести перебудовують сторінку без перезавантаження — повертаємо кнопку.
    new MutationObserver(function () {
      if (!document.getElementById('solver-star-btn')) buildButton();
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
})();
