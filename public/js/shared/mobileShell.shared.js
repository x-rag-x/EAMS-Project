/**
 * public/js/shared/mobileShell.shared.js
 * The phone frame of the student and the teacher page: title bar, dock, "More" sheet, sheets, and the few pieces both
 * pages draw the same way (day strip, class rows, week strip). Its look is css/mobile.shell.css.
 *
 * Loaded in <head>, so html.mob is there before the first paint. Every phone rule starts with html.mob: on a screen
 * wider than 768px the class is missing and nothing here shows. The dock presses the items of the side menu, so
 * rights, hidden pages and locked pages work exactly as they do there.
 *
 *   MusterMobile.define({ bar, dock, more, start, stop })   called once by the page script
 */
(function () {
  'use strict';
  if (window.MusterMobile) return;

  var html = document.documentElement;
  var media = window.matchMedia('(max-width: 768px)');
  if (media.matches) html.classList.add('mob');

  var cfg = null, on = false, asked = 0;
  var turn = 0;               // counts the switches from desktop to phone; what was drawn before a switch is drawn again
  var barText = null, dockBox = null, watcher = null, themeTag = null, fontTag = null;
  var actions = {};
  var openSheets = [];
  var afterBack = null;       // what to do once our own history entry is gone

  function $(id) { return document.getElementById(id); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function make(tag, cls, inner) { var el = document.createElement(tag); if (cls) el.className = cls; if (inner) el.innerHTML = inner; return el; }
  function icon(name, size) { return '<re-icon icon="' + name + '" size="' + (size || 20) + '" aria-hidden="true"></re-icon>'; }
  function line(d, w) { return '<svg width="' + (w || 18) + '" height="' + (w || 18) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"></path></svg>'; }
  var SVG = {
    next: line('M9 5l7 7-7 7'), prev: line('M15 5l-7 7 7 7'), close: line('M6 6l12 12M18 6L6 18', 20),
    check: line('M5 12.5l4.5 4.5L19 7.5', 14), cross: line('M7 7l10 10M17 7L7 17', 14), dash: line('M7 12h10', 14)
  };

  // ── side menu ──
  /** A side menu item that is hidden there (no right, feature switched off) stays away here too. */
  function allowed(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.hidden || getComputedStyle(n).display === 'none') return false;
      if (n.classList.contains('msb')) return true;
    }
    return false;
  }
  function isOpen(el) { return Boolean(el) && (el.classList.contains('on') || el.classList.contains('act') || el.getAttribute('aria-current') === 'page'); }
  /** The number on a side menu item. Badges that are words (ADV, HOD) are not counts. */
  function countOf(el) {
    var b = el && el.querySelector('.msb-badge');
    if (!b || b.hidden || getComputedStyle(b).display === 'none') return '';
    var t = b.textContent.trim();
    return /^[1-9]/.test(t) ? t : '';
  }
  function press(id) {
    var el = id.charAt(0) === '@' ? document.querySelector('.msb [data-msb="' + id.slice(1) + '"]') : $(id);
    if (el) el.click();
  }

  // ── title bar ──
  function setTitle(title, sub) {
    if (!barText) return;
    barText.querySelector('.mob-title').textContent = title || '';
    var p = barText.querySelector('.mob-sub');
    p.textContent = sub || '';
    p.hidden = !sub;
  }
  /** Names the open screen for the css (html[data-mob-page]) and colours the browser's own bar to match. */
  function setPage(key) {
    html.setAttribute('data-mob-page', key);
    if (on && themeTag) themeTag.content = key === 'home' ? '#1b5e20' : '#f4f7f4';
    sync();
  }

  // ── dock ──
  function dockHtml() {
    return '<nav class="mob-dock" aria-label="Main pages"><span class="mob-dock-pill" aria-hidden="true"></span>' + cfg.dock.map(function (d) {
      return '<button type="button" class="mob-dk" ' + (d.nav ? 'data-mob-nav="' + d.nav + '"' : 'data-mob="more" aria-haspopup="dialog"') + '>' +
        '<span class="mob-dk-ic">' + icon(d.icon, 22) + '<em class="mob-n" hidden></em></span><span class="mob-dk-t">' + esc(d.label) + '</span></button>';
    }).join('') + '</nav>';
  }
  function moreItems() {
    return cfg.more().map(function (g) {
      return { title: g.title, items: g.items.filter(function (i) { return i.nav.charAt(0) === '@' || ($(i.nav) && allowed($(i.nav))); }) };
    }).filter(function (g) { return g.items.length; });
  }
  function itemCount(i) {
    if (i.count) { var c = $(i.count); return c && /^[1-9]/.test(c.textContent.trim()) && getComputedStyle(c).display !== 'none' && !c.hidden ? c.textContent.trim() : ''; }
    return countOf($(i.nav));
  }
  function drawSync() {
    asked = 0;
    if (!on || !dockBox) return;
    var buttons = [].slice.call(dockBox.querySelectorAll('.mob-dk'));
    var shown = 0, at = -1, moreBtn = null;
    buttons.forEach(function (b) {
      var id = b.getAttribute('data-mob-nav');
      var badge = b.querySelector('.mob-n');
      if (!id) { moreBtn = b; b._i = shown++; return; }
      var item = $(id);
      b.hidden = !allowed(item);
      if (b.hidden) return;
      b._i = shown++;
      if (isOpen(item)) at = b._i;
      var n = countOf(item);
      badge.textContent = n; badge.hidden = !n;
    });
    if (at < 0 && moreBtn) at = moreBtn._i;
    buttons.forEach(function (b) {
      if (!b.hidden && b._i === at) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    if (moreBtn) {
      var any = moreItems().some(function (g) { return g.items.some(function (i) { return i.nav !== '@notifications' && itemCount(i); }); });
      var dot = moreBtn.querySelector('.mob-n');
      dot.hidden = !any; dot.classList.add('is-dot');
      moreBtn.setAttribute('aria-label', any ? 'More, something is waiting' : 'More');
    }
    var dock = dockBox.firstElementChild;
    dock.style.setProperty('--n', shown);
    dock.style.setProperty('--i', Math.max(0, at));
  }
  function sync() { if (!asked) asked = requestAnimationFrame(drawSync); }

  // ── sheets ──
  /**
   * A panel that comes up from the bottom. It is a normal .modal-bg, so core/modal.js gives it the focus trap,
   * the Escape key and the tap beside it. The phone's Back button closes it too.
   * @param {{id:string, title:string, full?:boolean, onClose?:function}} o
   */
  function sheet(o) {
    var bg = make('div', 'modal-bg mob-sh' + (o.full ? ' is-full' : ''));
    bg.id = 'mob-sh-' + o.id;
    bg.setAttribute('data-backdrop-close', 'true');
    bg.setAttribute('data-no-draft', 'true');
    bg.innerHTML = '<div class="modal"><div class="mob-sh-top">' + (o.full ? '' : '<span class="mob-grab" aria-hidden="true"></span>') +
      '<h2 class="modal-title"></h2><button type="button" class="modal-close" aria-label="Close">' + SVG.close + '</button></div>' +
      '<div class="mob-sh-b"></div><div class="mob-sh-f" hidden></div></div>';
    document.body.appendChild(bg);
    var card = bg.firstElementChild, title = bg.querySelector('.modal-title');
    title.textContent = o.title || '';
    var self = {
      el: bg, body: bg.querySelector('.mob-sh-b'), foot: bg.querySelector('.mob-sh-f'),
      isOpen: function () { return openSheets.indexOf(self) >= 0; },
      title: function (t) { title.textContent = t; },
      open: function () { if (arrived(self)) window.openModal(bg.id); },
      close: function (then) { leave(self, then); },
      _hide: function () { window.closeModal(bg.id); }
    };
    self._o = o;
    bg.querySelector('.modal-close').addEventListener('click', function () { self.close(); });
    bg.addEventListener('modal:before-close', function (e) { if (e.target === bg) { e.preventDefault(); self.close(); } });
    if (!o.full) dragToClose(bg.querySelector('.mob-sh-top'), card, self);
    return self;
  }
  /** An open sheet has its own history entry with the same address, so the phone's Back button closes the sheet. */
  function arrived(s) {
    if (openSheets.indexOf(s) >= 0) return false;
    openSheets.push(s);
    try { history.pushState({ mobSheet: s._o.id }, '', location.href); } catch (_) { /* Back then leaves the page, the rest works */ }
    return true;
  }
  function gone(s) {
    openSheets = openSheets.filter(function (x) { return x !== s; });
    s._hide();
    if (s._o.onClose) s._o.onClose();
  }
  /** `then` runs after the sheet's own history entry is gone, so a page opened by it keeps a clean Back button. */
  function leave(s, then) {
    if (openSheets.indexOf(s) < 0) { if (then) then(); return; }
    gone(s);
    if (history.state && history.state.mobSheet === s._o.id) {
      var mine = afterBack = then || function () {};
      history.back();
      setTimeout(function () { if (afterBack === mine) { afterBack = null; mine(); } }, 500);
    } else if (then) then();
  }
  window.addEventListener('popstate', function () {
    if (afterBack) { var fn = afterBack; afterBack = null; fn(); return; }
    var top = openSheets[openSheets.length - 1];
    if (top) gone(top);
  });
  /**
   * Shows a part of the page that is already there (a form, the plan of a class) as a full screen, in its place: its
   * script keeps finding it where it always was. Everything else is inert meanwhile.
   * @param {{id:string, el:function():Element, title:(string|function():string), onClose?:function}} o
   */
  function full(o) {
    var el = null, head = null, quiet = [], from = null;
    var self = {
      _o: o,
      isOpen: function () { return openSheets.indexOf(self) >= 0; },
      open: function () {
        el = o.el();
        if (!el || !arrived(self)) return;
        from = document.activeElement;
        head = make('div', 'mob-full-h', '<h2></h2><button type="button" class="mob-ib" aria-label="Close">' + SVG.close + '</button>');
        head.firstChild.textContent = typeof o.title === 'function' ? o.title() : o.title;
        head.lastChild.addEventListener('click', function () { self.close(); });
        el.insertBefore(head, el.firstChild);
        el.classList.add('mob-full');
        for (var n = el; n && n !== document.body; n = n.parentElement) {
          [].forEach.call(n.parentElement.children, function (x) {
            if (x === n || x.inert || x.matches('script,style,link,.modal-bg,[id*=toast],#muster-net,[id^=modal-]')) return;
            x.inert = true; quiet.push(x);
          });
        }
        html.classList.add('mob-locked');
        el.scrollTop = 0;
        head.lastChild.focus({ preventScroll: true });
      },
      title: function (t) { if (head) head.firstChild.textContent = t; },
      close: function (then) { leave(self, then); },
      _hide: function () {
        html.classList.remove('mob-locked');
        quiet.forEach(function (x) { x.inert = false; }); quiet = [];
        if (head) head.remove();
        if (el) el.classList.remove('mob-full');
        if (from && from.focus && document.contains(from)) from.focus({ preventScroll: true });
      }
    };
    return self;
  }
  document.addEventListener('keydown', function (e) {
    var top = openSheets[openSheets.length - 1];
    if (e.key === 'Escape' && top && !top.el && !document.querySelector('.modal-bg.open')) top.close();
  });
  function dragToClose(handle, card, s) {
    var from = null, dy = 0, at = 0;
    handle.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      from = e.clientY; dy = 0; at = Date.now();
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove', function (e) {
      if (from === null) return;
      dy = Math.max(0, e.clientY - from);
      card.style.transition = 'none'; card.style.transform = 'translateY(' + dy + 'px)';
    });
    var end = function () {
      if (from === null) return;
      var fast = dy > 40 && dy / Math.max(1, Date.now() - at) > 0.6;
      from = null; card.style.transition = ''; card.style.transform = '';
      if (dy > 110 || fast) s.close();
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }

  // ── "More" ──
  var moreSheet = null;
  function lowHtml() {
    var c = window.MusterNet ? window.MusterNet.lowChoice() : 'auto';
    return [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']].map(function (x) {
      return '<button type="button" data-mob="low" data-v="' + x[0] + '" aria-pressed="' + (c === x[0]) + '">' + x[1] + '</button>';
    }).join('');
  }
  function openMore() {
    if (!moreSheet) moreSheet = sheet({ id: 'more', title: 'More' });
    var name = document.querySelector('.msb .msb-name'), role = document.querySelector('.msb .msb-role'), av = document.querySelector('.msb .msb-av');
    moreSheet.body.innerHTML =
      '<button type="button" class="mob-me" data-mob-nav="@profile"><span class="mob-av">' + esc(av ? av.textContent.trim() : '') + '</span>' +
      '<span class="mob-me-t"><b>' + esc(name ? name.textContent.trim() : '') + '</b><small>' + esc(role ? role.textContent.trim() : '') + '</small></span>' + SVG.next + '</button>' +
      moreItems().map(function (g) {
        return '<section class="mob-more-g">' + (g.title ? '<h3>' + esc(g.title) + '</h3>' : '') + '<div class="mob-tiles">' + g.items.map(function (i) {
          var n = itemCount(i), here = i.nav.charAt(0) !== '@' && isOpen($(i.nav));
          return '<button type="button" class="mob-tile" data-mob-nav="' + i.nav + '"' + (here ? ' aria-current="page"' : '') + '><span class="mob-tile-ic">' + icon(i.icon, 22) + (n ? '<em class="mob-n">' + esc(n) + '</em>' : '') + '</span><span>' + esc(i.label) + '</span></button>';
        }).join('') + '</div></section>';
      }).join('') +
      '<div class="mob-low"><span><b>Low data</b><small>Loads less on a slow network</small></span><div class="mob-seg3" role="group" aria-label="Low data">' + lowHtml() + '</div></div>' +
      '<button type="button" class="mob-out" data-mob="signout">' + icon('log-out', 20) + 'Sign out</button>';
    moreSheet.open();
  }
  actions.more = openMore;
  actions.low = function (b) {
    if (!window.MusterNet) return;
    window.MusterNet.setLow(b.getAttribute('data-v'));
    b.parentNode.innerHTML = lowHtml();
    var again = document.querySelector('.mob-seg3 [data-v="' + window.MusterNet.lowChoice() + '"]');
    if (again) again.focus();
  };
  actions.signout = function () { moreSheet.close(function () { press('@logout'); }); };

  // ── taps ──
  document.addEventListener('click', function (e) {
    if (!on || !e.target.closest) return;
    var nav = e.target.closest('[data-mob-nav]');
    if (nav) {
      var id = nav.getAttribute('data-mob-nav');
      var top = openSheets[openSheets.length - 1];
      if (top && top.el && top.el.contains(nav)) { top.close(function () { press(id); }); return; }
      if (nav.classList.contains('mob-dk') && isOpen($(id))) { window.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' }); return; }
      press(id);
      return;
    }
    var act = e.target.closest('[data-mob]');
    if (act && !act.disabled && actions[act.getAttribute('data-mob')]) actions[act.getAttribute('data-mob')](act, e);
  });
  function still() { return html.classList.contains('low-data') || window.matchMedia('(prefers-reduced-motion: reduce)').matches; }

  // The dock would sit between the keyboard and the field on phones that shrink the page for the keyboard
  function typing(el) { return Boolean(el && el.matches && el.matches('textarea,select,input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=file])')); }
  document.addEventListener('focusin', function (e) { html.classList.toggle('mob-typing', on && typing(e.target)); });
  document.addEventListener('focusout', function () { html.classList.remove('mob-typing'); });
  window.addEventListener('scroll', function () { if (on) html.classList.toggle('mob-scrolled', window.scrollY > 6); }, { passive: true });

  // ── the same font as the desktop; not in Low data mode, where the phone's own font is used ──
  function loadFont() {
    if (!on || fontTag || (window.MusterNet && window.MusterNet.isLow())) return;
    fontTag = make('link');
    fontTag.rel = 'stylesheet';
    fontTag.href = 'https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap';
    document.head.appendChild(fontTag);
  }
  document.addEventListener('muster:low-data', loadFont);

  // ── on and off ──
  function start() {
    if (on || !cfg) return;
    on = true; turn++;
    html.classList.add('mob');
    var bar = document.querySelector(cfg.bar);
    barText = make('div', 'mob-bar-t', '<h1 class="mob-title"></h1><p class="mob-sub" hidden></p>');
    bar.insertBefore(barText, bar.firstChild);
    dockBox = make('div', 'mob-dockw', dockHtml());
    document.body.appendChild(dockBox);
    themeTag = make('meta'); themeTag.name = 'theme-color'; themeTag.content = '#f4f7f4';
    document.head.appendChild(themeTag);
    var menu = document.querySelector('.msb');
    if (menu) {
      watcher = new MutationObserver(sync);
      watcher.observe(menu, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-current'] });
    }
    loadFont();
    if (cfg.start) cfg.start();
    sync();
  }
  function stop() {
    if (!on) return;
    openSheets.slice().forEach(function (s) { s.close(); });
    on = false;
    html.classList.remove('mob', 'mob-scrolled', 'mob-typing');
    html.removeAttribute('data-mob-page');
    if (watcher) watcher.disconnect();
    document.querySelectorAll('.mob-own').forEach(function (el) { el.remove(); });
    [barText, dockBox, themeTag].forEach(function (el) { if (el) el.remove(); });
    barText = dockBox = themeTag = watcher = null;
    if (cfg.stop) cfg.stop();
  }
  function follow() { if (media.matches) start(); else { stop(); html.classList.remove('mob'); } }
  if (media.addEventListener) media.addEventListener('change', follow); else media.addListener(follow);
  // A page script that did not load leaves no dock: go back to the desktop page and its side menu
  document.addEventListener('DOMContentLoaded', function () { if (!cfg) html.classList.remove('mob'); });

  // ── pieces both pages draw ──
  /**
   * The day as a row of periods. The one running now is wider and fills up as time passes.
   * @param {Array<{t:string, n?:number, k:string, p?:number, note?:string, say?:string, brk?:boolean}>} parts
   *   k: ok, no, part, wait (finished, not marked), now, next, up, off (cancelled), self, free
   */
  function strip(parts, label) {
    var mark = { ok: SVG.check, no: SVG.cross, self: SVG.cross, part: SVG.dash, off: SVG.dash };
    return '<div class="mob-strip" role="img" aria-label="' + esc(label + ': ' + parts.filter(function (s) { return s.say; }).map(function (s) { return s.say; }).join(', ')) + '">' + parts.map(function (s) {
      return '<span class="mob-seg is-' + s.k + (s.brk ? ' mob-after' : '') + '" style="--g:' + (s.n || 1) + (s.p == null ? '' : ';--p:' + Math.round(s.p) + '%') + '"><b>' + esc(s.t) + '</b>' +
        (s.note ? '<i>' + esc(s.note) + '</i>' : (mark[s.k] ? '<i>' + mark[s.k] + '</i>' : '')) + '</span>';
    }).join('') + '</div>';
  }
  /** One class in a day list. `sub`, `more` are ready html; the rest is text. */
  function row(o) {
    var tag = o.act ? 'button' : 'div';
    return '<li class="mob-cl is-' + o.k + (o.on ? ' on' : '') + '"' + (o.id ? ' id="' + esc(o.id) + '"' : '') + '><' + tag + ' class="mob-cl-in"' + (o.act ? ' type="button" ' + o.act : '') + '>' +
      '<span class="mob-cl-t"><b>' + esc(o.from) + '</b><span>' + esc(o.to) + '</span></span>' +
      '<span class="mob-cl-r"' + (o.p == null ? '' : ' style="--p:' + Math.round(o.p) + '%"') + ' aria-hidden="true"></span>' +
      '<span class="mob-cl-b">' + (o.side ? '<span class="mob-cl-p">' + esc(o.side) + '</span>' : '') + '<b class="mob-cl-n">' + esc(o.title) + '</b>' + (o.sub ? '<span class="mob-cl-s">' + o.sub + '</span>' : '') +
      (o.pill ? '<span class="mob-pl ' + (o.pk || '') + '">' + esc(o.pill) + '</span>' : '') + (o.note ? '<span class="mob-cl-w">' + esc(o.note) + '</span>' : '') + '</span>' +
      (o.act ? '<span class="mob-cl-go" aria-hidden="true">' + SVG.next + '</span>' : '') + '</' + tag + '>' + (o.more || '') + '</li>';
  }
  function gap(label, from, to) { return '<li class="mob-brk"><span>' + esc(label) + '</span><span>' + esc(from) + (to ? ' to ' + esc(to) : '') + '</span></li>'; }
  /** Monday to Saturday as six buttons. days: {date, dow, day, today, on, off, dot, say} */
  function week(days, action) {
    return '<div class="mob-week" role="group" aria-label="Days">' + days.map(function (d) {
      return '<button type="button" data-mob="' + action + '" data-date="' + esc(d.date) + '" class="mob-wd' + (d.today ? ' is-today' : '') + (d.off ? ' is-off' : '') + '" aria-pressed="' + Boolean(d.on) + '" aria-label="' + esc(d.say) + '">' +
        '<span>' + esc(d.dow) + '</span><b>' + esc(d.day) + '</b>' + (d.dot ? '<i class="' + esc(d.dot) + '"></i>' : '') + '</button>';
    }).join('') + '</div>';
  }
  /** '9:00 AM' to '9:00': college hours never need the AM, and the row has little room */
  function hm(text) { return String(text || '').replace(/\s*[AP]M$/i, ''); }
  /** A sideways flick on `el`: fn(1) for the next one, fn(-1) for the one before. The screen edges belong to the phone's own Back. */
  function swipe(el, fn) {
    var x = 0, y = 0, at = 0;
    el.addEventListener('touchstart', function (e) {
      var t = e.touches[0];
      x = t.clientX; y = t.clientY;
      at = e.touches.length === 1 && x > 24 && x < window.innerWidth - 24 ? Date.now() : 0;
    }, { passive: true });
    el.addEventListener('touchend', function (e) {
      var t = e.changedTouches[0], dx = t.clientX - x;
      if (on && at && Date.now() - at < 600 && Math.abs(dx) > 60 && Math.abs(t.clientY - y) < 40) fn(dx < 0 ? 1 : -1);
    }, { passive: true });
  }
  function empty(title, text, more) { return '<div class="mob-empty"><b>' + esc(title) + '</b>' + (text ? '<p>' + esc(text) + '</p>' : '') + (more || '') + '</div>'; }
  /** Writes html only when it changed, so a refresh in the background does not move focus or scrolling. */
  function draw(el, inner) {
    if (!el || (el._mob === inner && el._turn === turn)) return;
    el._mob = inner; el._turn = turn;
    el.innerHTML = inner;
  }
  /** The phone-only part of a view. The desktop part beside it stays in the page; the css hides it. */
  function own(view) {
    var box = view.querySelector('.mob-own');
    if (!box) { box = make('div', 'mob-own'); view.appendChild(box); }
    return box;
  }
  function wait(rows) { return '<div class="mob-sks" role="status" aria-label="Loading">' + '<span class="mob-sk"></span>'.repeat(rows) + '</div>'; }
  function failed(message, attr) {
    return '<div class="mob-empty" role="alert"><b>This did not load</b><p>' + esc(message) + '</p><button type="button" class="mob-btn soft" ' + attr + '>Try again</button></div>';
  }

  // ── words and dates ('YYYY-MM-DD', college time) ──
  var DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function capital(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  function periodWords(a, z) { return a === z ? 'period ' + a : 'periods ' + a + (z - a === 1 ? ' and ' : ' to ') + z; }
  function greeting(min) { return min < 720 ? 'Good morning' : min < 960 ? 'Good afternoon' : 'Good evening'; }
  function breakName(from, to) { return to - from >= 30 ? 'Lunch' : 'Break'; }
  function clock() { var d = new Date(Date.now() + 330 * 60000); return { ymd: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; }
  function addDays(ymd, n) { var d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function dow(ymd) { return new Date(ymd + 'T00:00:00Z').getUTCDay(); }
  function dm(ymd, long) { var m = MONTH[Number(ymd.slice(5, 7)) - 1] || ''; return Number(ymd.slice(8, 10)) + ' ' + (long ? m : m.slice(0, 3)); }
  function span(a, b, long) {
    b = b || a;
    var year = b.slice(0, 4) === clock().ymd.slice(0, 4) ? '' : ' ' + b.slice(0, 4);
    if (a === b) return DAY[dow(a)].slice(0, 3) + ', ' + dm(a, long) + year;
    return (a.slice(0, 7) === b.slice(0, 7) ? Number(a.slice(8)) : dm(a, long)) + ' to ' + dm(b, long) + year;
  }
  /** Runs `after` each time the page's own function has run. */
  function follows(name, after) {
    var was = window[name];
    if (typeof was !== 'function') return;
    window[name] = function () {
      var out = was.apply(this, arguments);
      if (on) after.apply(this, arguments);
      return out;
    };
    Object.keys(was).forEach(function (k) { window[name][k] = was[k]; });
  }

  window.MusterMobile = {
    define: function (c) { cfg = c; if (media.matches) start(); },
    isOn: function () { return on; },
    actions: actions, sheet: sheet, full: full, title: setTitle, page: setPage, sync: sync, press: press, allowed: allowed, countOf: countOf, follows: follows, still: still,
    esc: esc, icon: icon, svg: SVG, strip: strip, row: row, gap: gap, week: week, hm: hm, empty: empty, swipe: swipe, draw: draw, own: own, wait: wait, failed: failed,
    DAY: DAY, MONTH: MONTH, capital: capital, plural: plural, periodWords: periodWords, breakName: breakName, greeting: greeting, clock: clock, addDays: addDays, dow: dow, dm: dm, span: span
  };
})();
