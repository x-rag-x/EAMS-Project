'use strict';

/**
 * public/js/pages/control.drive.js
 * Sudo Admin in-app Google Drive & Storage Manager for Control Portal.
 */
(function () {
  var API = '/api/drive';
  var state = {
    initialized: false,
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

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  // ── Lightweight Accessible Input / Confirm Modal (zero innerHTML) ──
  function ensureModal() {
    var existing = el('drv-action-modal');
    if (existing) return existing;

    var overlay = document.createElement('div');
    overlay.id = 'drv-action-modal';
    overlay.className = 'modal-overlay';
    overlay.style.display = 'none';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';

    var box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:16px;padding:24px;width:440px;max-width:94vw;box-shadow:0 20px 60px rgba(0,0,0,.28);';

    var head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;';
    var title = document.createElement('div');
    title.id = 'drv-modal-title';
    title.style.cssText = 'font-size:15px;font-weight:700;color:var(--td);';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close modal');
    closeBtn.style.cssText = 'background:none;border:none;cursor:pointer;color:var(--tmu);padding:4px;';
    closeBtn.appendChild(makeIcon('x', 16));
    closeBtn.addEventListener('click', function () { overlay.style.display = 'none'; });
    head.appendChild(title);
    head.appendChild(closeBtn);

    var desc = document.createElement('div');
    desc.id = 'drv-modal-desc';
    desc.style.cssText = 'font-size:12.5px;color:var(--tmu);margin-bottom:12px;line-height:1.5;';

    var input = document.createElement('input');
    input.id = 'drv-modal-input';
    input.type = 'text';
    input.style.cssText = 'width:100%;padding:9px 12px;border:1px solid var(--br);border-radius:8px;font-size:13px;margin-bottom:16px;box-sizing:border-box;';

    var foot = document.createElement('div');
    foot.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;';
    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-out';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', function () { overlay.style.display = 'none'; });

    var okBtn = document.createElement('button');
    okBtn.id = 'drv-modal-ok';
    okBtn.type = 'button';
    okBtn.className = 'btn btn-pri';
    okBtn.textContent = 'Save';

    foot.appendChild(cancelBtn);
    foot.appendChild(okBtn);
    box.appendChild(head);
    box.appendChild(desc);
    box.appendChild(input);
    box.appendChild(foot);
    overlay.appendChild(box);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) overlay.style.display = 'none';
    });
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
        onDone: function () { overlay.style.display = 'none'; }
      }, function () {
        return Promise.resolve(opts.onConfirm(val));
      }).catch(function (_dbErr) {
        toastDriveErr('We couldn’t complete that Drive action just now', _dbErr);
      });
    });

    overlay.style.display = 'flex';
    if (!opts.hideInput) {
      setTimeout(function () { input.focus(); input.select(); }, 30);
    }
  }

  // ── Storage Overview ──
  async function loadStorage() {
    var pill = el('drv-account-pill');
    try {
      var res = await apiCall('GET', API + '/storage', null, { cache: false });
      var d = res && res.data ? res.data : {};
      if (!d.connected) {
        if (pill) {
          if (d.disabled) {
            pill.textContent = 'Drive Sync Off (Settings)';
            pill.style.background = '#fffbeb';
            pill.style.borderColor = '#fde68a';
            pill.style.color = '#92400e';
          } else {
            pill.textContent = 'Drive Disconnected';
            pill.style.background = '#fef2f2';
            pill.style.borderColor = '#fecaca';
            pill.style.color = '#b91c1c';
          }
        }
        el('drv-stat-used').textContent = '—';
        el('drv-stat-drive').textContent = '—';
        el('drv-stat-trash').textContent = '—';
        el('drv-stat-free').textContent = '—';
        el('drv-quota-label').textContent = d.error || 'Not connected';
        el('drv-quota-bar').style.width = '0%';
        if (d.disabled) {
          say(d.error || DRIVE_OFF_MSG, 'warn', { key: 'drive-sync-off' });
        }
        return;
      }

      var userLabel = (d.user && (d.user.emailAddress || d.user.displayName)) || 'Google Drive Connected';
      if (pill) {
        pill.textContent = userLabel;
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
      if (pill) pill.textContent = isDriveDisabledErr(_) ? 'Drive Sync Off (Settings)' : 'Drive Error';
      toastDriveErr('Unable to load Google Drive storage info right now', _);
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
    clearNode(wrap);

    if (!state.assignments.length) {
      var empty = document.createElement('div');
      empty.style.cssText = 'color:var(--tmu);font-size:13px;';
      empty.textContent = 'No assignments found.';
      wrap.appendChild(empty);
      return;
    }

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
      fSpan.textContent = a.folderName ? (a.folderName + (a.accessible ? '' : ' (trashed)')) : (a.effectiveId ? 'Folder not accessible' : 'No folder assigned');
      folderLine.appendChild(fSpan);

      var actions = document.createElement('div');
      actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:2px;';

      if (a.effectiveId) {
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
      if (wrap) wrap.textContent = 'Failed to load folder assignments.';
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
      if (list) list.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(5) : 'Loading…';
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
      var errList = el('drv-files-list');
      if (errList) {
        errList.textContent = isDriveDisabledErr(_)
          ? ((_ && _.data && _.data.error) || DRIVE_OFF_MSG)
          : 'Unable to load this Google Drive folder. Please try again.';
      }
      toastDriveErr('Unable to load this Google Drive folder', _);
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

  function bindOnce() {
    if (state.initialized) return;
    state.initialized = true;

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
      this.refreshAll();
    },
    refreshAll: function () {
      loadStorage();
      loadAssignments();
      loadFolder(state.folderId);
    },
    toggleTrashView: function () {
      state.trashedOnly = !state.trashedOnly;
      state.q = '';
      var btn = el('drv-trash-toggle-btn');
      if (btn) btn.textContent = state.trashedOnly ? 'Back to Drive' : 'View Trash';
      loadFolder(state.folderId);
    },
    openCreateFolderModal: function () {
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
