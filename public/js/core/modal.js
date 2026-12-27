/**
 * public/js/core/modal.js
 * Electronic Attendance Management System (EAMS)
 * Core Modal Subsystem - Accessible, Focus-Trapped, Scroll-Locked, Smart Backdrop Guard & Session Drafts
 */

var _modalStack = [];
var _MUSTER_OVERLAY_SELECTOR = '.modal-bg, .modal-overlay, .modal-backdrop';
var _MUSTER_CARD_SELECTOR = '.modal, .modal-box, .modal-card, .modal-content, .tt-modal';
var _MUSTER_DRAFT_PREFIX = 'muster_modal_draft:';
var _draftSaveTimers = new WeakMap();

function _isOverlayModal(el) {
  return Boolean(
    el &&
    el.nodeType === 1 &&
    el.matches &&
    el.matches(_MUSTER_OVERLAY_SELECTOR) &&
    el.id !== 'eams-popup-window-bg' &&
    !el.classList.contains('eams-popup-bg') &&
    !el.classList.contains('sidebar-overlay')
  );
}

function _isModalVisible(el) {
  if (!el) return false;
  if (el.classList.contains('open') || el.classList.contains('rp-active')) return true;
  if (el.style && el.style.display && el.style.display !== 'none') return true;
  try {
    return window.getComputedStyle(el).display !== 'none' && window.getComputedStyle(el).pointerEvents !== 'none';
  } catch (_) {
    return false;
  }
}

function _isSearchOrFilterControl(field) {
  if (!field) return false;
  if (field.type === 'search' || field.hasAttribute('data-search') || field.hasAttribute('data-filter') || field.hasAttribute('data-modal-search')) return true;
  if (field.classList && (field.classList.contains('search-input') || field.classList.contains('filter-input'))) return true;
  var meta = ((field.id || '') + ' ' + (field.name || '')).toLowerCase();
  if (/search|filter/.test(meta) && !field.closest('form')) return true;
  return false;
}

function _isSensitiveOrNonDraftField(field) {
  if (!field) return true;
  var type = (field.type || '').toLowerCase();
  if (type === 'hidden' || type === 'password' || type === 'file' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return true;
  if (field.disabled || field.readOnly || field.hasAttribute('data-no-draft')) return true;
  var ac = (field.getAttribute('autocomplete') || '').toLowerCase();
  if (ac.indexOf('password') !== -1 || ac === 'one-time-code') return true;
  var key = ((field.id || '') + ' ' + (field.name || '')).toLowerCase();
  if (/(^|[-_])(pw|pass|password|passwd|pin|otp|secret|token)([-_]|$)/.test(key) || /password|passwd/.test(key)) return true;
  return false;
}

function _isFormModal(modalEl) {
  if (!modalEl) return false;
  if (modalEl.classList.contains('allow-backdrop-close') || modalEl.dataset.backdropClose === 'true') return false;
  if (modalEl.classList.contains('form-modal') || modalEl.dataset.formModal === 'true' || modalEl.classList.contains('no-backdrop-close') || modalEl.dataset.backdropClose === 'false') return true;
  var fields = modalEl.querySelectorAll('input, textarea, select');
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (f.disabled || f.readOnly) continue;
    var type = (f.type || '').toLowerCase();
    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image') continue;
    if (_isSearchOrFilterControl(f)) continue;
    return true;
  }
  return false;
}

function _getDraftFieldKey(field) {
  if (!field) return null;
  var base = field.id || field.name;
  if (!base) return null;
  if ((field.type || '').toLowerCase() === 'radio') {
    return 'radio:' + (field.name || base);
  }
  return base;
}

function _getDraftStorageKey(modalEl) {
  if (!modalEl || !modalEl.id) return null;
  var pageScope = String((typeof window !== 'undefined' && window.location && window.location.pathname) || 'app')
    .replace(/^\//, '')
    .split('/')[0]
    .replace(/\.html$/i, '')
    .toLowerCase() || 'index';

  var recId = modalEl.dataset ? (modalEl.dataset.draftRecordId || '') : '';
  if (!recId) {
    var hiddens = modalEl.querySelectorAll('input[type="hidden"]');
    for (var i = 0; i < hiddens.length; i++) {
      var h = hiddens[i];
      var hMeta = ((h.id || '') + ' ' + (h.name || '')).toLowerCase();
      if (h.value && /(id|rec|user|stu|tch|cls|dept|subj|exam|set)/.test(hMeta)) {
        recId = String(h.value).trim();
        break;
      }
    }
  }
  return _MUSTER_DRAFT_PREFIX + pageScope + ':' + modalEl.id + ':' + (recId || 'new');
}

function _serializeDraftFields(modalEl) {
  var data = {};
  if (!modalEl) return data;
  var fields = modalEl.querySelectorAll('input, textarea, select');
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (_isSensitiveOrNonDraftField(f) || _isSearchOrFilterControl(f)) continue;
    var key = _getDraftFieldKey(f);
    if (!key) continue;
    var type = (f.type || '').toLowerCase();
    if (type === 'checkbox') {
      data[key] = Boolean(f.checked);
    } else if (type === 'radio') {
      if (f.checked) data[key] = f.value;
      else if (!(key in data)) data[key] = '';
    } else {
      data[key] = f.value;
    }
  }
  return data;
}

