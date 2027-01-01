/**
 * public/js/shared/disabledTip.shared.js
 * Global hover tooltip explaining why any disabled / locked / `cursor: not-allowed` control
 * is unavailable, styled identically to `.cs-tip` (the `.cs-tab-btn.act` hover tooltip).
 *
 * Strictly mouse-hover only: shows ONLY while the mouse pointer is directly over the control,
 * never on focus/keyboard/touch/scroll/unload/click.
 *
 * Reason priority (never invents false permissions):
 *  1. `data-disabled-reason` (+ optional `data-disabled-title` / `data-disabled-foot`)
 *  2. `title` (stashed while shown so native tooltip never overlaps)
 *  3. `aria-describedby` element text (excluding `#cs-hover-tip`, `#slot-tip`, `#muster-disabled-tip`)
 *  4. Nearby `[data-disabled-hint]` text
 *  5. Concise truthful fallback based on element role / label
 */
(function () {
  'use strict';
  if (window.DisabledTip) return;

  var TIP_ID = 'muster-disabled-tip';
  var OWNED_BY_OTHER_TIP = '#cs-type-tabs .cs-tab-btn, #dept-filter-pills .t-pill, .env-toggle .env-side';
  var DISABLED_SEL = 'button:disabled, input:disabled, select:disabled, textarea:disabled, [aria-disabled="true"], .is-locked, .muster-feature-locked-tab, [data-disabled-reason], [style*="not-allowed"]';
  var CONTROL_TAGS = { BUTTON: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1, A: 1 };
  var CONTROL_ROLES = { button: 1, tab: 1, menuitem: 1, switch: 1, option: 1, checkbox: 1, radio: 1, link: 1 };
  var CONTROL_CLASSES = ['btn', 'btn-pri', 'btn-sec', 'btn-out', 'btn-ghost', 'cs-tab-btn', 't-pill', 'tab', 'sb-item', 'msb-item', 'is-locked', 'muster-feature-locked-tab'];
  var BUSY_CLASSES = ['is-busy', 'is-loading', 'is-saving', 'btn-loading', 'muster-export-btn-loading'];
  var BUSY_SPINNER_SEL = '.db-spin, .btn-spinner, .muster-export-spinner, .rp-spinner, .dev-spinner';
  var BUSY_LABEL_RE = /^(?:please\s+)?(?:[a-z]+\s+){0,2}[a-z][a-z-]*ing(?:\s+[a-z0-9-]+){0,3}\s*(?:\.\.\.|…)\s*$/i;
  var NON_ACTION_ING_RE = /\b(?:waiting|missing|pending|nothing|something|anything|everything|existing|remaining|upcoming|morning|evening|outgoing|incoming|during|string)\b/i;
  var GAP = 10;
  var EDGE = 8;
  var SHOW_DELAY_MS = 110;
  var MAX_HIT_SCAN = 120;

  var tipEl = null;
  var titleEl = null;
  var bodyEl = null;
  var footEl = null;
  var anchor = null;
  var anchorObserver = null;
  var pendingEl = null;
  var timer = 0;
  var rafId = 0;
  var hasMouse = false;
  var lastX = -1;
  var lastY = -1;
  var lastTarget = null;
  var suppressed = null;
  var titleStash = new WeakMap();

  function buildTip() {
    if (tipEl && tipEl.isConnected) return tipEl;
    tipEl = document.createElement('div');
    tipEl.className = 'cs-tip';
    tipEl.id = TIP_ID;
    tipEl.setAttribute('role', 'tooltip');
    tipEl.dataset.tone = 'service';
    tipEl.dataset.state = 'locked';

    var hd = document.createElement('span');
    hd.className = 'cs-tip-hd';

    var lock = document.createElement('span');
    lock.className = 'cs-tip-lock';
    lock.setAttribute('aria-hidden', 'true');
    var svgNS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    var rect = document.createElementNS(svgNS, 'rect');
    rect.setAttribute('x', '4');
    rect.setAttribute('y', '11');
    rect.setAttribute('width', '16');
    rect.setAttribute('height', '10');
    rect.setAttribute('rx', '2');
    var path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M8 11V7a4 4 0 0 1 8 0v4');
    svg.appendChild(rect);
    svg.appendChild(path);
    lock.appendChild(svg);

    titleEl = document.createElement('strong');
    hd.appendChild(lock);
    hd.appendChild(titleEl);

    bodyEl = document.createElement('span');
    bodyEl.className = 'cs-tip-body';

    footEl = document.createElement('span');
    footEl.className = 'cs-tip-foot';

    tipEl.appendChild(hd);
    tipEl.appendChild(bodyEl);
    tipEl.appendChild(footEl);
    document.body.appendChild(tipEl);
    return tipEl;
  }

  function isExcluded(el) {
    if (!el || el.nodeType !== 1) return true;
    var tag = el.tagName;
    if (tag === 'HTML' || tag === 'BODY') return true;
    if (el.id === TIP_ID || el.id === 'cs-hover-tip' || el.id === 'slot-tip') return true;
    if (el.closest && el.closest(OWNED_BY_OTHER_TIP)) return true;
    return false;
  }

  function isInteractiveControl(el) {
    if (!el || el.nodeType !== 1) return false;
    if (CONTROL_TAGS[el.tagName]) return true;
    var role = el.getAttribute('role');
    if (role && CONTROL_ROLES[role]) return true;
    if (el.hasAttribute('data-disabled-reason')) return true;
    if (el.classList) {
      for (var i = 0; i < CONTROL_CLASSES.length; i++) {
        if (el.classList.contains(CONTROL_CLASSES[i])) return true;
      }
    }
    return false;
  }

  function isButtonLike(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === 'BUTTON') return true;
    if (el.tagName === 'INPUT') {
      var t = String(el.getAttribute('type') || '').toLowerCase();
      return t === 'submit' || t === 'button' || t === 'reset';
    }
    return el.getAttribute('role') === 'button';
  }

  function isBusyEl(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.getAttribute('aria-busy') === 'true' || el.getAttribute('data-loading') === 'true') return true;
    if (el.classList) {
      for (var i = 0; i < BUSY_CLASSES.length; i++) {
        if (el.classList.contains(BUSY_CLASSES[i])) return true;
      }
      if (el.classList.contains('is-done') && isButtonLike(el)) return true;
    }
    if (el.querySelector && el.querySelector(BUSY_SPINNER_SEL)) return true;
    var hasExplicitLock = el.hasAttribute('data-disabled-reason') ||
      (el.classList && (el.classList.contains('is-locked') || el.classList.contains('muster-feature-locked-tab')));
    if (!hasExplicitLock && isButtonLike(el)) {
      var cs = window.getComputedStyle(el);
      if (cs && cs.cursor === 'wait') return true;
      var rawLabel = el.tagName === 'INPUT' ? el.value : el.textContent;
      var label = cleanText(rawLabel || el.getAttribute('aria-label'));
      if (label && label.length <= 48 && BUSY_LABEL_RE.test(label) && !NON_ACTION_ING_RE.test(label)) {
        return true;
      }
    }
    return false;
  }

  function isDisabledEl(el) {
    if (isExcluded(el)) return false;
    if (isBusyEl(el)) return false;
    try {
      if (el.matches(':disabled')) return true;
    } catch (_) { /* ignore */ }
    if (el.getAttribute('aria-disabled') === 'true') return true;
    if (el.classList && (el.classList.contains('is-locked') || el.classList.contains('muster-feature-locked-tab'))) return true;
    // Only check inherited cursor: not-allowed on actual controls so container whitespace never triggers a button tooltip
    if (isInteractiveControl(el)) {
      var cs = window.getComputedStyle(el);
      if (cs && cs.cursor === 'not-allowed') return true;
    }
    return false;
  }

  function isVisibleRect(r) {
    return r && r.width > 0 && r.height > 0;
  }

  function isVisibleEl(el) {
    if (!el || !el.isConnected) return false;
    var r = el.getBoundingClientRect();
    if (!isVisibleRect(r)) return false;
    var cs = window.getComputedStyle(el);
    return Boolean(cs && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) !== 0);
  }

  function pointInRect(x, y, r) {
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  function isPointerDirectlyOver(el, x, y) {
    if (!isVisibleEl(el)) return false;
    var r = el.getBoundingClientRect();
    if (!pointInRect(x, y, r)) return false;
    if (typeof document.elementFromPoint !== 'function') return true;
    var top = document.elementFromPoint(x, y);
    if (!top) return false;
    if (top === el || el.contains(top)) return true;
    // Native disabled button with pointer-events: none sits beneath its direct wrapper
    var cs = window.getComputedStyle(el);
    return Boolean(cs && cs.pointerEvents === 'none' && top.contains && top.contains(el));
  }

  function findTargetFromPoint(rawTarget, x, y) {
    if (!rawTarget || rawTarget.nodeType !== 1) return null;
    if (rawTarget.closest && rawTarget.closest(OWNED_BY_OTHER_TIP)) return null;
    if (typeof x !== 'number' || typeof y !== 'number') return null;

    // 1. Walk up from direct hit target
    var cur = rawTarget;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (isDisabledEl(cur)) {
        return isPointerDirectlyOver(cur, x, y) ? cur : null;
      }
      cur = cur.parentElement;
    }

    // 2. Fallback hit-test for disabled controls carrying pointer-events: none
    if (rawTarget === document.body || rawTarget === document.documentElement) return null;

    var list;
    try {
      list = rawTarget.querySelectorAll(DISABLED_SEL);
    } catch (_) { return null; }
    if (!list || !list.length || list.length > MAX_HIT_SCAN) return null;

    var best = null;
    var bestArea = Infinity;
    for (var i = 0; i < list.length; i++) {
      var cand = list[i];
      if (isExcluded(cand) || !isDisabledEl(cand) || !isVisibleEl(cand)) continue;
      var r = cand.getBoundingClientRect();
      if (!pointInRect(x, y, r) || !isPointerDirectlyOver(cand, x, y)) continue;
      var area = r.width * r.height;
      if (area < bestArea) {
        bestArea = area;
        best = cand;
      }
    }
    return best;
  }

  function suppressNativeTitle(el) {
    if (!el || !el.hasAttribute('title')) return;
    var t = el.getAttribute('title');
    if (t && !titleStash.has(el)) {
      titleStash.set(el, t);
      el.removeAttribute('title');
    }
  }

  function restoreNativeTitle(el) {
    if (!el || !titleStash.has(el)) return;
    var t = titleStash.get(el);
    titleStash.delete(el);
    if (!el.hasAttribute('title') && t) el.setAttribute('title', t);
  }

  function cleanText(str) {
    return String(str || '').replace(/\s+/g, ' ').trim();
  }

  function describeByText(el) {
    var ids = el.getAttribute('aria-describedby');
    if (!ids) return '';
    var parts = ids.split(/\s+/);
    for (var i = 0; i < parts.length; i++) {
      var id = parts[i];
      if (!id || id === TIP_ID || id === 'cs-hover-tip' || id === 'slot-tip') continue;
      var node = document.getElementById(id);
      if (node) {
        var txt = cleanText(node.textContent);
        if (txt) return txt;
      }
    }
    return '';
  }

  function nearbyHintText(el) {
    var container = el.closest && el.closest('.fg, .form-group, .field, .row, td, li');
    if (!container) return '';
    var hint = container.querySelector('[data-disabled-hint]');
    return hint ? cleanText(hint.textContent) : '';
  }

  function explainByContext(text, el) {
    var s = String(text || '').toLowerCase();
    if (/\bapproved\b/.test(s)) {
      return { title: 'Already approved', body: 'This item has already been approved and cannot be approved again.' };
    }
    if (/\brejected\b/.test(s)) {
      return { title: 'Already rejected', body: 'This item has already been rejected and cannot be rejected again.' };
    }
    if (/\bcancelled\b|\bcanceled\b/.test(s)) {
      return { title: 'Cancelled', body: 'This item has been cancelled and can no longer be changed.' };
    }
    if (/\bfinal semester\b/.test(s)) {
      return { title: 'Final semester reached', body: 'This batch is already in its final semester and cannot be advanced further.' };
    }
    if (/\bboard is disabled\b|\bdevice is disabled\b/.test(s)) {
      return { title: 'Board is disabled', body: 'Enable this smart board in Board Settings before opening its display.' };
    }
    if (/\bresolve\b.*\bflag|\bflagged student/.test(s)) {
      return { title: 'Resolve flagged students first', body: 'Review and decide on every flagged student in the list before saving attendance.' };
    }
    if (/\bundo\b/.test(s)) {
      return { title: 'Nothing to undo', body: 'There are no earlier unsaved changes to undo yet.' };
    }
    if (/\bredo\b/.test(s)) {
      return { title: 'Nothing to redo', body: 'There are no undone changes to reapply right now.' };
    }
    if (/\bpermission\b|\bnot allowed\b|\bunauthorized\b|\bno access\b|\bread[- ]only\b|\bview[- ]only\b/.test(s)) {
      return { title: 'Restricted by permissions', body: 'Your account role does not have permission to change this item.' };
    }
    if (/\bsaving\b|\bloading\b|\bprocessing\b|\bsubmitting\b|\bworking\b|\bplease wait\b/.test(s)) {
      return { title: 'Action in progress', body: 'Wait for the current operation to finish before trying again.' };
    }
    if (/\brequired\b|\bfill\b|\benter\b|\bchoose\b|\bselect\b/.test(s)) {
      return { title: 'Complete required fields', body: 'Fill in the required details first to enable this action.' };
    }
    if (/\bno changes\b|\bunchanged\b/.test(s)) {
      return { title: 'No changes yet', body: 'Make at least one change before saving or submitting.' };
    }
    if (/\bclosed\b|\bexpired\b|\bended\b|\barchived\b/.test(s)) {
      return { title: 'Closed', body: 'This record or window is closed and no longer accepts changes.' };
    }
    if (/\bpending\b|\bawaiting\b|\bin review\b|\bunder review\b/.test(s)) {
      return { title: 'Awaiting review', body: 'This item is waiting for a decision and cannot be modified right now.' };
    }
    if (/\blocked\b/.test(s) || el.classList.contains('is-locked') || el.classList.contains('muster-feature-locked-tab')) {
      return { title: 'Locked', body: 'This control is locked by an active rule, status, or permission setting.' };
    }
    return null;
  }

  function describeDisabled(el) {
    var explicitReason = cleanText(el.getAttribute('data-disabled-reason'));
    var explicitTitle = cleanText(el.getAttribute('data-disabled-title'));
    var explicitFoot = cleanText(el.getAttribute('data-disabled-foot'));
    var stashedTitle = cleanText(titleStash.get(el) || el.getAttribute('title'));

    if (explicitReason) {
      return {
        title: explicitTitle || 'Unavailable',
        body: explicitReason,
        foot: explicitFoot
      };
    }

    var desc = describeByText(el);
    if (desc) {
      return { title: explicitTitle || 'Why this is disabled', body: desc, foot: explicitFoot };
    }

    var hint = nearbyHintText(el);
    if (hint) {
      return { title: explicitTitle || 'Why this is disabled', body: hint, foot: explicitFoot };
    }

    var label = cleanText(el.getAttribute('aria-label') || (el.tagName === 'BUTTON' ? el.textContent : ''));
    if (stashedTitle) {
      var matched = explainByContext(stashedTitle, el);
      if (matched) {
        return {
          title: explicitTitle || matched.title,
          body: matched.body,
          foot: explicitFoot
        };
      }
      // Show the actual reason text instead of replacing a short title with a generic default message
      return {
        title: explicitTitle || 'Why this is disabled',
        body: stashedTitle,
        foot: explicitFoot
      };
    }

    var fromLabel = explainByContext(label, el);
    if (fromLabel) {
      return {
        title: explicitTitle || fromLabel.title,
        body: fromLabel.body,
        foot: explicitFoot
      };
    }

    if (explicitTitle) {
      var fromTitle = explainByContext(explicitTitle, el);
      return fromTitle ? { title: explicitTitle, body: fromTitle.body, foot: explicitFoot } : null;
    }
    // No specific reason exists: do not pop up a generic default message
    return null;
  }

  function positionTip(el) {
    if (!tipEl || !el || !el.isConnected) return;
    var r = el.getBoundingClientRect();
    if (!isVisibleRect(r)) return hide();
    var vw = document.documentElement.clientWidth;
    var vh = document.documentElement.clientHeight;
    var centre = r.left + r.width / 2;
    var tipW = tipEl.offsetWidth || 280;
    var tipH = tipEl.offsetHeight || 84;
    var left = Math.max(EDGE, Math.min(centre - tipW / 2, vw - tipW - EDGE));
    var showAbove = r.bottom + GAP + tipH > vh - EDGE && r.top - GAP - tipH >= EDGE;
    var top = showAbove ? (r.top - tipH - GAP) : (r.bottom + GAP);
    tipEl.classList.toggle('is-above', showAbove);
    tipEl.style.left = left + 'px';
    tipEl.style.top = Math.max(EDGE, top) + 'px';
    tipEl.style.setProperty('--cs-tip-arrow', Math.max(14, Math.min(tipW - 14, centre - left)) + 'px');
  }

  function show(el, force) {
    if (!el || !el.isConnected || !isDisabledEl(el)) return hide();
    if (!force && (!hasMouse || !isPointerDirectlyOver(el, lastX, lastY))) return hide();
    suppressNativeTitle(el);
    var info = describeDisabled(el);
    if (!info) return hide();
    buildTip();
    anchor = el;
    pendingEl = el;
    tipEl.dataset.tone = 'service';
    tipEl.dataset.state = 'locked';
    titleEl.textContent = info.title;
    bodyEl.textContent = info.body;
    footEl.textContent = info.foot || '';
    positionTip(el);
    tipEl.classList.add('is-open');
    var prevDesc = el.getAttribute('aria-describedby') || '';
    if (prevDesc.split(/\s+/).indexOf(TIP_ID) === -1) {
      el.setAttribute('aria-describedby', (prevDesc ? prevDesc + ' ' : '') + TIP_ID);
    }
    watchAnchor(el);
  }

  function disconnectAnchorObserver() {
    if (anchorObserver) {
      anchorObserver.disconnect();
      anchorObserver = null;
    }
  }

  function watchAnchor(el) {
    disconnectAnchorObserver();
    if (typeof MutationObserver === 'undefined' || !el) return;
    anchorObserver = new MutationObserver(function () {
      if (!anchor || !anchor.isConnected || !isDisabledEl(anchor) || !isVisibleEl(anchor)) {
        hide();
      } else {
        positionTip(anchor);
      }
    });
    anchorObserver.observe(el, {
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'class', 'style', 'data-disabled-reason', 'hidden']
    });
    var container = el.parentElement;
    while (container && container !== document.documentElement) {
      anchorObserver.observe(container, { childList: true });
      if (container === document.body) break;
      if (container.classList && container.classList.contains('modal-bg')) {
        anchorObserver.observe(container, { attributes: true, attributeFilter: ['class', 'style'] });
      }
      container = container.parentElement;
    }
  }

  function hide() {
    disconnectAnchorObserver();
    clearTimeout(timer);
    timer = 0;
    pendingEl = null;
    if (anchor) {
      var prev = anchor;
      anchor = null;
      var desc = prev.getAttribute('aria-describedby') || '';
      if (desc) {
        var next = desc.split(/\s+/).filter(function (id) { return id && id !== TIP_ID; }).join(' ');
        if (next) prev.setAttribute('aria-describedby', next);
        else prev.removeAttribute('aria-describedby');
      }
      if (!isDisabledEl(prev)) restoreNativeTitle(prev);
    }
    if (tipEl) tipEl.classList.remove('is-open');
  }

  function scheduleShow(el) {
    if (!hasMouse || el === suppressed) return;
    suppressed = null;
    if (el === anchor && tipEl && tipEl.classList.contains('is-open')) {
      if (!isPointerDirectlyOver(el, lastX, lastY)) hide();
      else positionTip(el);
      return;
    }
    if (el === pendingEl && timer) return;
    var immediate = Boolean(anchor);
    clearTimeout(timer);
    pendingEl = el;
    if (immediate) {
      show(el, false);
    } else {
      timer = setTimeout(function () {
        timer = 0;
        if (pendingEl === el) show(el, false);
      }, SHOW_DELAY_MS);
    }
  }

  function processPointer() {
    rafId = 0;
    if (!hasMouse) {
      if (anchor || pendingEl) hide();
      return;
    }
    if (anchor && isDisabledEl(anchor) && isPointerDirectlyOver(anchor, lastX, lastY)) {
      return;
    }
    var hit = findTargetFromPoint(lastTarget, lastX, lastY);
    if (hit) scheduleShow(hit);
    else {
      suppressed = null;
      if (anchor || pendingEl) hide();
    }
  }

  function hideAndClearMouse() {
    hasMouse = false;
    lastTarget = null;
    suppressed = null;
    hide();
  }

  document.addEventListener('pointermove', function (e) {
    if (e.pointerType !== 'mouse') { hideAndClearMouse(); return; }
    hasMouse = true;
    lastX = e.clientX;
    lastY = e.clientY;
    lastTarget = e.target;
    if (!rafId) rafId = window.requestAnimationFrame(processPointer);
  }, { passive: true });

  document.addEventListener('pointerover', function (e) {
    if (e.pointerType !== 'mouse') return;
    hasMouse = true;
    lastX = e.clientX;
    lastY = e.clientY;
    lastTarget = e.target;
    var hit = findTargetFromPoint(e.target, e.clientX, e.clientY);
    if (hit) scheduleShow(hit);
    else if (anchor || pendingEl) hide();
  }, { passive: true });

  document.addEventListener('pointerout', function (e) {
    if (!anchor && !pendingEl) return;
    var active = anchor || pendingEl;
    if (active && (!e.relatedTarget || !active.contains(e.relatedTarget))) {
      hide();
    }
  }, { passive: true });

  document.addEventListener('pointerdown', function (e) {
    var hit = findTargetFromPoint(e.target, e.clientX, e.clientY);
    suppressed = hit || anchor || pendingEl;
    hide();
  }, true);

  document.addEventListener('click', function () {
    hide();
  }, true);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && (anchor || pendingEl)) {
      suppressed = anchor || pendingEl;
      hide();
    }
  }, true);

  window.addEventListener('scroll', hide, { capture: true, passive: true });
  window.addEventListener('wheel', hide, { capture: true, passive: true });
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hideAndClearMouse);
  window.addEventListener('pagehide', hideAndClearMouse);
  window.addEventListener('popstate', hideAndClearMouse);
  window.addEventListener('hashchange', hideAndClearMouse);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) hideAndClearMouse();
  });
  document.documentElement.addEventListener('pointerleave', hideAndClearMouse);

  window.DisabledTip = { hide: hide, showFor: function (el) { return show(el, true); } };
})();
