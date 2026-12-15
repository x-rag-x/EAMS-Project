/**
 * public/js/pages/controller.access.js
 * Role-adaptive access layer (CtrlAccess) for Controller v4.
 * Fails closed when capabilities are absent from /api/controller/init.
 */
(function (global) {
  'use strict';

  var _ready = false;
  var _callbacks = [];
  var _state = {
    role: 'hod', // 'principal' | 'hod' | 'acting-hod'
    scope: 'department', // 'college' | 'department'
    deptCode: '',
    deptName: '',
    acting: false,
    isPrincipalUser: false,
    capabilities: null // null => fail-closed read-only
  };

  function _normalizeRole(data) {
    var ctx = (data && data.context) || {};
    var caps = (data && data.capabilities) || null;
    if (ctx.role === 'principal' || (data && data.isPrincipalUser) || (caps && caps.isPrincipal)) {
      return 'principal';
    }
    if (ctx.isActing || (data && data.acting) || (caps && caps.isActingHod)) {
      return 'acting-hod';
    }
    return 'hod';
  }

  function can(key) {
    if (!key) return false;
    var caps = _state.capabilities;
    if (!caps || typeof caps !== 'object') return false; // 3.7 Fail closed
    var val = caps[key];
    return Boolean(val);
  }

  function canValue(key) {
    var caps = _state.capabilities;
    if (!caps || typeof caps !== 'object') return null;
    return caps[key] !== undefined ? caps[key] : null;
  }

  function applyGating(rootEl) {
    var root = rootEl || document;
    if (!root || !root.querySelectorAll) return;

    // data-can="capabilityKey"
    var canNodes = root.querySelectorAll('[data-can]');
    for (var i = 0; i < canNodes.length; i++) {
      var el = canNodes[i];
      var key = el.getAttribute('data-can');
      var allowed = can(key);
      var mode = el.getAttribute('data-can-mode') || 'hide';
      if (mode === 'disable') {
        el.disabled = !allowed;
        if (!allowed) {
          el.setAttribute('aria-disabled', 'true');
          if (!el.title) el.title = 'Restricted for your current controller role';
        } else {
          el.removeAttribute('aria-disabled');
        }
      } else {
        el.style.display = allowed ? '' : 'none';
      }
    }

    // data-role-only="principal|hod|acting-hod" (comma-separated allowed)
    var roleNodes = root.querySelectorAll('[data-role-only]');
    for (var j = 0; j < roleNodes.length; j++) {
      var rEl = roleNodes[j];
      var allowedRoles = String(rEl.getAttribute('data-role-only') || '')
        .split(',')
        .map(function (s) { return s.trim().toLowerCase(); })
        .filter(Boolean);
      var match = allowedRoles.indexOf(_state.role) !== -1 ||
        (_state.role === 'acting-hod' && allowedRoles.indexOf('hod') !== -1 && !rEl.hasAttribute('data-exclude-acting'));
      rEl.style.display = match ? '' : 'none';
    }
  }

  function renderIdentityBar() {
    var pill = document.getElementById('ctrl-scope-pill') || document.getElementById('scope-pill');
    if (pill) {
      var chip = document.getElementById('ctrl-role-chip');
      if (!chip) {
        chip = document.createElement('span');
        chip.id = 'ctrl-role-chip';
        chip.className = 'ctrl-role-chip';
        pill.insertBefore(chip, pill.firstChild);
      }
      if (_state.role === 'principal') {
        chip.className = 'ctrl-role-chip ctrl-role-chip--principal';
        chip.textContent = 'Principal';
      } else if (_state.role === 'acting-hod') {
        chip.className = 'ctrl-role-chip ctrl-role-chip--acting-hod';
        chip.textContent = 'Acting HOD';
      } else {
        chip.className = 'ctrl-role-chip ctrl-role-chip--hod';
        chip.textContent = 'HOD';
      }
    }

    // Acting HOD banner (mounted inside #main-content right after .ctrl-topbar)
    var existingBanner = document.getElementById('ctrl-acting-banner');
    if (_state.role === 'acting-hod' && _state.acting && typeof _state.acting === 'object') {
      if (!existingBanner) {
        existingBanner = document.createElement('div');
        existingBanner.id = 'ctrl-acting-banner';
        existingBanner.className = 'ctrl-acting-banner';
        existingBanner.setAttribute('role', 'status');
        var main = document.getElementById('main-content') || document.querySelector('.mc') || document.querySelector('main') || document.body;
        var topbar = (main && typeof main.querySelector === 'function') ? main.querySelector('.ctrl-topbar') : null;
        if (topbar && topbar.parentNode === main) {
          main.insertBefore(existingBanner, topbar.nextSibling);
        } else if (main && main.firstChild) {
          main.insertBefore(existingBanner, main.firstChild);
        }
      }
      var dept = _state.acting.deptCode || _state.deptCode || 'Department';
      var until = _state.acting.until || 'end of term';
      var by = _state.acting.appointedBy || 'Administration';
      existingBanner.textContent = 'Acting HOD for ' + dept + ' until ' + until + ', appointed by ' + by;
      existingBanner.style.display = 'flex';
    } else if (existingBanner) {
      existingBanner.style.display = 'none';
    }
  }

  function initFromPayload(data) {
    var ctx = (data && data.context) || {};
    _state.role = _normalizeRole(data);
    _state.scope = ctx.scope || (_state.role === 'principal' ? 'college' : 'department');
    _state.deptCode = ctx.deptCode || '';
    _state.deptName = ctx.deptName || '';
    _state.acting = (data && data.acting) || ctx.acting || false;
    _state.isPrincipalUser = Boolean(data && data.isPrincipalUser);
    _state.capabilities = (data && data.capabilities && typeof data.capabilities === 'object')
      ? data.capabilities
      : null; // Fail closed if omitted

    _ready = true;
    renderIdentityBar();
    applyGating(document);

    while (_callbacks.length) {
      var cb = _callbacks.shift();
      try { cb(CtrlAccess); } catch (err) { console.error('[CtrlAccess onReady error]:', err); }
    }
  }

  function onReady(cb) {
    if (typeof cb !== 'function') return;
    if (_ready) {
      try { cb(CtrlAccess); } catch (err) { console.error('[CtrlAccess onReady error]:', err); }
    } else {
      _callbacks.push(cb);
    }
  }

  var CtrlAccess = {
    get role() { return _state.role; },
    get scope() { return _state.scope; },
    get acting() { return _state.acting; },
    get deptCode() { return _state.deptCode; },
    get isPrincipal() { return _state.role === 'principal'; },
    get isHod() { return _state.role === 'hod' || _state.role === 'acting-hod'; },
    get isActingHod() { return _state.role === 'acting-hod'; },
    can: can,
    canValue: canValue,
    onReady: onReady,
    initFromPayload: initFromPayload,
    applyGating: applyGating,
    renderIdentityBar: renderIdentityBar
  };

  global.CtrlAccess = CtrlAccess;
})(window);
