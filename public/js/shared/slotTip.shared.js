/* Hover text for timetable slots, one box for every page.
   Put data-slot-tip="Title\nline\nline" on a slot: the first line shows bold, the rest under it.
   Styles: .slot-tip in timetable.dashboard.css. */
(function () {
  'use strict';
  if (window.SlotTip) return;

  const SEL = '[data-slot-tip]';
  const GAP = 9;
  const EDGE = 8;
  let tip = null;
  let owner = null;   // the slot the box describes
  let clicked = null; // clicked or dismissed with Escape: stays quiet until the pointer leaves
  let timer = 0;

  function build() {
    tip = document.createElement('div');
    tip.className = 'slot-tip';
    tip.id = 'slot-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
  }

  function show(el) {
    const lines = (el.getAttribute('data-slot-tip') || '').split('\n').filter(Boolean);
    if (!lines.length || !el.isConnected) return hide();
    if (!tip) build();
    tip.replaceChildren(...lines.map((text, i) => {
      const line = document.createElement(i ? 'span' : 'b');
      line.textContent = text;
      return line;
    }));
    const r = el.getBoundingClientRect();
    const centre = r.left + r.width / 2;
    const maxLeft = document.documentElement.clientWidth - tip.offsetWidth - EDGE;
    const left = Math.max(EDGE, Math.min(centre - tip.offsetWidth / 2, maxLeft));
    const below = r.top - tip.offsetHeight - GAP < EDGE;
    tip.classList.toggle('is-below', below);
    tip.style.left = left + 'px';
    tip.style.top = (below ? r.bottom + GAP : r.top - tip.offsetHeight - GAP) + 'px';
    tip.style.setProperty('--tip-arrow', Math.max(14, Math.min(centre - left, tip.offsetWidth - 14)) + 'px');
    tip.classList.add('is-open');
    el.setAttribute('aria-describedby', tip.id);
  }

  function hide() {
    clearTimeout(timer);
    if (owner) owner.removeAttribute('aria-describedby');
    owner = null;
    if (tip) tip.classList.remove('is-open');
  }

  function enter(el, wait) {
    if (el === owner) return;
    const moving = Boolean(owner); // already reading: the next slot answers at once
    hide();
    if (!el || el === clicked) return;
    clicked = null;
    owner = el;
    timer = setTimeout(show, moving ? 0 : wait, el);
  }

  // Moves count too: after a scroll the pointer can rest on a slot it never entered
  const onPointer = (e) => {
    if (e.pointerType === 'touch') return;
    const el = e.target.closest ? e.target.closest(SEL) : null;
    if (!el) clicked = null;
    if (el || owner) enter(el, 120);
  };
  document.addEventListener('pointerover', onPointer);
  document.addEventListener('pointermove', onPointer, { passive: true });
  document.addEventListener('focusin', (e) => {
    const el = e.target.closest ? e.target.closest(SEL) : null;
    enter(el && el.matches(':focus-visible') ? el : null, 0);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', (e) => {
    clicked = e.target.closest ? e.target.closest(SEL) : null;
    hide();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { clicked = owner; hide(); } }, true);
  document.addEventListener('scroll', hide, true);
  document.documentElement.addEventListener('pointerleave', hide);

  window.SlotTip = { hide };
})();
