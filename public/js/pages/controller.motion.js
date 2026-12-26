/**
 * public/js/pages/controller.motion.js
 * Motion and live graphs of the Controller page (/hod). Styles: css/controller.motion.css.
 * - Sliding pills: the tab bars and segmented switches (the Manage × Matrix pills in this page's colours)
 * - One entrance after a skeleton is replaced. Live updates and typing in a search box never replay it.
 * - Numbers that count up, and mark themselves when a live update changes them
 * - CtrlGraph: classes by period, small meters
 * - CtrlLive: refreshes the open screen in the background (server events, plus once a minute)
 * Loaded after controller.enhancements.js (CtrlSkeleton) and before controller.screens.js.
 */
(function (global) {
  'use strict';

  var esc = global.escapeHtml;
  var byId = function (id) { return document.getElementById(id); };
  var RAILS = '.cx-tabs, .cx-seg';
  var NUMBERS = '.cx-num-v, .ix-kpi-val';
  var reduced = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  // ── Sliding pills ──
  function placePill(rail) {
    var on = rail.querySelector('.act');
    var box = on && on.offsetWidth ? [on.offsetLeft, on.offsetTop, on.offsetWidth, on.offsetHeight].join(' ') : '';
    if (rail._cxBox === box) return;
    var first = !rail._cxBox;
    rail._cxBox = box;
    rail.classList.toggle('has-pill', Boolean(box));
    if (!box) return;
    // The first placement, and the first after the screen was hidden, must not slide in from somewhere else.
    if (first) rail.classList.add('no-slide');
    box.split(' ').forEach(function (v, i) { rail.style.setProperty(['--px', '--py', '--pw', '--ph'][i], v + 'px'); });
    if (first) { void rail.offsetWidth; rail.classList.remove('no-slide'); }
  }

  function watchRails() {
    var resized = new ResizeObserver(function (entries) {
      new Set(entries.map(function (e) { return e.target.closest(RAILS); })).forEach(function (rail) { if (rail) placePill(rail); });
    });
    document.querySelectorAll(RAILS).forEach(function (rail) {
      new MutationObserver(function () { placePill(rail); }).observe(rail, { subtree: true, attributes: true, attributeFilter: ['class'] });
      resized.observe(rail);
      Array.from(rail.children).forEach(function (b) { resized.observe(b); });
      placePill(rail);
    });
  }

  // ── Numbers ──
  var _shown = {}; // last value of each number, so a redrawn row counts from there and not from 0

  function numberKey(el) {
    var label = el.nextElementSibling;
    return el.id || (el.closest('[id]') || {}).id + ':' + (label ? label.textContent : '');
  }

  function countTo(el) {
    var text = el.textContent.trim();
    if (el._cxText === text) return; // our own write
    var m = /^(\d+(?:\.\d+)?)(%?)$/.exec(text);
    cancelAnimationFrame(el._cxFrame);
    el._cxText = text;
    if (!m) return;
    var key = numberKey(el);
    var known = Object.prototype.hasOwnProperty.call(_shown, key);
    var from = known ? _shown[key] : 0;
    var to = Number(m[1]);
    _shown[key] = to;
    if (from === to || reduced.matches || document.hidden) return;
    if (known) {
      el.classList.remove('cx-changed');
      void el.offsetWidth;
      el.classList.add('cx-changed');
    }
    var places = (m[1].split('.')[1] || '').length;
    var began = performance.now();
    var step = function (now) {
      var t = Math.min(1, Math.max(0, (now - began) / 600));
      el._cxText = t < 1 ? (from + (to - from) * (1 - Math.pow(1 - t, 3))).toFixed(places) + m[2] : text;
      el.textContent = el._cxText;
      if (t < 1) el._cxFrame = requestAnimationFrame(step);
    };
    step(began);
  }

  // ── Skeleton out, content in ──
  function isSkeleton(node) { return node.nodeType === 1 && /(^|\s)ctrl-skel-/.test(node.className); }

  function panelNumbers(node) {
    var panel = node.closest('.ctrl-tab-panel') || node.closest('.ctrl-page');
    return panel ? panel.querySelectorAll('.cx-num-v[id]') : [];
  }

  function onChanges(records) {
    records.forEach(function (r) {
      var box = r.target;
      if (r.addedNodes.length && Array.prototype.some.call(r.addedNodes, isSkeleton)) {
        // While a list loads, the numbers above it are loading too.
        panelNumbers(box).forEach(function (n) { if (n.textContent.trim() === '—') n.classList.add('ctrl-kpi-loading'); });
      } else if (r.removedNodes.length && Array.prototype.some.call(r.removedNodes, isSkeleton) && !Array.prototype.some.call(box.children, isSkeleton)) {
        panelNumbers(box).forEach(function (n) { n.classList.remove('ctrl-kpi-loading'); });
        clearTimeout(box._cxEnter);
        box.classList.add('cx-enter');
        box._cxEnter = setTimeout(function () { box.classList.remove('cx-enter'); }, 1000);
      }
      if (!r.addedNodes.length) return;
      if (box.matches && box.matches(NUMBERS)) { box.classList.remove('ctrl-kpi-loading'); countTo(box); }
      r.addedNodes.forEach(function (n) { if (n.nodeType === 1 && n.isConnected) n.querySelectorAll(NUMBERS).forEach(countTo); });
    });
  }

  // ── Tooltip shared by the graphs: any element with data-tip ──
  var _tip = null;
  function showTip(el) {
    if (!_tip) {
      _tip = document.createElement('div');
      _tip.className = 'cx-gtip';
      _tip.setAttribute('role', 'status');
      document.body.appendChild(_tip);
    }
    _tip.textContent = el.getAttribute('data-tip');
    _tip.classList.add('is-on');
    var r = el.getBoundingClientRect();
    var w = _tip.offsetWidth;
    _tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    _tip.style.top = Math.max(8, r.top - _tip.offsetHeight - 8) + 'px';
  }
  function hideTip() { if (_tip) _tip.classList.remove('is-on'); }
  document.addEventListener('pointerover', function (e) {
    if (e.pointerType !== 'mouse') { hideTip(); return; }
    var el = e.target.closest && e.target.closest('[data-tip]');
    if (el) showTip(el); else hideTip();
  });
  document.addEventListener('pointerout', function (e) {
    var el = e.target.closest && e.target.closest('[data-tip]');
    if (!el) return;
    var rel = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-tip]') : null;
    if (rel !== el) hideTip();
  });
  document.addEventListener('pointerdown', hideTip, true);
  document.addEventListener('click', hideTip, true); // a click opens something: the tip must not stay on top of it
  document.addEventListener('scroll', hideTip, true);
  window.addEventListener('resize', hideTip);
  window.addEventListener('blur', hideTip);
  document.addEventListener('visibilitychange', function () { if (document.hidden) hideTip(); });
  document.documentElement.addEventListener('pointerleave', hideTip);

  // ── Classes by period: how much of today is marked ──
  var PARTS = [['done', 'Marked'], ['open', 'Can still mark'], ['bad', 'Not marked, or no teacher'], ['todo', 'Still to come']];
  var PART_OF = { marking_window: 'open', overdue: 'bad', unmarked: 'bad', needs_substitute: 'bad', leave_pending_principal: 'bad' };
  var NO_CLASS = ['cancelled', 'holiday', 'exam', 'non_teaching'];

  function partOf(tile) {
    var state = (tile.derived || {}).state;
    if (NO_CLASS.indexOf(state) !== -1) return null;
    return tile.attendance && tile.attendance.savedAt ? 'done' : PART_OF[state] || 'todo';
  }

  function periods(target, tiles) {
    var el = byId(target);
    if (!el) return;
    var total = { done: 0, open: 0, bad: 0, todo: 0 };
    var byPeriod = {};
    (tiles || []).forEach(function (t) {
      var part = partOf(t);
      if (!part) return;
      var p = byPeriod[t.periodNumber] || (byPeriod[t.periodNumber] = { no: Number(t.periodNumber), start: t.start, now: false, done: 0, open: 0, bad: 0, todo: 0, all: 0 });
      p[part]++; p.all++; total[part]++;
      if (t.isCurrentPeriod) p.now = true;
    });
    var list = Object.keys(byPeriod).map(function (k) { return byPeriod[k]; }).sort(function (a, b) { return a.no - b.no; });
    if (!list.length) { el.innerHTML = '<div class="cx-empty">No classes today.</div>'; return; }

    var shape = list.map(function (p) { return p.no; }).join();
    var plot = el.querySelector('.cg-plot');
    if (!plot || plot.getAttribute('data-shape') !== shape) {
      el.innerHTML = '<div class="cg-key">' + PARTS.map(function (x) { return '<span class="cg-key-i"><i class="cg-dot is-' + x[0] + '"></i>' + x[1] + ' <b data-key="' + x[0] + '"></b></span>'; }).join('') + '</div>' +
        '<div class="cg-plot" data-shape="' + esc(shape) + '">' + list.map(function (p) {
          return '<div class="cg-col" tabindex="0"><div class="cg-bar">' + PARTS.slice().reverse().map(function (x) { return '<i class="cg-seg is-' + x[0] + '"></i>'; }).join('') + '</div><span class="cg-x"></span></div>';
        }).join('') + '</div>';
      plot = el.querySelector('.cg-plot');
      void plot.offsetWidth; // the bars start at 0 and grow
    }
    var most = Math.max.apply(null, list.map(function (p) { return p.all; }));
    PARTS.forEach(function (x) { el.querySelector('[data-key=' + x[0] + ']').textContent = total[x[0]]; });
    list.forEach(function (p, i) {
      var col = plot.children[i];
      col.classList.toggle('is-now', p.now);
      col.querySelector('.cg-x').textContent = p.now ? 'P' + p.no + ', now' : 'P' + p.no;
      col.setAttribute('data-tip', 'Period ' + p.no + (p.start ? ', ' + p.start : '') + '\n' + PARTS.filter(function (x) { return p[x[0]]; }).map(function (x) { return x[1] + ': ' + p[x[0]]; }).join('\n'));
      col.setAttribute('aria-label', col.getAttribute('data-tip').replace(/\n/g, ', '));
      PARTS.forEach(function (x) {
        var seg = col.querySelector('.is-' + x[0]);
        seg.style.height = (p[x[0]] / most * 100) + '%';
        seg.classList.toggle('is-none', !p[x[0]]);
      });
    });
  }

  // ── Small meter under a number in a table or card ──
  function meter(value, max, tone) {
    var part = Number(max) > 0 ? Math.min(1, Math.max(0, Number(value) / Number(max))) : 0;
    return '<span class="cx-meter' + (tone ? ' is-' + tone : '') + '" aria-hidden="true"><i style="--v:' + part.toFixed(3) + '"></i></span>';
  }
  function pctTone(pct, min) { return pct == null ? '' : pct >= (min || 75) ? 'ok' : pct >= (min || 75) - 10 ? 'low' : 'bad'; }

  // ── Two or more parts of one total ──
  function parts(target, items) {
    var el = byId(target);
    if (!el) return;
    var total = items.reduce(function (n, x) { return n + x.value; }, 0);
    el.innerHTML = total ? '<div class="cg-key">' + items.map(function (x) { return '<span class="cg-key-i"><i class="cg-dot is-' + x.tone + '"></i>' + esc(x.label) + ' <b>' + Number(x.value) + '</b></span>'; }).join('') + '</div>' +
      '<div class="cg-parts">' + items.filter(function (x) { return x.value; }).map(function (x) {
        return '<i class="is-' + x.tone + '" tabindex="0" style="flex-grow:' + Number(x.value) + '" data-tip="' + esc(x.label + '\n' + x.value + ' of ' + total) + '" aria-label="' + esc(x.label + ', ' + x.value + ' of ' + total) + '"></i>';
      }).join('') + '</div>' : '';
  }

  // ── Live refresh ──
  var _due = null;
  var _lastRun = 0;
  var REFRESH = {
    'overview': function () { global.CtrlScreens.refreshOverview(); },
    'live': function () { global.reloadLiveBoardData(); if (global.CtrlDay) global.CtrlDay.refresh('lv-day'); },
    'attendance/summary': function () { global.CtrlAttendance.load(); },
    'department/scorecard': function () { global.loadDepartmentScorecard(); }
  };

  function runRefresh() {
    _due = null;
    var page = global._activePage;
    var tab = (global._activeTabs || {})[page];
    var job = REFRESH[tab ? page + '/' + tab : page];
    // Not while the page is in the background, shows a past moment, or has a menu open that a redraw would close.
    if (!job || document.hidden || global._timeMachineActive || document.querySelector('.ctrl-page.act .cx-more[open]')) return;
    _lastRun = Date.now();
    global.CtrlSkeleton.quietly(job);
  }

  // Many classes are saved at the same moment, so events are gathered: at most one refresh in 8 seconds.
  function changed() {
    if (!_due) _due = setTimeout(runRefresh, Math.max(1200, _lastRun + 8000 - Date.now()));
  }

  function stamp(id) {
    var el = byId(id);
    if (el) el.textContent = 'Updated ' + new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  }

  global.CtrlGraph = { periods: periods, meter: meter, pctTone: pctTone, parts: parts, stamp: stamp };
  global.CtrlLive = { changed: changed };

  watchRails();
  new MutationObserver(onChanges).observe(document.body, { subtree: true, childList: true });
  setInterval(function () { if (Date.now() - _lastRun > 45000) runRefresh(); }, 60000);
})(window);
