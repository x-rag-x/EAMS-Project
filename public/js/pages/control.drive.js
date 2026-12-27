'use strict';

/**
 * public/js/pages/control.drive.js
 * Sudo Admin in-app Google Drive & Storage Manager for Control Portal.
 * Includes Google OAuth2 sign-in/relink, account switching, Same vs Separate
 * account mode (Drive & Gmail), optional DB-encrypted OAuth credentials,
 * quota inspection, folder assignments, and Drive Explorer.
 */
(function () {
  var API = '/api/drive';
  var _capturedOAuthReturn = null;
  try {
    var _initParams = new URLSearchParams(window.location.search || '');
    if (_initParams.get('oauth')) {
      _capturedOAuthReturn = {
        oauth: _initParams.get('oauth'),
        target: _initParams.get('target') || 'both',
        email: _initParams.get('email') || '',
        reason: _initParams.get('reason') || ''
      };
      _initParams.delete('oauth');
      _initParams.delete('target');
      _initParams.delete('email');
      _initParams.delete('reason');
      var _nextQs = _initParams.toString();
      window.history.replaceState({}, '', window.location.pathname + (_nextQs ? '?' + _nextQs : '') + window.location.hash);
    }
  } catch (_) { /* ignore */ }
  var state = {
    initialized: false,
    authStatus: null,
    credTarget: 'app',
    setupTouched: false,
    folderId: 'root',
    folderName: 'My Drive',
    breadcrumbs: [{ id: 'root', name: 'My Drive' }],
    q: '',
    trashedOnly: false,
    nextPageToken: null,
    items: [],
    assignments: []
  };

  function el(id) {
    return document.getElementById(id);
  }

  var DRIVE_OFF_MSG = 'Google Drive Sync is turned off in Settings › Google Drive Sync. Enable it to connect and manage Drive files.';

  function say(msg, type, opts) {
    if (typeof dbToast === 'function') {
      dbToast(msg, type || 'info', '', opts);
    }
  }

  function isDriveDisabledErr(err) {
    if (!err) return false;
    if (err.code === 'DRIVE_SYNC_DISABLED') return true;
    if (err.data && err.data.code === 'DRIVE_SYNC_DISABLED') return true;
    var msg = String((err.data && err.data.error) || err.message || '');
    return /drive.*(sync|backup).*(turned off|disabled).*settings/i.test(msg);
  }

  function toastDriveErr(fallback, err) {
    if (typeof dbToast !== 'function') return;
    if (isDriveDisabledErr(err)) {
      var msg = (err && err.data && err.data.error) || (err && err.message) || DRIVE_OFF_MSG;
      dbToast(msg, 'warn', '', { key: 'drive-sync-off' });
      return;
    }
    dbToast(fallback, 'error', err);
  }

  function fmtBytes(bytes) {
    var n = Number(bytes || 0);
    if (!n) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    var val = n / Math.pow(1024, i);
    return (i === 0 ? val : val.toFixed(val >= 10 ? 1 : 2)) + ' ' + units[i];
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
    } catch (_) {
      return String(iso);
    }
  }

  function makeIcon(name, size) {
    var ic = document.createElement('re-icon');
    ic.setAttribute('icon', name);
    if (size) ic.setAttribute('size', String(size));
    return ic;
  }

  function makeGoogleLogo() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var paths = [
      ['#4285F4', 'M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z'],
      ['#34A853', 'M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z'],
      ['#FBBC05', 'M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z'],
      ['#EA4335', 'M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z']
    ];
    paths.forEach(function (pair) {
      var p = document.createElementNS(ns, 'path');
      p.setAttribute('fill', pair[0]);
      p.setAttribute('d', pair[1]);
      svg.appendChild(p);
    });
    return svg;
  }

  function makeGoogleBtn(label, target, btnRefCb) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'drv-google-btn';
    btn.appendChild(makeGoogleLogo());
    var sp = document.createElement('span');
    sp.textContent = label;
    btn.appendChild(sp);
    btn.addEventListener('click', function () {
      startGoogleSignIn(target, btn);
    });
    if (typeof btnRefCb === 'function') btnRefCb(btn);
    return btn;
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function safeHttpsUrl(url) {
    var s = String(url || '').trim();
    return /^https:\/\//i.test(s) ? s : '';
  }

  function initialsOf(email, name) {
    var base = String(name || email || 'G').trim();
    var parts = base.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return base.slice(0, 1).toUpperCase() || 'G';
  }

  function stateMeta(svcState) {
    if (svcState === 'connected') return { label: 'Connected', pillCls: 'ok', cardCls: 'is-ok', dotCls: 'ok' };
    if (svcState === 'expired') return { label: 'Expired / Relink', pillCls: 'bad', cardCls: 'is-bad', dotCls: 'bad' };
    if (svcState === 'scope_missing') return { label: 'Needs permission', pillCls: 'warn', cardCls: 'is-warn', dotCls: 'warn' };
    if (svcState === 'disconnected') return { label: 'Disconnected', pillCls: 'warn', cardCls: 'is-warn', dotCls: 'warn' };
    if (svcState === 'error') return { label: 'Unreachable', pillCls: 'warn', cardCls: 'is-warn', dotCls: 'warn' };
    return { label: 'Not configured', pillCls: 'bad', cardCls: 'is-bad', dotCls: 'bad' };
  }

  function sourceLabel(src) {
    if (src === 'db') return 'Linked in Muster';
    if (src === 'env') return '.env credentials';
    return 'Not linked';
  }

  function renderAuthSkeleton() {
    var grid = el('drv-auth-grid');
    if (!grid) return;
    grid.setAttribute('aria-busy', 'true');
    clearNode(grid);
    var sk = document.createElement('div');
    sk.className = 'drv-acct-card drv-acct-skel';
    sk.setAttribute('aria-hidden', 'true');
    var av = document.createElement('span');
    av.className = 'ui-skeleton';
    av.style.cssText = 'width:42px;height:42px;border-radius:999px;flex:none;';
    var copy = document.createElement('div');
    copy.style.cssText = 'flex:1;display:flex;flex-direction:column;gap:8px;';
    var l1 = document.createElement('span');
    l1.className = 'ui-skeleton';
    l1.style.cssText = 'width:36%;height:14px;border-radius:5px;';
    var l2 = document.createElement('span');
    l2.className = 'ui-skeleton';
    l2.style.cssText = 'width:58%;height:12px;border-radius:5px;';
    copy.appendChild(l1);
    copy.appendChild(l2);
    var b = document.createElement('span');
    b.className = 'ui-skeleton';
    b.style.cssText = 'width:152px;height:36px;border-radius:10px;flex:none;';
    sk.appendChild(av);
    sk.appendChild(copy);
    sk.appendChild(b);
    grid.appendChild(sk);
  }

  // ── Lightweight Accessible Input / Confirm Modal (zero innerHTML) ──
  function ensureModal() {
    var existing = el('drv-action-modal');
    if (existing) return existing;

    var overlay = document.createElement('div');
    overlay.id = 'drv-action-modal';
    overlay.className = 'modal-overlay';
    overlay.dataset.pop = 'sm';

    var box = document.createElement('div');
    box.className = 'modal-box';

    var head = document.createElement('div');
    head.className = 'modal-hd';
    var title = document.createElement('div');
    title.id = 'drv-modal-title';
    title.className = 'modal-title';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'modal-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', function () { closeModal(overlay); });
    head.appendChild(title);
    head.appendChild(closeBtn);

    var body = document.createElement('div');
    body.className = 'mbody';
    var desc = document.createElement('p');
    desc.id = 'drv-modal-desc';
    desc.className = 'mp-text';

    var input = document.createElement('input');
    input.id = 'drv-modal-input';
    input.type = 'text';
    input.className = 'form-input drv-modal-input';
    input.setAttribute('aria-labelledby', 'drv-modal-title');
    body.appendChild(desc);
    body.appendChild(input);

    var foot = document.createElement('div');
    foot.className = 'modal-ft';
    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-out';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', function () { closeModal(overlay); });

    var okBtn = document.createElement('button');
    okBtn.id = 'drv-modal-ok';
    okBtn.type = 'button';
    okBtn.className = 'btn btn-pri';
    okBtn.textContent = 'Save';

    foot.appendChild(cancelBtn);
    foot.appendChild(okBtn);
    box.appendChild(head);
    box.appendChild(body);
    box.appendChild(foot);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    return overlay;
  }

  function openPromptModal(opts) {
    var overlay = ensureModal();
    el('drv-modal-title').textContent = opts.title || 'Edit';
    el('drv-modal-desc').textContent = opts.desc || '';
    var input = el('drv-modal-input');
    if (opts.hideInput) {
      input.style.display = 'none';
    } else {
      input.style.display = 'block';
      input.value = opts.value || '';
      input.placeholder = opts.placeholder || '';
    }

    var oldOk = el('drv-modal-ok');
    var newOk = oldOk.cloneNode(true);
    newOk.className = opts.danger ? 'btn btn-danger' : 'btn btn-pri';
    newOk.textContent = opts.okLabel || 'Confirm';
    oldOk.parentNode.replaceChild(newOk, oldOk);

    newOk.addEventListener('click', function () {
      var val = input.value.trim();
      if (!opts.hideInput && !opts.allowEmpty && !val) {
        say('Please enter a value.', 'warning');
        return;
      }
      withBtn(newOk, {
        busy: 'Working…',
        done: 'Done',
        doneMs: 500,
        onDone: function () { closeModal(overlay); }
      }, function () {
        return Promise.resolve(opts.onConfirm(val));
      }).catch(function (_dbErr) {
        toastDriveErr('We couldn’t complete that Drive action just now', _dbErr);
      });
    });

    openModal(overlay);
    if (!opts.hideInput) {
      setTimeout(function () { input.focus(); input.select(); }, 30);
    }
  }

  // ── Google OAuth Actions ──
  function setSetupOpen(open) {
    var body = el('drv-setup-body');
    var toggle = el('drv-setup-toggle');
    if (body) body.hidden = !open;
    if (toggle) toggle.setAttribute('aria-expanded', String(Boolean(open)));
  }

  function syncCredInputs() {
    var st = state.authStatus;
    if (!st) return;
    var hintEl = el('drv-cred-hint');
    var clearBtn = el('drv-cred-clear-btn');
    var secretInput = el('drv-oauth-client-secret');
    var idInput = el('drv-oauth-client-id');

    var target = st.mode === 'separate' ? state.credTarget : 'app';
    var hasOverride = false;
    var idHint = '';

    if (target === 'drive') {
      hasOverride = Boolean(st.drive && st.drive.hasDbClientOverride);
      idHint = (st.drive && st.drive.clientIdHint) || '';
    } else if (target === 'gmail') {
      hasOverride = Boolean(st.gmail && st.gmail.hasDbClientOverride);
      idHint = (st.gmail && st.gmail.clientIdHint) || '';
    } else {
      hasOverride = Boolean(st.oauthApp && st.oauthApp.hasDbOverride);
      idHint = (st.oauthApp && st.oauthApp.clientIdHint) || '';
    }

    if (idInput && idInput !== document.activeElement) {
      idInput.value = '';
      idInput.placeholder = idHint
        ? ('Saved: ' + idHint + ' (paste new ID to replace)')
        : '1234567890-xxxx.apps.googleusercontent.com';
    }
    if (secretInput) {
      secretInput.value = '';
      secretInput.placeholder = hasOverride
        ? 'Saved securely (leave blank to keep)'
        : 'Enter client secret (stored encrypted)';
    }
    if (clearBtn) clearBtn.hidden = !hasOverride;
    if (hintEl) {
      var label = target === 'drive' ? 'Drive OAuth client' : (target === 'gmail' ? 'Gmail OAuth client' : 'Shared OAuth App');
      hintEl.textContent = hasOverride
        ? (label + ' is overridden in MongoDB (AES-256-GCM encrypted).')
        : (label + ' uses .env when blank.');
    }

    document.querySelectorAll('[data-cred-target]').forEach(function (b) {
      b.classList.toggle('act', b.getAttribute('data-cred-target') === target);
    });
  }

  async function startGoogleSignIn(target, btn) {
    var syncChk = el('drv-sync-sender-chk');
    var syncSenderEmail = syncChk ? Boolean(syncChk.checked) : true;
    var runner = async function () {
      try {
        var res = await apiCall('POST', API + '/auth/start', {
          target: target,
          syncSenderEmail: syncSenderEmail
        });
        var authUrl = res && res.data && res.data.authUrl;
        if (!authUrl || !/^https:\/\/accounts\.google\.com\//i.test(authUrl)) {
          throw new Error('Could not generate a valid Google sign-in URL.');
        }
        window.location.assign(authUrl);
      } catch (err) {
        if (err && ((err.data && err.data.code === 'OAUTH_CLIENT_MISSING') || err.code === 'OAUTH_CLIENT_MISSING')) {
          setSetupOpen(true);
          var idInput = el('drv-oauth-client-id');
          if (idInput) setTimeout(function () { idInput.focus(); }, 60);
        }
        throw err;
      }
    };

    try {
      if (btn) {
        await withBtn(btn, { busy: 'Opening Google…', done: 'Redirecting…', doneMs: 1200 }, runner);
      } else {
        await runner();
      }
    } catch (err) {
      var msg = (err && err.data && err.data.error) || (err && err.message) || 'Could not start Google sign-in.';
      say(msg, 'error');
    }
  }

  async function switchAccountMode(mode) {
    if (!state.authStatus || state.authStatus.mode === mode) return;
    var sameBtn = el('drv-mode-same');
    var sepBtn = el('drv-mode-separate');
    if (sameBtn) sameBtn.disabled = true;
    if (sepBtn) sepBtn.disabled = true;
    try {
      var res = await apiCall('PUT', API + '/auth/mode', { mode: mode });
      state.authStatus = res && res.data ? res.data : state.authStatus;
      if (mode === 'same') state.credTarget = 'app';
      renderAuthSection();
      say(mode === 'same' ? 'Using one Google account for both Drive & Mail.' : 'Drive and Mail can now use separate Google accounts.', 'success');
      if (state.authStatus && state.authStatus.drive && state.authStatus.drive.connected) {
        loadStorage();
        loadAssignments();
        loadFolder(state.folderId);
      } else {
        renderDisconnectedDependentPanels();
      }
    } catch (err) {
      toastDriveErr('Could not change Google account mode', err);
    } finally {
      if (sameBtn) sameBtn.disabled = false;
      if (sepBtn) sepBtn.disabled = false;
    }
  }

  function confirmDisconnect(target, label) {
    openPromptModal({
      title: 'Disconnect ' + label + '?',
      desc: 'This clears the linked Google token for ' + label + ' and revokes access with Google. You can sign in again with the same or a different account anytime.',
      hideInput: true,
      danger: true,
      okLabel: 'Disconnect',
      onConfirm: async function () {
        var res = await apiCall('POST', API + '/auth/disconnect', { target: target });
        state.authStatus = res && res.data ? res.data : state.authStatus;
        renderAuthSection();
        renderDisconnectedDependentPanels();
        if (target === 'gmail' || (state.authStatus && state.authStatus.drive && state.authStatus.drive.connected)) {
          loadStorage();
          loadAssignments();
          loadFolder(state.folderId);
        }
        say('Disconnected ' + label + '.', 'info');
      }
    });
  }

  async function revertToEnv(target, btn) {
    try {
      await withBtn(btn, { busy: 'Switching…', done: 'Using .env' }, async function () {
        var res = await apiCall('POST', API + '/auth/use-env', { target: target });
        state.authStatus = res && res.data ? res.data : state.authStatus;
        renderAuthSection();
        if (state.authStatus && state.authStatus.drive && state.authStatus.drive.connected) {
          loadStorage();
          loadAssignments();
          loadFolder(state.folderId);
        } else {
          renderDisconnectedDependentPanels();
        }
      });
    } catch (err) {
      toastDriveErr('Could not revert to .env credentials', err);
    }
  }

  async function saveSenderEmail(email, btn) {
    var clean = String(email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      say('Please enter a valid email address.', 'warning');
      return;
    }
    try {
      await withBtn(btn, { busy: 'Saving…', done: 'Saved' }, async function () {
        var res = await apiCall('PUT', API + '/auth/sender-email', { email: clean });
        state.authStatus = res && res.data ? res.data : state.authStatus;
        renderAuthSection();
      });
      say('Sender email updated to ' + clean, 'success');
    } catch (err) {
      toastDriveErr('Could not update sender email', err);
    }
  }

  function buildAvatar(svc) {
    var av = document.createElement('div');
    av.className = 'drv-acct-avatar';
    var pic = safeHttpsUrl(svc && svc.photoLink);
    if (pic) {
      var img = document.createElement('img');
      img.src = pic;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', function () {
        clearNode(av);
        av.textContent = initialsOf(svc.email, svc.displayName);
      });
      av.appendChild(img);
    } else {
      av.textContent = initialsOf(svc && svc.email, svc && svc.displayName);
    }
    return av;
  }

  function buildSenderRow(linkedEmail, st) {
    var wrap = document.createElement('div');
    wrap.className = 'drv-sender-row';

    var fld = document.createElement('div');
    fld.style.cssText = 'flex:1;min-width:210px;';
    var lbl = document.createElement('label');
    lbl.className = 'drv-field-lbl';
    var inputId = 'drv-sender-email-input';
    lbl.setAttribute('for', inputId);
    lbl.textContent = 'Mail Notifications Sender (From) Email';
    var inp = document.createElement('input');
    inp.id = inputId;
    inp.type = 'email';
    inp.className = 'form-input drv-input';
    inp.placeholder = linkedEmail || 'notifications@institution.edu';
    inp.value = st.mailerSenderEmail || '';
    fld.appendChild(lbl);
    fld.appendChild(inp);

    var saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-out drv-btn-sm';
    saveBtn.textContent = 'Update email';
    saveBtn.addEventListener('click', function () { saveSenderEmail(inp.value, saveBtn); });

    wrap.appendChild(fld);
    if (linkedEmail && linkedEmail.toLowerCase() !== String(st.mailerSenderEmail || '').toLowerCase()) {
      var useLinkedBtn = document.createElement('button');
      useLinkedBtn.type = 'button';
      useLinkedBtn.className = 'btn btn-out drv-btn-sm';
      useLinkedBtn.textContent = 'Use ' + linkedEmail;
      useLinkedBtn.addEventListener('click', function () {
        inp.value = linkedEmail;
        saveSenderEmail(linkedEmail, useLinkedBtn);
      });
      wrap.appendChild(useLinkedBtn);
    }
    wrap.appendChild(saveBtn);
    return wrap;
  }

  function buildServiceChip(label, svc) {
    var m = stateMeta(svc && svc.state);
    var chip = document.createElement('span');
    chip.className = 'drv-svc-chip';
    var dot = document.createElement('span');
    dot.className = 'drv-svc-dot ' + m.dotCls;
    chip.appendChild(dot);
    chip.appendChild(document.createTextNode(label + ' · ' + m.label));
    return chip;
  }

  function buildAccountCard(opts) {
    var svc = opts.svc || {};
    var secondary = opts.secondarySvc || null;
    var meta = stateMeta(opts.overallState || svc.state);

    var card = document.createElement('div');
    card.className = 'drv-acct-card ' + meta.cardCls;

    var top = document.createElement('div');
    top.className = 'drv-acct-top';
    top.appendChild(buildAvatar(svc));

    var info = document.createElement('div');
    info.className = 'drv-acct-info';

    var titleRow = document.createElement('div');
    titleRow.className = 'drv-acct-title-row';
    var titleEl = document.createElement('span');
    titleEl.className = 'drv-acct-title';
    titleEl.textContent = opts.title;
    var statusPill = document.createElement('span');
    statusPill.className = 'drv-status-pill ' + meta.pillCls;
    statusPill.textContent = meta.label;
    var srcPill = document.createElement('span');
    srcPill.className = 'drv-status-pill src';
    srcPill.textContent = sourceLabel(svc.source);
    titleRow.appendChild(titleEl);
    titleRow.appendChild(statusPill);
    titleRow.appendChild(srcPill);

    var emailEl = document.createElement('div');
    emailEl.className = 'drv-acct-email';
    emailEl.textContent = svc.email || (svc.connected ? 'Google Account Connected' : 'No Google account linked');

    var subEl = document.createElement('div');
    subEl.className = 'drv-acct-sub';
    if (opts.errorText) {
      subEl.textContent = opts.errorText;
    } else if (svc.linkedAt) {
      subEl.textContent = opts.subtitle + ' · Linked ' + fmtDate(svc.linkedAt);
    } else {
      subEl.textContent = opts.subtitle;
    }

    info.appendChild(titleRow);
    info.appendChild(emailEl);
    info.appendChild(subEl);
    top.appendChild(info);

    var actions = document.createElement('div');
    actions.className = 'drv-acct-actions';

    var needsAuth = opts.overallState ? (opts.overallState !== 'connected') : !svc.connected;
    var primaryLabel = needsAuth
      ? (svc.state === 'expired' ? 'Relink with Google' : 'Sign in with Google')
      : 'Change account';
    actions.appendChild(makeGoogleBtn(primaryLabel, opts.target));

    if (!needsAuth) {
      var relinkBtn = document.createElement('button');
      relinkBtn.type = 'button';
      relinkBtn.className = 'btn btn-out drv-btn-sm';
      relinkBtn.textContent = 'Relink';
      relinkBtn.addEventListener('click', function () { startGoogleSignIn(opts.target, relinkBtn); });
      actions.appendChild(relinkBtn);
    }

    if (svc.hasEnvCredentials && (svc.source === 'db' || svc.disconnected)) {
      var envBtn = document.createElement('button');
      envBtn.type = 'button';
      envBtn.className = 'btn btn-out drv-btn-sm';
      envBtn.textContent = 'Use .env';
      envBtn.addEventListener('click', function () { revertToEnv(opts.target, envBtn); });
      actions.appendChild(envBtn);
    }

    if (svc.source === 'db' || svc.connected) {
      var discBtn = document.createElement('button');
      discBtn.type = 'button';
      discBtn.className = 'btn btn-out drv-btn-sm drv-btn-danger-txt';
      discBtn.textContent = 'Disconnect';
      discBtn.addEventListener('click', function () { confirmDisconnect(opts.target, opts.title); });
      actions.appendChild(discBtn);
    }

    card.appendChild(top);

    if (secondary) {
      var svcRow = document.createElement('div');
      svcRow.className = 'drv-svc-row';
      svcRow.appendChild(buildServiceChip('Google Drive', svc));
      svcRow.appendChild(buildServiceChip('Gmail Mail', secondary));
      card.appendChild(svcRow);
    }

    if (opts.showSenderEditor) {
      var linkedEmail = (opts.senderEmailSource && opts.senderEmailSource.email) || '';
      card.appendChild(buildSenderRow(linkedEmail, state.authStatus));
    }

    card.appendChild(actions);
    return card;
  }

  function renderAuthSection() {
    var st = state.authStatus;
    var grid = el('drv-auth-grid');
    var banner = el('drv-auth-banner');
    var pill = el('drv-account-pill');
    if (!st || !grid) return;

    grid.removeAttribute('aria-busy');
    clearNode(grid);

    var isSame = st.mode !== 'separate';
    var sameBtn = el('drv-mode-same');
    var sepBtn = el('drv-mode-separate');
    if (sameBtn) {
      sameBtn.classList.toggle('act', isSame);
      sameBtn.setAttribute('aria-pressed', String(isSame));
    }
    if (sepBtn) {
      sepBtn.classList.toggle('act', !isSame);
      sepBtn.setAttribute('aria-pressed', String(!isSame));
    }

    grid.classList.toggle('is-separate', !isSame);

    var scopeRow = el('drv-cred-scope-row');
    if (scopeRow) scopeRow.hidden = isSame;

    var redirectEl = el('drv-redirect-uri');
    if (redirectEl) redirectEl.textContent = st.redirectUri || '—';

    var setupBadge = el('drv-setup-badge');
    if (setupBadge) {
      if (st.oauthApp && st.oauthApp.configured) {
        setupBadge.textContent = st.oauthApp.hasDbOverride ? 'DB override active' : 'Ready (.env)';
        setupBadge.classList.remove('is-missing');
      } else {
        setupBadge.textContent = 'Client ID needed';
        setupBadge.classList.add('is-missing');
      }
    }
    if (!state.setupTouched && st.oauthApp && !st.oauthApp.configured) {
      setSetupOpen(true);
    }
    syncCredInputs();

    // Update top header pill
    if (pill) {
      if (!st.driveSyncEnabled) {
        pill.textContent = 'Drive Sync Off (Settings)';
        pill.style.background = '#fffbeb';
        pill.style.borderColor = '#fde68a';
        pill.style.color = '#92400e';
      } else if (st.drive.connected && st.gmail.connected) {
        pill.textContent = st.drive.email ? ('Connected · ' + st.drive.email) : 'Drive & Mail Connected';
        pill.style.background = 'var(--gLt)';
        pill.style.borderColor = 'var(--gLr)';
        pill.style.color = 'var(--gD)';
      } else if (st.drive.connected) {
        pill.textContent = 'Drive Connected · Mail needs link';
        pill.style.background = '#fffbeb';
        pill.style.borderColor = '#fde68a';
        pill.style.color = '#92400e';
      } else {
        pill.textContent = st.drive.state === 'expired' ? 'Google Sign-in Expired' : 'Google Not Connected';
        pill.style.background = '#fef2f2';
        pill.style.borderColor = '#fecaca';
        pill.style.color = '#b91c1c';
      }
    }

    // Banner when action is needed
    if (banner) {
      clearNode(banner);
      var needsBanner = !st.driveSyncEnabled || !st.drive.connected || !st.gmail.connected;
      banner.hidden = !needsBanner;
      if (needsBanner) {
        var isWarnOnly = !st.driveSyncEnabled || (st.drive.connected && !st.gmail.connected);
        banner.className = 'drv-auth-banner' + (isWarnOnly ? ' is-warn' : '');

        var left = document.createElement('div');
        left.style.cssText = 'flex:1;min-width:220px;';
        var bTitle = document.createElement('div');
        bTitle.className = 'drv-auth-banner-title';
        var bDesc = document.createElement('div');
        bDesc.className = 'drv-auth-banner-desc';
        var missingList = [];
        var bannerTarget = isSame ? 'both' : (!st.drive.connected ? 'drive' : 'gmail');

        if (!st.driveSyncEnabled) {
          bTitle.textContent = 'Google Drive Sync is turned off in Settings';
          bDesc.textContent = DRIVE_OFF_MSG;
        } else if (!st.drive.connected && !st.gmail.connected) {
          var anyExpired = st.drive.state === 'expired' || st.gmail.state === 'expired';
          bTitle.textContent = anyExpired ? 'Google access expired or was revoked' : 'Google Drive & Mail are not linked yet';
          bDesc.textContent = isSame
            ? 'Sign in with Google once to connect both Drive storage and Gmail notifications (or switch to Separate accounts).'
            : 'Sign in with Google on each card below to link Drive and Gmail independently.';
          missingList = [].concat(st.drive.missingEnv || [], st.gmail.missingEnv || []);
        } else if (!st.drive.connected) {
          bTitle.textContent = st.drive.state === 'expired' ? 'Google Drive sign-in expired' : 'Google Drive is not connected';
          bDesc.textContent = st.drive.error || 'Sign in with Google to reconnect Drive storage.';
          missingList = st.drive.missingEnv || [];
          bannerTarget = isSame ? 'both' : 'drive';
        } else {
          bTitle.textContent = st.gmail.state === 'expired' ? 'Gmail sign-in expired' : 'Gmail needs linking for outgoing emails';
          bDesc.textContent = st.gmail.error || 'Sign in with Google to enable password codes, backups, and security alert emails.';
          missingList = st.gmail.missingEnv || [];
          bannerTarget = isSame ? 'both' : 'gmail';
        }

        left.appendChild(bTitle);
        left.appendChild(bDesc);
        if (missingList.length && st.driveSyncEnabled) {
          var chips = document.createElement('div');
          chips.className = 'drv-env-chips';
          missingList.slice(0, 6).forEach(function (k) {
            var ch = document.createElement('span');
            ch.className = 'drv-env-chip';
            ch.textContent = k;
            chips.appendChild(ch);
          });
          left.appendChild(chips);
        }
        banner.appendChild(left);

        if (st.driveSyncEnabled) {
          banner.appendChild(makeGoogleBtn(isSame ? 'Sign in with Google' : (bannerTarget === 'drive' ? 'Connect Drive' : 'Connect Gmail'), bannerTarget));
        }
      }
    }

    if (isSame) {
      var overall = (st.drive.connected && st.gmail.connected)
        ? 'connected'
        : (st.drive.state === 'expired' || st.gmail.state === 'expired'
          ? 'expired'
          : (st.drive.connected && st.gmail.state === 'scope_missing'
            ? 'scope_missing'
            : (st.drive.state === 'disconnected' ? 'disconnected' : (st.drive.connected ? st.gmail.state : st.drive.state))));
      var errTxt = overall === 'connected' ? '' : (st.drive.error || st.gmail.error || '');
      grid.appendChild(buildAccountCard({
        title: 'Shared Google Account (Drive & Mail)',
        subtitle: 'Powers Drive Storage, Backups, Archive Vault, Evidence & Gmail notifications',
        svc: st.drive,
        secondarySvc: st.gmail,
        overallState: overall,
        target: 'both',
        errorText: errTxt,
        showSenderEditor: true,
        senderEmailSource: st.gmail.email ? st.gmail : st.drive
      }));
    } else {
      grid.appendChild(buildAccountCard({
        title: 'Google Drive (Storage)',
        subtitle: 'Backups, Bulk Imports, Archive Vault & OD Evidence files',
        svc: st.drive,
        target: 'drive',
        errorText: st.drive.connected ? '' : (st.drive.error || '')
      }));
      grid.appendChild(buildAccountCard({
        title: 'Google Mail (Gmail)',
        subtitle: 'Welcome logins, password codes, backup & export alerts',
        svc: st.gmail,
        target: 'gmail',
        errorText: st.gmail.connected ? '' : (st.gmail.error || ''),
        showSenderEditor: true,
        senderEmailSource: st.gmail
      }));
    }
  }

  function renderDisconnectedDependentPanels() {
    var st = state.authStatus;
    var reason = (st && st.drive && st.drive.error) || 'Sign in with Google above to view storage quota and files.';
    var target = (st && st.mode === 'separate') ? 'drive' : 'both';

    if (el('drv-stat-used')) el('drv-stat-used').textContent = '—';
    if (el('drv-stat-drive')) el('drv-stat-drive').textContent = '—';
    if (el('drv-stat-trash')) el('drv-stat-trash').textContent = '—';
    if (el('drv-stat-free')) el('drv-stat-free').textContent = '—';
    if (el('drv-quota-label')) el('drv-quota-label').textContent = reason;
    if (el('drv-quota-bar')) el('drv-quota-bar').style.width = '0%';

    var filesList = el('drv-files-list');
    if (filesList) {
      filesList.removeAttribute('aria-busy');
      clearNode(filesList);
      var box = document.createElement('div');
      box.className = 'drv-empty-connect';
      box.appendChild(makeIcon('cloud-off', 26));
      var t = document.createElement('strong');
      t.style.color = 'var(--td)';
      t.textContent = (st && st.drive && st.drive.state === 'expired')
        ? 'Google Drive sign-in expired'
        : (st && !st.driveSyncEnabled ? 'Google Drive Sync is turned off' : 'Google Drive is not connected');
      var p = document.createElement('div');
      p.textContent = reason;
      box.appendChild(t);
      box.appendChild(p);
      if (!st || st.driveSyncEnabled !== false) {
        box.appendChild(makeGoogleBtn((st && st.drive && st.drive.state === 'expired') ? 'Relink with Google' : 'Sign in with Google', target));
      }
      filesList.appendChild(box);
    }
    var moreWrap = el('drv-load-more-wrap');
    if (moreWrap) moreWrap.style.display = 'none';
  }

  async function loadAuthStatus(force) {
    if (!state.authStatus) renderAuthSkeleton();
    try {
      var qs = force ? '?refresh=true' : '';
      var res = await apiCall('GET', API + '/auth/status' + qs, null, { cache: false });
      state.authStatus = (res && res.data) || null;
      renderAuthSection();
      return state.authStatus;
    } catch (err) {
      var grid = el('drv-auth-grid');
      if (grid) {
        grid.removeAttribute('aria-busy');
        clearNode(grid);
        var eBox = document.createElement('div');
        eBox.className = 'drv-empty-connect';
        eBox.textContent = 'Could not check Google account status right now.';
        grid.appendChild(eBox);
      }
      return null;
    }
  }

  // ── Storage Overview ──
  async function loadStorage() {
    var pill = el('drv-account-pill');
    try {
      var res = await apiCall('GET', API + '/storage', null, { cache: false });
      var d = res && res.data ? res.data : {};
      if (!d.connected) {
        el('drv-stat-used').textContent = '—';
        el('drv-stat-drive').textContent = '—';
        el('drv-stat-trash').textContent = '—';
        el('drv-stat-free').textContent = '—';
        el('drv-quota-label').textContent = d.error || 'Not connected';
        el('drv-quota-bar').style.width = '0%';
        return;
      }

      var userLabel = (d.user && (d.user.emailAddress || d.user.displayName)) || 'Google Drive Connected';
      if (pill && (!state.authStatus || state.authStatus.gmail.connected)) {
        pill.textContent = 'Connected · ' + userLabel;
        pill.style.background = 'var(--gLt)';
        pill.style.borderColor = 'var(--gLr)';
        pill.style.color = 'var(--gD)';
      }

      var q = d.quota || {};
      el('drv-stat-used').textContent = fmtBytes(q.usage);
      el('drv-stat-drive').textContent = fmtBytes(q.usageInDrive);
      el('drv-stat-trash').textContent = fmtBytes(q.usageInDriveTrash);
      el('drv-stat-free').textContent = q.free !== null && q.free !== undefined ? fmtBytes(q.free) : 'Unlimited';

      if (q.limit > 0) {
        el('drv-quota-label').textContent = fmtBytes(q.usage) + ' of ' + fmtBytes(q.limit) + ' (' + q.usedPct + '%)';
        var bar = el('drv-quota-bar');
        bar.style.width = Math.min(100, q.usedPct || 0) + '%';
        bar.style.background = q.usedPct >= 90
          ? 'linear-gradient(90deg,#dc2626,#ef4444)'
          : (q.usedPct >= 75 ? 'linear-gradient(90deg,#d97706,#f59e0b)' : 'linear-gradient(90deg,#15803d,#22c55e)');
      } else {
        el('drv-quota-label').textContent = fmtBytes(q.usage) + ' used (Unlimited quota)';
        el('drv-quota-bar').style.width = '15%';
      }
    } catch (_) {
      // Quietly reflect in quota label; top auth card already surfaces sign-in state
      if (el('drv-quota-label')) el('drv-quota-label').textContent = isDriveDisabledErr(_) ? DRIVE_OFF_MSG : 'Drive storage unavailable.';
    }
  }

  // ── App Folder Assignments ──
  var ROLE_TO_FIELD = {
    backup: 'backupFolderId',
    bulk: 'bulkFolderId',
    archive: 'archiveFolderId',
    evidence: 'evidenceFolderId'
  };

  async function saveAssignment(role, folderId) {
    var field = ROLE_TO_FIELD[role];
    if (!field) return;
    var payload = {};
    payload[field] = folderId;
    var res = await apiCall('PUT', API + '/assignments', payload);
    state.assignments = (res && res.data) || [];
    renderAssignments();
  }

  function renderAssignments() {
    var wrap = el('drv-assignments-list');
    if (!wrap) return;
    wrap.removeAttribute('aria-busy');
    clearNode(wrap);

    if (!state.assignments.length) {
      var empty = document.createElement('div');
      empty.style.cssText = 'color:var(--tmu);font-size:13px;';
      empty.textContent = 'No assignments found.';
      wrap.appendChild(empty);
      return;
    }

    var driveConnected = Boolean(state.authStatus && state.authStatus.drive && state.authStatus.drive.connected);

    state.assignments.forEach(function (a) {
      var card = document.createElement('div');
      card.style.cssText = 'border:1px solid var(--br);border-radius:12px;padding:12px 14px;background:#fafcfb;display:flex;flex-direction:column;gap:8px;';

      var top = document.createElement('div');
      top.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
      var lbl = document.createElement('div');
      lbl.style.cssText = 'font-weight:700;font-size:13px;color:var(--td);';
      lbl.textContent = a.label;

      var badge = document.createElement('span');
      badge.style.cssText = 'font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:999px;';
      if (a.source === 'db') {
        badge.textContent = 'DB Override';
        badge.style.background = '#dcfce7';
        badge.style.color = '#166534';
      } else if (a.source === 'env') {
        badge.textContent = '.env Fallback';
        badge.style.background = '#e0f2fe';
        badge.style.color = '#075985';
      } else {
        badge.textContent = 'Unset';
        badge.style.background = '#fef3c7';
        badge.style.color = '#92400e';
      }
      top.appendChild(lbl);
      top.appendChild(badge);

      var envLine = document.createElement('div');
      envLine.style.cssText = 'font-size:11px;color:var(--tmu);font-family:"JetBrains Mono",monospace;';
      envLine.textContent = a.envKey + ' -> ' + (a.effectiveId || '(none)');

      var folderLine = document.createElement('div');
      folderLine.style.cssText = 'font-size:12px;color:' + (a.accessible ? '#15803d' : '#64748b') + ';display:flex;align-items:center;gap:6px;';
      folderLine.appendChild(makeIcon('folder', 13));
      var fSpan = document.createElement('span');
      if (a.folderName) {
        fSpan.textContent = a.folderName + (a.accessible ? '' : ' (trashed)');
      } else if (!driveConnected && a.effectiveId) {
        fSpan.textContent = 'Connect Google Drive above to verify folder';
      } else {
        fSpan.textContent = a.effectiveId ? 'Folder not accessible' : 'No folder assigned';
      }
      folderLine.appendChild(fSpan);

      var actions = document.createElement('div');
      actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;';

      if (a.effectiveId && driveConnected) {
        var openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-out';
        openBtn.style.cssText = 'padding:4px 10px;font-size:11.5px;';
        openBtn.textContent = 'Open';
        openBtn.addEventListener('click', function () {
          state.trashedOnly = false;
          state.q = '';
          loadFolder(a.effectiveId);
        });
        actions.appendChild(openBtn);
      }

      if (driveConnected) {
        var useCurBtn = document.createElement('button');
        useCurBtn.type = 'button';
        useCurBtn.className = 'btn btn-out';
        useCurBtn.style.cssText = 'padding:4px 10px;font-size:11.5px;';
        useCurBtn.textContent = 'Use Current';
        useCurBtn.addEventListener('click', function () {
          if (!state.folderId || state.folderId === 'root') {
            say('Open a specific folder first before assigning it.', 'warning');
            return;
          }
          openPromptModal({
            title: 'Assign Current Folder',
            desc: 'Assign "' + state.folderName + '" (' + state.folderId + ') as ' + a.label + '?',
            hideInput: true,
            okLabel: 'Assign Folder',
            onConfirm: function () { return saveAssignment(a.role, state.folderId); }
          });
        });
        actions.appendChild(useCurBtn);
      }

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-out';
      editBtn.style.cssText = 'padding:4px 10px;font-size:11.5px;';
      editBtn.textContent = 'Edit ID';
      editBtn.addEventListener('click', function () {
        openPromptModal({
          title: 'Edit ' + a.label + ' Folder ID',
          desc: 'Env key: ' + a.envKey + '. Leave blank and save to revert to .env fallback.',
          value: a.dbValue || a.effectiveId || '',
          placeholder: 'Paste Google Drive Folder ID…',
          allowEmpty: true,
          okLabel: 'Save Assignment',
          onConfirm: function (val) { return saveAssignment(a.role, val); }
        });
      });
      actions.appendChild(editBtn);

      if (a.dbValue) {
        var clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'btn btn-out';
        clearBtn.style.cssText = 'padding:4px 10px;font-size:11.5px;color:#b45309;';
        clearBtn.textContent = 'Revert .env';
        clearBtn.addEventListener('click', function () {
          withBtn(clearBtn, { busy: 'Reverting…', done: 'Reverted' }, function () {
            return saveAssignment(a.role, '');
          }).catch(function (_dbErr) {
            toastDriveErr('Couldn’t update the folder assignment', _dbErr);
          });
        });
        actions.appendChild(clearBtn);
      }

      card.appendChild(top);
      card.appendChild(envLine);
      card.appendChild(folderLine);
      card.appendChild(actions);
      wrap.appendChild(card);
    });
  }

  async function loadAssignments() {
    try {
      var res = await apiCall('GET', API + '/assignments', null, { cache: false });
      state.assignments = (res && res.data) || [];
      renderAssignments();
    } catch (_) {
      var wrap = el('drv-assignments-list');
      if (wrap) {
        wrap.removeAttribute('aria-busy');
        wrap.textContent = 'Failed to load folder assignments.';
      }
    }
  }

  // ── Drive Explorer ──
  function renderBreadcrumbs() {
    var wrap = el('drv-breadcrumbs');
    if (!wrap) return;
    clearNode(wrap);

    if (state.trashedOnly) {
      var t = document.createElement('span');
      t.style.cssText = 'font-weight:700;color:#b91c1c;';
      t.textContent = 'Drive Trash';
      wrap.appendChild(t);
      return;
    }

    if (state.q) {
      var s = document.createElement('span');
      s.style.cssText = 'font-weight:600;color:var(--td);';
      s.textContent = 'Search results for "' + state.q + '"';
      wrap.appendChild(s);
      return;
    }

    state.breadcrumbs.forEach(function (crumb, idx) {
      if (idx > 0) {
        var sep = document.createElement('span');
        sep.style.color = 'var(--tmu)';
        sep.textContent = '/';
        wrap.appendChild(sep);
      }
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.style.cssText = 'background:none;border:none;padding:2px 6px;border-radius:6px;cursor:pointer;font-size:12.5px;' +
        (idx === state.breadcrumbs.length - 1 ? 'font-weight:700;color:var(--td);' : 'color:var(--gD);font-weight:600;');
      btn.textContent = crumb.name;
      btn.addEventListener('click', function () { loadFolder(crumb.id); });
      wrap.appendChild(btn);
    });
  }

  function buildItemRow(item) {
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid var(--br);border-radius:10px;background:#fff;flex-wrap:wrap;';

    var left = document.createElement('div');
    left.style.cssText = 'display:flex;align-items:center;gap:10px;min-width:220px;flex:1;';

    var icWrap = document.createElement('span');
    icWrap.style.cssText = 'width:32px;height:32px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;' +
      (item.isFolder ? 'background:#fef3c7;color:#b45309;' : 'background:#eff6ff;color:#1d4ed8;');
    icWrap.appendChild(makeIcon(item.isFolder ? 'folder' : 'file-text', 16));

    var info = document.createElement('div');
    info.style.cssText = 'min-width:0;';

    var nameEl = document.createElement(item.isFolder && !state.trashedOnly ? 'button' : 'div');
    if (item.isFolder && !state.trashedOnly) {
      nameEl.type = 'button';
      nameEl.style.cssText = 'background:none;border:none;padding:0;text-align:left;cursor:pointer;font-weight:600;font-size:13px;color:var(--td);';
      nameEl.addEventListener('click', function () {
        state.q = '';
        loadFolder(item.id);
      });
    } else {
      nameEl.style.cssText = 'font-weight:600;font-size:13px;color:var(--td);word-break:break-word;';
    }
    nameEl.textContent = item.name;

    var meta = document.createElement('div');
    meta.style.cssText = 'font-size:11.5px;color:var(--tmu);';
    meta.textContent = (item.isFolder ? 'Folder' : fmtBytes(item.size)) + ' • Modified ' + fmtDate(item.modifiedTime) + ' • ID: ' + item.id;

    info.appendChild(nameEl);
    info.appendChild(meta);
    left.appendChild(icWrap);
    left.appendChild(info);

    var right = document.createElement('div');
    right.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;';

    function addBtn(label, iconName, onClick, isDanger) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = isDanger ? 'btn btn-danger' : 'btn btn-out';
      b.style.cssText = 'padding:5px 10px;font-size:11.5px;display:inline-flex;align-items:center;gap:4px;';
      b.appendChild(makeIcon(iconName, 13));
      b.appendChild(document.createTextNode(label));
      b.addEventListener('click', onClick);
      right.appendChild(b);
    }

    if (state.trashedOnly) {
      addBtn('Restore', 'refresh', function () {
        withBtn(this, { busy: 'Restoring…', done: 'Restored' }, function () {
          return apiCall('PATCH', API + '/items/' + encodeURIComponent(item.id) + '/trash', { trashed: false }).then(function (res) {
            refreshExplorerAndStorage();
            return res;
          });
        }).catch(function (_dbErr) {
          toastDriveErr('Couldn’t restore the Drive item', _dbErr);
        });
      });
      addBtn('Delete Forever', 'trash2', function () {
        openPromptModal({
          title: 'Permanently Delete Item',
          desc: ['Permanently delete "', item.name, '"? This cannot be undone.'].join(''),
          hideInput: true,
          danger: true,
          okLabel: 'Delete Forever',
          onConfirm: async function () {
            await apiCall('DELETE', API + '/items/' + encodeURIComponent(item.id));
            refreshExplorerAndStorage();
          }
        });
      }, true);
    } else {
      if (!item.isFolder) {
        addBtn('Download', 'download', function () { downloadDriveItem(item, this); });
      }
      addBtn('Rename', 'edit', function () {
        openPromptModal({
          title: 'Rename ' + (item.isFolder ? 'Folder' : 'File'),
          desc: ['Enter a new name for "', item.name, '".'].join(''),
          value: item.name,
          okLabel: 'Rename',
          onConfirm: async function (newName) {
            await apiCall('PATCH', API + '/items/' + encodeURIComponent(item.id) + '/rename', { name: newName });
            loadFolder(state.folderId);
            loadAssignments();
          }
        });
      });
      addBtn('Move', 'arrow-right', function () {
        openPromptModal({
          title: ['Move "', item.name, '"'].join(''),
          desc: 'Enter destination Google Drive Folder ID (or "root" for My Drive).',
          value: 'root',
          placeholder: 'Destination Folder ID or root',
          okLabel: 'Move Item',
          onConfirm: async function (targetParentId) {
            await apiCall('PATCH', API + '/items/' + encodeURIComponent(item.id) + '/move', { targetParentId: targetParentId });
            loadFolder(state.folderId);
          }
        });
      });

      var ext = document.createElement('a');
      ext.href = (typeof safeHref === 'function' ? safeHref(item.webViewLink) : '#');
      ext.target = '_blank';
      ext.rel = 'noopener noreferrer';
      ext.className = 'btn btn-out';
      ext.style.cssText = 'padding:5px 10px;font-size:11.5px;text-decoration:none;display:inline-flex;align-items:center;gap:4px;';
      ext.appendChild(makeIcon('external-link', 13));
      ext.appendChild(document.createTextNode('Drive'));
      right.appendChild(ext);

      addBtn('Trash', 'trash2', function () {
        openPromptModal({
          title: 'Move to Trash',
          desc: ['Move "', item.name, '" to Google Drive Trash?'].join(''),
          hideInput: true,
          danger: true,
          okLabel: 'Move to Trash',
          onConfirm: async function () {
            await apiCall('PATCH', API + '/items/' + encodeURIComponent(item.id) + '/trash', { trashed: true });
            refreshExplorerAndStorage();
          }
        });
      }, true);
    }

    row.appendChild(left);
    row.appendChild(right);
    return row;
  }

  function renderFiles(append) {
    var list = el('drv-files-list');
    if (!list) return;
    list.removeAttribute('aria-busy');
    if (!append) clearNode(list);

    if (!state.items.length) {
      var empty = document.createElement('div');
      empty.style.cssText = 'color:var(--tmu);font-size:13px;text-align:center;padding:24px 0;';
      empty.textContent = state.trashedOnly ? 'Trash is empty.' : 'This folder is empty.';
      list.appendChild(empty);
    } else if (!append) {
      state.items.forEach(function (it) { list.appendChild(buildItemRow(it)); });
    }

    var moreWrap = el('drv-load-more-wrap');
    if (moreWrap) moreWrap.style.display = state.nextPageToken ? 'block' : 'none';
  }

  async function loadFolder(folderId, pageToken) {
    var append = Boolean(pageToken);
    if (!append) {
      state.folderId = folderId || 'root';
      var list = el('drv-files-list');
      if (list) {
        list.setAttribute('aria-busy', 'true');
        list.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(5) : 'Loading…';
      }
    }

    var params = new URLSearchParams();
    if (state.trashedOnly) {
      params.set('trashedOnly', 'true');
    } else if (state.q) {
      params.set('q', state.q);
    } else {
      params.set('folderId', state.folderId);
    }
    if (pageToken) params.set('pageToken', pageToken);

    try {
      var res = await apiCall('GET', API + '/files?' + params.toString(), null, { cache: false });
      var d = (res && res.data) || {};
      state.folderName = (d.folder && d.folder.name) || 'My Drive';
      state.breadcrumbs = d.breadcrumbs || [{ id: 'root', name: 'My Drive' }];
      state.nextPageToken = d.nextPageToken || null;

      var newItems = d.items || [];
      if (append) {
        state.items = state.items.concat(newItems);
        var listEl = el('drv-files-list');
        newItems.forEach(function (it) { listEl.appendChild(buildItemRow(it)); });
        var moreWrap = el('drv-load-more-wrap');
        if (moreWrap) moreWrap.style.display = state.nextPageToken ? 'block' : 'none';
      } else {
        state.items = newItems;
        renderBreadcrumbs();
        renderFiles(false);
      }
    } catch (_) {
      renderDisconnectedDependentPanels();
      if (isDriveDisabledErr(_)) {
        toastDriveErr('', _);
      }
    }
  }

  function downloadDriveItem(item, btn) {
    withBtn(btn, { busy: 'Downloading…', done: 'Downloaded' }, async function () {
      var res = await fetch(API + '/items/' + encodeURIComponent(item.id) + '/download', {
        headers: { Authorization: 'Bearer ' + getToken() }
      });
      if (!res.ok) {
        var errPayload = null;
        try { errPayload = await res.json(); } catch (_) {}
        var dlErr = new Error((errPayload && errPayload.error) || ('Download failed (' + res.status + ')'));
        dlErr.status = res.status;
        dlErr.data = errPayload;
        throw dlErr;
      }
      var blob = await res.blob();
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = item.name || 'download';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }).catch(function (_dbErr) {
      toastDriveErr('Couldn’t download the file', _dbErr);
    });
  }

  async function uploadSelectedFile(file) {
    if (!file) return;
    var fd = new FormData();
    fd.append('parentId', state.folderId || 'root');
    fd.append('file', file);
    try {
      var res = await fetch(API + '/upload', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + getToken() },
        body: fd
      });
      var payload = await res.json();
      if (!res.ok) {
        var upErr = new Error(payload.error || 'Upload failed');
        upErr.status = res.status;
        upErr.data = payload;
        throw upErr;
      }
      refreshExplorerAndStorage();
    } catch (_) {
      toastDriveErr('Couldn’t upload the file', _);
    }
  }

  function refreshExplorerAndStorage() {
    loadStorage();
    loadFolder(state.folderId);
  }

  function consumeOAuthReturnQuery() {
    try {
      var ret = _capturedOAuthReturn;
      _capturedOAuthReturn = null;
      if (!ret) {
        var params = new URLSearchParams(window.location.search || '');
        var oauth = params.get('oauth');
        if (!oauth) return;
        ret = {
          oauth: oauth,
          target: params.get('target') || 'both',
          email: params.get('email') || '',
          reason: params.get('reason') || ''
        };
        params.delete('oauth');
        params.delete('target');
        params.delete('email');
        params.delete('reason');
        var nextQs = params.toString();
        window.history.replaceState({}, '', window.location.pathname + (nextQs ? '?' + nextQs : '') + window.location.hash);
      }
      var label = ret.target === 'both' ? 'Drive & Gmail' : (ret.target === 'gmail' ? 'Gmail' : 'Google Drive');
      if (ret.oauth === 'connected') {
        say('Linked ' + (ret.email || 'Google account') + ' for ' + label + '.', 'success');
      } else {
        say(ret.reason || 'Google sign-in did not complete. Please try again.', 'error');
      }
    } catch (_) { /* ignore */ }
  }

  function bindOnce() {
    if (state.initialized) return;
    state.initialized = true;

    var sameBtn = el('drv-mode-same');
    var sepBtn = el('drv-mode-separate');
    if (sameBtn) sameBtn.addEventListener('click', function () { switchAccountMode('same'); });
    if (sepBtn) sepBtn.addEventListener('click', function () { switchAccountMode('separate'); });

    var setupToggle = el('drv-setup-toggle');
    if (setupToggle) {
      setupToggle.addEventListener('click', function () {
        state.setupTouched = true;
        var body = el('drv-setup-body');
        setSetupOpen(body ? body.hidden : false);
      });
    }

    var copyBtn = el('drv-copy-redirect-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var uri = (el('drv-redirect-uri') && el('drv-redirect-uri').textContent) || '';
        if (!uri || uri === '—') return;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(uri).then(function () {
            say('Redirect URI copied to clipboard.', 'success');
          }).catch(function () {
            say('Select and copy the URI manually.', 'info');
          });
        } else {
          say('Select and copy the URI manually.', 'info');
        }
      });
    }

    document.querySelectorAll('[data-cred-target]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.credTarget = btn.getAttribute('data-cred-target') || 'app';
        syncCredInputs();
      });
    });

    var saveCredBtn = el('drv-cred-save-btn');
    if (saveCredBtn) {
      saveCredBtn.addEventListener('click', function () {
        var idVal = (el('drv-oauth-client-id') && el('drv-oauth-client-id').value.trim()) || '';
        var secVal = (el('drv-oauth-client-secret') && el('drv-oauth-client-secret').value.trim()) || '';
        if (!idVal) {
          say('Please enter a Google OAuth Client ID.', 'warning');
          return;
        }
        var target = (state.authStatus && state.authStatus.mode === 'separate') ? state.credTarget : 'app';
        withBtn(saveCredBtn, { busy: 'Saving…', done: 'Saved' }, async function () {
          var res = await apiCall('PUT', API + '/auth/credentials', {
            target: target,
            clientId: idVal,
            clientSecret: secVal
          });
          state.authStatus = res && res.data ? res.data : state.authStatus;
          renderAuthSection();
        }).then(function () {
          say('OAuth App credentials saved securely.', 'success');
        }).catch(function (err) {
          var msg = (err && err.data && err.data.error) || (err && err.message) || 'Could not save OAuth credentials.';
          say(msg, 'error');
        });
      });
    }

    var clearCredBtn = el('drv-cred-clear-btn');
    if (clearCredBtn) {
      clearCredBtn.addEventListener('click', function () {
        var target = (state.authStatus && state.authStatus.mode === 'separate') ? state.credTarget : 'app';
        withBtn(clearCredBtn, { busy: 'Reverting…', done: 'Reverted' }, async function () {
          var res = await apiCall('PUT', API + '/auth/credentials', { target: target, clear: true });
          state.authStatus = res && res.data ? res.data : state.authStatus;
          renderAuthSection();
        }).then(function () {
          say('Reverted OAuth client credentials to .env.', 'info');
        }).catch(function (err) {
          toastDriveErr('Could not revert OAuth credentials', err);
        });
      });
    }

    var searchInput = el('drv-search-input');
    var searchBtn = el('drv-search-btn');
    var clearBtn = el('drv-search-clear-btn');
    var uploadInput = el('drv-upload-input');
    var moreBtn = el('drv-load-more-btn');

    function runSearch() {
      state.trashedOnly = false;
      state.q = (searchInput && searchInput.value.trim()) || '';
      if (clearBtn) clearBtn.style.display = state.q ? 'inline-flex' : 'none';
      loadFolder(state.folderId);
    }

    if (searchBtn) searchBtn.addEventListener('click', runSearch);
    if (searchInput) {
      searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') runSearch();
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (searchInput) searchInput.value = '';
        state.q = '';
        clearBtn.style.display = 'none';
        loadFolder(state.folderId);
      });
    }
    if (uploadInput) {
      uploadInput.addEventListener('change', function () {
        var f = uploadInput.files && uploadInput.files[0];
        uploadInput.value = '';
        if (f) uploadSelectedFile(f);
      });
    }
    if (moreBtn) {
      moreBtn.addEventListener('click', function () {
        if (state.nextPageToken) loadFolder(state.folderId, state.nextPageToken);
      });
    }
  }

  window.driveMgr = {
    init: function () {
      bindOnce();
      consumeOAuthReturnQuery();
      this.refreshAll(false);
    },
    refreshAll: async function (forceProbe) {
      var st = await loadAuthStatus(Boolean(forceProbe));
      if (st && st.driveSyncEnabled && st.drive && st.drive.connected) {
        loadStorage();
        loadAssignments();
        loadFolder(state.folderId);
      } else {
        loadAssignments();
        renderDisconnectedDependentPanels();
      }
    },
    toggleTrashView: function () {
      state.trashedOnly = !state.trashedOnly;
      state.q = '';
      var btn = el('drv-trash-toggle-btn');
      if (btn) btn.textContent = state.trashedOnly ? 'Back to Drive' : 'View Trash';
      loadFolder(state.folderId);
    },
    openCreateFolderModal: function () {
      if (!state.authStatus || !state.authStatus.drive || !state.authStatus.drive.connected) {
        say('Sign in with Google Drive first to create a folder.', 'warning');
        return;
      }
      openPromptModal({
        title: 'Create New Folder',
        desc: 'Create a new folder inside "' + state.folderName + '".',
        placeholder: 'Folder name…',
        okLabel: 'Create Folder',
        onConfirm: async function (name) {
          await apiCall('POST', API + '/folders', { name: name, parentId: state.folderId || 'root' });
          loadFolder(state.folderId);
        }
      });
    }
  };
})();
