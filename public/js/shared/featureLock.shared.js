/**
 * public/js/shared/featureLock.shared.js
 * CSP-safe UI helper to lock disabled portal tabs/modules (keeping them visible &
 * explainable instead of silently hiding them) and render "turned-off settings" banners.
 */
(function (global, document) {
  'use strict';

  function ensureLockBadge(btn) {
    if (!btn) return null;
    var badge = btn.querySelector('.muster-lock-pill');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'muster-lock-pill';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = 'LOCKED';
      btn.appendChild(badge);
    }
    return badge;
  }

  function setTabLocked(el, locked, reasonText) {
    if (!el) return;
    if (el.style && el.style.display === 'none' && locked) {
      el.style.display = '';
    }
    if (locked) {
      el.classList.add('muster-feature-locked-tab');
      el.setAttribute('data-muster-locked', '1');
      el.setAttribute('aria-disabled', 'true');
      if (reasonText) el.title = reasonText;
      ensureLockBadge(el);
    } else {
      el.classList.remove('muster-feature-locked-tab');
      el.removeAttribute('data-muster-locked');
      el.removeAttribute('aria-disabled');
      var badge = el.querySelector('.muster-lock-pill');
      if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
    }
  }

  function clearDisabledBanner(container, bannerId) {
    if (!container) return;
    var id = bannerId || 'muster-feature-disabled-banner';
    var old = container.querySelector('[data-muster-lock-banner="' + id + '"]');
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }

  function renderDisabledBanner(container, opts) {
    if (!container) return null;
    var o = opts || {};
    var id = o.bannerId || 'muster-feature-disabled-banner';
    clearDisabledBanner(container, id);

    var wrap = document.createElement('div');
    wrap.className = 'muster-disabled-banner';
    wrap.setAttribute('role', 'alert');
    wrap.setAttribute('data-muster-lock-banner', id);

    var iconWrap = document.createElement('div');
    iconWrap.className = 'mdb-icon';
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>';
    wrap.appendChild(iconWrap);

    var body = document.createElement('div');
    body.className = 'mdb-body';

    var topRow = document.createElement('div');
    topRow.className = 'mdb-top';

    var pill = document.createElement('span');
    pill.className = 'mdb-pill';
    pill.textContent = o.badge || 'TURNED OFF IN SETTINGS';
    topRow.appendChild(pill);

    var title = document.createElement('strong');
    title.className = 'mdb-title';
    title.textContent = o.title || 'This feature is currently disabled';
    topRow.appendChild(title);
    body.appendChild(topRow);

    if (o.message) {
      var msg = document.createElement('p');
      msg.className = 'mdb-msg';
      msg.textContent = o.message;
      body.appendChild(msg);
    }

    var disabledList = Array.isArray(o.disabledSettings) ? o.disabledSettings : [];
    if (disabledList.length) {
      var chips = document.createElement('div');
      chips.className = 'mdb-chips';
      var lbl = document.createElement('span');
      lbl.className = 'mdb-chips-lbl';
      lbl.textContent = 'Settings turned off:';
      chips.appendChild(lbl);

      disabledList.forEach(function (item) {
        var c = document.createElement('code');
        c.className = 'mdb-chip';
        c.textContent = typeof item === 'string'
          ? item
          : ((item.label || item.key || '') + (item.key && item.label && item.label.indexOf(item.key) === -1 ? ' (' + item.key + ')' : ''));
        chips.appendChild(c);
      });
      body.appendChild(chips);
    }

    var hint = document.createElement('div');
    hint.className = 'mdb-hint';
    hint.textContent = o.hint || 'Re-enable this switch in System Settings -> Models & Features to restore access.';
    body.appendChild(hint);

    wrap.appendChild(body);
    container.insertBefore(wrap, container.firstChild);
    return wrap;
  }

  function lockFormControls(container, locked) {
    if (!container) return;
    container.querySelectorAll('form, .muster-lock-scope').forEach(function (scope) {
      scope.classList.toggle('muster-locked-form', !!locked);
      scope.querySelectorAll('input, select, textarea, button').forEach(function (ctrl) {
        if (locked) {
          if (!ctrl.hasAttribute('data-pre-lock-disabled')) {
            ctrl.setAttribute('data-pre-lock-disabled', ctrl.disabled ? '1' : '0');
          }
          ctrl.disabled = true;
        } else {
          var prev = ctrl.getAttribute('data-pre-lock-disabled');
          if (prev !== null) {
            ctrl.disabled = prev === '1';
            ctrl.removeAttribute('data-pre-lock-disabled');
          }
        }
      });
    });
  }

  function resolveDisabledLeaveSettings(pub, scope) {
    var mods = (pub && pub.models) || {};
    var reasons = (pub && pub.disabledReasons) || mods.disabledReasons || {};
    var out = [];
    if (mods.modelLeave === false) {
      out.push({ key: 'models.modelLeave', label: reasons.modelLeave || 'Master Leave / OD System' });
    }
    if (scope === 'student' && (mods.modelStudentLeave === false || mods.rawModelStudentLeave === false)) {
      if (mods.rawModelStudentLeave === false || mods.modelLeave !== false) {
        out.push({ key: 'models.modelStudentLeave', label: 'Student Leave / OD Portal' });
      }
    }
    if (scope === 'staff' && (mods.modelStaffLeave === false || mods.rawModelStaffLeave === false)) {
      if (mods.rawModelStaffLeave === false || mods.modelLeave !== false) {
        out.push({ key: 'models.modelStaffLeave', label: 'Staff Leave Portal' });
      }
    }
    return out;
  }

  function describeDisabledError(data, fallbackMsg) {
    if (!data || typeof data !== 'object') return fallbackMsg || 'This feature is currently disabled.';
    var base = data.error || fallbackMsg || 'This feature is currently disabled.';
    if (Array.isArray(data.disabledSettings) && data.disabledSettings.length) {
      var names = data.disabledSettings.map(function (s) {
        return typeof s === 'string' ? s : (s.label || s.key);
      }).filter(Boolean);
      if (names.length) return base + ' [Disabled: ' + names.join(', ') + ']';
    }
    return base;
  }

  global.MusterFeatureLock = {
    setTabLocked: setTabLocked,
    renderDisabledBanner: renderDisabledBanner,
    clearDisabledBanner: clearDisabledBanner,
    lockFormControls: lockFormControls,
    resolveDisabledLeaveSettings: resolveDisabledLeaveSettings,
    describeDisabledError: describeDisabledError
  };
})(window, document);