function _applyDraftFields(modalEl, fieldsObj) {
  if (!modalEl || !fieldsObj) return;
  var fields = modalEl.querySelectorAll('input, textarea, select');
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (_isSensitiveOrNonDraftField(f) || _isSearchOrFilterControl(f)) continue;
    var key = _getDraftFieldKey(f);
    if (!key || !(key in fieldsObj)) continue;
    var type = (f.type || '').toLowerCase();
    var targetVal = fieldsObj[key];
    if (type === 'checkbox') {
      f.checked = Boolean(targetVal);
    } else if (type === 'radio') {
      f.checked = (f.value === targetVal);
    } else {
      f.value = targetVal == null ? '' : String(targetVal);
    }
    try {
      f.dispatchEvent(new Event('input', { bubbles: true }));
      f.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (_) {}
  }
}

function _fieldsDiffer(a, b) {
  var k;
  for (k in a) {
    if (Object.prototype.hasOwnProperty.call(a, k) && a[k] !== b[k]) return true;
  }
  for (k in b) {
    if (Object.prototype.hasOwnProperty.call(b, k) && a[k] !== b[k]) return true;
  }
  return false;
}

function _removeDraftBar(modalEl) {
  if (!modalEl) return;
  var old = modalEl.querySelector('.muster-draft-bar');
  if (old && old.parentNode) old.parentNode.removeChild(old);
}

function clearModalDraft(modalOrId) {
  var modalEl = typeof modalOrId === 'string' ? document.getElementById(modalOrId) : modalOrId;
  if (!modalEl) return;
  var key = modalEl._activeDraftKey || _getDraftStorageKey(modalEl);
  if (key) {
    try { window.sessionStorage.removeItem(key); } catch (_) {}
  }
  _removeDraftBar(modalEl);
}
if (typeof window !== 'undefined') window.clearModalDraft = clearModalDraft;

function _showDraftRestoredBar(modalEl, key) {
  _removeDraftBar(modalEl);
  var card = modalEl.querySelector(_MUSTER_CARD_SELECTOR) || modalEl;
  var host = card.querySelector('.mp-bd, .modal-body, .mbody, form') || card;
  var bar = document.createElement('div');
  bar.className = 'muster-draft-bar';
  var info = document.createElement('span');
  info.className = 'muster-draft-bar-info';
  info.textContent = 'Unsaved draft restored';
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'muster-draft-discard-btn';
  btn.textContent = 'Discard draft';
  btn.addEventListener('click', function () {
    if (modalEl._draftBaseline) {
      _applyDraftFields(modalEl, modalEl._draftBaseline);
    }
    try { if (key) window.sessionStorage.removeItem(key); } catch (_) {}
    _removeDraftBar(modalEl);
  });
  bar.appendChild(info);
  bar.appendChild(btn);

  var hd = host === card ? card.querySelector('.modal-hd, .modal-header') : null;
  if (hd && hd.nextSibling && hd.parentNode === card) {
    card.insertBefore(bar, hd.nextSibling);
  } else if (host.firstChild) {
    host.insertBefore(bar, host.firstChild);
  } else {
    host.appendChild(bar);
  }
}

function _initDraftForModal(modalEl) {
  if (!modalEl || !modalEl.id || modalEl.id === 'slot-modal' || modalEl.dataset.noDraft === 'true' || modalEl.classList.contains('no-escape-close')) return;
  if (!_isFormModal(modalEl)) return;
  _removeDraftBar(modalEl);

  var currentFields = _serializeDraftFields(modalEl);
  if (!Object.keys(currentFields).length) return;

  var key = _getDraftStorageKey(modalEl);
  if (!key) return;
  modalEl._activeDraftKey = key;
  modalEl._draftBaseline = currentFields;

  try {
    var raw = window.sessionStorage.getItem(key);
    if (!raw) return;
    var parsed = JSON.parse(raw);
    if (!parsed || !parsed.fields) return;
    if (_fieldsDiffer(parsed.fields, currentFields)) {
      _applyDraftFields(modalEl, parsed.fields);
      _showDraftRestoredBar(modalEl, key);
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch (_) {}
}

function _persistDraftNow(modalEl) {
  if (!modalEl || !modalEl.id || modalEl.dataset.noDraft === 'true' || !_isFormModal(modalEl)) return;
  var key = modalEl._activeDraftKey || _getDraftStorageKey(modalEl);
  if (!key) return;
  modalEl._activeDraftKey = key;
  var fields = _serializeDraftFields(modalEl);
  if (!Object.keys(fields).length) return;
  if (modalEl._draftBaseline && !_fieldsDiffer(fields, modalEl._draftBaseline)) {
    try { window.sessionStorage.removeItem(key); } catch (_) {}
    _removeDraftBar(modalEl);
    return;
  }
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ fields: fields, savedAt: Date.now() }));
  } catch (_) {}
}

