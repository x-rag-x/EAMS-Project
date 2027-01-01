/**
 * bulk.boot.js
 * Controller for the Bulk imports page: loads capabilities, picks the role and first view,
 * renders, routes (/bulk, /bulk/chat/<code>, /bulk/window, /bulk/mail, /bulk/new, /bulk/restore),
 * delegates every click/input/key (no inline handlers), and keeps the open chat live over SSE.
 */
(function (root) {
  'use strict';
  var B = root.Bulk;
  var store = B.store;
  var S = store.S;
  var api = B.api;
  var util = B.util;
  var esc = util.esc;

  // ── action registry (defined in bulk.store.js) ──
  var actions = B.actions;

  // ── toast (unified dbToast) ──
  B.toast = function (msg, type) {
    if (typeof window.dbToast === 'function') {
      window.dbToast(msg, type || 'info');
    }
  };

  // ── busy buttons: disabled + spinner + Busy/Done label while the request runs ──
  function showError(el, err) {
    var msg = (err && err.message) || 'Something went wrong. Please try again.';
    var box = el && el.closest ? el.closest('.card, .sect, .dlg, .pane, .dock, .home, .page-in, .catch') : null;
    var line = box ? box.querySelector('.errline') : null;
    if (line) {
      line.textContent = msg;
      line.hidden = false;
    }
  }
  B.showError = showError;

  var BULK_ERRORS = {
    'open-chat': 'Couldn’t open the import. Please try again in a moment.',
    'approve-initial': 'We couldn’t approve the import just now. Give it another try.',
    'stop': 'Stopping the check didn’t work. Wait a few seconds and try again.',
    'composer-send': 'Something went wrong while sending your message. Please try again.',
    'win-create': 'Something went wrong while opening the upload window. Check your connection and try again.',
    'pane-approve': 'Approving this row didn’t work. Wait a few seconds and try again.',
    'retry': 'Couldn’t retry the check. Give it another try.',
    'replace-file': 'We couldn’t upload the corrected file just now. Check it and try again.',
    'finalize': 'Finalizing the import didn’t work. Try again, or reload the page if it keeps happening.',
    'send-all-back': 'Couldn’t send the import back. Wait a few seconds and try again.',
    'pane-approve-picked': 'Unable to approve the selected rows right now. Please try again in a moment.',
    'mail-day': 'Couldn’t schedule the emails. Wait a few seconds and try again.',
    'mail-now': 'Sending the emails didn’t work. Check your connection and try again.',
    'mail-keep': 'Something went wrong while keeping the emails waiting. Please try again in a moment.',
    'mq-send-all': 'We couldn’t send the emails just now. Give it another try.',
    'mq-send': 'Something went wrong while sending the emails. Wait a few seconds and try again.',
    'mq-unschedule': 'We couldn’t cancel the schedule just now. Check your connection and try again.',
    'mq-schedule': 'Scheduling the emails didn’t work. Please try again.',
    'mq-finalize': 'The emails weren’t scheduled. Please try again in a moment.',
    'share-add': 'Something went wrong while sharing the import. Give it another try.',
    'share-perm': 'Something went wrong while changing this person’s access. Try again, or reload the page if it keeps happening.',
    'share-remove': 'Removing this person didn’t work. Please try again in a moment.',
    'share-split': 'Splitting the rows between the helpers didn’t work. Please try again in a moment.',
    'win-close': 'The upload window wasn’t updated. Give it another try.',
    'win-save-close': 'Something went wrong while updating the upload window. Wait a few seconds and try again.',
    'win-dept': 'Unable to update the upload window right now. Try again, or reload the page if it keeps happening.',
    'win-remind-all': 'Sending the reminder didn’t work. Give it another try.',
    'win-remind': 'We couldn’t send the reminder just now. Check your connection and try again.',
    'start-type': 'The import wasn’t started. Wait a few seconds and try again.',
    'rv-unfix': 'Something went wrong while changing the suggested fix. Try again, or reload the page if it keeps happening.',
    'rv-fix': 'Unable to change the suggested fix right now. Check your connection and try again.',
    'rv-skip': 'Unable to update this row right now. Try again, or reload the page if it keeps happening.',
    'rv-unskip': 'We couldn’t update this row just now. Please try again.',
    'rescan': 'Checking the file again didn’t work. Wait a few seconds and try again.',
    'send-sudo': 'Couldn’t send the import to the Sudo Admin. Wait a few seconds and try again.',
    'rs-inspect': 'Something went wrong while reading the backup file. Check it and try again.',
    'rs-plan': 'Unable to check the restore plan right now. Please try again.',
    'rs-fix': 'Couldn’t check the restore plan. Give it another try.',
    'rs-dry': 'We couldn’t check the restore plan just now. Wait a few seconds and try again.',
    'rs-run': 'Restoring the data didn’t work. Try again, or reload the page if it keeps happening.',
    'rs-undo': 'The restore wasn’t undone. Check your connection and try again.',
    'verify-all': 'Something went wrong while approving the remaining rows. Please try again.',
    'withdraw': 'Unable to withdraw the import right now. Please try again in a moment.'
  };

  B.busy = function (el, fn) {
    if (el && el.getAttribute && el.getAttribute('aria-busy') === 'true') return Promise.resolve();
    var old = null;
    var hasText = false;
    var failed = false;
    var busyLabel = (el && el.getAttribute && el.getAttribute('data-busy')) || 'Working…';
    var doneLabel = (el && el.getAttribute && el.getAttribute('data-done')) || 'Done';
    if (el && el.setAttribute) {
      el.setAttribute('aria-busy', 'true');
      el.disabled = true;
      el.classList.add('is-busy');
      old = el.innerHTML;
      hasText = Boolean((el.textContent || '').trim());
      if (hasText) {
        var sp = document.createElement('div');
        sp.className = 'db-spin';
        sp.setAttribute('aria-hidden', 'true');
        el.textContent = ' ' + busyLabel;
        el.insertBefore(sp, el.firstChild);
      } else {
        el.insertAdjacentHTML('afterbegin', '<div class="db-spin" aria-hidden="true"></div>');
      }
      var box = el.closest ? el.closest('.card, .sect, .dlg, .pane, .dock, .home, .page-in, .catch') : null;
      var line = box ? box.querySelector('.errline') : null;
      if (line) line.hidden = true;
    }
    var settled = false;
    var watchdog = setTimeout(function () {
      if (settled) return;
      settled = true;
      if (el && el.isConnected) {
        el.removeAttribute('aria-busy');
        el.classList.remove('is-busy');
        el.disabled = false;
        if (old !== null) el.innerHTML = old;
      }
      if (typeof window.dbToast === 'function') {
        window.dbToast('This request is taking too long. Please try again.', 'error');
      }
    }, 30000);
    return Promise.resolve().then(fn).catch(function (err) {
      if (settled) return;
      failed = true;
      showError(el, err);
      var key = (el && el.getAttribute && el.getAttribute('data-act')) || (el && el.id) || '';
      if (typeof window.dbToast === 'function') {
        window.dbToast(BULK_ERRORS[key] || 'Something went wrong. Please try again in a moment.', 'error');
      }
    }).then(function () {
      clearTimeout(watchdog);
      if (settled) return;
      settled = true;
      if (el && el.isConnected) {
        el.removeAttribute('aria-busy');
        el.classList.remove('is-busy');
        if (!failed) {
          el.classList.add('is-done');
          if (hasText) el.textContent = doneLabel;
          setTimeout(function () {
            if (el && el.isConnected) {
              el.classList.remove('is-done');
              el.disabled = false;
              if (old !== null) el.innerHTML = old;
            }
          }, 700);
        } else {
          el.disabled = false;
          if (old !== null) el.innerHTML = old;
        }
      }
    });
  };

  // ── rendering ──
  function captureFocus() {
    var a = document.activeElement;
    if (!a || !a.id || !document.getElementById('bulk-app').contains(a)) return null;
    var k = { id: a.id };
    try { k.s = a.selectionStart; k.e = a.selectionEnd; } catch (_) {}
    return k;
  }
  function restoreFocus(k) {
    if (!k) return;
    var el = document.getElementById(k.id);
    if (!el || el === document.activeElement) return;
    el.focus({ preventScroll: true });
    try { if (k.s !== undefined && k.s !== null) el.setSelectionRange(k.s, k.e); } catch (_) {}
  }
  var SCROLLERS = ['.scroll', '.plist', '.list', '.ctree', '.page', '.ed', '.chl'];
  function captureScrolls() {
    var out = {};
    SCROLLERS.forEach(function (sel) { var el = document.querySelector('#bulk-app ' + sel); if (el) out[sel] = el.scrollTop; });
    return out;
  }
  function restoreScrolls(s) {
    Object.keys(s).forEach(function (sel) { var el = document.querySelector('#bulk-app ' + sel); if (el) el.scrollTop = s[sel]; });
  }
  function applyWidths() {
    document.querySelectorAll('#bulk-app [data-w]').forEach(function (el) { el.style.width = el.getAttribute('data-w'); });
  }

  function renderMain() {
    var reopen = S.sbOff ? '<button class="ib reopen" type="button" aria-label="Show sidebar" data-act="sb-show">' + B.ic('sidebar') + '</button>' : '';
    switch (S.view) {
      case 'loading': return window.MusterSkeleton ? window.MusterSkeleton.page(4, 5) : '<div class="loadp" role="status"><span class="spin" aria-hidden="true"></span>Loading Bulk imports…</div>';
      case 'noaccess': return reopen + '<div class="noacc">' + B.ic('lock', 'l') + '<b>You don’t have access to Bulk imports.</b><span>Class advisors get access when the Sudo Admin turns it on for their department. Staff see an import once someone shares it with them.</span></div>';
      case 'home': return reopen + B.home.render(S);
      case 'new': return reopen + B.home.renderNew(S);
      case 'conv': return reopen + B.transcript.render(S);
      case 'window': return reopen + B.windowPage.render(S);
      case 'mail': return reopen + B.mailq.render(S);
      case 'restore': return reopen + B.restore.render(S);
      default: return reopen;
    }
  }

  function nodeKeyOf(n) {
    return n && n.nodeType === 1 ? (n.getAttribute('data-key') || n.id || undefined) : undefined;
  }

  function morph(el, html) {
    if (!el) return;
    if (typeof root.morphdom !== 'function') { el.innerHTML = html; return; }
    var next = el.cloneNode(false);
    next.innerHTML = html;
    root.morphdom(el, next, {
      getNodeKey: nodeKeyOf,
      onBeforeElUpdated: function (from, to) {
        if (from.hasAttribute && from.hasAttribute('data-w') && to.hasAttribute && to.hasAttribute('data-w')) {
          to.style.width = from.style.width;
        }
        if (from === document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(from.tagName) &&
          from.disabled === to.disabled && nodeKeyOf(from) === nodeKeyOf(to)) {
          return false;
        }
        return true;
      }
    });
  }

  B.render = function () {
    var app = document.getElementById('bulk-app');
    if (!app) return;
    var keep = captureFocus();
    var scrolls = captureScrolls();
    if (app.classList.contains('sb-off') !== Boolean(S.sbOff)) {
      window.MusterSidebar.glide(function () { app.classList.toggle('sb-off', Boolean(S.sbOff)); });
    }
    morph(document.getElementById('sb-dyn'), S.view === 'loading' ? '' : B.sidebar.render(S));
    morph(document.getElementById('bulk-main'), renderMain());
    morph(document.getElementById('share-dialog'), (S.shareOpen && S.chat && S.chat.batch) ? B.share.render(S) : '');
    morph(document.getElementById('rows-dialog'), (S.pane.open && S.chat && S.chat.batch) ? B.pane.render(S) : '');
    applyWidths();
    restoreScrolls(scrolls);
    restoreFocus(keep);
    if (B.afterRender) B.afterRender();
  };

  // ── data ──
  function loadBatches() {
    return api.getBatches({ limit: 100 }).then(function (res) {
      S.batches = res.batches || [];
      S.batchesLoaded = true;
      store.render();
    }).catch(function (err) {
      S.batchesLoaded = true;
      S.batchesError = err.message;
      store.render();
    });
  }
  B.loadBatches = loadBatches;

  function loadCaps() {
    return api.getCapabilities().then(function (caps) {
      S.caps = caps;
      S.role = caps.role || null;
      S.mailEnabled = caps.mailEnabled !== false;
      S.window = caps.window || null;
      return caps;
    });
  }
  B.loadCaps = loadCaps;

  // ── one chat ──
  var stopStream = null;
  var rowsTimer = null;

  function activeRowCount(rows) {
    return (rows || []).filter(function (r) { return !r.returned; }).length;
  }

  function loadRows() {
    var c = S.chat;
    if (!c) return Promise.resolve();
    var id = c.id;
    return api.getRows(id, { limit: 1000 }).then(function (res) {
      if (!S.chat || S.chat.id !== id) return;
      S.chat.rows = res.rows || [];
      S.chat.counts = res.counts || null;
      store.render();
    }).catch(function () {});
  }
  B.loadRows = loadRows;

  function loadChanges() {
    var c = S.chat;
    if (!c) return Promise.resolve();
    var id = c.id;
    return api.getChanges(id).then(function (res) {
      if (!S.chat || S.chat.id !== id) return;
      S.chat.changes = { newRows: res.newRows || [], edits: res.edits || [], skipped: res.skipped || [], returned: res.returned || [] };
      store.render();
    }).catch(function () {});
  }

  function needsRows(b) {
    return ['pending_sudo_initial', 'sudo_initial_approved', 'verifying', 'verified_all', 'pending_final_approval', 'committing', 'committed'].indexOf(b.status) >= 0;
  }
  function needsChanges(b) {
    return ['verified_all', 'pending_final_approval', 'committing', 'committed'].indexOf(b.status) >= 0;
  }

  function refreshBatch() {
    var c = S.chat;
    if (!c) return Promise.resolve();
    var id = c.id;
    return api.getBatch(id).then(function (res) {
      if (!S.chat || S.chat.id !== id) return;
      var before = S.chat.batch ? S.chat.batch.status : null;
      S.chat.batch = res.batch;
      store.render();
      if (needsRows(res.batch)) loadRows();
      if (needsChanges(res.batch) && (before !== res.batch.status || !S.chat.changes)) loadChanges();
      if (before && before !== res.batch.status) loadBatches();
    }).catch(function (err) {
      if (S.chat && S.chat.id === id) { S.chat.error = err.message; store.render(); }
    });
  }
  B.refreshBatch = refreshBatch;

  function markSeen() {
    var c = S.chat;
    if (!c || !c.lastSeq) return;
    api.seen(c.id, c.lastSeq).catch(function () {});
    var item = S.batches.find(function (x) { return String(x._id) === String(c.id); });
    if (item) item.hasUnread = false;
  }

  function appendMessages(list) {
    var c = S.chat;
    if (!c) return;
    var seen = {};
    c.messages.forEach(function (m) { seen[m.seq] = true; });
    (list || []).forEach(function (m) {
      if (m && !seen[m.seq]) { c.messages.push(m); seen[m.seq] = true; }
    });
    c.messages.sort(function (a, b) { return a.seq - b.seq; });
    c.lastSeq = c.messages.length ? c.messages[c.messages.length - 1].seq : c.lastSeq;
  }

  function onStreamEvent(ev) {
    var c = S.chat;
    if (!c || !ev) return;
    var d = ev.data || {};
    if (ev.type === 'message' && d && d.seq) {
      appendMessages([d]);
      markSeen();
      store.render();
      if (d.kind === 'event' || d.kind === 'card') refreshBatch();
    } else if (ev.type === 'status') {
      refreshBatch();
    } else if (ev.type === 'progress' && c.batch) {
      c.batch.progress = Object.assign({}, c.batch.progress || {}, d);
      store.render();
    } else if (ev.type === 'row') {
      clearTimeout(rowsTimer);
      rowsTimer = setTimeout(function () { refreshBatch(); }, 400);
    } else if (ev.type === 'share' && c.batch) {
      c.batch.shares = d.shares || c.batch.shares;
      c.batch.assignments = d.assignments || c.batch.assignments;
      store.render();
      loadRows();
    } else if (ev.type === 'mail') {
      refreshBatch();
    } else if (ev.type === 'snapshot' && d.lastSeq && d.lastSeq > (c.lastSeq || 0)) {
      api.getMessages(c.id, c.lastSeq).then(function (res) { appendMessages(res.messages); markSeen(); store.render(); }).catch(function () {});
    }
  }

  function openChat(id, opts) {
    opts = opts || {};
    if (!id) return;
    if (stopStream) { try { stopStream(); } catch (_) {} stopStream = null; }
    store.resetChatUi();
    S.view = 'conv';
    S.activeChatId = String(id);
    S.chat = { id: String(id), batch: null, messages: [], lastSeq: 0, rows: null, counts: null, changes: null, catchup: null, loading: true, error: null };
    store.render();
    if (!opts.noRoute) routeChat(id, opts.replace);

    // Catch-up must be read before the chat is marked seen.
    Promise.all([api.getBatch(id), api.getMessages(id, 0), api.catchup(id).catch(function () { return null; })]).then(function (r) {
      if (!S.chat || S.chat.id !== String(id)) return;
      S.chat.batch = r[0].batch;
      S.chat.loading = false;
      appendMessages(r[1].messages || []);
      S.chat.lastSeq = Math.max(S.chat.lastSeq || 0, r[1].lastSeq || 0);
      S.chat.catchup = r[2] && r[2].items && r[2].items.length ? r[2] : null;
      store.render();
      markSeen();
      if (needsRows(S.chat.batch)) loadRows();
      if (needsChanges(S.chat.batch)) loadChanges();
      var ctrl = new AbortController();
      api.stream(id, onStreamEvent, ctrl.signal);
      stopStream = function () { ctrl.abort(); };
      if (opts.pane) B.pane.open(opts.pane);
    }).catch(function (err) {
      if (!S.chat || S.chat.id !== String(id)) return;
      S.chat.loading = false;
      S.chat.error = err.message || 'This import could not be opened.';
      store.render();
    });
  }
  B.openChat = openChat;

  function leaveChat() {
    if (stopStream) { try { stopStream(); } catch (_) {} stopStream = null; }
    S.chat = null;
    S.activeChatId = null;
    store.resetChatUi();
  }

  // ── views ──
  function show(view, opts) {
    opts = opts || {};
    if (view !== 'conv') leaveChat();
    S.view = view;
    store.render();
    if (view === 'home' && S.role === 'sudo') B.home.loadOverview();
    if (view === 'window') B.windowPage.load();
    if (view === 'mail') B.mailq.load();
    if (view === 'restore') B.restore.load();
    if (!opts.noRoute) routeTab(view);
  }
  B.show = show;

  // ── addresses (URL plan): /bulk, /bulk/chat/<code>, /bulk/window, /bulk/mail, /bulk/new, /bulk/restore ──
  var TAB_OF = { home: 'chat', window: 'window', mail: 'mail', new: 'new', restore: 'restore' };
  function routeTab(view) {
    var R = root.MusterRouter;
    if (!R || !R.now()) return;
    R.go({ tab: TAB_OF[view] || 'chat' }, { push: true });
  }
  function routeChat(batchId, replace) {
    var R = root.MusterRouter;
    if (!R || !R.now()) return;
    var how = replace ? { replace: true } : { push: true };
    root.apiCall('POST', '/links', { kind: 'chat', ref: String(batchId) }).then(function (res) {
      var code = res && res.data && res.data.code;
      if (code) R.go({ tab: 'chat', record: code }, how);
    }).catch(function () { /* the chat stays open; only its address is missing */ });
  }

  function firstView() {
    if (!S.role) return 'noaccess';
    return 'home';
  }

  function showTabFromAddress(tab, sub, p) {
    if (tab === 'restore') { show('restore', { noRoute: true }); return; }
    if (tab === 'window' && S.role === 'sudo') { show('window', { noRoute: true }); return; }
    if (tab === 'mail' && S.role === 'sudo') { show('mail', { noRoute: true }); return; }
    if (tab === 'new' && (S.role === 'sudo' || S.role === 'admin')) { show('new', { noRoute: true }); return; }
    if (p && p.record) {
      root.apiCall('GET', '/links/' + encodeURIComponent(p.record)).then(function (res) {
        var link = res && res.data;
        if (link && link.kind === 'chat') openChat(link.ref, { noRoute: true });
        else { B.toast('That import is not available.'); show(firstView(), { noRoute: true }); }
      }).catch(function () { B.toast('That import is not available.'); show(firstView(), { noRoute: true }); });
      return;
    }
    if (p && p.query && p.query.chat) { openChat(p.query.chat, { replace: true }); return; }
    show(firstView(), { noRoute: true });
  }

  // ── delegated events ──
  function dispatch(attr, ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[' + attr + ']') : null;
    if (!el || !document.getElementById('bulk-app').contains(el)) return false;
    var name = el.getAttribute(attr);
    var fn = actions[name];
    if (!fn) return false;
    if (el.tagName === 'A' && attr === 'data-act') ev.preventDefault();
    fn(el, ev);
    return true;
  }

  function wireEvents() {
    var app = document.getElementById('bulk-app');
    app.addEventListener('click', function (ev) { dispatch('data-act', ev); });
    app.addEventListener('input', function (ev) { dispatch('data-in', ev); });
    app.addEventListener('change', function (ev) { dispatch('data-ch', ev); });
    document.addEventListener('keydown', function (ev) {
      var t = ev.target;
      if (ev.key === 'Escape') {
        if (S.shareOpen) { store.set({ shareOpen: false }); ev.preventDefault(); return; }
        if (S.pane.open) { B.pane.close(); ev.preventDefault(); return; }
      }
      if (ev.key === 'Enter' && !ev.shiftKey && t) {
        if (t.id === 'composer-input') { ev.preventDefault(); actions['send'](document.getElementById('composer-send'), ev); return; }
        if (t.id === 'share-q') { ev.preventDefault(); return; }
        // Row editor: Enter means "Approve & next"
        if (t.closest && t.closest('.pane .ed') && t.tagName !== 'TEXTAREA' && t.tagName !== 'BUTTON' && t.tagName !== 'SELECT') {
          ev.preventDefault();
          var btn = document.getElementById('pane-approve');
          if (btn && !btn.disabled) actions['pane-approve'](btn, ev);
          return;
        }
        // role="button" rows
        if (t.getAttribute && t.getAttribute('role') === 'button' && t.hasAttribute('data-act')) { ev.preventDefault(); dispatch('data-act', ev); }
      }
      if (ev.key === ' ' && t && t.getAttribute && t.getAttribute('role') === 'button' && t.hasAttribute('data-act')) { ev.preventDefault(); dispatch('data-act', ev); }
    });
    document.getElementById('share-dialog').addEventListener('click', function (ev) {
      if (ev.target && ev.target.classList && ev.target.classList.contains('modal')) store.set({ shareOpen: false });
    });
    var rowsDlg = document.getElementById('rows-dialog');
    if (rowsDlg) {
      rowsDlg.addEventListener('click', function (ev) {
        if (ev.target && ev.target.classList && ev.target.classList.contains('modal')) B.pane.close();
      });
    }
    // The dialog lives outside #bulk-app's main, but inside it in the DOM: events already bubble to app.
    document.getElementById('bulk-file').addEventListener('change', function (ev) {
      var f = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (f) store.setUi({ attached: f });
    });

    function hasDragFiles(ev) {
      var dt = ev.dataTransfer;
      return Boolean(dt && dt.types && Array.prototype.indexOf.call(dt.types, 'Files') >= 0);
    }
    function dropZoneOf(ev) {
      var t = ev.target;
      if (!t || !t.closest) return null;
      var zone = t.closest('.dock') || t.closest('.comp');
      if (!zone) return null;
      var comp = zone.classList.contains('comp') ? zone : zone.querySelector('.comp');
      return comp ? { zone: zone, comp: comp } : null;
    }
    function clearDropHighlight() {
      app.querySelectorAll('.comp.drop').forEach(function (el) { el.classList.remove('drop'); });
    }
    app.addEventListener('dragenter', function (ev) {
      if (!hasDragFiles(ev)) return;
      var hit = dropZoneOf(ev);
      if (!hit) return;
      ev.preventDefault();
      if (hit.comp.getAttribute('data-drop-attach') === '1') hit.comp.classList.add('drop');
    });
    app.addEventListener('dragover', function (ev) {
      if (!hasDragFiles(ev)) return;
      var hit = dropZoneOf(ev);
      if (!hit) { clearDropHighlight(); return; }
      ev.preventDefault();
      if (hit.comp.getAttribute('data-drop-attach') === '1') {
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
        hit.comp.classList.add('drop');
      } else {
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'none';
        hit.comp.classList.remove('drop');
      }
    });
    app.addEventListener('dragleave', function (ev) {
      var hit = dropZoneOf(ev);
      if (!hit) return;
      if (!ev.relatedTarget || !hit.zone.contains(ev.relatedTarget)) {
        hit.comp.classList.remove('drop');
      }
    });
    app.addEventListener('drop', function (ev) {
      if (!hasDragFiles(ev)) return;
      var hit = dropZoneOf(ev);
      clearDropHighlight();
      if (!hit) return;
      ev.preventDefault();
      if (hit.comp.getAttribute('data-drop-attach') !== '1') {
        B.toast('You cannot attach a file at this stage.');
        return;
      }
      var files = ev.dataTransfer && ev.dataTransfer.files;
      var f = files && files[0];
      if (!f) return;
      if (!/\.(xlsx|csv)$/i.test(f.name || '')) {
        B.toast('Please drop an .xlsx or .csv spreadsheet.');
        return;
      }
      store.setUi({ attached: f });
    });
    document.addEventListener('dragend', clearDropHighlight);
  }

  // ── shell actions ──
  B.on('sb-hide', function () { store.set({ sbOff: true }); });
  B.on('sb-show', function () { store.set({ sbOff: false }); });
  B.on('go-home', function () { show('home'); });
  B.on('go-new', function () { show(S.role === 'advisor' ? 'home' : 'new'); });
  B.on('go-window', function () { show(S.role === 'sudo' ? 'window' : 'home'); });
  B.on('go-mail', function () { show('mail'); });
  B.on('go-restore', function () { show('restore'); });
  B.on('open-chat', function (el) { openChat(el.getAttribute('data-id')); });
  B.on('search', function (el) { S.q = el.value; store.render(); });
  B.on('flt', function (el) { store.set({ flt: el.getAttribute('data-f') }); });

  // ── boot ──
  function boot() {
    if (root.Guard && typeof root.Guard.isPageHidden === 'function' && root.Guard.isPageHidden('pageBulk')) {
      return;
    }
    wireEvents();
    S.me = (typeof root.getUser === 'function' && root.getUser()) || {};
    loadCaps().then(function () {
      if (!S.role) { show('noaccess', { noRoute: true }); return; }
      return loadBatches().then(function () {
        if (root.MusterRouter) {
          root.MusterRouter.start({ portal: 'bulk', popups: {}, showTab: showTabFromAddress });
        } else {
          show(firstView(), { noRoute: true });
        }
      });
    }).catch(function (_dbErr) {
      S.view = 'noaccess';
      store.render();
      if (typeof window.dbToast === 'function') window.dbToast('Unable to load bulk imports right now', 'error', _dbErr);
    });
    // Keep the chat list fresh (status, unread dots) without a reload.
    setInterval(function () {
      if (document.hidden || !S.role) return;
      loadBatches();
    }, 20000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  B.firstView = firstView;
  B.markSeen = markSeen;
  B.activeRowCount = activeRowCount;
})(window);
