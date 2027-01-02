/**
 * public/js/core/popup.js
 * Electronic Attendance Management System (EAMS)
 * Special Module Popup Window & Modal Dialog Subsystem
 * 100% offline, zero-dependency, non-blocking modal popup window.
 * Replaces native browser alert, confirm, and prompt with themed EAMS modal dialogs.
 */
(function (global) {
  'use strict';

  var _activePopup = null;
  var _activeResolve = null;
  var _opener = null;          // what had the focus before, and gets it back
  var _lockedByUs = false;     // whether this popup stopped the page behind from scrolling

  // "Reject Leave", "Delete Set": a title that names the action is also the text of the button
  var ACTION_TITLE = /^(approve|cancel|clear|copy|decline|delete|deny|dismiss|issue|lock|notify|pause|reject|remove|rename|reset|return|revert|revoke|send|unlock|withdraw)\b[^?]{0,32}$/i;
  var DANGER_TITLE = /^(clear|delete|purge|remove|revoke)\b/i;
  function _actionText(opts, fallback) {
    if (opts.confirmText) return opts.confirmText;
    return ACTION_TITLE.test(opts.title || '') ? opts.title : fallback;
  }

  function _getIconForType(type, iconOverride) {
    if (iconOverride) return iconOverride;
    switch ((type || '').toLowerCase()) {
      case 'success':
        return 'check';
      case 'warn':
      case 'warning':
        return 'alert-triangle';
      case 'error':
      case 'danger':
        return 'x-circle';
      case 'shield':
        return 'shield-halved';
      case 'lock':
        return 'lock';
      case 'phone':
        return 'smartphone';
      case 'info':
      default:
        return 'info-circle';
    }
  }

  function _ensurePopupDom() {
    var bg = document.getElementById('eams-popup-window-bg');
    if (!bg && document.body) {
      bg = document.createElement('div');
      bg.id = 'eams-popup-window-bg';
      bg.className = 'modal-bg muster-popup-bg eams-popup-bg';
      bg.dataset.pop = 'sm';
      bg.style.zIndex = '12000';
      bg.setAttribute('role', 'dialog');
      bg.setAttribute('aria-modal', 'true');
      bg.setAttribute('aria-labelledby', 'eams-popup-title');
      bg.setAttribute('aria-describedby', 'eams-popup-message');
      bg.innerHTML =
        '<div class="modal modal-popup mp-card" id="eams-popup-window-card">' +
          '<div class="modal-hd mp-hd">' +
            '<div id="eams-popup-icon-badge" class="popup-icon-badge info">' +
              '<re-icon id="eams-popup-icon" icon="info-circle" size="20"></re-icon>' +
            '</div>' +
            '<div>' +
              '<div class="modal-title mp-ttl" id="eams-popup-title">Notification</div>' +
              '<div class="modal-sub mp-sub" id="eams-popup-sub" style="display:none;"></div>' +
            '</div>' +
            '<button type="button" class="modal-close mp-x" id="eams-popup-close-btn" title="Close" aria-label="Close popup"></button>' +
          '</div>' +
          '<div class="mp-bd">' +
            '<div class="modal-body mbody" id="eams-popup-message"></div>' +
            '<div id="eams-popup-input-wrap" style="display:none;">' +
              '<label id="eams-popup-input-label" class="fl" for="eams-popup-input" style="display:none;"></label>' +
              '<input type="text" class="fc" id="eams-popup-input">' +
              '<textarea class="fc2" id="eams-popup-textarea" style="display:none;"></textarea>' +
            '</div>' +
          '</div>' +
          '<div class="modal-ft mp-ft" id="eams-popup-ft">' +
            '<button type="button" class="btn-out" id="eams-popup-cancel-btn" style="display:none;">Cancel</button>' +
            '<button type="button" class="btn-pri" id="eams-popup-confirm-btn">OK</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(bg);

      // Event listeners
      var closeBtn = document.getElementById('eams-popup-close-btn');
      if (closeBtn) {
        closeBtn.addEventListener('click', function () {
          closePopup(false);
        });
      }

      bg.addEventListener('click', function (e) {
        if (e.target === bg && _activePopup) {
          e.stopPropagation();
          if (typeof global.highlightModalCloseButton === 'function') {
            global.highlightModalCloseButton(bg);
          } else {
            var closeBtnEl = document.getElementById('eams-popup-close-btn');
            if (closeBtnEl) {
              if (closeBtnEl._closeHighlightTimer) clearTimeout(closeBtnEl._closeHighlightTimer);
              closeBtnEl.classList.add('muster-close-highlight');
              closeBtnEl.style.setProperty('color', '#dc2626', 'important');
              closeBtnEl.style.setProperty('background-color', '#fef2f2', 'important');
              closeBtnEl.style.setProperty('border-color', '#dc2626', 'important');
              closeBtnEl._closeHighlightTimer = setTimeout(function () {
                closeBtnEl.classList.remove('muster-close-highlight');
                closeBtnEl.style.removeProperty('color');
                closeBtnEl.style.removeProperty('background-color');
                closeBtnEl.style.removeProperty('border-color');
                closeBtnEl._closeHighlightTimer = null;
              }, 1000);
            }
          }
        }
      });

      document.addEventListener('keydown', function (e) {
        if (!bg.classList.contains('open')) return;
        if (e.key === 'Escape' && _activePopup && _activePopup.escapeClose !== false) {
          e.preventDefault();
          e.stopImmediatePropagation();
          closePopup(false);
        } else if (e.key === 'Enter') {
          if (e.target && e.target.tagName === 'TEXTAREA') {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              closePopup(true);
            }
            return;
          }
          if (document.activeElement === document.getElementById('eams-popup-cancel-btn')) {
            return;
          }
          e.preventDefault();
          closePopup(true);
        }
      });
    }
    return bg;
  }

  /**
   * Close currently open popup window
   * @param {boolean} result - true if confirmed, false if cancelled/dismissed
   */
  function closePopup(result) {
    if (result && _activePopup && _activePopup.isPrompt && _activePopup.required) {
      var reqInput = document.getElementById('eams-popup-input');
      var reqText = document.getElementById('eams-popup-textarea');
      var reqMultiline = _activePopup.multiline || _activePopup.inputType === 'textarea';
      var activeField = (reqMultiline && reqText) ? reqText : reqInput;
      var rawVal = activeField ? String(activeField.value || '').trim() : '';
      if (!rawVal) {
        var reqMsg = _activePopup.requiredMessage || 'Please enter a reason before continuing.';
        if (activeField) {
          activeField.style.borderColor = '#dc2626';
          activeField.setAttribute('aria-invalid', 'true');
          activeField.focus();
        }
        var errNode = document.getElementById('eams-popup-prompt-err');
        if (!errNode && activeField && activeField.parentNode) {
          errNode = document.createElement('div');
          errNode.id = 'eams-popup-prompt-err';
          errNode.setAttribute('role', 'alert');
          errNode.style.cssText = 'margin-top:6px;font-size:12px;font-weight:500;color:#dc2626;';
          activeField.parentNode.appendChild(errNode);
        }
        if (errNode) errNode.textContent = reqMsg;
        return;
      }
    }
    var oldErr = document.getElementById('eams-popup-prompt-err');
    if (oldErr && oldErr.parentNode) oldErr.parentNode.removeChild(oldErr);
    var clrInp = document.getElementById('eams-popup-input');
    var clrTxt = document.getElementById('eams-popup-textarea');
    if (clrInp) { clrInp.style.borderColor = ''; clrInp.removeAttribute('aria-invalid'); }
    if (clrTxt) { clrTxt.style.borderColor = ''; clrTxt.removeAttribute('aria-invalid'); }

    var bg = document.getElementById('eams-popup-window-bg');
    if (bg) {
      var closeBtnEl = document.getElementById('eams-popup-close-btn');
      if (closeBtnEl) {
        if (closeBtnEl._closeHighlightTimer) {
          clearTimeout(closeBtnEl._closeHighlightTimer);
          closeBtnEl._closeHighlightTimer = null;
        }
        closeBtnEl.classList.remove('muster-close-highlight');
        closeBtnEl.style.removeProperty('color');
        closeBtnEl.style.removeProperty('background-color');
        closeBtnEl.style.removeProperty('border-color');
        closeBtnEl._prevCloseHighlightStyle = null;
      }
      bg.classList.remove('open');
      bg.style.display = 'none';
      if (_lockedByUs && document.body) {
        _lockedByUs = false;
        if (!document.querySelector('.modal-bg.open, .modal-overlay.open, .modal-backdrop.open')) document.body.classList.remove('modal-open');
      }
      if (_opener && _opener.isConnected && typeof _opener.focus === 'function') _opener.focus();
      _opener = null;
    }

    var popup = _activePopup;
    var resFn = _activeResolve;
    _activePopup = null;
    _activeResolve = null;

    var val = null;
    if (popup && popup.isPrompt) {
      if (result) {
        var inputEl = document.getElementById('eams-popup-input');
        var textEl = document.getElementById('eams-popup-textarea');
        var isMultiline = popup.multiline || popup.inputType === 'textarea';
        val = isMultiline && textEl ? textEl.value : (inputEl ? inputEl.value : '');
      } else {
        val = null;
      }
    } else {
      val = Boolean(result);
    }

    if (popup) {
      if (result && typeof popup.onConfirm === 'function') {
        try { popup.onConfirm(val); } catch (e) { console.error(e); }
      } else if (!result && typeof popup.onCancel === 'function') {
        try { popup.onCancel(); } catch (e) { console.error(e); }
      }
    }

    if (typeof resFn === 'function') {
      resFn(val);
    }
  }

  /**
   * Show a special popup window
   * @param {string|Object} optsOrMsg - message string or configuration options
   * @param {string} [title='Notification'] - modal title if first argument is string
   * @param {string} [type='info'] - 'info' | 'success' | 'warn' | 'error' | 'danger'
   * @returns {Promise<any>}
   */
  function showPopup(optsOrMsg, title, type) {
    return new Promise(function (resolve) {
      var opts = {};
      if (typeof optsOrMsg === 'string') {
        opts = {
          message: optsOrMsg,
          title: title || 'Notification',
          type: type || 'info'
        };
      } else if (optsOrMsg && typeof optsOrMsg === 'object') {
        opts = Object.assign({}, optsOrMsg);
      }

      var bg = _ensurePopupDom();
      if (!bg) {
        console.warn('[Muster Popup]: Document body not ready. Message:', opts.message);
        resolve(opts.isPrompt ? null : true);
        return;
      }

      _activePopup = opts;
      _activeResolve = resolve;

      var cardTitle = document.getElementById('eams-popup-title');
      var cardSub = document.getElementById('eams-popup-sub');
      var cardMsg = document.getElementById('eams-popup-message');
      var badgeEl = document.getElementById('eams-popup-icon-badge');
      var iconEl = document.getElementById('eams-popup-icon');
      var inputWrap = document.getElementById('eams-popup-input-wrap');
      var inputLabel = document.getElementById('eams-popup-input-label');
      var inputEl = document.getElementById('eams-popup-input');
      var textEl = document.getElementById('eams-popup-textarea');
      var cancelBtn = document.getElementById('eams-popup-cancel-btn');
      var confirmBtn = document.getElementById('eams-popup-confirm-btn');

      // Title & Subtitle
      if (cardTitle) {
        cardTitle.textContent = opts.title || (opts.isPrompt ? 'Input Required' : 'Notification');
      }
      if (cardSub) {
        if (opts.subtitle) {
          cardSub.textContent = opts.subtitle;
          cardSub.style.display = 'block';
        } else {
          cardSub.style.display = 'none';
        }
      }

      // Message (explicit opts.html only; opts.message is always plain text)
      if (cardMsg) {
        if (opts.html) {
          cardMsg.innerHTML = opts.html;
        } else {
          cardMsg.textContent = opts.message || '';
        }
      }

      // Prompt Input Fields
      if (inputWrap) {
        if (opts.isPrompt) {
          inputWrap.style.display = 'block';
          if (inputLabel) {
            if (opts.inputLabel) {
              inputLabel.textContent = opts.inputLabel;
              inputLabel.style.display = 'block';
            } else {
              inputLabel.style.display = 'none';
            }
          }
          var isMultiline = opts.multiline || opts.inputType === 'textarea';
          if (isMultiline) {
            if (inputEl) inputEl.style.display = 'none';
            if (textEl) {
              textEl.style.display = 'block';
              textEl.value = opts.defaultValue !== undefined ? String(opts.defaultValue) : '';
              textEl.placeholder = opts.placeholder || '';
            }
          } else {
            if (textEl) textEl.style.display = 'none';
            if (inputEl) {
              inputEl.style.display = 'block';
              inputEl.type = opts.inputType || (opts.type === 'password' ? 'password' : 'text');
              inputEl.value = opts.defaultValue !== undefined ? String(opts.defaultValue) : '';
              inputEl.placeholder = opts.placeholder || '';
            }
          }
        } else {
          inputWrap.style.display = 'none';
        }
      }

      // Icon & Badge Theme
      var pType = (opts.type || (opts.isPrompt ? 'info' : (opts.isConfirm ? 'warn' : 'info'))).toLowerCase();
      if (pType === 'error') pType = 'danger';
      if (badgeEl) {
        badgeEl.className = 'popup-icon-badge ' + (opts.danger ? 'danger' : pType);
      }
      var iconName = _getIconForType(pType, opts.icon);
      if (iconEl) {
        iconEl.setAttribute('icon', iconName);
      }

      // Confirm Button
      if (confirmBtn) {
        confirmBtn.textContent = _actionText(opts, opts.isConfirm ? 'Confirm' : 'OK');
        confirmBtn.className = (pType === 'danger' || opts.danger) ? 'btn btn-pri btn-danger' : 'btn btn-pri';
        confirmBtn.onclick = function () {
          closePopup(true);
        };
      }

      // Close (X) button visibility (hidden on non-dismissible emergency modals)
      var closeBtnEl = document.getElementById('eams-popup-close-btn');
      if (closeBtnEl) {
        var blockClose = Boolean(opts.hideClose || (opts.backdropClose === false && opts.escapeClose === false));
        closeBtnEl.style.display = blockClose ? 'none' : '';
      }

      // Cancel Button (for confirm / prompt dialogs)
      if (cancelBtn) {
        if (opts.showCancel || opts.cancelText || opts.isConfirm || opts.isPrompt) {
          cancelBtn.textContent = opts.cancelText || 'Cancel';
          cancelBtn.style.display = 'inline-flex';
          cancelBtn.onclick = function () {
            closePopup(false);
          };
        } else {
          cancelBtn.style.display = 'none';
        }
      }

      // Open Modal
      if (!bg.classList.contains('open')) _opener = document.activeElement;
      bg.style.display = 'flex';
      void bg.offsetWidth;         // lets the fade start from the closed state
      bg.classList.add('open');
      if (!document.body.classList.contains('modal-open')) {
        _lockedByUs = true;
        document.body.classList.add('modal-open');
      }

      // Autofocus
      setTimeout(function () {
        if (opts.isPrompt) {
          var targetInp = (opts.multiline || opts.inputType === 'textarea')
            ? document.getElementById('eams-popup-textarea')
            : document.getElementById('eams-popup-input');
          if (targetInp) {
            targetInp.focus();
            if (typeof targetInp.select === 'function') targetInp.select();
          }
        } else if (/btn-danger/.test(confirmBtn.className) && cancelBtn.style.display !== 'none') {
          cancelBtn.focus();       // Enter must not delete anything by accident
        } else {
          confirmBtn.focus();
        }
      }, 50);
    });
  }

  /**
   * Confirmation Dialog Popup
   * @param {string|Object} message
   * @param {string} [title='Confirm Action']
   * @param {Function} [onConfirm]
   * @param {Function} [onCancel]
   * @param {Object} [extraOpts]
   * @returns {Promise<boolean>}
   */
  function showConfirm(message, title, onConfirm, onCancel, extraOpts) {
    var opts = {};
    if (typeof message === 'object' && message !== null) {
      opts = Object.assign({}, message);
    } else {
      opts = Object.assign({
        message: message,
        title: title || 'Confirm Action',
        type: 'warn',
        isConfirm: true,
        cancelText: 'Cancel',
        onConfirm: onConfirm,
        onCancel: onCancel
      }, extraOpts || {});
    }
    opts.isConfirm = true;
    opts.showCancel = true;
    if (opts.backdropClose === undefined) opts.backdropClose = false;
    if (opts.danger === undefined && DANGER_TITLE.test(opts.title || '')) opts.danger = true;

    // Smart UX inference: if type was left as default 'warn' but action is affirmative (e.g. approve, permit, publish)
    if (!opts.danger && (!opts.type || opts.type === 'warn')) {
      var strCheck = (opts.title || '') + ' ' + (typeof opts.message === 'string' ? opts.message : '') + ' ' + (opts.confirmText || '');
      if (/\b(approve|publish|endorse|grant|permit|accept)\b/i.test(strCheck)) {
        opts.type = 'success';
        if (!opts.confirmText) opts.confirmText = _actionText(opts, 'Approve');
      }
    }

    return showPopup(opts);
  }

  /**
   * Prompt Dialog Popup
   * @param {string|Object} message
   * @param {string} [defaultValue='']
   * @param {string} [title='Input Required']
   * @param {Object|string} [optsOrType]
   * @returns {Promise<string|null>}
   */
  function showPrompt(message, defaultValue, title, optsOrType) {
    var opts = {};
    if (typeof message === 'object' && message !== null) {
      opts = Object.assign({}, message);
    } else {
      if (typeof optsOrType === 'string') {
        opts = { type: optsOrType };
      } else if (optsOrType && typeof optsOrType === 'object') {
        opts = Object.assign({}, optsOrType);
      }
      opts.message = message || '';
      opts.defaultValue = defaultValue !== undefined ? defaultValue : '';
      opts.title = title || opts.title || 'Input Required';
    }
    opts.isPrompt = true;
    opts.showCancel = true;
    if (opts.backdropClose === undefined) opts.backdropClose = false;
    opts.cancelText = opts.cancelText || 'Cancel';
    return showPopup(opts);
  }

  /**
   * Alert Popup Helper (Drop-in replacement for alert)
   * @param {string} message
   * @param {string} [title='Notification']
   * @param {string} [type='info']
   * @returns {Promise<boolean>}
   */
  function showModalAlert(message, title, type) {
    return showPopup(message, title || 'Notification', type || 'info');
  }

  // ── Native Browser Dialog Interceptors Invariant ──
  // Permanently prevents ugly native browser alert, confirm, prompt dialogs
  // across the entire application, redirecting all calls to EAMS Special Modal Popups.
  global.alert = function (message, title) {
    console.warn('[Muster UI]: Native alert() intercepted. Displaying special popup window.');
    return (global.showPopup || showPopup)(String(message), title || 'Notification', 'info');
  };

  global.confirm = function (message, title) {
    console.warn('[Muster UI]: Native confirm() intercepted. Displaying special popup confirmation window.');
    return (global.showConfirm || showConfirm)(String(message), title || 'Confirm Action');
  };

  global.prompt = function (message, defaultValue, title) {
    console.warn('[Muster UI]: Native prompt() intercepted. Displaying special popup prompt window.');
    return (global.showPrompt || showPrompt)(String(message), defaultValue, title || 'Input Required');
  };

  // Export to global window
  global.showPopup = showPopup;
  global.showModalAlert = showModalAlert;
  global.customAlert = showModalAlert;
  global.openAlert = showModalAlert;

  global.showConfirm = showConfirm;
  global.customConfirm = showConfirm;
  global.openConfirm = showConfirm;

  global.showPrompt = showPrompt;
  global.customPrompt = showPrompt;
  global.openPrompt = showPrompt;

  global.closePopup = closePopup;

  global.MusterPopup = global.EAMSPopup = {
    show: showPopup,
    alert: showModalAlert,
    confirm: showConfirm,
    prompt: showPrompt,
    close: closePopup
  };

})(typeof window !== 'undefined' ? window : this);