var _MUSTER_CLOSE_BTN_SELECTOR = [
  '.modal-close',
  '.modal-close-btn',
  '.yr-modal-close',
  '.rp-close-btn',
  '.dpriv-close-btn',
  '.rsp-close-btn',
  '.stu-modal-close',
  '.cls-modal-close',
  '.dept-modal-close',
  '.modal-hd .x',
  '.mh .x',
  '.dh .x'
].join(', ');

function _findModalCloseButton(modalEl) {
  if (!modalEl || !modalEl.querySelectorAll) return null;
  var candidates = Array.from(modalEl.querySelectorAll(_MUSTER_CLOSE_BTN_SELECTOR));
  if (!candidates.length) {
    candidates = Array.from(modalEl.querySelectorAll('button[aria-label*="close" i]')).filter(function (btn) {
      return !btn.closest('.modal-ft, .modal-footer, .mf');
    });
  }
  for (var i = 0; i < candidates.length; i++) {
    var btn = candidates[i];
    if (btn && (btn.offsetParent !== null || btn.getClientRects().length > 0)) {
      return btn;
    }
  }
  return candidates[0] || null;
}

function _clearCloseBtnHighlight(btn) {
  if (!btn) return;
  if (btn._closeHighlightTimer) {
    clearTimeout(btn._closeHighlightTimer);
    btn._closeHighlightTimer = null;
  }
  btn.classList.remove('muster-close-highlight');
  if (btn._prevCloseHighlightStyle) {
    var prev = btn._prevCloseHighlightStyle;
    ['color', 'backgroundColor', 'borderColor'].forEach(function (prop) {
      var cssProp = prop === 'backgroundColor' ? 'background-color' : (prop === 'borderColor' ? 'border-color' : prop);
      if (prev[prop] && prev[prop].val) {
        btn.style.setProperty(cssProp, prev[prop].val, prev[prop].prio || '');
      } else {
        btn.style.removeProperty(cssProp);
      }
    });
    btn._prevCloseHighlightStyle = null;
  }
}

function _clearModalCloseHighlight(modalEl) {
  if (!modalEl || !modalEl.querySelectorAll) return;
  var highlighted = modalEl.querySelectorAll('.muster-close-highlight');
  for (var i = 0; i < highlighted.length; i++) {
    _clearCloseBtnHighlight(highlighted[i]);
  }
}

function highlightModalCloseButton(modalEl) {
  if (!modalEl) return;
  var closeBtn = _findModalCloseButton(modalEl);
  if (!closeBtn) return;

  if (closeBtn._closeHighlightTimer) {
    clearTimeout(closeBtn._closeHighlightTimer);
  }
  if (!closeBtn._prevCloseHighlightStyle) {
    closeBtn._prevCloseHighlightStyle = {
      color: { val: closeBtn.style.getPropertyValue('color'), prio: closeBtn.style.getPropertyPriority('color') },
      backgroundColor: { val: closeBtn.style.getPropertyValue('background-color'), prio: closeBtn.style.getPropertyPriority('background-color') },
      borderColor: { val: closeBtn.style.getPropertyValue('border-color'), prio: closeBtn.style.getPropertyPriority('border-color') }
    };
  }

  closeBtn.classList.remove('muster-close-highlight');
  void closeBtn.offsetWidth;
  closeBtn.classList.add('muster-close-highlight');
  closeBtn.style.setProperty('color', '#dc2626', 'important');
  closeBtn.style.setProperty('background-color', '#fef2f2', 'important');
  closeBtn.style.setProperty('border-color', '#dc2626', 'important');

  closeBtn._closeHighlightTimer = setTimeout(function () {
    _clearCloseBtnHighlight(closeBtn);
  }, 1000);
}

function _nudgeModal(modalEl) {
  highlightModalCloseButton(modalEl);
}

function _shouldBlockBackdropClose(modalEl) {
  if (!_isOverlayModal(modalEl)) return false;
  if (modalEl.classList.contains('no-backdrop-close') || modalEl.dataset.backdropClose === 'false' || modalEl.classList.contains('no-escape-close')) {
    return true;
  }
  if (modalEl.classList.contains('allow-backdrop-close') || modalEl.dataset.backdropClose === 'true') {
    return false;
  }
  return _isFormModal(modalEl) || isModalDirty(modalEl);
}

