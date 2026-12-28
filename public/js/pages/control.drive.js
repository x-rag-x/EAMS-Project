'use strict';

/**
 * public/js/pages/control.drive.js
 * Sudo Admin in-app Google Drive & Storage Manager for Control Portal.
 * Redesigned layout matching the Control Drive & Storage design mockup:
 * quota breakdown hero, 4-card "Where Muster saves" row, Drive Explorer
 * (Files / Trash, search, upload, create, rename, move, download, restore,
 * delete), and Google accounts sidebar (Same vs Separate, sender toggle,
 * OAuth App setup modal).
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
    folderId: 'root',
    folderName: 'My Drive',
    breadcrumbs: [{ id: 'root', name: 'My Drive' }],
    q: '',
    trashedOnly: false,
    nextPageToken: null,
    items: [],
    assignments: [],
    activeAssignment: null
  };

  var DRIVE_OFF_MSG = 'Google Drive Sync is turned off in Settings › Google Drive Sync. Enable it to connect and manage Drive files.';

  var ROLE_TO_FIELD = {
    backup: 'backupFolderId',
    bulk: 'bulkFolderId',
    archive: 'archiveFolderId',
    evidence: 'evidenceFolderId'
  };

  var ROLE_TITLE = {
    backup: 'Database backups',
    bulk: 'Bulk import and restore',
    archive: 'Archive vault',
    evidence: 'Evidence and shared drive'
  };

  function el(id) {
    return document.getElementById(id);
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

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
    if (!n || n < 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    var val = n / Math.pow(1024, i);
    if (i === 0) return Math.round(val) + ' B';
    var fixed = val >= 100 ? val.toFixed(0) : (val >= 10 ? val.toFixed(1) : val.toFixed(1));
    return fixed.replace(/\.0$/, '') + ' ' + units[i];
  }

  function fmtBytesGB(bytes) {
    var n = Number(bytes || 0);
    if (!n || n < 0) return '0 B';
    if (n >= 1024 * 1024 * 1024) {
      var gb = n / (1024 * 1024 * 1024);
      var out = gb >= 100 ? gb.toFixed(0) : gb.toFixed(1);
      return out.replace(/\.0$/, '') + ' GB';
    }
    return fmtBytes(n);
  }

  function fmtShortDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    } catch (_) {
      return '—';
    }
  }

  function fmtDateFull(iso) {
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

  function safeViewUrl(url) {
    if (typeof safeHref === 'function') return safeHref(url);
    var s = String(url || '').trim();
    return /^https:\/\//i.test(s) ? s : '#';
  }

  function makeGoogleLogo() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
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

  function makeGoogleBtn(label, target) {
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
    return btn;
  }

  function statePillInfo(svcState) {
    if (svcState === 'connected') return { label: 'Connected', cls: '' };
    if (svcState === 'expired') return { label: 'Expired', cls: 'is-bad' };
    if (svcState === 'scope_missing') return { label: 'Needs access', cls: 'is-warn' };
    if (svcState === 'disconnected') return { label: 'Disconnected', cls: 'is-warn' };
    if (svcState === 'error') return { label: 'Unreachable', cls: 'is-warn' };
    return { label: 'Not linked', cls: 'is-bad' };
  }

  function setHeaderPill(text, tone) {
    var pill = el('drv-account-pill');
    var txt = el('drv-account-pill-txt');
    if (!pill || !txt) return;
    pill.className = 'drv-status-badge' + (tone ? ' ' + tone : '');
    txt.textContent = text;
  }

  // ── Lightweight Prompt / Confirm Modal (zero innerHTML) ──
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
    cancelBtn.className = 'drv-btn sm lt';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', function () { closeModal(overlay); });

    var okBtn = document.createElement('button');
    okBtn.id = 'drv-modal-ok';
    okBtn.type = 'button';
    okBtn.className = 'drv-btn sm pri';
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
    newOk.className = opts.danger ? 'drv-btn sm dg' : 'drv-btn sm pri';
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
      }).catch(function (err) {
        toastDriveErr('We couldn’t complete that Drive action just now', err);
      });
    });

    openModal(overlay);
    if (!opts.hideInput) {
      setTimeout(function () { input.focus(); input.select(); }, 30);
    }
  }

  // ── OAuth Setup Modal & Credential Controls ──
  function syncCredInputs() {
    var st = state.authStatus;
    if (!st) return;
    var hintEl = el('drv-cred-hint');
    var clearBtn = el('drv-cred-clear-btn');
    var secretInput = el('drv-oauth-client-secret');
    var idInput = el('drv-oauth-client-id');
    var senderInput = el('drv-sender-email-input');
    var useLinkedBtn = el('drv-sender-use-linked-btn');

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
        ? ('Saved: ' + idHint + ' (replace)')
        : '1234…apps.googleusercontent.com';
    }
    if (secretInput) {
      secretInput.value = '';
      secretInput.placeholder = hasOverride
        ? 'Saved (leave blank to keep)'
        : 'Client secret (encrypted)';
    }
    if (clearBtn) clearBtn.hidden = !hasOverride;
    if (hintEl) {
      var label = target === 'drive' ? 'Drive OAuth client' : (target === 'gmail' ? 'Gmail OAuth client' : 'Shared OAuth app');
      hintEl.textContent = hasOverride
        ? (label + ' uses encrypted keys stored in MongoDB.')
        : (label + ' uses keys from .env when blank.');
    }

    document.querySelectorAll('#drv-oauth-modal [data-cred-target]').forEach(function (b) {
      b.classList.toggle('act', b.getAttribute('data-cred-target') === target);
    });

    if (senderInput && senderInput !== document.activeElement) {
      senderInput.value = st.mailerSenderEmail || '';
    }
    var linkedEmail = (st.gmail && st.gmail.email) || (st.drive && st.drive.email) || '';
    if (useLinkedBtn) {
      var showUse = Boolean(linkedEmail && linkedEmail.toLowerCase() !== String(st.mailerSenderEmail || '').toLowerCase());
      useLinkedBtn.hidden = !showUse;
      if (showUse) useLinkedBtn.textContent = 'Use linked';
    }
  }

  function openOAuthModal() {
    syncCredInputs();
    var modal = el('drv-oauth-modal');
    if (modal) openModal(modal);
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
          openOAuthModal();
          var idInput = el('drv-oauth-client-id');
          if (idInput) setTimeout(function () { idInput.focus(); }, 60);
        }
        throw err;
      }
    };

    try {
      if (btn) {
        await withBtn(btn, { busy: 'Opening…', done: 'Redirecting…', doneMs: 1200 }, runner);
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
      say(mode === 'same' ? 'Using one Google account for both Drive and Gmail.' : 'Drive and Gmail can now use separate Google accounts.', 'success');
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
      desc: 'This clears the linked Google token for ' + label + ' and revokes access with Google. You can reconnect anytime.',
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

  function buildAccountBlock(opts) {
    var svc = opts.svc || {};
    var pillMeta = statePillInfo(svc.state);
    var block = document.createElement('div');
    block.className = 'drv-acct-item';

    var hd = document.createElement('div');
    hd.className = 'drv-acct-item-hd';
    var nameEl = document.createElement('b');
    nameEl.textContent = opts.title;
    var pill = document.createElement('span');
    pill.className = 'drv-pill' + (pillMeta.cls ? ' ' + pillMeta.cls : '');
    pill.textContent = pillMeta.label;
    hd.appendChild(nameEl);
    hd.appendChild(pill);

    var emailEl = document.createElement('div');
    emailEl.className = 'drv-acct-email' + (svc.email ? '' : ' is-empty');
    emailEl.textContent = svc.email || (svc.connected ? 'Google account connected' : 'No Google account linked');

    var subEl = document.createElement('div');
    subEl.className = 'drv-acct-sub';
    subEl.textContent = (!svc.connected && svc.error) ? svc.error : opts.subtitle;

    var actions = document.createElement('div');
    actions.className = 'drv-acct-actions';

    if (svc.connected) {
      var switchBtn = document.createElement('button');
      switchBtn.type = 'button';
      switchBtn.className = 'drv-btn sm lt';
      switchBtn.textContent = 'Switch account';
      switchBtn.addEventListener('click', function () { startGoogleSignIn(opts.target, switchBtn); });
      actions.appendChild(switchBtn);

      var discBtn = document.createElement('button');
      discBtn.type = 'button';
      discBtn.className = 'drv-btn sm lt is-danger-hover';
      discBtn.textContent = 'Disconnect';
      discBtn.addEventListener('click', function () { confirmDisconnect(opts.target, opts.disconnectLabel); });
      actions.appendChild(discBtn);
    } else {
      var signLabel = svc.state === 'expired' ? 'Relink with Google' : 'Sign in with Google';
      actions.appendChild(makeGoogleBtn(signLabel, opts.target));
    }

    if (svc.hasEnvCredentials && (svc.source === 'db' || svc.disconnected)) {
      var envBtn = document.createElement('button');
      envBtn.type = 'button';
      envBtn.className = 'drv-btn sm lt';
      envBtn.textContent = 'Use .env';
      envBtn.addEventListener('click', function () { revertToEnv(opts.target, envBtn); });
      actions.appendChild(envBtn);
    }

    block.appendChild(hd);
    block.appendChild(emailEl);
    block.appendChild(subEl);
    block.appendChild(actions);
    return block;
  }

  function renderAuthSkeleton() {
    var grid = el('drv-auth-grid');
    if (!grid) return;
    grid.setAttribute('aria-busy', 'true');
    clearNode(grid);
    for (var i = 0; i < 2; i++) {
      var sk = document.createElement('div');
      sk.className = 'drv-acct-item';
      sk.setAttribute('aria-hidden', 'true');
      var l1 = document.createElement('span');
      l1.className = 'ui-skeleton';
      l1.style.cssText = 'width:42%;height:14px;border-radius:5px;';
      var l2 = document.createElement('span');
      l2.className = 'ui-skeleton';
      l2.style.cssText = 'width:74%;height:13px;border-radius:5px;margin-top:8px;';
      var l3 = document.createElement('span');
      l3.className = 'ui-skeleton';
      l3.style.cssText = 'width:56%;height:11px;border-radius:5px;margin-top:6px;';
      sk.appendChild(l1);
      sk.appendChild(l2);
      sk.appendChild(l3);
      grid.appendChild(sk);
    }
  }

  function renderAuthSection() {
    var st = state.authStatus;
    var grid = el('drv-auth-grid');
    var banner = el('drv-auth-banner');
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

    var scopeRow = el('drv-cred-scope-row');
    if (scopeRow) scopeRow.hidden = isSame;

    var redirectEl = el('drv-redirect-uri');
    if (redirectEl) redirectEl.textContent = st.redirectUri || '—';

    var summaryEl = el('drv-oauth-summary');
    if (summaryEl) {
      if (st.oauthApp && st.oauthApp.configured) {
        summaryEl.textContent = st.oauthApp.hasDbOverride ? 'Using custom keys in DB' : 'Using keys from .env';
      } else {
        summaryEl.textContent = 'Client ID needed';
      }
    }

    syncCredInputs();

    // Update top header pill
    if (!st.driveSyncEnabled) {
      setHeaderPill('Drive Sync off', 'is-warn');
    } else if (st.drive.connected && st.gmail.connected) {
      setHeaderPill('Google connected', '');
    } else if (st.drive.connected) {
      setHeaderPill('Drive connected · Gmail pending', 'is-warn');
    } else if (st.drive.state === 'expired') {
      setHeaderPill('Google sign-in expired', 'is-bad');
    } else {
      setHeaderPill('Google not connected', 'is-bad');
    }

    // Banner only when attention is needed
    if (banner) {
      clearNode(banner);
      var needsBanner = !st.driveSyncEnabled || !st.drive.connected || !st.gmail.connected;
      banner.hidden = !needsBanner;
      if (needsBanner) {
        var warnOnly = !st.driveSyncEnabled || (st.drive.connected && !st.gmail.connected);
        banner.className = 'drv-auth-banner' + (warnOnly ? ' is-warn' : '');
        var bTitle = document.createElement('div');
        bTitle.className = 'drv-auth-banner-title';
        var bDesc = document.createElement('div');
        var missingList = [];

        if (!st.driveSyncEnabled) {
          bTitle.textContent = 'Google Drive Sync is off';
          bDesc.textContent = DRIVE_OFF_MSG;
        } else if (!st.drive.connected && !st.gmail.connected) {
          var anyExp = st.drive.state === 'expired' || st.gmail.state === 'expired';
          bTitle.textContent = anyExp ? 'Google access expired' : 'Google accounts not linked';
          bDesc.textContent = isSame
            ? 'Sign in once below to link Drive and Gmail.'
            : 'Link Drive and Gmail individually below.';
          missingList = [].concat(st.drive.missingEnv || [], st.gmail.missingEnv || []);
        } else if (!st.drive.connected) {
          bTitle.textContent = st.drive.state === 'expired' ? 'Drive sign-in expired' : 'Drive is not connected';
          bDesc.textContent = st.drive.error || 'Sign in with Google to reconnect Drive storage.';
          missingList = st.drive.missingEnv || [];
        } else {
          bTitle.textContent = st.gmail.state === 'expired' ? 'Gmail sign-in expired' : 'Gmail needs linking';
          bDesc.textContent = st.gmail.error || 'Sign in with Google to send notification mail.';
          missingList = st.gmail.missingEnv || [];
        }

        banner.appendChild(bTitle);
        banner.appendChild(bDesc);
        if (missingList.length && st.driveSyncEnabled) {
          var chips = document.createElement('div');
          chips.className = 'drv-env-chips';
          missingList.slice(0, 6).forEach(function (k) {
            var ch = document.createElement('span');
            ch.className = 'drv-env-chip';
            ch.textContent = k;
            chips.appendChild(ch);
          });
          banner.appendChild(chips);
        }
      }
    }

    // Always show both Drive & Gmail blocks cleanly stacked (matching redesign mockup)
    var driveTarget = isSame ? 'both' : 'drive';
    var gmailTarget = isSame ? 'both' : 'gmail';
    var driveDiscLbl = isSame ? 'Drive & Gmail' : 'Google Drive';
    var gmailDiscLbl = isSame ? 'Drive & Gmail' : 'Gmail';

    grid.appendChild(buildAccountBlock({
      title: 'Drive',
      subtitle: 'Stores backups, imports and evidence',
      svc: st.drive,
      target: driveTarget,
      disconnectLabel: driveDiscLbl
    }));
    grid.appendChild(buildAccountBlock({
      title: 'Gmail',
      subtitle: 'Sends notification mail',
      svc: st.gmail,
      target: gmailTarget,
      disconnectLabel: gmailDiscLbl
    }));
  }

  // ── Storage Quota Hero Card ──
  function setQuotaBars(drivePct, trashPct, otherPct, freePct) {
    var segs = [
      ['drv-seg-drive', drivePct],
      ['drv-seg-trash', trashPct],
      ['drv-seg-other', otherPct],
      ['drv-seg-free', freePct]
    ];
    segs.forEach(function (pair) {
      var node = el(pair[0]);
      if (!node) return;
      var pct = Number(pair[1] || 0);
      node.hidden = pct <= 0;
      node.style.width = (pct > 0 ? pct : 0) + '%';
    });
  }

  function renderDisconnectedQuota(reason) {
    var freeEl = el('drv-quota-free');
    if (freeEl) {
      freeEl.textContent = (state.authStatus && !state.authStatus.driveSyncEnabled) ? 'Drive Sync off' : 'Not connected';
      freeEl.classList.add('is-muted');
    }
    if (el('drv-quota-used-note')) {
      el('drv-quota-used-note').textContent = reason || 'Connect Google to inspect Drive storage';
    }
    setQuotaBars(0, 0, 0, 100);
    if (el('drv-leg-drive')) el('drv-leg-drive').textContent = '—';
    if (el('drv-leg-trash')) el('drv-leg-trash').textContent = '—';
    if (el('drv-leg-other')) el('drv-leg-other').textContent = '—';
    if (el('drv-leg-free')) el('drv-leg-free').textContent = '—';
  }

  function renderDisconnectedDependentPanels() {
    var st = state.authStatus;
    var reason = (st && st.drive && st.drive.error) || 'Sign in with Google on the right to view storage space and browse files.';
    var target = (st && st.mode === 'separate') ? 'drive' : 'both';

    renderDisconnectedQuota(reason);

    var filesList = el('drv-files-list');
    if (filesList) {
      filesList.removeAttribute('aria-busy');
      clearNode(filesList);
      var box = document.createElement('div');
      box.className = 'drv-empty-connect';
      var t = document.createElement('strong');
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
    if (moreWrap) moreWrap.hidden = true;
  }

  async function loadAuthStatus(force) {
    if (!state.authStatus) renderAuthSkeleton();
    try {
      var qs = force ? '?refresh=true' : '';
      var res = await apiCall('GET', API + '/auth/status' + qs, null, { cache: false });
      state.authStatus = (res && res.data) || null;
      renderAuthSection();
      return state.authStatus;
    } catch (_) {
      var grid = el('drv-auth-grid');
      if (grid) {
        grid.removeAttribute('aria-busy');
        clearNode(grid);
        var eBox = document.createElement('div');
        eBox.className = 'drv-acct-item';
        var sub = document.createElement('div');
        sub.className = 'drv-acct-sub';
        sub.textContent = 'Could not check Google account status right now.';
        eBox.appendChild(sub);
        grid.appendChild(eBox);
      }
      return null;
    }
  }

  async function loadStorage() {
    try {
      var res = await apiCall('GET', API + '/storage', null, { cache: false });
      var d = res && res.data ? res.data : {};
      if (!d.connected) {
        renderDisconnectedQuota(d.error || 'Google Drive is not connected.');
        return;
      }

      var q = d.quota || {};
      var limit = Number(q.limit || 0);
      var usage = Number(q.usage || 0);
      var inDrive = Number(q.usageInDrive || 0);
      var inTrash = Number(q.usageInDriveTrash || 0);

      var driveBytes;
      var trashBytes;
      var otherBytes;
      if (inDrive + inTrash <= usage) {
        driveBytes = inDrive;
        trashBytes = inTrash;
        otherBytes = Math.max(0, usage - inDrive - inTrash);
      } else {
        trashBytes = Math.min(inTrash, usage);
        driveBytes = Math.max(0, Math.min(inDrive, usage) - trashBytes);
        otherBytes = Math.max(0, usage - driveBytes - trashBytes);
      }

      var freeEl = el('drv-quota-free');
      if (freeEl) {
        freeEl.classList.remove('is-muted');
        freeEl.textContent = (q.free !== null && q.free !== undefined) ? (fmtBytesGB(q.free) + ' free') : 'Unlimited free';
      }
      if (el('drv-quota-used-note')) {
        el('drv-quota-used-note').textContent = limit > 0
          ? (fmtBytesGB(usage) + ' of ' + fmtBytesGB(limit) + ' used')
          : (fmtBytesGB(usage) + ' used · Unlimited quota');
      }

      if (el('drv-leg-drive')) el('drv-leg-drive').textContent = fmtBytesGB(driveBytes);
      if (el('drv-leg-trash')) el('drv-leg-trash').textContent = fmtBytesGB(trashBytes);
      if (el('drv-leg-other')) el('drv-leg-other').textContent = fmtBytesGB(otherBytes);
      if (el('drv-leg-free')) el('drv-leg-free').textContent = (q.free !== null && q.free !== undefined) ? fmtBytesGB(q.free) : 'Unlimited';

      if (limit > 0) {
        var drivePct = (driveBytes / limit) * 100;
        var trashPct = (trashBytes / limit) * 100;
        var otherPct = (otherBytes / limit) * 100;
        var freePct = Math.max(0, 100 - drivePct - trashPct - otherPct);
        setQuotaBars(drivePct, trashPct, otherPct, freePct);
      } else {
        var total = Math.max(1, usage);
        setQuotaBars((driveBytes / total) * 25, (trashBytes / total) * 25, (otherBytes / total) * 25, 75);
      }
    } catch (err) {
      renderDisconnectedQuota(isDriveDisabledErr(err) ? DRIVE_OFF_MSG : 'Drive storage unavailable.');
    }
  }

  // ── Where Muster saves (Folder Assignments) ──
  async function saveAssignment(role, folderId) {
    var field = ROLE_TO_FIELD[role];
    if (!field) return;
    var payload = {};
    payload[field] = folderId;
    var res = await apiCall('PUT', API + '/assignments', payload);
    state.assignments = (res && res.data) || [];
    renderAssignments();
  }

  function openChangeModal(a) {
    state.activeAssignment = a;
    var driveConnected = Boolean(state.authStatus && state.authStatus.drive && state.authStatus.drive.connected);

    el('drv-change-title').textContent = ROLE_TITLE[a.role] || a.label;
    el('drv-change-sub').textContent = 'Assign which Google Drive folder Muster uses';
    el('drv-change-env').textContent = a.envKey + (a.effectiveId ? (' → ' + a.effectiveId) : ' (not set)');
    el('drv-change-input').value = a.dbValue || a.effectiveId || '';

    var openBtn = el('drv-change-open-btn');
    if (openBtn) {
      openBtn.hidden = !(a.effectiveId && driveConnected);
      openBtn.textContent = 'Open in Explorer';
    }

    var useCurBtn = el('drv-change-use-cur-btn');
    if (useCurBtn) {
      var canUse = driveConnected && state.folderId && state.folderId !== 'root';
      useCurBtn.hidden = !canUse;
      if (canUse) useCurBtn.textContent = 'Use "' + state.folderName + '"';
    }

    var revertBtn = el('drv-change-revert-btn');
    if (revertBtn) revertBtn.hidden = !a.dbValue;

    openModal(el('drv-change-modal'));
  }

  function renderAssignments() {
    var wrap = el('drv-assignments-list');
    if (!wrap) return;
    wrap.removeAttribute('aria-busy');
    clearNode(wrap);

    if (!state.assignments.length) {
      var empty = document.createElement('div');
      empty.style.cssText = 'color:var(--drv-mut);font-size:13px;';
      empty.textContent = 'No folder assignments found.';
      wrap.appendChild(empty);
      return;
    }

    var driveConnected = Boolean(state.authStatus && state.authStatus.drive && state.authStatus.drive.connected);

    state.assignments.forEach(function (a) {
      var card = document.createElement('div');
      card.className = 'drv-save-card';

      var title = document.createElement('div');
      title.className = 'drv-save-title';
      title.textContent = ROLE_TITLE[a.role] || a.label;

      var pathText = a.folderName
        ? ('Muster / ' + a.folderName)
        : (a.effectiveId ? a.effectiveId : 'Not assigned');
      var canOpen = Boolean(a.effectiveId && driveConnected);

      var pathBtn = document.createElement(canOpen ? 'button' : 'div');
      pathBtn.className = 'drv-save-path' + (canOpen ? '' : ' is-static');
      if (canOpen) {
        pathBtn.type = 'button';
        pathBtn.title = 'Open ' + (a.folderName || a.effectiveId) + ' in Explorer';
        pathBtn.addEventListener('click', function () {
          setTrashMode(false);
          state.q = '';
          if (el('drv-search-input')) el('drv-search-input').value = '';
          if (el('drv-search-clear-btn')) el('drv-search-clear-btn').hidden = true;
          loadFolder(a.effectiveId);
        });
      } else {
        pathBtn.title = a.effectiveId || 'No folder assigned';
      }
      pathBtn.textContent = pathText;

      var ft = document.createElement('div');
      ft.className = 'drv-save-ft';

      var badge = document.createElement('span');
      if (a.source === 'db') {
        badge.className = 'drv-pill' + (a.folderName && !a.accessible ? ' is-warn' : '');
        badge.textContent = a.folderName && !a.accessible ? 'Trashed' : 'Set here';
      } else if (a.source === 'env') {
        badge.className = 'drv-pill' + (a.folderName && !a.accessible ? ' is-warn' : '');
        badge.textContent = a.folderName && !a.accessible ? 'Trashed' : 'From .env';
      } else {
        badge.className = 'drv-pill is-warn';
        badge.textContent = 'Not set';
      }

      var changeBtn = document.createElement('button');
      changeBtn.type = 'button';
      changeBtn.className = 'drv-btn sm lt';
      changeBtn.textContent = 'Change';
      changeBtn.addEventListener('click', function () { openChangeModal(a); });

      ft.appendChild(badge);
      ft.appendChild(changeBtn);

      card.appendChild(title);
      card.appendChild(pathBtn);
      card.appendChild(ft);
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
        clearNode(wrap);
        var msg = document.createElement('div');
        msg.style.cssText = 'color:var(--drv-mut);font-size:13px;';
        msg.textContent = 'Failed to load folder assignments.';
        wrap.appendChild(msg);
      }
    }
  }

  // ── Drive Explorer ──
  function setTrashMode(enabled) {
    state.trashedOnly = Boolean(enabled);
    var filesTab = el('drv-tab-files');
    var trashTab = el('drv-tab-trash');
    if (filesTab) {
      filesTab.classList.toggle('act', !state.trashedOnly);
      filesTab.setAttribute('aria-pressed', String(!state.trashedOnly));
    }
    if (trashTab) {
      trashTab.classList.toggle('act', state.trashedOnly);
      trashTab.setAttribute('aria-pressed', String(state.trashedOnly));
    }
  }

  function renderBreadcrumbs() {
    var wrap = el('drv-breadcrumbs');
    if (!wrap) return;
    clearNode(wrap);

    if (state.trashedOnly) {
      var t = document.createElement('span');
      t.className = 'drv-crumb-trash';
      t.textContent = 'Drive Trash';
      wrap.appendChild(t);
      return;
    }

    if (state.q) {
      var s = document.createElement('span');
      s.textContent = 'Search: "' + state.q + '"';
      wrap.appendChild(s);
      return;
    }

    state.breadcrumbs.forEach(function (crumb, idx) {
      if (idx > 0) {
        var sep = document.createElement('span');
        sep.className = 'drv-crumb-sep';
        sep.textContent = '/';
        wrap.appendChild(sep);
      }
      var isLast = idx === state.breadcrumbs.length - 1;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'drv-crumb-btn' + (isLast ? ' is-current' : '');
      btn.textContent = crumb.name;
      btn.addEventListener('click', function () { loadFolder(crumb.id); });
      wrap.appendChild(btn);
    });
  }

  function buildItemRow(item) {
    var row = document.createElement('div');
    row.className = 'drv-file-row';

    var nameCell = document.createElement('div');
    nameCell.className = 'drv-file-name-cell';

    var glyph = document.createElement('i');
    glyph.className = 'drv-item-glyph ' + (item.isFolder ? 'is-folder' : 'is-file');
    glyph.setAttribute('aria-hidden', 'true');

    var nameEl;
    if (item.isFolder && !state.trashedOnly) {
      nameEl = document.createElement('button');
      nameEl.type = 'button';
      nameEl.className = 'drv-item-name is-folder';
      nameEl.addEventListener('click', function () {
        state.q = '';
        if (el('drv-search-input')) el('drv-search-input').value = '';
        if (el('drv-search-clear-btn')) el('drv-search-clear-btn').hidden = true;
        loadFolder(item.id);
      });
    } else if (!item.isFolder && item.webViewLink && !state.trashedOnly) {
      nameEl = document.createElement('a');
      nameEl.className = 'drv-item-name';
      nameEl.href = safeViewUrl(item.webViewLink);
      nameEl.target = '_blank';
      nameEl.rel = 'noopener noreferrer';
    } else {
      nameEl = document.createElement('span');
      nameEl.className = 'drv-item-name';
    }
    nameEl.textContent = item.name;
    nameEl.title = item.name + ' • Modified ' + fmtDateFull(item.modifiedTime) + ' • ID: ' + item.id;

    nameCell.appendChild(glyph);
    nameCell.appendChild(nameEl);

    var dateCell = document.createElement('span');
    dateCell.className = 'drv-file-meta';
    dateCell.textContent = fmtShortDate(item.modifiedTime);
    dateCell.title = fmtDateFull(item.modifiedTime);

    var sizeCell = document.createElement('span');
    sizeCell.className = 'drv-file-meta';
    sizeCell.textContent = item.isFolder ? 'Folder' : fmtBytes(item.size);

    var acts = document.createElement('span');
    acts.className = 'drv-file-actions';

    function addAct(label, iconName, cls, onClick) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'drv-row-act' + (cls ? ' ' + cls : '');
      b.setAttribute('aria-label', label);
      b.setAttribute('data-tip', label);
      var ic = document.createElement('re-icon');
      ic.setAttribute('icon', iconName);
      ic.setAttribute('size', '15');
      ic.setAttribute('aria-hidden', 'true');
      b.appendChild(ic);
      b.addEventListener('click', onClick);
      acts.appendChild(b);
    }

    if (state.trashedOnly) {
      addAct('Restore', 'refresh', '', function () {
        var btn = this;
        btn.disabled = true;
        btn.setAttribute('data-tip', 'Restoring…');
        apiCall('PATCH', API + '/items/' + encodeURIComponent(item.id) + '/trash', { trashed: false }).then(function () {
          say('Restored ' + item.name, 'success');
          refreshExplorerAndStorage();
        }).catch(function (err) {
          btn.disabled = false;
          btn.setAttribute('data-tip', 'Restore');
          toastDriveErr('Couldn’t restore the Drive item', err);
        });
      });
      addAct('Delete forever', 'trash2', 'is-danger', function () {
        openPromptModal({
          title: 'Permanently Delete Item',
          desc: ['Permanently delete "', item.name, '"? This cannot be undone.'].join(''),
          hideInput: true,
          danger: true,
          okLabel: 'Delete forever',
          onConfirm: async function () {
            await apiCall('DELETE', API + '/items/' + encodeURIComponent(item.id));
            refreshExplorerAndStorage();
          }
        });
      });
    } else {
      if (!item.isFolder) {
        addAct('Download', 'download', '', function () { downloadDriveItem(item, this); });
      }
      addAct('Rename', 'edit', '', function () {
        openPromptModal({
          title: 'Rename ' + (item.isFolder ? 'folder' : 'file'),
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
      addAct('Move', 'arrow-right', '', function () {
        openPromptModal({
          title: ['Move "', item.name, '"'].join(''),
          desc: 'Enter destination Google Drive folder ID (or "root" for My Drive).',
          value: 'root',
          placeholder: 'Destination folder ID or root',
          okLabel: 'Move item',
          onConfirm: async function (targetParentId) {
            await apiCall('PATCH', API + '/items/' + encodeURIComponent(item.id) + '/move', { targetParentId: targetParentId });
            loadFolder(state.folderId);
          }
        });
      });
      addAct('Trash', 'trash2', 'is-muted', function () {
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
      });
    }

    row.appendChild(nameCell);
    row.appendChild(dateCell);
    row.appendChild(sizeCell);
    row.appendChild(acts);
    return row;
  }

  function renderFilesSkeleton() {
    var list = el('drv-files-list');
    if (!list) return;
    list.setAttribute('aria-busy', 'true');
    clearNode(list);
    for (var i = 0; i < 5; i++) {
      var row = document.createElement('div');
      row.className = 'drv-file-row drv-file-skel';
      row.setAttribute('aria-hidden', 'true');
      var g = document.createElement('span');
      g.className = 'ui-skeleton';
      g.style.cssText = i < 3 ? 'width:22px;height:17px;border-radius:5px;' : 'width:20px;height:24px;border-radius:5px;';
      var l = document.createElement('span');
      l.className = 'ui-skeleton';
      l.style.cssText = 'width:' + (34 + (i * 9) % 30) + '%;height:14px;border-radius:6px;';
      row.appendChild(g);
      row.appendChild(l);
      list.appendChild(row);
    }
  }

  function renderFiles(append) {
    var list = el('drv-files-list');
    if (!list) return;
    list.removeAttribute('aria-busy');
    if (!append) clearNode(list);

    if (!state.items.length) {
      var empty = document.createElement('div');
      empty.className = 'drv-empty-connect';
      empty.textContent = state.trashedOnly ? 'Trash is empty.' : (state.q ? 'No matching files or folders.' : 'This folder is empty.');
      list.appendChild(empty);
    } else if (!append) {
      state.items.forEach(function (it) { list.appendChild(buildItemRow(it)); });
    }

    var moreWrap = el('drv-load-more-wrap');
    if (moreWrap) moreWrap.hidden = !state.nextPageToken;
  }

  async function loadFolder(folderId, pageToken) {
    var append = Boolean(pageToken);
    if (!append) {
      state.folderId = folderId || 'root';
      renderFilesSkeleton();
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
        if (moreWrap) moreWrap.hidden = !state.nextPageToken;
      } else {
        state.items = newItems;
        renderBreadcrumbs();
        renderFiles(false);
      }
    } catch (err) {
      renderDisconnectedDependentPanels();
      if (isDriveDisabledErr(err)) toastDriveErr('', err);
    }
  }

  function downloadDriveItem(item, btn) {
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('data-tip', 'Downloading…');
    }
    fetch(API + '/items/' + encodeURIComponent(item.id) + '/download', {
      headers: { Authorization: 'Bearer ' + getToken() }
    }).then(async function (res) {
      if (!res.ok) {
        var errPayload = null;
        try { errPayload = await res.json(); } catch (_) { /* ignore */ }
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
      if (btn) btn.setAttribute('data-tip', 'Download');
    }).catch(function (err) {
      if (btn) btn.setAttribute('data-tip', 'Download');
      toastDriveErr('Couldn’t download the file', err);
    }).finally(function () {
      if (btn) btn.disabled = false;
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
      say('Uploaded ' + file.name, 'success');
      refreshExplorerAndStorage();
    } catch (err) {
      toastDriveErr('Couldn’t upload the file', err);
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
      if (!ret) return;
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

    var refreshBtn = el('drv-refresh-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        withBtn(refreshBtn, { busy: 'Refreshing…', done: 'Updated', doneMs: 700 }, function () {
          return window.driveMgr.refreshAll(true);
        }).catch(function () { /* surfaced inside refreshAll */ });
      });
    }

    var sameBtn = el('drv-mode-same');
    var sepBtn = el('drv-mode-separate');
    if (sameBtn) sameBtn.addEventListener('click', function () { switchAccountMode('same'); });
    if (sepBtn) sepBtn.addEventListener('click', function () { switchAccountMode('separate'); });

    var filesTab = el('drv-tab-files');
    var trashTab = el('drv-tab-trash');
    if (filesTab) {
      filesTab.addEventListener('click', function () {
        if (!state.trashedOnly) return;
        setTrashMode(false);
        state.q = '';
        loadFolder(state.folderId);
      });
    }
    if (trashTab) {
      trashTab.addEventListener('click', function () {
        if (state.trashedOnly) return;
        setTrashMode(true);
        state.q = '';
        loadFolder(state.folderId);
      });
    }

    var newFolderBtn = el('drv-new-folder-btn');
    if (newFolderBtn) {
      newFolderBtn.addEventListener('click', function () {
        window.driveMgr.openCreateFolderModal();
      });
    }

    var setupOpenBtn = el('drv-setup-open-btn');
    if (setupOpenBtn) setupOpenBtn.addEventListener('click', openOAuthModal);
    var oauthClose = el('drv-oauth-modal-close');
    if (oauthClose) oauthClose.addEventListener('click', function () { closeModal(el('drv-oauth-modal')); });
    var oauthCancel = el('drv-oauth-modal-cancel');
    if (oauthCancel) oauthCancel.addEventListener('click', function () { closeModal(el('drv-oauth-modal')); });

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

    document.querySelectorAll('#drv-oauth-modal [data-cred-target]').forEach(function (btn) {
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
          say('OAuth app credentials saved securely.', 'success');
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

    var senderSaveBtn = el('drv-sender-save-btn');
    if (senderSaveBtn) {
      senderSaveBtn.addEventListener('click', function () {
        var val = (el('drv-sender-email-input') && el('drv-sender-email-input').value) || '';
        saveSenderEmail(val, senderSaveBtn);
      });
    }

    var senderUseLinked = el('drv-sender-use-linked-btn');
    if (senderUseLinked) {
      senderUseLinked.addEventListener('click', function () {
        var st = state.authStatus;
        var linked = (st && st.gmail && st.gmail.email) || (st && st.drive && st.drive.email) || '';
        if (!linked) return;
        if (el('drv-sender-email-input')) el('drv-sender-email-input').value = linked;
        saveSenderEmail(linked, senderUseLinked);
      });
    }

    // Change folder modal bindings
    var chgClose = el('drv-change-close');
    if (chgClose) chgClose.addEventListener('click', function () { closeModal(el('drv-change-modal')); });
    var chgCancel = el('drv-change-cancel');
    if (chgCancel) chgCancel.addEventListener('click', function () { closeModal(el('drv-change-modal')); });

    var chgOpenBtn = el('drv-change-open-btn');
    if (chgOpenBtn) {
      chgOpenBtn.addEventListener('click', function () {
        var a = state.activeAssignment;
        if (!a || !a.effectiveId) return;
        closeModal(el('drv-change-modal'));
        setTrashMode(false);
        state.q = '';
        loadFolder(a.effectiveId);
      });
    }

    var chgUseCurBtn = el('drv-change-use-cur-btn');
    if (chgUseCurBtn) {
      chgUseCurBtn.addEventListener('click', function () {
        if (!state.folderId || state.folderId === 'root') return;
        if (el('drv-change-input')) el('drv-change-input').value = state.folderId;
      });
    }

    var chgRevertBtn = el('drv-change-revert-btn');
    if (chgRevertBtn) {
      chgRevertBtn.addEventListener('click', function () {
        var a = state.activeAssignment;
        if (!a) return;
        withBtn(chgRevertBtn, {
          busy: 'Reverting…',
          done: 'Reverted',
          onDone: function () { closeModal(el('drv-change-modal')); }
        }, function () {
          return saveAssignment(a.role, '');
        }).catch(function (err) {
          toastDriveErr('Couldn’t revert folder assignment', err);
        });
      });
    }

    var chgSaveBtn = el('drv-change-save-btn');
    if (chgSaveBtn) {
      chgSaveBtn.addEventListener('click', function () {
        var a = state.activeAssignment;
        if (!a) return;
        var val = (el('drv-change-input') && el('drv-change-input').value.trim()) || '';
        withBtn(chgSaveBtn, {
          busy: 'Saving…',
          done: 'Saved',
          onDone: function () { closeModal(el('drv-change-modal')); }
        }, function () {
          return saveAssignment(a.role, val);
        }).then(function () {
          say('Folder assignment saved.', 'success');
        }).catch(function (err) {
          toastDriveErr('Couldn’t save folder assignment', err);
        });
      });
    }

    // Explorer search, upload, load more
    var searchInput = el('drv-search-input');
    var clearBtn = el('drv-search-clear-btn');
    var uploadInput = el('drv-upload-input');
    var moreBtn = el('drv-load-more-btn');

    function runSearch() {
      setTrashMode(false);
      state.q = (searchInput && searchInput.value.trim()) || '';
      if (clearBtn) clearBtn.hidden = !state.q;
      loadFolder(state.folderId);
    }

    if (searchInput) {
      searchInput.addEventListener('input', function () {
        if (clearBtn) clearBtn.hidden = !searchInput.value.trim();
        if (!searchInput.value.trim() && state.q) {
          state.q = '';
          loadFolder(state.folderId);
        }
      });
      searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') runSearch();
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (searchInput) searchInput.value = '';
        state.q = '';
        clearBtn.hidden = true;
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

  // Wire Drive modal close/cancel buttons on script load so the X works even before visiting the Drive tab
  function bindModalCloseButtons() {
    var pairs = [
      ['drv-oauth-modal-close', 'drv-oauth-modal'],
      ['drv-oauth-modal-cancel', 'drv-oauth-modal'],
      ['drv-change-close', 'drv-change-modal'],
      ['drv-change-cancel', 'drv-change-modal']
    ];
    pairs.forEach(function (pair) {
      var btn = el(pair[0]);
      if (!btn || btn._drvCloseBound) return;
      btn._drvCloseBound = true;
      btn.addEventListener('click', function () { closeModal(el(pair[1])); });
    });
  }
  bindModalCloseButtons();

  window.driveMgr = {
    init: function () {
      bindOnce();
      consumeOAuthReturnQuery();
      this.refreshAll(false);
    },
    refreshAll: async function (forceProbe) {
      var st = await loadAuthStatus(Boolean(forceProbe));
      if (st && st.driveSyncEnabled && st.drive && st.drive.connected) {
        await Promise.all([loadStorage(), loadAssignments(), loadFolder(state.folderId)]);
      } else {
        await loadAssignments();
        renderDisconnectedDependentPanels();
      }
    },
    toggleTrashView: function () {
      setTrashMode(!state.trashedOnly);
      state.q = '';
      loadFolder(state.folderId);
    },
    openCreateFolderModal: function () {
      if (!state.authStatus || !state.authStatus.drive || !state.authStatus.drive.connected) {
        say('Sign in with Google Drive first to create a folder.', 'warning');
        return;
      }
      openPromptModal({
        title: 'Create new folder',
        desc: 'Create a new folder inside "' + state.folderName + '".',
        placeholder: 'Folder name…',
        okLabel: 'Create folder',
        onConfirm: async function (name) {
          await apiCall('POST', API + '/folders', { name: name, parentId: state.folderId || 'root' });
          loadFolder(state.folderId);
        }
      });
    }
  };
})();
