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

function _showDraftRestoredBar(modalEl, key) {
  _removeDraftBar(modalEl);
  var card = modalEl.querySelector(_MUSTER_CARD_SELECTOR) || modalEl;
  var host = card.querySelector('.modal-body, .mbody, form') || card;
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
  if (!modalEl || !modalEl.id || modalEl.dataset.noDraft === 'true' || modalEl.classList.contains('no-escape-close')) return;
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

  // Save previous active element for focus restoration
  el._prevActiveElement = openerEl || document.activeElement;

  // Accessibility attributes
  var dialogBox = el.querySelector(_MUSTER_CARD_SELECTOR) || el;
  if (!dialogBox.getAttribute('role')) dialogBox.setAttribute('role', 'dialog');
  dialogBox.setAttribute('aria-modal', 'true');

  var titleEl = el.querySelector('.modal-title') || el.querySelector('.modal-hd');
  if (titleEl) {
    if (!titleEl.id) titleEl.id = 'modal-title-' + (el.id || Math.random().toString(36).slice(2, 7));
    if (!dialogBox.getAttribute('aria-labelledby')) dialogBox.setAttribute('aria-labelledby', titleEl.id);
  }

  el.style.display = 'flex';
  requestAnimationFrame(function () {
    el.classList.add('open');
  });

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
  setTimeout(function () {
    var focusable = el.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (focusable.length > 0) {
      var firstInput = el.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled])');
      if (firstInput && !firstInput.readOnly) {
        firstInput.focus();
      } else {
        focusable[0].focus();
      }
    }
  }, 60);
}
var om = openModal;

function closeModal(id, _force) {
  var el = typeof id === 'string' ? document.getElementById(id) : id;
  if (!el) return;
  if (el.id === 'eams-popup-window-bg') return;

  el.classList.remove('open');
  if (el._hadInlineDisplay === 'none' || el.classList.contains('modal-bg')) {
    el.style.display = 'none';
  } else if (el.classList.contains('modal-overlay') || el.classList.contains('modal-backdrop')) {
    el.style.display = el._hadInlineDisplay === 'none' ? 'none' : '';
  } else {
    el.style.display = 'none';
  }

  _handleModalClosedCleanup(el);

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

  // Restore focus to opener element
  if (el._prevActiveElement && typeof el._prevActiveElement.focus === 'function') {
    try {
      el._prevActiveElement.focus();
    } catch (_) {}
  }

  return true;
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
    if (typeof window.closeModalBg === 'function' && window.closeModalBg !== closeModalBg && target.id) {
      window.closeModalBg(target.id);
      return;
    }
    closeModal(target);
  }

  function handleBackdropCapture(e) {
    if (_isOverlayModal(e.target) && _shouldBlockBackdropClose(e.target)) {
      e.stopImmediatePropagation();
      e.stopPropagation();
      e.preventDefault();
      _nudgeModal(e.target);
    }
  }

  function handleModalBgClick(e) {
    if (!_isOverlayModal(e.target)) return;
    if (_shouldBlockBackdropClose(e.target)) return;
    if (e.target.getAttribute('onclick')) return;
    if (e.target.classList.contains('modal-backdrop')) return;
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
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter(function (node) {
        return node.offsetParent !== null;
      });

      if (focusables.length === 0) return;

      var firstEl = focusables[0];
      var lastEl = focusables[focusables.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        }
      } else {
        if (document.activeElement === lastEl) {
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
        var nowOpen = _isModalVisible(el);
        var wasOpen = Boolean(el._wasDraftObservedOpen);
        if (nowOpen && !wasOpen) {
          el._wasDraftObservedOpen = true;
          _scheduleDraftInit(el);
        } else if (!nowOpen && wasOpen) {
          el._wasDraftObservedOpen = false;
          _handleModalClosedCleanup(el);
        }
      }
    });
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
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