function canCloseModalOnBackdrop(modalOrId) {
  var modalEl = typeof modalOrId === 'string' ? document.getElementById(modalOrId) : modalOrId;
  if (_shouldBlockBackdropClose(modalEl)) {
    _nudgeModal(modalEl);
    return false;
  }
  return true;
}

function isModalDirty(modalEl) {
  if (!modalEl) return false;
  if (modalEl._draftBaseline) {
    var current = _serializeDraftFields(modalEl);
    return _fieldsDiffer(current, modalEl._draftBaseline);
  }
  return false;
}

// ── One look: css/popup.css ──
// A popup with data-pop="sm|md|lg|side" gets its parts marked when it opens, whatever its page calls them:
// .mp-hd (.mp-ttl, .mp-sub, .mp-x) at the top, .mp-ft at the bottom, and .mp-bd between them, the only part that scrolls.
var _POP_HEAD = '.mp-hd, .modal-hd, .modal-header, .modal-head, .mh, .yr-modal-hd, .sm-m-hd, .rsp-header, .ds-dialog-hd';
var _POP_BODY = '.mp-bd, .modal-body, .mbody, .mb, .yr-modal-body, .sm-m-body, .subj-modal-body';
var _POP_FOOT = '.mp-ft, .modal-ft, .modal-footer, .modal-actions, .form-actions, .mf, .yr-modal-ft, .sm-m-ft, .rsp-footer';

var _requestClosePopup = null;   // set below: asks the page first (modal:before-close), then closes

function _popChild(box, selector) {
  var hits = Array.from(box.children).filter(function (c) { return c.matches(selector); });
  return hits[hits.length - 1] || null;
}

function _dressPopup(el) {
  if (!el || !el.dataset || !el.dataset.pop) return;
  var card = el.querySelector(_MUSTER_CARD_SELECTOR) || el.firstElementChild;
  if (!card) return;
  card.classList.add('mp-card');

  // The column is the card, or the form in it that holds the head or the foot
  var column = card;
  var form = Array.from(card.children).find(function (c) {
    return c.tagName === 'FORM' && (_popChild(c, _POP_FOOT) || _popChild(c, _POP_HEAD));
  });
  if (form) {
    form.classList.add('mp-form');
    column = form;
  }
  var head = _popChild(card, _POP_HEAD) || _popChild(column, _POP_HEAD);
  var foot = _popChild(column, _POP_FOOT) || _popChild(card, _POP_FOOT);
  if (head) head.classList.add('mp-hd');
  if (foot) foot.classList.add('mp-ft');

  var body = _popChild(column, _POP_BODY);
  if (!body) {
    var loose = Array.from(column.childNodes).filter(function (n) {
      return n !== head && n !== foot && n !== form && (n.nodeType === 3 ? n.textContent.trim() : n.nodeType === 1);
    });
    if (loose.length) {
      body = document.createElement('div');
      column.insertBefore(body, loose[0]);
      loose.forEach(function (n) { body.appendChild(n); });
    }
  }
  if (body) body.classList.add('mp-bd');
  if (!head) return;

  var title = head.querySelector('.mp-ttl, .modal-title, h1, h2, h3, h4');
  if (title) title.classList.add('mp-ttl');
  var sub = head.querySelector('.modal-sub, .modal-subtitle');
  if (sub) sub.classList.add('mp-sub');

  var placed = head.querySelector('.mp-x') || card.querySelector('.mp-x');
  if (placed) { _wireCloseButton(el, placed); return; }
  var x = Array.from(head.querySelectorAll('button')).find(function (b) {
    return b.matches(_MUSTER_CLOSE_BTN_SELECTOR) || /^(close|cancel|[×✕✖xX])$/i.test(b.textContent.trim()) || /^close\b/i.test(b.getAttribute('aria-label') || b.title || '');
  });
  if (!x && !el.classList.contains('no-escape-close')) {
    x = document.createElement('button');
    x.type = 'button';
    x._closesPopup = true;
    x.addEventListener('click', function () { _requestClosePopup(el, 'button'); });
    head.appendChild(x);
  }
  if (x) {
    x.classList.add('mp-x');
    x.setAttribute('aria-label', 'Close');
    _wireCloseButton(el, x);
  }
}

/**
 * The close button of a popup closes it. One that its page already gave an action keeps that action: an onclick, a data-
 * attribute or an id that a script listens to, and every popup that a script built or that says data-own-close.
 */
