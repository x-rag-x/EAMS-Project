/**
 * public/js/shared/envToggle.shared.js
 * The one Development / Production toggle (styles: css/envToggle.css). Every page and view uses this one.
 *
 * It always shows both sides. A side that cannot be opened keeps its place and gets a padlock; hovering
 * either side, or focusing the toggle, says what that side is and why it is locked.
 *
 * mount(host, { id, mode, locks, onChange }) returns { set({ mode, locks }) }
 *   locks     { development: reason, production: reason }; an empty reason means the side is open
 *   onChange  (mode) => Promise. The page switches, then calls set() with the new mode. If it does not,
 *             the thumb goes back.
 *
 * The locks are only a display hint. The server decides who may read drafts.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MusterEnvToggle = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const DEV = 'development';
  const PROD = 'production';

  const TEXT = {
    production: {
      current: {
        title: 'Production is special',
        body: 'This is the live timetable that students and staff follow. A draft reaches it only after HoD approval.',
        foot: 'You are viewing it now'
      },
      available: {
        title: 'Production is special',
        body: 'This is the live timetable that students and staff follow. A draft reaches it only after HoD approval.',
        foot: 'Click to switch to Production'
      },
      locked: { title: 'Production is special, so it is locked here' }
    },
    development: {
      current: {
        title: 'This is your draft space',
        body: 'Changes here are saved to a draft. Students and staff see nothing until it is approved and goes live.',
        foot: 'You are working here now'
      },
      available: {
        title: 'Development is your workshop',
        body: 'Try changes on a draft. The live timetable stays exactly as it is while you work.',
        foot: 'Click to switch to Development'
      },
      locked: { title: 'Development is locked' }
    }
  };

  // The lock reason for an account that may not open drafts at all
  const NO_DRAFTS = 'Your account has Production access only. Drafts are built by timetable coordinators and reviewed by HoDs.';

  const other = (side) => (side === PROD ? DEV : PROD);

  /** What one side says when it is hovered: { state, title, body, foot }. The side in use is never locked. */
  function describe(side, mode, locks) {
    const reason = side !== mode && locks ? locks[side] : '';
    if (reason) return { state: 'locked', title: TEXT[side].locked.title, body: reason, foot: '' };
    const state = side === mode ? 'current' : 'available';
    return { state, ...TEXT[side][state] };
  }

  const svg = (cls, paths) => '<span class="' + cls + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
    + 'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg></span>';
  const LOCK = '<rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path>';
  const ICON = {
    development: '<path d="M4 17l6-5-6-5M12 19h8"></path>',
    production: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"></path>'
      + '<path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"></path>'
      + '<path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"></path><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"></path>'
  };
  const sideHtml = (side, label) => '<span class="env-side" data-side="' + side + '">'
    + svg('env-ic', ICON[side]) + svg('env-lock', LOCK) + label + '</span>';

  const mix = (a, b, t) => {
    const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const x = p(a);
    const y = p(b);
    return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
  };

  function mount(host, opts) {
    const id = opts.id || 'envToggle';
    let mode = opts.mode === PROD ? PROD : DEV;
    let locks = opts.locks || {};

    host.innerHTML = '<button type="button" class="env-toggle" id="' + id + '" role="switch" aria-label="Production environment" aria-describedby="' + id + '-tip">'
      + '<span class="env-thumb" aria-hidden="true"></span>'
      + sideHtml(DEV, 'Development') + sideHtml(PROD, 'Production') + '</button>';
    const btn = host.firstElementChild;
    const thumb = btn.querySelector('.env-thumb');
    const sides = { development: btn.querySelector('[data-side="development"]'), production: btn.querySelector('[data-side="production"]') };
    const icons = { development: sides.development.querySelector('.env-ic'), production: sides.production.querySelector('.env-ic') };
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isLocked = (side) => describe(side, mode, locks).state === 'locked';

    // ── Hover text. It sits on <body>: the topbar clips whatever hangs below it. ──
    const tip = document.createElement('div');
    tip.className = 'env-tip';
    tip.id = id + '-tip';
    tip.setAttribute('role', 'tooltip');
    tip.innerHTML = '<span class="env-tip-hd">' + svg('env-lock', LOCK) + '<strong></strong></span><span class="env-tip-body"></span><span class="env-tip-foot"></span>';
    document.body.appendChild(tip);
    const tipTitle = tip.querySelector('strong');
    const tipBody = tip.querySelector('.env-tip-body');
    const tipFoot = tip.querySelector('.env-tip-foot');
    let tipSide = null;

    const fillTip = (side) => {
      const d = describe(side, mode, locks);
      tip.dataset.side = side;
      tip.dataset.state = d.state;
      tipTitle.textContent = d.title;
      tipBody.textContent = d.body;
      tipFoot.textContent = d.foot;
    };
    const showTip = (side) => {
      tipSide = side;
      fillTip(side);
      const r = sides[side].getBoundingClientRect();
      const centre = r.left + r.width / 2;
      const left = Math.max(8, Math.min(centre - tip.offsetWidth / 2, document.documentElement.clientWidth - tip.offsetWidth - 8));
      tip.style.left = left + 'px';
      tip.style.top = (btn.getBoundingClientRect().bottom + 10) + 'px';
      tip.style.setProperty('--env-tip-arrow', (centre - left) + 'px');
      tip.classList.add('is-open');
    };
    const hideTip = () => { tipSide = null; tip.classList.remove('is-open'); };
    // Which side the keyboard reads: the locked one if there is one, else the side in use
    const focusSide = () => (isLocked(other(mode)) ? other(mode) : mode);
    fillTip(focusSide());

    const sideAt = (x) => {
      const r = btn.getBoundingClientRect();
      return x < r.left + r.width / 2 ? DEV : PROD;
    };

    // ── Thumb. pos 0 = Development, 1 = Production. ──
    let pos = mode === PROD ? 1 : 0;
    let raf = null;
    let vel = 0;
    let drag = null;

    const stop = () => { if (raf) { cancelAnimationFrame(raf); raf = null; } };

    const paint = () => {
      const t = Math.min(1, Math.max(0, pos));
      const from = mix('#f4f2ff', '#ff8a66', t);
      thumb.style.transform = 'translateX(calc((100% + 8px) * ' + Math.min(1.03, Math.max(-0.03, pos)) + '))';
      thumb.style.background = 'linear-gradient(135deg,' + from + ',' + mix('#d9d5fb', '#ff6b4a', t) + ')';
      thumb.style.boxShadow = '0 6px 26px ' + from + '88';
      sides.development.style.color = mix('#1d1b3a', isLocked(DEV) ? '#8f8cba' : '#a6a3cf', t);
      sides.production.style.color = mix(isLocked(PROD) ? '#8f8cba' : '#a6a3cf', '#1d1b3a', t);
      icons.development.style.transform = 'rotate(' + (-90 * t) + 'deg) scale(' + (1.15 - 0.3 * t) + ')';
      icons.production.style.transform = 'rotate(' + (45 * (1 - t)) + 'deg) scale(' + (0.85 + 0.3 * t) + ')';
    };

    const settle = () => {
      const target = mode === PROD ? 1 : 0;
      stop();
      if (reduced || pos === target) { pos = target; paint(); return; }
      vel = 0;
      const step = () => {
        vel = (vel + (target - pos) * 0.14) * 0.7;
        pos += vel;
        if (Math.abs(target - pos) < 0.002 && Math.abs(vel) < 0.002) { raf = null; pos = target; paint(); return; }
        paint();
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };

    const sync = () => {
      [DEV, PROD].forEach((side) => sides[side].classList.toggle('is-locked', isLocked(side)));
      const fixed = isLocked(other(mode));
      btn.classList.toggle('is-fixed', fixed);
      btn.setAttribute('aria-checked', mode === PROD ? 'true' : 'false');
      if (fixed) btn.setAttribute('aria-disabled', 'true');
      else btn.removeAttribute('aria-disabled');
      if (tipSide) showTip(tipSide);
      else fillTip(focusSide());
    };

    function set(next) {
      if (next.mode) mode = next.mode === PROD ? PROD : DEV;
      if (next.locks) locks = next.locks;
      drag = null;
      btn.classList.remove('is-dragging');
      sync();
      settle();
    }

    const refuse = (side, fromMouse) => {
      if (fromMouse) showTip(side);
      sides[side].classList.remove('is-refused');
      void sides[side].offsetWidth; // restart the shake
      sides[side].classList.add('is-refused');
    };

    const choose = (next, fromMouse) => {
      if (next === mode) { settle(); return; }
      if (isLocked(next)) { refuse(next, fromMouse); settle(); return; }
      Promise.resolve(opts.onChange(next)).finally(settle);
    };

    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const target = other(mode);
      if (isLocked(target)) { // nothing to drag to
        if (sideAt(e.clientX) === target) refuse(target, e.pointerType === 'mouse');
        return;
      }
      try { btn.setPointerCapture(e.pointerId); } catch (_) { /* already released */ }
      stop();
      drag = { x: e.clientX, p: pos, moved: false };
      btn.classList.add('is-dragging');
    });
    btn.addEventListener('pointermove', (e) => {
      if (!drag) {
        if (e.pointerType !== 'mouse') { hideTip(); return; }
        const side = sideAt(e.clientX);
        if (side !== tipSide) showTip(side);
        return;
      }
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 4 && !drag.moved) { drag.moved = true; hideTip(); }
      pos = Math.min(1, Math.max(0, drag.p + dx / (btn.clientWidth / 2)));
      paint();
    });
    const release = (e) => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      btn.classList.remove('is-dragging');
      // A drag snaps to whichever half it lands in; a click toggles environments.
      const fromMouse = Boolean(e && e.pointerType === 'mouse');
      if (moved) choose(pos > 0.5 ? PROD : DEV, fromMouse);
      else choose(other(mode), fromMouse);
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', () => { if (!drag) hideTip(); });
    btn.addEventListener('blur', hideTip);
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { hideTip(); return; }
      const next = { ArrowLeft: DEV, ArrowRight: PROD, Enter: other(mode), ' ': other(mode) }[e.key];
      if (!next) return;
      e.preventDefault();
      choose(next, false);
    });
    window.addEventListener('scroll', hideTip, { capture: true, passive: true });
    window.addEventListener('resize', hideTip);
    window.addEventListener('blur', hideTip);
    document.addEventListener('visibilitychange', () => { if (document.hidden) hideTip(); });
    document.documentElement.addEventListener('pointerleave', hideTip);

    sync();
    paint();
    return { set };
  }

  return { mount, describe, NO_DRAFTS };
});
