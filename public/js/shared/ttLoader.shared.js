/**
 * public/js/shared/ttLoader.shared.js
 * Weft × Muster page loader for the Timetable page. Markup: #wm-loader and #wm-fly in timetable.html. Styles: ttLoader.css.
 *
 * Loaded synchronously right after the loader markup so the intro starts on first paint. Nothing here knows about the
 * timetable itself: the page drives it.
 *
 *   WMLoader.step(i, text, subHtml)  moves the step dots, the message and the thread (i is 0-based)
 *   WMLoader.finish(done)            plays the exit: the dark loader closes onto the sidebar slot while the Weft icon
 *                                    flies in. Waits for the intro to finish first. `done` runs once the page is clear.
 *   WMLoader.hide()                  removes the loader at once (access denied, errors)
 *
 * Safety: the loader can never be left covering the page. finish() and hide() always end in teardown(), and teardown()
 * also runs from a hard timer if an animation event never arrives.
 */
(function () {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  var el = doc.getElementById('wm-loader');
  if (!el) return;

  var fly = doc.getElementById('wm-fly');
  var RM = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // First visit this session plays the full intro; repeat visits play it faster.
  var seen = false;
  try { seen = sessionStorage.getItem('wm_loader_seen') === '1'; sessionStorage.setItem('wm_loader_seen', '1'); } catch (e) { /* storage blocked: treat as first visit */ }
  var K = seen ? 0.6 : 1;                 // CSS animation scale
  var TK = RM ? 0.001 : K;                // JS timer scale (CSS collapses to ~0 under reduced motion)
  var MIN_INTRO_MS = RM ? 0 : Math.round(2300 * K);

  var t0 = Date.now();
  var finishing = false;
  var gone = false;
  var timers = [];
  var waiting = [];

  root.style.setProperty('--wm-k', String(K));
  root.classList.add('wm-loading');

  function after(ms, fn) { timers.push(setTimeout(fn, ms * TK)); }
  function byId(id) { return doc.getElementById(id); }

  // Thread burst between the two logos
  (function buildBurst() {
    var host = byId('wm-burst');
    if (!host) return;
    var colours = ['#ff6b4a', '#4caf50', '#f3f2ff', '#ff6b4a', '#a5d6a7'];
    for (var n = 0; n < 26; n++) {
      var p = doc.createElement('i');
      var size = 5 + (n % 3) * 2;
      p.style.cssText = '--a:' + (n * 360 / 26) + 'deg;--d:' + (70 + (n % 4) * 34) + 'px;--c:' + colours[n % 5] + ';width:' + size + 'px;height:' + size + 'px';
      host.appendChild(p);
    }
  })();

  var dots = el.querySelectorAll('.wm-step');
  var thread = el.querySelector('.wm-thread');
  var msg = byId('loader-msg');
  var eta = byId('loader-eta');

  function paintDots(i) {
    for (var s = 0; s < dots.length; s++) dots[s].className = 'wm-step' + (s < i ? ' wm-done' : s === i ? ' wm-active' : '');
    if (thread) thread.style.setProperty('--p', Math.min(100, ((i + 1) / dots.length) * 100) + '%');
  }

  function step(i, text, subHtml) {
    if (gone || finishing) return;
    if (msg && text != null && msg.textContent !== text) {
      msg.classList.add('wm-msg-fade');
      setTimeout(function () { msg.textContent = text; msg.classList.remove('wm-msg-fade'); }, 120);
    }
    if (eta && subHtml !== undefined) eta.innerHTML = subHtml;   // trusted strings from the page (it already did this)
    paintDots(i);
  }

  function pickSlot() {
    var slots = [byId('wm-slot-sb'), byId('wm-slot-top')];
    for (var n = 0; n < slots.length; n++) if (slots[n] && slots[n].getClientRects().length) return slots[n];
    return null;
  }

  function teardown() {
    if (gone) return;
    gone = true;
    timers.forEach(clearTimeout);
    timers = [];
    if (fly) fly.style.display = 'none';
    if (el.parentNode) el.parentNode.removeChild(el);
    root.classList.remove('wm-loading');
    root.style.removeProperty('--wm-k');
    var cbs = waiting; waiting = [];
    cbs.forEach(function (cb) { try { cb(); } catch (e) { /* a failing callback must not strand the others */ } });
  }

  function flyIn(slot) {
    var svg = byId('wm-weft');
    if (!fly || !svg || !svg.getBoundingClientRect || !fly.animate) { land(); return; }
    var r = svg.getBoundingClientRect();
    var vb = svg.viewBox.baseVal;
    var s = r.width / vb.width;
    // The Weft icon sits at x 1328..1929, y 76..771 of the wordmark's viewBox.
    var sx = r.left + (1328 - vb.x) * s, sy = r.top + (76 - vb.y) * s, sw = 601 * s, sh = 695 * s;
    var t = slot.getBoundingClientRect();
    fly.style.cssText = 'display:block;color:#f3f2ff;left:' + t.left + 'px;top:' + t.top + 'px;width:' + t.width + 'px;height:' + t.height + 'px';
    void fly.offsetWidth;
    fly.style.color = '#1d1b3a';
    el.classList.add('wm-flying');
    var a = fly.animate(
      [{ transform: 'translate(' + (sx - t.left) + 'px,' + (sy - t.top) + 'px) scale(' + (sw / t.width) + ',' + (sh / t.height) + ')' },
       { transform: 'translate(0,0) scale(1)' }],
      { duration: RM ? 1 : 1000 * K, easing: 'cubic-bezier(.3,1.2,.4,1)' }
    );
    a.onfinish = land;
  }

  function land() {
    if (fly) fly.style.display = 'none';
    root.classList.remove('wm-loading');          // both slots become visible
    root.classList.add('wm-landed');              // coral ring pulse around the slot
    setTimeout(function () { root.classList.remove('wm-landed'); }, 1300);
  }

  function exit() {
    if (gone) return;
    var slot = pickSlot();
    if (slot) {
      var lr = el.getBoundingClientRect(), tt = slot.getBoundingClientRect();
      el.style.setProperty('--cx', (tt.left + tt.width / 2 - lr.left) + 'px');
      el.style.setProperty('--cy', (tt.top + tt.height / 2 - lr.top) + 'px');
    }
    for (var s = 0; s < dots.length; s++) dots[s].className = 'wm-step wm-done';
    if (thread) thread.style.setProperty('--p', '100%');
    el.classList.add('wm-exit');
    if (slot) after(480, function () { flyIn(slot); });
    else land();
    // The close takes 1.55s (delay .45 + 1.1). Clean up just after, and again from a hard timer regardless.
    after(1700, teardown);
    timers.push(setTimeout(teardown, 4000));
  }

  function finish(done) {
    if (typeof done === 'function') { if (gone) { done(); return; } waiting.push(done); }
    if (gone || finishing) return;
    finishing = true;
    var wait = Math.max(0, MIN_INTRO_MS - (Date.now() - t0));   // let the intro play out
    setTimeout(exit, wait);
    // Whatever happens, the page is clear within wait + 4s.
    timers.push(setTimeout(teardown, wait + 4000));
  }

  function hide() {
    finishing = true;
    teardown();
  }

  // Intro: start the animation on the next frame so the initial state is painted first.
  paintDots(0);
  if (thread) thread.style.setProperty('--p', (100 / Math.max(1, dots.length)) + '%');
  (window.requestAnimationFrame || setTimeout)(function () { el.classList.add('wm-play'); });

  window.WMLoader = { step: step, finish: finish, hide: hide };
})();