function _wireCloseButton(el, x) {
  if (x._closesPopup || el._builtByScript || el.hasAttribute('data-own-close') || x.id || x.hasAttribute('onclick')) return;
  if (Object.keys(x.dataset).length) return;
  x._closesPopup = true;
  x.addEventListener('click', function () { _requestClosePopup(el, 'button'); });
}

/** A popup starts at its top: a field further down, or a tick box in a list, does not take the first focus. */
function _startsHere(el, field) {
  var middle = el.hasAttribute('data-pop') && el.querySelector('.mp-bd');
  if (!middle) return true;
  return !/checkbox|radio/.test(field.type) && field.getBoundingClientRect().bottom <= middle.getBoundingClientRect().bottom;
}

/** Where the focus waits in a popup without a field: the main button, but never one that deletes something. */
function _restingButton(el) {
  var buttons = Array.from(el.querySelectorAll('.mp-ft button:not([disabled])')).filter(function (b) { return b.offsetParent; });
  var safe = buttons.filter(function (b) { return !/danger/.test(b.className); });
  if (safe.length < buttons.length) return safe[0] || el.querySelector('.mp-x');
  return buttons[buttons.length - 1] || el.querySelector('.mp-x');
}

/** A page may write the content of an open popup again: its parts are marked again. */
function _watchPopup(el) {
  if (!el.dataset.pop || el._popWatch || typeof MutationObserver === 'undefined') return;
  el._popWatch = new MutationObserver(function () { _dressPopup(el); });
  el._popWatch.observe(el, { childList: true });
  var card = el.querySelector('.mp-card');
  if (card) el._popWatch.observe(card, { childList: true });
}

function _scheduleDraftInit(el) {
  if (!el) return;
  if (el._draftInitTimer) clearTimeout(el._draftInitTimer);
  el._draftInitTimer = setTimeout(function () {
    el._draftInitTimer = null;
    if (_isModalVisible(el)) {
      _initDraftForModal(el);
    }
  }, 90);
}

function _handleModalClosedCleanup(el) {
  if (!el) return;
  _clearModalCloseHighlight(el);
  if (el._draftInitTimer) {
    clearTimeout(el._draftInitTimer);
    el._draftInitTimer = null;
  }
  var pendingSave = el._lastSaveActionAt && (Date.now() - el._lastSaveActionAt < 15000);
  if (pendingSave) {
    clearModalDraft(el);
    el._lastSaveActionAt = 0;
  } else {
    _removeDraftBar(el);
  }
  el._draftBaseline = null;
  el._activeDraftKey = null;
}

function openModal(id, openerEl) {
  var el = typeof id === 'string' ? document.getElementById(id) : id;
  if (!el) return;

  if (el._hadInlineDisplay === undefined) {
    el._hadInlineDisplay = el.style.display || '';
  }
  _dressPopup(el);
  _watchPopup(el);

  // Save previous active element for focus restoration
  var opener = openerEl || document.activeElement;
  if (!opener || opener === document.body || el.contains(opener)) opener = _lastFocusOutside(el);
  el._prevActiveElement = opener;

  // Accessibility attributes
  var dialogBox = el.querySelector(_MUSTER_CARD_SELECTOR) || el;
  if (!dialogBox.getAttribute('role')) dialogBox.setAttribute('role', 'dialog');
  dialogBox.setAttribute('aria-modal', 'true');

  var titleEl = el.querySelector('.mp-ttl') || el.querySelector('.modal-title') || el.querySelector('.modal-hd');
  if (titleEl) {
    if (!titleEl.id) titleEl.id = 'modal-title-' + (el.id || Math.random().toString(36).slice(2, 7));
    if (!dialogBox.getAttribute('aria-labelledby')) dialogBox.setAttribute('aria-labelledby', titleEl.id);
  }

  // Both at once, so a popup can never stand there with display: flex and without "open". Reading the size in between
  // lets the fade start from the closed state.
  el.style.display = 'flex';
  void el.offsetWidth;
  if (!el.classList.contains('open')) {
    var scroller = el.querySelector('.mp-bd');
    if (scroller) scroller.scrollTop = 0;
  }
  el.classList.add('open');

  // Body scroll lock
  if (document.body) {
    document.body.classList.add('modal-open');
    document.body.style.overflow = 'hidden';
  }

  if (!_modalStack.includes(el)) {
    _modalStack.push(el);
  }
  if (el.id !== 'eams-popup-window-bg' && !el.classList.contains('eams-popup-bg')) {
    var stackIdx = _modalStack.indexOf(el) + 1;
    el.style.zIndex = String(10000 + (stackIdx * 10));
  }

  // URL plan Task 6: a popup listed in route.shared.js gets its own address (record popups report their record)
  if (window.MusterRouter && el.id) window.MusterRouter.popupOpened(el.id);

  _scheduleDraftInit(el);

  // Focus trap: auto-focus first focusable element
  if (el._focusTimer) clearTimeout(el._focusTimer);
  var tries = 0;
  el._focusTimer = setTimeout(function takeFocus() {
    el._focusTimer = null;
    if (!el.classList.contains('open')) return;                    // closed before the timer fired
    if (el.contains(document.activeElement)) return;               // the page has chosen a field already
    var focusable = el.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (focusable.length > 0) {
      var firstInput = Array.from(el.querySelectorAll('input:not([disabled]), textarea:not([disabled]), select:not([disabled])')).filter(function (f) { return f.offsetParent; })[0];
      var starts = firstInput && !firstInput.readOnly && _startsHere(el, firstInput);
      var target = starts ? firstInput : (_restingButton(el) || focusable[0]);
      // On a busy computer the control is not painted yet, and a hidden one cannot take the focus: look again
      if (getComputedStyle(target).visibility === 'hidden' && ++tries < 60) { el._focusTimer = setTimeout(takeFocus, 30); return; }
      target.focus(starts ? undefined : { preventScroll: true });
    }
  }, 60);
}
var om = openModal;

