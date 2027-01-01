/**
 * public/js/core/forceChangePw.js
 * Shared non-dismissible Bootstrap-style Force Password Change modal
 * Applies to all authenticated users (Super Admin, Sudo Admin, Sub-Admin, Teacher, Student, etc.)
 * whenever forcePasswordChange is enabled and mustChangePassword / 403 PASSWORD_CHANGE_REQUIRED is active.
 */
(function (window, document) {
  'use strict';

  var MODAL_ID = 'm-force-pw';
  var _submitting = false;
  var _escBound = false;
  var _activeOpts = null;
  var _redirectTimer = null;
  var _countdownTimer = null;

  var EYE_OPEN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>';
  var SHIELD_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="M9 12l2 2 4-4"/></svg>';
  var CHECK_SVG = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>';

  function isForcePwEnabled(opts) {
    var pub = window._pubSettings || window._publicSettings || {};
    var sec = pub.security || {};
    if (sec.forcePasswordChange === false) return false;
    if (opts && opts.security && opts.security.forcePasswordChange === false) return false;
    return true;
  }

  function isLoginContext() {
    if (_activeOpts && _activeOpts.isLoginPage) return true;
    var p = (window.location && window.location.pathname) || '';
    return p === '/' || /(^|\/)index\.html$/i.test(p);
  }

  function getPreLoginToken() {
    if (_activeOpts && _activeOpts.pwChangeToken) return _activeOpts.pwChangeToken;
    try {
      return sessionStorage.getItem('eams_pw_change_token') || '';
    } catch (_) {
      return '';
    }
  }

  function getAuthToken() {
    if (typeof window.getToken === 'function') {
      try {
        var t = window.getToken();
        if (t) return t;
      } catch (_) {}
    }
    try {
      return sessionStorage.getItem('eams_token') || localStorage.getItem('eams_token') || '';
    } catch (_) {
      return '';
    }
  }

  function getCurrentUserLabel() {
    try {
      if (_activeOpts && _activeOpts.user) {
        var u0 = _activeOpts.user;
        var n0 = u0.name || u0.fullName || u0.username || '';
        var r0 = u0.accessRole || u0.role || '';
        if (n0 && r0) return n0 + ' · ' + String(r0).replace(/_/g, ' ');
        if (n0) return n0;
      }
      var rawPwUser = sessionStorage.getItem('eams_pw_change_user');
      if (rawPwUser) {
        var pu = JSON.parse(rawPwUser);
        if (pu) {
          var np = pu.name || pu.fullName || pu.username || '';
          var rp = pu.accessRole || pu.role || '';
          if (np && rp) return np + ' · ' + String(rp).replace(/_/g, ' ');
          if (np) return np;
        }
      }
      var raw = sessionStorage.getItem('eams_user') || sessionStorage.getItem('eams_access');
      if (!raw) return '';
      var u = JSON.parse(raw);
      var usr = u && u.user ? u.user : u;
      var name = usr.name || usr.username || '';
      var role = usr.role || u.accessRole || '';
      if (name && role) return name + ' · ' + String(role).replace(/_/g, ' ');
      return name || '';
    } catch (_) {
      return '';
    }
  }

  function shouldSkipCurrentPw(opts) {
    try {
      if (opts && opts.skipCurrentPassword === true) return true;
      if (_activeOpts && _activeOpts.skipCurrentPassword === true) return true;
      return Boolean(getPreLoginToken() && sessionStorage.getItem('eams_pw_skip_current') === '1');
    } catch (_) {
      return false;
    }
  }

  function clearMustChangeFlag() {
    try {
      sessionStorage.removeItem('eams_mustChangePw');
      sessionStorage.removeItem('eams_pw_change_token');
      sessionStorage.removeItem('eams_pw_change_user');
      sessionStorage.removeItem('eams_pw_skip_current');
    } catch (_) {}
    ['eams_user', 'eams_access'].forEach(function (key) {
      try {
        var raw = sessionStorage.getItem(key);
        if (!raw) return;
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if ('mustChangePassword' in parsed) parsed.mustChangePassword = false;
          if (parsed.user && typeof parsed.user === 'object' && 'mustChangePassword' in parsed.user) {
            parsed.user.mustChangePassword = false;
          }
          sessionStorage.setItem(key, JSON.stringify(parsed));
        }
      } catch (_) {}
    });
  }

  function clearAllTimers() {
    if (_redirectTimer) { clearTimeout(_redirectTimer); _redirectTimer = null; }
    if (_countdownTimer) { clearInterval(_countdownTimer); _countdownTimer = null; }
  }

  function goToFreshSignIn() {
    clearAllTimers();
    try {
      sessionStorage.setItem('eams_pw_changed_flash', '1');
      sessionStorage.removeItem('eams_token');
      sessionStorage.removeItem('eams_user');
      sessionStorage.removeItem('eams_access');
      sessionStorage.removeItem('eams_mustChangePw');
      sessionStorage.removeItem('eams_pw_change_token');
      sessionStorage.removeItem('eams_pw_change_user');
    } catch (_) {}
    window.location.replace('/signin');
  }

  function handleSignOut() {
    clearAllTimers();
    if (isLoginContext()) {
      clearMustChangeFlag();
      closeForcePwModal();
      try {
        history.replaceState({}, '', '/signin');
      } catch (_) {}
      var lp = document.getElementById('lp');
      if (lp) { lp.value = ''; }
      var lu = document.getElementById('lu');
      if (lu && !lu.value) lu.focus();
      else if (lp) lp.focus();
      return;
    }
    if (typeof window.doLogout === 'function') {
      window.doLogout();
      return;
    }
    try {
      sessionStorage.removeItem('eams_token');
      sessionStorage.removeItem('eams_user');
      sessionStorage.removeItem('eams_access');
      sessionStorage.removeItem('eams_mustChangePw');
      sessionStorage.removeItem('eams_pw_change_token');
      sessionStorage.removeItem('eams_pw_change_user');
    } catch (_) {}
    window.location.replace('/signin');
  }

  function makePwField(id, labelText, placeholderText, autocompleteAttr) {
    var wrap = document.createElement('div');
    wrap.style.cssText = 'margin-bottom:14px;';

    var lbl = document.createElement('label');
    lbl.setAttribute('for', id);
    lbl.textContent = labelText;
    lbl.style.cssText = 'display:block;font-size:12.5px;font-weight:600;margin-bottom:6px;color:var(--td,#0f172a);';

    var rel = document.createElement('div');
    rel.style.cssText = 'position:relative;display:flex;align-items:center;';

    var input = document.createElement('input');
    input.type = 'password';
    input.id = id;
    input.placeholder = placeholderText;
    input.autocomplete = autocompleteAttr;
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:10px 40px 10px 12px;border:1.5px solid var(--br,#cbd5e1);border-radius:12px;background:var(--bg,#f8fafc);color:var(--td,#0f172a);font-size:13.5px;font-family:inherit;outline:none;transition:border-color 0.15s ease;';

    input.addEventListener('focus', function () {
      input.style.borderColor = 'var(--gD,#1B5E20)';
    });
    input.addEventListener('blur', function () {
      input.style.borderColor = 'var(--br,#cbd5e1)';
    });
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        submitForcePw();
      }
    });

    var toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.setAttribute('aria-label', 'Show password');
    toggleBtn.innerHTML = EYE_OPEN_SVG;
    toggleBtn.style.cssText = 'position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:var(--tmu,#64748b);padding:6px;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;';
    toggleBtn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggleBtn.innerHTML = show ? EYE_OFF_SVG : EYE_OPEN_SVG;
      toggleBtn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });

    rel.appendChild(input);
    rel.appendChild(toggleBtn);
    wrap.appendChild(lbl);
    wrap.appendChild(rel);
    return wrap;
  }

  function buildModal() {
    var existing = document.getElementById(MODAL_ID);
    if (existing) return existing;

    var overlay = document.createElement('div');
    overlay.id = MODAL_ID;
    overlay.className = 'modal-bg no-escape-close no-backdrop-close';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'fpw-modal-title');
    overlay.style.cssText = 'display:none;position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,0.88);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);align-items:center;justify-content:center;padding:16px;';

    var card = document.createElement('div');
    card.className = 'modal';
    card.style.cssText = 'width:100%;max-width:440px;max-height:calc(100dvh - 48px);overflow-y:auto;background:var(--card,#ffffff);color:var(--td,#0f172a);border:0;border-radius:20px;padding:24px;box-shadow:0 25px 50px -12px rgba(0,0,0,0.5);box-sizing:border-box;display:block;position:relative;';

    // Header (Bootstrap Wizard style)
    var hd = document.createElement('div');
    hd.className = 'modal-hd';
    hd.style.cssText = 'border-bottom:1px solid var(--br,#e2e8f0);padding-bottom:14px;margin-bottom:16px;display:flex;flex-direction:column;gap:4px;';

    var titleRow = document.createElement('div');
    titleRow.id = 'fpw-modal-title';
    titleRow.className = 'modal-title';
    titleRow.style.cssText = 'font-family:Poppins,system-ui,sans-serif;font-size:18px;font-weight:600;display:flex;align-items:center;gap:8px;color:var(--td,#0f172a);';

    var iconSpan = document.createElement('span');
    iconSpan.innerHTML = SHIELD_SVG;
    iconSpan.style.cssText = 'display:inline-flex;align-items:center;color:var(--gD,#1B5E20);flex-shrink:0;';

    var titleText = document.createElement('span');
    titleText.textContent = 'Choose a new password';

    titleRow.appendChild(iconSpan);
    titleRow.appendChild(titleText);

    var subtitle = document.createElement('div');
    subtitle.id = 'fpw-modal-subtitle';
    subtitle.style.cssText = 'font-size:12.5px;color:var(--tmu,#64748b);line-height:1.45;';
    subtitle.textContent = 'For your security, you must change your temporary password before signing in to Muster.';

    var userBadge = document.createElement('div');
    userBadge.id = 'fpw-user-badge';
    userBadge.style.cssText = 'display:none;margin-top:8px;align-self:flex-start;font-size:11.5px;font-weight:600;padding:3px 10px;border-radius:999px;background:var(--gLt,rgba(27,94,32,0.1));color:var(--gD,#1B5E20);';

    hd.appendChild(titleRow);
    hd.appendChild(subtitle);
    hd.appendChild(userBadge);

    // Error Banner
    var errBox = document.createElement('div');
    errBox.id = 'fpw-err-msg';
    errBox.setAttribute('role', 'alert');
    errBox.style.cssText = 'display:none;margin-bottom:14px;padding:9px 12px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.28);color:#dc2626;border-radius:8px;font-size:12.5px;font-weight:500;line-height:1.4;';

    // Body
    var body = document.createElement('div');
    body.className = 'modal-body';
    body.style.cssText = 'padding:0;margin-bottom:0;';

    var formWrap = document.createElement('div');
    formWrap.id = 'fpw-form-wrap';

    // Mobile-only top header (< First sign-in)
    var mobHd = document.createElement('div');
    mobHd.className = 'fpw-mob-hd';
    var mobBack = document.createElement('button');
    mobBack.type = 'button';
    mobBack.className = 'fpw-mob-back';
    mobBack.setAttribute('aria-label', isLoginContext() ? 'Back to Sign In' : 'Sign out');
    mobBack.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg>';
    mobBack.addEventListener('click', handleSignOut);
    var mobTitle = document.createElement('h2');
    mobTitle.textContent = 'First sign-in';
    mobHd.appendChild(mobBack);
    mobHd.appendChild(mobTitle);

    formWrap.appendChild(makePwField('fpw-cur-pw', 'Current / Temporary Password *', 'Enter current or temporary password', 'current-password'));
    formWrap.appendChild(makePwField('fpw-new-pw', 'New Password *', 'Min. 8 chars (upper, lower, number, symbol)', 'new-password'));

    // Progress-only rule chips (never disable Update Password — server decides policy)
    var ruleSpecs = [
      ['8 characters', function (v) { return v.length >= 8; }],
      ['Capital letter', function (v) { return /[A-Z]/.test(v); }],
      ['Small letter', function (v) { return /[a-z]/.test(v); }],
      ['Number', function (v) { return /\d/.test(v); }],
      ['Symbol', function (v) { return /[^A-Za-z0-9]/.test(v); }]
    ];
    var fpwRules = document.createElement('ul');
    fpwRules.className = 'fpw-rules';
    fpwRules.setAttribute('aria-label', 'Password strength progress');
    var fpwRuleItems = ruleSpecs.map(function (spec) {
      var li = document.createElement('li');
      li.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4.3 4.3L18.5 8"/></svg>';
      li.appendChild(document.createTextNode(spec[0]));
      fpwRules.appendChild(li);
      return { el: li, test: spec[1] };
    });
    formWrap.appendChild(fpwRules);

    formWrap.appendChild(makePwField('fpw-confirm-pw', 'Confirm New Password *', 'Re-enter your new password', 'new-password'));
    var fpwSame = document.createElement('p');
    fpwSame.className = 'fpw-same';
    fpwSame.setAttribute('aria-live', 'polite');
    formWrap.appendChild(fpwSame);

    var fpwNewInp = formWrap.querySelector('#fpw-new-pw');
    var fpwConfInp = formWrap.querySelector('#fpw-confirm-pw');
    function syncFpwProgress() {
      var nv = fpwNewInp ? fpwNewInp.value : '';
      var cv = fpwConfInp ? fpwConfInp.value : '';
      fpwRuleItems.forEach(function (r) { r.el.classList.toggle('ok', r.test(nv)); });
      if (!cv) { fpwSame.textContent = ''; }
      else if (nv === cv) { fpwSame.textContent = 'Both are the same'; fpwSame.style.color = '#1b5e20'; }
      else { fpwSame.textContent = 'The two passwords are not the same yet'; fpwSame.style.color = '#b42318'; }
    }
    if (fpwNewInp) fpwNewInp.addEventListener('input', syncFpwProgress);
    if (fpwConfInp) fpwConfInp.addEventListener('input', syncFpwProgress);

    var hint = document.createElement('div');
    hint.style.cssText = 'font-size:11.5px;color:var(--tmu,#64748b);margin-top:-4px;margin-bottom:18px;line-height:1.4;';
    hint.textContent = 'Use a strong password that differs from your previous passwords.';
    formWrap.appendChild(hint);

    // Footer Actions
    var actions = document.createElement('div');
    actions.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:4px;';

    var logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.id = 'fpw-btn-logout';
    logoutBtn.textContent = isLoginContext() ? 'Back to Sign In' : 'Sign out';
    logoutBtn.style.cssText = 'background:transparent;border:1px solid var(--br,#cbd5e1);color:var(--tmu,#475569);border-radius:999px;padding:10px 14px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit;';
    logoutBtn.addEventListener('click', handleSignOut);

    var submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.id = 'fpw-btn-submit';
    submitBtn.className = 'btn-form-pri';
    submitBtn.textContent = 'Update Password';
    submitBtn.style.cssText = 'flex:1;background:var(--gD,#1B5E20);color:#ffffff;border:none;border-radius:999px;padding:11px 18px;font-size:13.5px;font-weight:700;cursor:pointer;font-family:inherit;transition:opacity 0.15s ease;';
    submitBtn.addEventListener('click', submitForcePw);

    actions.appendChild(logoutBtn);
    actions.appendChild(submitBtn);
    formWrap.appendChild(actions);

    // Success / Re-sign-in View
    var successWrap = document.createElement('div');
    successWrap.id = 'fpw-success-wrap';
    successWrap.style.cssText = 'display:none;text-align:center;padding:8px 0 4px;';

    var okBadge = document.createElement('div');
    okBadge.innerHTML = CHECK_SVG;
    okBadge.style.cssText = 'width:54px;height:54px;border-radius:50%;background:var(--gLt,#e8f5e9);color:var(--gD,#1b5e20);display:inline-flex;align-items:center;justify-content:center;margin:0 auto 12px;';

    var okTitle = document.createElement('div');
    okTitle.textContent = 'Password Reset Complete';
    okTitle.style.cssText = 'font-size:17px;font-weight:700;color:var(--td,#1a2e1a);margin-bottom:6px;';

    var okMsg = document.createElement('div');
    okMsg.id = 'fpw-success-msg';
    okMsg.textContent = 'Your password has been updated. Please sign in again with your new password.';
    okMsg.style.cssText = 'font-size:13px;color:var(--tmu,#385a38);line-height:1.5;margin-bottom:10px;';

    var emailNote = document.createElement('div');
    emailNote.id = 'fpw-email-note';
    emailNote.textContent = 'A confirmation email has been dispatched to your registered email address.';
    emailNote.style.cssText = 'display:none;font-size:12px;font-weight:500;color:var(--gD,#1b5e20);background:var(--gLt,#e8f5e9);border:1px solid var(--gLr,#a5d6a7);border-radius:8px;padding:8px 12px;margin:0 auto 14px;line-height:1.4;';

    var redirectNote = document.createElement('div');
    redirectNote.id = 'fpw-redirect-note';
    redirectNote.textContent = 'Refreshing sign-in page in 2s…';
    redirectNote.style.cssText = 'font-size:11.5px;color:var(--tmu,#64748b);margin-bottom:14px;';

    var resignInBtn = document.createElement('button');
    resignInBtn.type = 'button';
    resignInBtn.id = 'fpw-btn-resignin';
    resignInBtn.className = 'btn-form-pri';
    resignInBtn.textContent = 'Continue to Sign In';
    resignInBtn.style.cssText = 'width:100%;background:var(--gD,#1B5E20);color:#ffffff;border:none;border-radius:999px;padding:11px 18px;font-size:13.5px;font-weight:700;cursor:pointer;font-family:inherit;';
    resignInBtn.addEventListener('click', goToFreshSignIn);

    successWrap.appendChild(okBadge);
    successWrap.appendChild(okTitle);
    successWrap.appendChild(okMsg);
    successWrap.appendChild(emailNote);
    successWrap.appendChild(redirectNote);
    successWrap.appendChild(resignInBtn);

    body.appendChild(formWrap);
    body.appendChild(successWrap);

    card.appendChild(mobHd);
    card.appendChild(hd);
    card.appendChild(errBox);
    card.appendChild(body);
    overlay.appendChild(card);

    // Prevent backdrop click close even if modal.js isn't loaded
    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) {
        ev.stopPropagation();
      }
    });

    if (!_escBound) {
      _escBound = true;
      document.addEventListener('keydown', function (ev) {
        if (ev.key === 'Escape') {
          var m = document.getElementById(MODAL_ID);
          if (m && (m.style.display === 'flex' || m.classList.contains('open'))) {
            ev.preventDefault();
            ev.stopImmediatePropagation();
          }
        }
      }, true);
    }

    (document.body || document.documentElement).appendChild(overlay);
    return overlay;
  }

  function showError(msg) {
    var err = document.getElementById('fpw-err-msg');
    if (!err) return;
    if (!msg) {
      err.style.display = 'none';
      err.textContent = '';
      return;
    }
    err.textContent = msg;
    err.style.display = 'block';
  }

  function setSubmitting(busy) {
    _submitting = busy;
    var btn = document.getElementById('fpw-btn-submit');
    if (!btn) return;
    btn.disabled = busy;
    btn.style.opacity = busy ? '0.85' : '1';
    if (busy) {
      btn.classList.add('is-busy');
      btn.innerHTML = '<div class="db-spin"></div> Updating Password…';
    } else {
      btn.classList.remove('is-busy');
      btn.textContent = 'Update Password';
    }
  }

  function submitForcePw() {
    if (_submitting) return;
    var curEl = document.getElementById('fpw-cur-pw');
    var newEl = document.getElementById('fpw-new-pw');
    var confEl = document.getElementById('fpw-confirm-pw');
    var cur = curEl ? curEl.value : '';
    var nw = newEl ? newEl.value : '';
    var conf = confEl ? confEl.value : '';

    var skipCurrent = shouldSkipCurrentPw(_activeOpts);
    showError('');
    if ((!skipCurrent && !cur) || !nw || !conf) {
      showError('Please fill in all password fields.');
      return;
    }
    if (!skipCurrent && nw === cur) {
      showError('New password must be different from your current password.');
      return;
    }
    if (nw.length < 6) {
      showError('New password must be at least 6 characters.');
      return;
    }
    if (nw !== conf) {
      showError('New passwords do not match.');
      return;
    }

    var preLoginToken = getPreLoginToken();
    var token = preLoginToken || getAuthToken();
    if (!token) {
      showError('Session expired. Please sign in again.');
      return;
    }

    var endpoint = preLoginToken ? '/api/auth/force-change-password' : '/api/auth/change-password';
    var payload = (skipCurrent && preLoginToken) ? { newPassword: nw } : { currentPassword: cur, newPassword: nw };

    setSubmitting(true);
    fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .then(function (result) {
        setSubmitting(false);
        if (!result.ok || (result.data && result.data.error)) {
          var msg = (result.data && (result.data.error || result.data.message)) || ('Failed to update password (HTTP ' + result.status + ').');
          showError(msg);
          if (result.status === 401 && preLoginToken && /expired|used|invalid/i.test(msg)) {
            clearMustChangeFlag();
          }
          return;
        }

        clearMustChangeFlag();
        showError('');

        var btn = document.getElementById('fpw-btn-submit');
        if (btn) { btn.classList.remove('is-busy'); btn.classList.add('is-done'); btn.textContent = 'Updated Password'; }

        var formWrap = document.getElementById('fpw-form-wrap');
        var successWrap = document.getElementById('fpw-success-wrap');
        var emailNote = document.getElementById('fpw-email-note');
        var redirectNote = document.getElementById('fpw-redirect-note');
        if (formWrap) formWrap.style.display = 'none';
        if (successWrap) successWrap.style.display = 'block';
        if (emailNote) {
          emailNote.style.display = (result.data && result.data.emailDispatched) ? 'block' : 'none';
        }

        clearAllTimers();
        var secs = 2;
        if (redirectNote) redirectNote.textContent = 'Refreshing sign-in page in ' + secs + 's…';
        _countdownTimer = setInterval(function () {
          secs--;
          if (secs > 0 && redirectNote) {
            redirectNote.textContent = 'Refreshing sign-in page in ' + secs + 's…';
          } else {
            clearAllTimers();
            goToFreshSignIn();
          }
        }, 1000);
      })
      .catch(function (err) {
        setSubmitting(false);
        showError((err && err.message) ? err.message : 'Network error. Please try again.');
      });
  }

  function showForcePwModal(opts) {
    _activeOpts = opts || null;
    if (!isForcePwEnabled(opts)) {
      clearMustChangeFlag();
      closeForcePwModal();
      return;
    }

    clearAllTimers();
    var overlay = buildModal();
    var alreadyOpen = overlay.style.display === 'flex' || overlay.classList.contains('open');

    var formWrap = document.getElementById('fpw-form-wrap');
    var successWrap = document.getElementById('fpw-success-wrap');
    if (formWrap) formWrap.style.display = 'block';
    if (successWrap) successWrap.style.display = 'none';

    var skipCurrent = shouldSkipCurrentPw(opts);
    var curEl = document.getElementById('fpw-cur-pw');
    var curGroup = curEl && curEl.parentElement ? curEl.parentElement.parentElement : null;
    if (curGroup) curGroup.style.display = skipCurrent ? 'none' : '';
    var titleEl = overlay.querySelector('.modal-title');
    var subEl = overlay.querySelector('.modal-sub');
    if (skipCurrent) {
      if (titleEl) titleEl.textContent = 'Set a new password';
      if (subEl) subEl.textContent = 'Your phone is verified. Choose a new password to finish signing in — no current password is needed.';
    } else {
      if (titleEl) titleEl.textContent = 'Change Password Required';
      if (subEl) subEl.textContent = 'For your security, please update your temporary password before continuing.';
    }

    var logoutBtn = document.getElementById('fpw-btn-logout');
    if (logoutBtn) {
      logoutBtn.textContent = isLoginContext() ? 'Back to Sign In' : 'Sign out';
    }

    var badge = document.getElementById('fpw-user-badge');
    var label = getCurrentUserLabel();
    if (badge) {
      if (label) {
        badge.textContent = label;
        badge.style.display = 'inline-block';
      } else {
        badge.style.display = 'none';
      }
    }

    if (alreadyOpen) return;

    showError('');
    ['fpw-cur-pw', 'fpw-new-pw', 'fpw-confirm-pw'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) {
        el.value = '';
        el.type = 'password';
      }
    });

    if (typeof window.openModal === 'function') {
      try {
        window.openModal(MODAL_ID);
      } catch (_) {
        overlay.style.display = 'flex';
      }
    } else {
      overlay.style.display = 'flex';
      overlay.classList.add('open');
      if (document.body) document.body.style.overflow = 'hidden';
      setTimeout(function () {
        var first = document.getElementById(skipCurrent ? 'fpw-new-pw' : 'fpw-cur-pw');
        if (first) first.focus();
      }, 60);
    }
  }

  function closeForcePwModal() {
    var overlay = document.getElementById(MODAL_ID);
    if (!overlay) return;
    if (typeof window.closeModal === 'function') {
      try {
        window.closeModal(MODAL_ID, true);
        return;
      } catch (_) {}
    }
    overlay.classList.remove('open');
    overlay.style.display = 'none';
    if (document.body) {
      document.body.classList.remove('modal-open');
      document.body.style.overflow = '';
    }
  }

  window.showForcePwModal = showForcePwModal;
  window.closeForcePwModal = closeForcePwModal;
})(window, document);
