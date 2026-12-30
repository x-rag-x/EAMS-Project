/**
 * public/js/shared/mobileShell.shared.js
 * The phone frame of the student and the teacher page: title bar, floating pill dock that expands upward into
 * the menu, sheets, and shared pieces (period bars with sliding marker, class rows, sliding week strip).
 * Its look is css/mobile.shell.css (copied from muster.mobile.css).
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
  var turn = 0;
  var barText = null, dockBox = null, fogEl = null, scrimEl = null, menuOpen = false;
  var watcher = null, themeTag = null, fontTag = null;
  var lastDockIdx = -1, dockDir = 'r', scrubIdx = -1, scrubMoved = false;
  var actions = {};
  var openSheets = [];
  var afterBack = null;

  function $(id) { return document.getElementById(id); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function make(tag, cls, inner) { var el = document.createElement(tag); if (cls) el.className = cls; if (inner) el.innerHTML = inner; return el; }
  function icon(name, size) { return '<re-icon icon="' + name + '" size="' + (size || 20) + '" aria-hidden="true"></re-icon>'; }
  function line(d, w, extra) { return '<svg class="i' + (extra ? ' ' + extra : '') + '" width="' + (w || 22) + '" height="' + (w || 22) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; }
  function p(d) { return '<path d="' + d + '"></path>'; }
  var SVG = {
    next: line(p('m9.5 5.5 6.5 6.5-6.5 6.5'), 20),
    prev: line(p('M14.5 5.5 8 12l6.5 6.5'), 20),
    close: line(p('m6.5 6.5 11 11M17.5 6.5l-11 11'), 22),
    check: line(p('m5.5 12.5 4.3 4.3L18.5 8'), 18, 's'),
    cross: line(p('m6.5 6.5 11 11M17.5 6.5l-11 11'), 18, 's'),
    dash: line('<circle cx="12" cy="12" r="9"></circle>' + p('M8 12h8'), 18, 's'),
    clock: line('<circle cx="12" cy="12" r="8.5"></circle>' + p('M12 7.5V12l3 2'), 18, 's'),
    ring: line('<circle cx="12" cy="12" r="5.5"></circle>', 18, 's'),
    ex: line(p('M12 5v9M12 18.5h.01'), 18, 's')
  };

  // ── side menu ──
  function allowed(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.hidden || getComputedStyle(n).display === 'none') return false;
      if (n.classList.contains('msb')) return true;
    }
    return false;
  }
  function isOpen(el) { return Boolean(el) && (el.classList.contains('on') || el.classList.contains('act') || el.getAttribute('aria-current') === 'page'); }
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
    var subEl = barText.querySelector('.mob-sub');
    subEl.textContent = sub || '';
    subEl.hidden = !sub;
  }
  function setPage(key) {
    html.setAttribute('data-mob-page', key);
    if (on && themeTag) {
      var dark = key === 'home' || (key === 'attendance' && document.body.classList.contains('sxr'));
      themeTag.content = dark ? '#1b5e20' : '#f4f7f4';
    }
    sync();
  }

  // ── floating pill dock with sliding thumb & upward menu ──
  function dockHtml() {
    return '<nav class="dock r" aria-label="Main pages">' +
      '<div class="menu" hidden></div>' +
      '<div class="dk-row"><span class="dk-th" aria-hidden="true"></span>' +
      cfg.dock.map(function (d) {
        return '<button type="button" class="dk" ' + (d.nav ? 'data-mob-nav="' + d.nav + '"' : 'data-mob="more" aria-expanded="false"') + ' aria-label="' + esc(d.label) + '">' +
          icon(d.icon, 22) + '<span class="dk-t" aria-hidden="true">' + esc(d.label) + '</span><em hidden></em></button>';
      }).join('') + '</div></nav>';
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
  function buildMenu() {
    var nav = dockBox && dockBox.firstElementChild;
    var menuEl = nav && nav.querySelector('.menu');
    if (!menuEl) return 0;
    var name = document.querySelector('.msb .msb-name'), role = document.querySelector('.msb .msb-role'), av = document.querySelector('.msb .msb-av');
    var groups = moreItems();
    var lowChoice = window.MusterNet ? window.MusterNet.lowChoice() : 'auto';
    var lowOn = window.MusterNet ? window.MusterNet.isLow() : false;
    var useGrid = groups.length > 1 || groups.some(function (g) { return g.items.length > 3; });
    menuEl.innerHTML =
      '<button type="button" class="me" data-mob-nav="@profile"><span class="av">' + esc(av ? av.textContent.trim() : '') + '</span>' +
      '<span class="grow"><b>' + esc(name ? name.textContent.trim() : '') + '</b><small>' + esc(role ? role.textContent.trim() : '') + '</small></span>' + SVG.next + '</button>' +
      groups.map(function (g) {
        return (g.title ? '<h3>' + esc(g.title) + '</h3>' : '') +
          '<div class="' + (useGrid && g.title ? 'mis' : 'menu-list') + '"' + (g.title ? '' : ' style="margin-top:10px"') + '>' +
          g.items.map(function (i) {
            var n = itemCount(i), here = i.nav.charAt(0) !== '@' && isOpen($(i.nav));
            var wide = useGrid && g.title && i.label.length > 13 ? ' wide-item' : '';
            return '<button type="button" class="mi' + (here ? ' on' : '') + wide + '" data-mob-nav="' + i.nav + '"' + (here ? ' aria-current="page"' : '') + '>' +
              icon(i.icon, 21) + '<span>' + esc(i.label) + '</span>' + (n ? '<em>' + esc(n) + '</em>' : '') + '</button>';
          }).join('') + '</div>';
      }).join('') +
      '<div class="menu-low"><span class="grow" id="mob-low-lbl"><b>Low data</b><small>' + (lowChoice === 'auto' ? 'Auto (' + (lowOn ? 'on' : 'off') + ' now)' : 'Loads less on a slow network') + '</small></span>' +
      '<button type="button" class="sw" role="switch" aria-checked="' + lowOn + '" aria-labelledby="mob-low-lbl" data-mob="low-toggle"><i></i></button></div>' +
      '<button type="button" class="mi out" data-mob="signout">' + icon('log-out', 21) + '<span>Sign out</span></button>';
    // Estimate natural expanded height so all groups fit cleanly without clipping
    var totalItems = groups.reduce(function (s, g) { return s + g.items.length; }, 0);
    var est = 160 + (useGrid ? (groups.length * 30 + Math.ceil(totalItems / 2) * 48) : (totalItems * 48)) + 124;
    return Math.min(Math.max(360, est), Math.max(360, window.innerHeight - 44));
  }
  function setMenu(open) {
    if (!dockBox) return;
    menuOpen = Boolean(open);
    var nav = dockBox.firstElementChild;
    var menuEl = nav.querySelector('.menu');
    if (menuOpen) {
      menuEl.hidden = false;
      var h = buildMenu();
      var measured = menuEl.scrollHeight ? menuEl.scrollHeight + 70 : h;
      nav.style.setProperty('--h', Math.min(Math.max(h, measured), Math.max(360, window.innerHeight - 44)) + 'px');
      if (!scrimEl) {
        scrimEl = make('button', 'scrim');
        scrimEl.type = 'button';
        scrimEl.setAttribute('aria-label', 'Close the menu');
        scrimEl.addEventListener('click', function () { setMenu(false); });
        document.body.appendChild(scrimEl);
      }
      nav.classList.add('open');
      html.classList.add('mob-locked');
    } else {
      nav.classList.remove('open');
      html.classList.remove('mob-locked');
      if (scrimEl) { var old = scrimEl; scrimEl = null; old.classList.add('bye'); setTimeout(function () { old.remove(); }, 250); }
      setTimeout(function () { if (!menuOpen && menuEl) menuEl.hidden = true; }, 380);
    }
    var moreBtn = nav.querySelector('[data-mob="more"]');
    if (moreBtn) moreBtn.setAttribute('aria-expanded', String(menuOpen));
    sync();
  }
  function drawSync() {
    asked = 0;
    if (!on || !dockBox) return;
    var nav = dockBox.firstElementChild;
    var rowEl = nav.querySelector('.dk-row');
    var thumb = nav.querySelector('.dk-th');
    var buttons = [].slice.call(nav.querySelectorAll('.dk'));
    var visible = [], activeIdx = -1, moreBtn = null;
    buttons.forEach(function (b) {
      var id = b.getAttribute('data-mob-nav');
      if (!id) { moreBtn = b; b.hidden = false; visible.push(b); return; }
      var item = $(id);
      b.hidden = !allowed(item);
      if (b.hidden) return;
      if (isOpen(item)) activeIdx = visible.length;
      var n = countOf(item);
      var em = b.querySelector('em');
      if (em) em.hidden = !n;
      visible.push(b);
    });
    if (menuOpen || activeIdx < 0) activeIdx = visible.indexOf(moreBtn);
    if (scrubIdx >= 0 && scrubIdx < visible.length) activeIdx = scrubIdx;
    if (activeIdx < 0) activeIdx = 0;

    if (lastDockIdx >= 0 && lastDockIdx !== activeIdx) dockDir = activeIdx > lastDockIdx ? 'r' : 'l';
    lastDockIdx = activeIdx;
    nav.classList.toggle('r', dockDir === 'r');
    nav.classList.toggle('l', dockDir === 'l');

    var rowW = rowEl.clientWidth || Math.min(window.innerWidth - 28, 460) - 12;
    var count = visible.length || 1;
    var labelEl = visible[activeIdx] && visible[activeIdx].querySelector('.dk-t');
    var activeLabel = labelEl ? labelEl.textContent.trim() : '';
    var activeW = Math.min(Math.round(rowW * 0.39), Math.max(88, 52 + activeLabel.length * 7.6));
    var restW = count > 1 ? Math.max(42, (rowW - activeW) / (count - 1)) : rowW;
    if (count > 1 && activeW + restW * (count - 1) > rowW) activeW = rowW - restW * (count - 1);

    var left = 0, thumbL = 0, thumbR = 0;
    visible.forEach(function (b, i) {
      var w = i === activeIdx ? activeW : restW;
      b.style.width = w + 'px';
      var isAct = i === activeIdx;
      b.classList.toggle('on', isAct);
      if (isAct && !menuOpen) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      if (i === activeIdx) { thumbL = left; thumbR = Math.max(0, rowW - left - w); }
      left += w;
    });
    if (thumb) { thumb.style.left = thumbL + 'px'; thumb.style.right = thumbR + 'px'; }

    if (moreBtn) {
      var any = moreItems().some(function (g) { return g.items.some(function (i) { return i.nav !== '@notifications' && itemCount(i); }); });
      var dot = moreBtn.querySelector('em');
      if (dot) dot.hidden = !any;
      moreBtn.setAttribute('aria-label', any ? 'More, something is waiting' : 'More');
    }
  }
  function sync() { if (!asked) asked = requestAnimationFrame(drawSync); }

  function wireDockScrub(rowEl) {
    rowEl.addEventListener('pointermove', function (e) {
      if (!e.buttons) return;
      var visible = [].slice.call(rowEl.querySelectorAll('.dk:not([hidden])'));
      if (!visible.length) return;
      var r = rowEl.getBoundingClientRect();
      var i = Math.max(0, Math.min(visible.length - 1, Math.floor((e.clientX - r.left) / r.width * visible.length)));
      if ((scrubMoved || Math.abs(e.movementX) > 2) && i !== scrubIdx) {
        scrubMoved = true; scrubIdx = i;
        if (menuOpen) setMenu(false);
        drawSync();
      }
    });
    var end = function () {
      if (!scrubMoved) return;
      var visible = [].slice.call(rowEl.querySelectorAll('.dk:not([hidden])'));
      var target = visible[scrubIdx];
      scrubIdx = -1;
      if (target) {
        var id = target.getAttribute('data-mob-nav');
        if (id) press(id); else setMenu(true);
      }
      setTimeout(function () { scrubMoved = false; sync(); }, 60);
    };
    rowEl.addEventListener('pointerup', end);
    rowEl.addEventListener('pointercancel', end);
  }

  // ── sheets ──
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
  function arrived(s) {
    if (openSheets.indexOf(s) >= 0) return false;
    if (menuOpen) setMenu(false);
    openSheets.push(s);
    try { history.pushState({ mobSheet: s._o.id }, '', location.href); } catch (_) { /* ignore */ }
    return true;
  }
  function gone(s) {
    openSheets = openSheets.filter(function (x) { return x !== s; });
    s._hide();
    if (s._o.onClose) s._o.onClose();
  }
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
    if (menuOpen) { setMenu(false); return; }
    var top = openSheets[openSheets.length - 1];
    if (top) gone(top);
  });
  function full(o) {
    var el = null, head = null, quiet = [], from = null;
    var self = {
      _o: o,
      isOpen: function () { return openSheets.indexOf(self) >= 0; },
      open: function () {
        el = o.el();
        if (!el || !arrived(self)) return;
        from = document.activeElement;
        head = make('div', 'mob-full-h', '<h2></h2><button type="button" class="mob-ib" aria-label="Back">' + SVG.prev + '</button>');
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
    if (e.key === 'Escape' && menuOpen) { setMenu(false); return; }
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

  // ── "More" & Low data ──
  actions.more = function () { if (scrubMoved) return; setMenu(!menuOpen); };
  actions['low-toggle'] = function () {
    if (!window.MusterNet) return;
    var next = window.MusterNet.isLow() ? 'off' : 'on';
    window.MusterNet.setLow(next);
    var h = buildMenu();
    var nav = dockBox && dockBox.firstElementChild;
    if (nav && h) nav.style.setProperty('--h', h + 'px');
    var sw = nav && nav.querySelector('.sw');
    if (sw) sw.focus({ preventScroll: true });
  };
  actions.low = function (b) {
    if (!window.MusterNet) return;
    window.MusterNet.setLow(b.getAttribute('data-v'));
    sync();
  };
  actions.signout = function () { setMenu(false); press('@logout'); };

  // ── taps ──
  document.addEventListener('click', function (e) {
    if (!on || !e.target.closest) return;
    var nav = e.target.closest('[data-mob-nav]');
    if (nav) {
      if (scrubMoved) { scrubMoved = false; return; }
      var id = nav.getAttribute('data-mob-nav');
      if (menuOpen) setMenu(false);
      var top = openSheets[openSheets.length - 1];
      if (top && top.el && top.el.contains(nav)) { top.close(function () { press(id); }); return; }
      if (nav.classList.contains('dk') && isOpen($(id))) { window.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' }); return; }
      press(id);
      return;
    }
    var act = e.target.closest('[data-mob]');
    if (act && !act.disabled && actions[act.getAttribute('data-mob')]) actions[act.getAttribute('data-mob')](act, e);
  });
  function still() { return html.classList.contains('low-data') || window.matchMedia('(prefers-reduced-motion: reduce)').matches; }

  function typing(el) { return Boolean(el && el.matches && el.matches('textarea,select,input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=file])')); }
  document.addEventListener('focusin', function (e) { html.classList.toggle('mob-typing', on && typing(e.target)); });
  document.addEventListener('focusout', function () { html.classList.remove('mob-typing'); });
  window.addEventListener('scroll', function () { if (on) html.classList.toggle('mob-scrolled', window.scrollY > 6); }, { passive: true });
  window.addEventListener('resize', function () { if (on) sync(); }, { passive: true });

  function loadFont() {
    if (!on || fontTag || (window.MusterNet && window.MusterNet.isLow())) return;
    fontTag = make('link');
    fontTag.rel = 'stylesheet';
    fontTag.href = 'https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap';
    document.head.appendChild(fontTag);
  }
  document.addEventListener('muster:low-data', loadFont);

  function start() {
    if (on || !cfg) return;
    on = true; turn++;
    html.classList.add('mob');
    var bar = document.querySelector(cfg.bar);
    barText = make('div', 'mob-bar-t', '<h1 class="mob-title"></h1><p class="mob-sub" hidden></p>');
    bar.insertBefore(barText, bar.firstChild);
    fogEl = make('div', 'fog');
    document.body.appendChild(fogEl);
    dockBox = make('div', 'mob-dockw', dockHtml());
    document.body.appendChild(dockBox);
    wireDockScrub(dockBox.querySelector('.dk-row'));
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
    setMenu(false);
    openSheets.slice().forEach(function (s) { s.close(); });
    on = false;
    html.classList.remove('mob', 'mob-scrolled', 'mob-typing', 'mob-locked');
    html.removeAttribute('data-mob-page');
    if (watcher) watcher.disconnect();
    document.querySelectorAll('.mob-own').forEach(function (el) { el.remove(); });
    [barText, dockBox, fogEl, scrimEl, themeTag].forEach(function (el) { if (el) el.remove(); });
    barText = dockBox = fogEl = scrimEl = themeTag = watcher = null;
    if (cfg.stop) cfg.stop();
  }
  function follow() { if (media.matches) start(); else { stop(); html.classList.remove('mob'); } }
  if (media.addEventListener) media.addEventListener('change', follow); else media.addListener(follow);
  document.addEventListener('DOMContentLoaded', function () { if (!cfg) html.classList.remove('mob'); });

  // ── shared pieces ──
  /** Capped pill button matching muster.mobile.css `.btn` + `.cap` */
  function btnCap(label, iconHtml, cls, attr) {
    return '<button type="button" class="btn ' + (cls || '') + '"' + (attr ? ' ' + attr : '') + '>' +
      '<span class="lbl">' + esc(label) + '</span><span class="cap">' + (iconHtml || SVG.next) + '</span></button>';
  }

  /**
   * The day as vertical period bars with a sliding white marker underneath.
   * @param {Array<{t:string, n?:number, k:string, p?:number, note?:string, say?:string, brk?:boolean, id?:string, on?:boolean}>} parts
   * @param {string} label
   * @param {string=} action  Optional data-mob action name when tapping a bar
   */
  function strip(parts, label, action) {
    var mark = { ok: SVG.check, no: SVG.cross, self: SVG.cross, part: SVG.dash, off: SVG.dash, late: SVG.ex, now: SVG.clock, free: SVG.dash };
    var total = parts.reduce(function (sum, s) { return sum + (s.n || 1); }, 0) || 1;
    var activePos = -1, cursor = 0, activeSpan = 1, activeIdx = 0;
    parts.forEach(function (s, idx) {
      if (s.on) { activePos = cursor; activeSpan = s.n || 1; activeIdx = idx; }
      cursor += (s.n || 1);
    });
    if (activePos < 0) {
      cursor = 0;
      parts.forEach(function (s, idx) {
        if (activePos < 0 && s.k === 'now') { activePos = cursor; activeSpan = s.n || 1; activeIdx = idx; }
        cursor += (s.n || 1);
      });
    }
    var gapPx = 5;
    var u = '(100% - ' + ((total - 1) * gapPx) + 'px) / ' + total;
    var marker = activePos >= 0
      ? '<div class="bars-m" aria-hidden="true"><i style="left:calc((' + u + ') * ' + activePos + ' + ' + (activePos * gapPx) + 'px);width:calc((' + u + ') * ' + activeSpan + ' + ' + ((activeSpan - 1) * gapPx) + 'px)"></i></div>'
      : '';
    var tag = action ? 'button' : 'span';
    return '<div class="bars" style="--cols:' + total + '" role="group" aria-label="' + esc(label) + '">' + parts.map(function (s, idx) {
      var kCls = s.k === 'up' || s.k === 'next' ? '' : s.k === 'self' ? 'no' : s.k === 'part' ? 'late' : s.k === 'off' ? 'free' : s.k;
      var fill = s.k === 'now' && s.p != null ? '<i class="fill" style="--p:' + Math.round(s.p) + '%"></i>' : '';
      var ic = mark[s.k] || SVG.ring;
      var pressed = action ? ' aria-pressed="' + (idx === activeIdx && activePos >= 0) + '" data-mob="' + esc(action) + '" data-idx="' + idx + '"' : '';
      return '<' + tag + (action ? ' type="button"' : '') + ' class="bar ' + esc(kCls) + '" style="grid-column:span ' + (s.n || 1) + '"' + pressed +
        (s.say ? ' aria-label="' + esc(s.say) + '"' : '') + '>' + fill + '<span>' + esc(s.t) + '</span>' + ic + '</' + tag + '>';
    }).join('') + '</div>' + marker;
  }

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
  function week(days, action) {
    var onIdx = -1;
    days.forEach(function (d, i) { if (d.on) onIdx = i; });
    var th = onIdx >= 0 ? '<div class="th" style="transform:translateX(' + (onIdx * 100) + '%)"></div>' : '';
    return '<div class="mob-week" role="group" aria-label="Days">' + th + days.map(function (d) {
      return '<button type="button" data-mob="' + action + '" data-date="' + esc(d.date) + '" class="mob-wd' + (onIdx >= 0 ? ' in-th' : '') + (d.today ? ' is-today' : '') + (d.off ? ' is-off' : '') + '" aria-pressed="' + Boolean(d.on) + '" aria-label="' + esc(d.say) + '">' +
        '<span>' + esc(d.dow) + '</span><b>' + esc(d.day) + '</b>' + (d.dot ? '<i class="' + esc(d.dot) + '"></i>' : '') + '</button>';
    }).join('') + '</div>';
  }
  function hm(text) { return String(text || '').replace(/\s*[AP]M$/i, ''); }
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
  function draw(el, inner) {
    if (!el || (el._mob === inner && el._turn === turn)) return;
    el._mob = inner; el._turn = turn;
    el.innerHTML = inner;
  }
  function own(view) {
    var box = view.querySelector('.mob-own');
    if (!box) { box = make('div', 'mob-own mob-view'); view.appendChild(box); }
    return box;
  }
  function wait(rows) { return '<div class="mob-sks" role="status" aria-label="Loading">' + '<span class="mob-sk"></span>'.repeat(rows) + '</div>'; }
  function failed(message, attr) {
    return '<div class="mob-empty" role="alert"><b>This did not load</b><p>' + esc(message) + '</p><button type="button" class="mob-btn soft" ' + attr + '>Try again</button></div>';
  }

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
    esc: esc, icon: icon, svg: SVG, strip: strip, btnCap: btnCap, row: row, gap: gap, week: week, hm: hm, empty: empty, swipe: swipe, draw: draw, own: own, wait: wait, failed: failed,
    DAY: DAY, MONTH: MONTH, capital: capital, plural: plural, periodWords: periodWords, breakName: breakName, greeting: greeting, clock: clock, addDays: addDays, dow: dow, dm: dm, span: span
  };
})();