function closeModal(id, _force) {
  var el = typeof id === 'string' ? document.getElementById(id) : id;
  if (!el) return;
  if (el.id === 'eams-popup-window-bg') return;
  if (el._focusTimer) {
    clearTimeout(el._focusTimer);
    el._focusTimer = null;
  }

  el.classList.remove('open');
  if (el._hadInlineDisplay === 'none' || el.classList.contains('modal-bg')) {
    el.style.display = 'none';
  } else if (el.classList.contains('modal-overlay') || el.classList.contains('modal-backdrop')) {
    el.style.display = el._hadInlineDisplay === 'none' ? 'none' : '';
  } else {
    el.style.display = 'none';
  }

  _settleClosed(el);

  // Restore focus to opener element if still connected and visible; otherwise focus the modal underneath
  _restoreFocusAfterClose(el._prevActiveElement);

  return true;
}

/** On the screen, and so able to take the focus. The content of a closed <details> has a size and a parent, but cannot. */
function _isOnScreen(node) {
  if (typeof node.checkVisibility === 'function') return node.checkVisibility({ visibilityProperty: true });
  if (node.closest('details:not([open])') && !node.closest('summary')) return false;
  return node.offsetParent !== null || node.getClientRects().length > 0;
}

function _isFocusableVisible(node) {
  if (!node || !node.isConnected || typeof node.focus !== 'function') return false;
  if (node.disabled) return false;
  var closedAncestor = node.closest && node.closest(_MUSTER_OVERLAY_SELECTOR);
  if (closedAncestor && !_isModalVisible(closedAncestor)) return false;
  return _isOnScreen(node);
}

function _restoreFocusAfterClose(prev) {
  // Opened from a menu that has closed since: back to the button of that menu
  var menu = prev && prev.isConnected && prev.closest && prev.closest('details:not([open])');
  if (menu && !_isFocusableVisible(prev)) prev = menu.querySelector('summary');
  if (_isFocusableVisible(prev)) {
    try {
      prev.focus();
      return;
    } catch (_) {}
  }
  var topRemaining = _modalStack[_modalStack.length - 1];
  if (topRemaining && _isModalVisible(topRemaining)) {
    var focusables = Array.from(topRemaining.querySelectorAll(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter(function (node) { return _isFocusableVisible(node); });
    if (focusables.length > 0) {
      try { focusables[0].focus({ preventScroll: true }); return; } catch (_) {}
    }
    var card = topRemaining.querySelector(_MUSTER_CARD_SELECTOR) || topRemaining;
    if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
    try { card.focus({ preventScroll: true }); } catch (_) {}
  }
}

/** What follows when a popup is closed, by closeModal or by a page that hid or removed it itself. */
function _settleClosed(el) {
  _handleModalClosedCleanup(el);
  if (el._popWatch) {
    el._popWatch.disconnect();
    el._popWatch = null;
  }

  // Remove from stack & reset stacked z-index
  if (el.id !== 'eams-popup-window-bg' && !el.classList.contains('eams-popup-bg')) {
    el.style.zIndex = '';
  }
  _modalStack = _modalStack.filter(function (m) { return m !== el; });

  // URL plan Task 6: the address drops the popup
  if (window.MusterRouter && el.id) window.MusterRouter.popupClosed(el.id);

  // Unlock scroll if no more open modals
  var remainingOpen = Array.from(document.querySelectorAll(_MUSTER_OVERLAY_SELECTOR)).filter(function (m) {
    if (m.id === 'eams-popup-window-bg' || m.classList.contains('eams-popup-bg')) return false;
    return _isModalVisible(m);
  });
  if (remainingOpen.length === 0 && document.body) {
    document.body.classList.remove('modal-open');
    document.body.style.overflow = '';
  }
}

// The last places that had the focus, so that it can go back to the button that opened a popup
var _focusTrail = [];
function _lastFocusOutside(el) {
  for (var i = _focusTrail.length - 1; i >= 0; i--) {
    if (_focusTrail[i].isConnected && !el.contains(_focusTrail[i])) return _focusTrail[i];
  }
  return null;
}

// ── One opening path ──
// Pages also open popups with style.display or the class "open", and scripts add new ones to the page. The observer below
// sees both and sends those with data-pop through openModal, so every popup gets the same look, focus, Escape key and scroll lock.
function _adoptPopup(el) {
  if (el.dataset.pop && _modalStack.indexOf(el) === -1) openModal(el);
}
function _releasePopup(el) {
  if (_modalStack.indexOf(el) === -1) return;
  var inside = document.activeElement === document.body || el.contains(document.activeElement);
  _settleClosed(el);
  if (inside) {
    _restoreFocusAfterClose(el._prevActiveElement);
  }
}

function openModalBg(id) { openModal(id); }
function openModal_(id) { openModal(id); }
function closeModalBg(id, force) { return closeModal(id, force); }

(function(global) {
  'use strict';

  function requestCloseModal(target, source) {
    if (!target) return;
    if (source === 'escape' || source === 'backdrop') {
      target._lastSaveActionAt = 0;
    }
    var ev = new CustomEvent('modal:before-close', {
      cancelable: true,
      bubbles: true,
      detail: { modal: target, source: source }
    });
    if (!target.dispatchEvent(ev)) return;
    // A popup that a script built, or one with data-own-close, does more than hide: its own close button knows what
    var own = (target._builtByScript || target.hasAttribute('data-own-close')) && source !== 'button' && target.querySelector('.mp-x');
    if (own) {
      own.click();
      return;
    }
    if (typeof window.closeModalBg === 'function' && window.closeModalBg !== closeModalBg && target.id) {
      window.closeModalBg(target.id);
      return;
    }
    closeModal(target);
  }

  _requestClosePopup = requestCloseModal;

  function handleBackdropCapture(e) {
    if (_isOverlayModal(e.target) && _shouldBlockBackdropClose(e.target)) {
      e.stopImmediatePropagation();
      e.stopPropagation();
      e.preventDefault();
      _nudgeModal(e.target);
    }
  }

  function handleModalBgClick(e) {
    if (!_isOverlayModal(e.target) || !e.target.isConnected) return;   // not there any more: its page has closed it
    if (_shouldBlockBackdropClose(e.target)) return;
    if (e.target.getAttribute('onclick')) return;
    if (e.target.classList.contains('modal-backdrop') && !e.target.dataset.pop) return;
    requestCloseModal(e.target, 'backdrop');
  }

  function handleModalKeyDown(e) {
    var popupBg = document.getElementById('eams-popup-window-bg');
    if (popupBg && popupBg.classList.contains('open')) return;

    var openModals = Array.from(document.querySelectorAll(_MUSTER_OVERLAY_SELECTOR)).filter(function(m) {
      if (m.id === 'eams-popup-window-bg' || m.classList.contains('eams-popup-bg') || m.classList.contains('sidebar-overlay')) return false;
      return _isModalVisible(m);
    });
    if (openModals.length === 0) return;
    var topModal = openModals[openModals.length - 1];

    if (e.key === 'Escape') {
      if (!topModal.classList.contains('no-escape-close')) {
        e.preventDefault();
        requestCloseModal(topModal, 'escape');
      }
    } else if (e.key === 'Tab') {
      // Focus Trap within top modal
      var focusables = Array.from(topModal.querySelectorAll(
        'a[href], summary, button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter(_isOnScreen);

      if (focusables.length === 0) return;

      var firstEl = focusables[0];
      var lastEl = focusables[focusables.length - 1];
      var active = document.activeElement;
      var insideTop = Boolean(active && topModal.contains(active));

      if (e.shiftKey) {
        if (!insideTop || active === firstEl) {
          e.preventDefault();
          lastEl.focus();
        }
      } else {
        if (!insideTop || active === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    }
  }

  function onDraftFieldEvent(e) {
    var field = e.target;
    if (!field || !field.closest) return;
    var modalEl = field.closest(_MUSTER_OVERLAY_SELECTOR);
    if (!_isOverlayModal(modalEl) || !_isModalVisible(modalEl)) return;
    if (_isSensitiveOrNonDraftField(field) || _isSearchOrFilterControl(field)) return;
    var prevTimer = _draftSaveTimers.get(modalEl);
    if (prevTimer) clearTimeout(prevTimer);
    _draftSaveTimers.set(modalEl, setTimeout(function () {
      _persistDraftNow(modalEl);
    }, 150));
  }

  function onModalActionTrack(e) {
    var target = e.target && e.target.closest ? e.target.closest('button, [type="submit"], form') : null;
    if (!target) return;
    var modalEl = target.closest(_MUSTER_OVERLAY_SELECTOR);
    if (!_isOverlayModal(modalEl)) return;
    if (e.type === 'submit') {
      modalEl._lastSaveActionAt = Date.now();
      return;
    }
    if (
      target.classList.contains('modal-close') ||
      target.classList.contains('modal-close-btn') ||
      target.getAttribute('data-action') === 'close-modal' ||
      target.hasAttribute('data-dismiss') ||
      /^(cancel|close)$/i.test((target.textContent || '').trim())
    ) {
      modalEl._lastSaveActionAt = 0;
      return;
    }
    var btnLabel = (target.textContent || '').trim();
    if (
      target.type === 'submit' ||
      target.classList.contains('btn-pri') ||
      target.classList.contains('btn-form-pri') ||
      target.classList.contains('btn-suc') ||
      target.classList.contains('btn-danger') ||
      /(save|submit|update|create|add|assign|approve|reject|confirm|apply|send|post|file|declare|extend|generate|restore|reset)/i.test(btnLabel)
    ) {
      modalEl._lastSaveActionAt = Date.now();
    }
  }

  function attachModalLifecycleObserver() {
    if (typeof MutationObserver === 'undefined' || !document.body) return;
    var mo = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var el = mutations[i].target;
        if (!_isOverlayModal(el)) continue;
        // Closed by taking "open" away, with display: flex left behind
        if (el._hadOpenClass && !el.classList.contains('open') && el.style.display === 'flex' && _modalStack.indexOf(el) !== -1) el.style.display = 'none';
        el._hadOpenClass = el.classList.contains('open');
        var nowOpen = _isModalVisible(el);
        var wasOpen = Boolean(el._wasDraftObservedOpen);
        if (nowOpen && !wasOpen) {
          el._wasDraftObservedOpen = true;
          _adoptPopup(el);
          _scheduleDraftInit(el);
        } else if (!nowOpen && wasOpen) {
          el._wasDraftObservedOpen = false;
          _releasePopup(el);
          _handleModalClosedCleanup(el);
        }
      }
    });
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'style'] });

    // Marked before the first opening, so that nothing changes size while a popup rises
    var dressAll = function () { document.querySelectorAll('[data-pop]').forEach(_dressPopup); };
    dressAll();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', dressAll);

    // Popups that a script adds to the page, and takes out again
    new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        m.addedNodes.forEach(function (n) {
          if (!_isOverlayModal(n) || !n.isConnected) return;
          n._builtByScript = document.readyState !== 'loading';   // while the page loads, it is the HTML that adds them
          if (!_isModalVisible(n)) return;
          n._wasDraftObservedOpen = true;
          _adoptPopup(n);
        });
        m.removedNodes.forEach(function (n) { if (_isOverlayModal(n) && !n.isConnected) _releasePopup(n); });
      });
    }).observe(document.body, { childList: true });
    document.addEventListener('focusin', function (e) {
      if (_focusTrail[_focusTrail.length - 1] === e.target) return;
      _focusTrail.push(e.target);
      if (_focusTrail.length > 12) _focusTrail.shift();
    });
  }

  function bindGlobalListeners() {
    document.addEventListener('click', handleBackdropCapture, true);
    document.body.addEventListener('click', handleModalBgClick);
    document.addEventListener('keydown', handleModalKeyDown);
    document.addEventListener('input', onDraftFieldEvent, true);
    document.addEventListener('change', onDraftFieldEvent, true);
    document.addEventListener('submit', onModalActionTrack, true);
    document.addEventListener('click', onModalActionTrack, false);
    attachModalLifecycleObserver();
  }

  if (document.body) {
    bindGlobalListeners();
  } else {
    document.addEventListener('DOMContentLoaded', bindGlobalListeners);
  }

  global.MusterCoreModal = {
    openModal: openModal,
    openModal_: openModal_,
    closeModal: closeModal,
    openModalBg: openModalBg,
    closeModalBg: closeModalBg,
    dress: _dressPopup,
    highlightModalCloseButton: highlightModalCloseButton
  };
  global.openModal = openModal;
  global.openModal_ = openModal_;
  global.closeModal = closeModal;
  global.openModalBg = openModalBg;
  global.closeModalBg = closeModalBg;
  global.isModalDirty = isModalDirty;
  global.canCloseModalOnBackdrop = canCloseModalOnBackdrop;
  global.clearModalDraft = clearModalDraft;
  global.highlightModalCloseButton = highlightModalCloseButton;
  global.om = openModal;
})(typeof window !== 'undefined' ? window : this);
