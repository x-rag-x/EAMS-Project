/**
 * bulk.restore.js
 * Restore from backup (Sudo Admin only), 4 steps: Choose a backup · Compare · Plan · Done
 * (PROMPT §4 Restore, screens/restore). Server: /api/system/backups and /api/system/restore/*.
 */
(function (root) {
  'use strict';
  var B = root.Bulk;
  var store = B.store;
  var S = store.S;
  var api = B.api.restore;
  var util = B.util;
  var esc = util.esc;

  var STRATS = {
    overwrite: { l: 'Use the backup', pill: 'Use backup', txt: 'Records that differ take the backup’s values. Records added since are kept.' },
    skip: { l: 'Keep today’s', pill: 'Keep today', txt: 'Records that differ keep today’s values. Only records missing today come back.' },
    clean: { l: 'Wipe & restore', pill: 'Wipe & restore', txt: 'The collection is replaced by the backup. Anything added since is deleted.' }
  };

  function R() {
    if (!S.restore) {
      S.restore = {
        step: 1, backups: null, backupsError: '', selected: null, upOpen: false, file: null, key: '',
        session: null, inspectError: '', cols: {}, open: {}, sel: null, onlyChanged: true,
        diff: null, plan: null, planError: '', dryShown: false, safety: { maintenance: true, notify: true }, typed: '',
        run: null, history: null, sessionId: null, undoArmed: false
      };
    }
    return S.restore;
  }

  function load() {
    var r = R();
    if (S.role !== 'sudo') return;
    api.backups().then(function (res) { r.backups = res.backups || []; store.render(); })
      .catch(function (err) { r.backupsError = err.message; r.backups = []; store.render(); });
    loadHistory();
  }
  function loadHistory() {
    var r = R();
    api.history().then(function (res) { r.history = res.history || []; store.render(); }).catch(function () { r.history = []; store.render(); });
  }

  // ── helpers ──
  function colsOn() {
    var r = R();
    return Object.keys(r.cols).filter(function (k) { return r.cols[k].on; });
  }
  function colByKey(k) {
    var r = R();
    return ((r.session && r.session.collections) || []).find(function (c) { return c.key === k; });
  }
  function planBody() {
    var r = R();
    var out = {};
    colsOn().forEach(function (k) { out[k] = { strategy: r.cols[k].strategy, recordChoices: r.cols[k].recordChoices || {} }; });
    return { collections: out };
  }
  function check(cls, icon, l, d, extra) {
    return '<div class="secr"><span class="st' + (cls ? ' ' + cls : '') + '">' + B.ic(icon, 'xs') + '</span><div><b>' + esc(l) + '</b><span>' + esc(d) + '</span></div>' + (extra || '') + '</div>';
  }
  var ST_ICON = { ok: ['', 'check'], warn: ['fix', 'alert'], bad: ['bad', 'alert'], fail: ['bad', 'alert'] };

  // ── top bar with the 4-step tracker ──
  function top() {
    var r = R();
    var steps = ['Choose a backup', 'Compare', 'Plan', 'Done'];
    var trk = steps.map(function (l, i) {
      var n = i + 1;
      var cls = n === r.step ? 'cur' : n < r.step ? 'done' : '';
      var off = n > r.step || (r.step === 4 && n < 4) || (n >= 2 && !r.session);
      return (i ? '<em></em>' : '') + '<button class="' + cls + '" type="button" data-act="rs-step" data-step="' + n + '"' + (off ? ' disabled' : '') + (n === r.step ? ' aria-current="step"' : '') + '><i>' + n + '</i>' + esc(l) + '</button>';
    }).join('');
    return '<header class="top"><div class="ttl"><span class="tic lg t-grey">' + B.ic('history', 's') + '</span><h1>Restore from backup</h1></div>' +
      '<div class="rtrk">' + trk + '</div><span class="mono mono-faint">' + B.ic('lock', 'xs') + ' Sudo Admin only</span></header>';
  }

  // ── step 1: choose ──
  function step1() {
    var r = R();
    var h = '<div class="rgrid"><div class="sect"><div class="sect-h"><b>Backups</b><small>From Drive, newest first</small><span class="sp"></span>' +
      '<button class="btn ghost sm" type="button" data-act="rs-up-toggle" aria-expanded="' + r.upOpen + '">' + B.ic('upload', 's') + 'Upload a .zip instead</button></div>';
    if (r.upOpen) {
      h += '<div class="cb"><button class="dz" type="button" data-act="rs-pick-file">' + B.ic('archive') + '<b>' + esc(r.file ? r.file.name : 'Choose a Muster backup .zip') + '</b>' +
        '<small>' + esc(r.file ? util.formatBytes(r.file.size) + ' · kept on the server for one hour while you work, then deleted' : 'Kept on the server for one hour while you work, then deleted') + '</small></button></div>';
    }
    h += '<div role="radiogroup" aria-label="Backups">';
    if (r.backups === null) h += (window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<p class="emptyp"><span class="spin" aria-hidden="true"></span> Loading backups…</p>');
    else if (!r.backups.length) h += '<p class="emptyp">' + esc(r.backupsError || 'No backups are listed yet. Upload a backup .zip instead.') + '</p>';
    (r.backups || []).forEach(function (b) {
      var on = r.selected === b.id && !r.file;
      h += '<button class="bk" type="button" role="radio" aria-checked="' + on + '" data-act="rs-pick" data-id="' + esc(b.id) + '"' + (b.fromDrive ? '' : ' disabled') + '><span class="rd"></span>' +
        '<span><b>' + esc(util.when(b.when)) + '</b><small>' + esc(b.kind + ' · by ' + b.by + ' · ' + (b.sizeMB || 0) + ' MB' + (b.note ? ' · ' + b.note : '') + (b.fromDrive ? '' : ' · not in Drive')) + '</small></span>' +
        '<span class="tag' + (b.format === 'all' ? '' : ' old') + '">' + esc(b.format === 'all' ? 'All collections' : b.collections + ' collections') + '</span></button>';
    });
    h += '</div><p class="hintp">Backups made before 27 Nov 2026 aren’t listed. Upload their .zip instead.</p></div>';

    var ses = r.session;
    var integ = ses ? ses.integrity : [
      { key: 'genuine', status: 'pending', label: 'Genuine Muster backup', detail: 'Checked when you compare' },
      { key: 'key', status: 'pending', label: 'Opens with the saved key', detail: 'Checked when you compare' },
      { key: 'unchanged', status: 'pending', label: 'Not changed since it was made', detail: 'Checked when you compare' },
      { key: 'version', status: 'pending', label: 'Same data version as today', detail: 'Checked when you compare' },
      { key: 'all', status: 'pending', label: 'Holds every collection', detail: 'Checked when you compare' }
    ];
    h += '<div class="sect integ"><div class="sect-h"><b>Checked before anything else</b></div><div class="cb"><div class="secl">';
    integ.forEach(function (x) {
      var st = ST_ICON[x.status] || ['pend', 'clock'];
      h += check(st[0], st[1], x.label, x.detail);
    });
    h += '</div><div class="keyin">' + B.ic('key', 's') + '<input id="rs-key" type="text" placeholder="Key from the backup email (optional)" aria-label="Backup key" data-in="rs-key" value="' + esc(r.key) + '" autocomplete="off" spellcheck="false"></div>';
    if (ses) {
      var m = ses.meta || {};
      var sz = m.sizeMB !== undefined && m.sizeMB !== null ? (m.sizeMB + ' MB') : '–';
      h += '<div class="kv">' + [['Made', util.when(m.createdAt)], ['Made by', m.createdBy || '–'], ['Records', String(m.totalDocs || 0)], ['Size', sz]]
        .map(function (k) { return '<span>' + esc(k[0]) + '</span><b>' + esc(k[1]) + '</b>'; }).join('') + '</div>';
    }
    h += '<div class="errline"' + (r.inspectError ? '' : ' hidden') + '>' + esc(r.inspectError) + '</div></div>';
    var can = Boolean(r.file || r.selected);
    h += '<div class="cf"><span class="sp"></span><button class="btn pri" type="button" data-act="rs-inspect"' + (can ? '' : ' disabled') + '>Compare with today' + B.ic('right', 's') + '</button></div></div></div>';
    return h;
  }

  // ── step 2: compare ──
  function step2() {
    var r = R();
    var ses = r.session;
    var cols = ses.collections || [];
    var groups = {};
    cols.forEach(function (c) { (groups[c.group] = groups[c.group] || []).push(c); });
    var order = (ses.groups || Object.keys(groups)).filter(function (g) { return groups[g]; });
    var onN = colsOn().length;
    var h = '<div class="cgrid"><div class="sect"><div class="sect-h"><b>All collections</b><small>' + esc(cols.length + ' · ' + onN + ' picked') + '</small><span class="sp"></span>' +
      '<button class="btn ghost sm" type="button" data-act="rs-only-changed" aria-pressed="' + r.onlyChanged + '"><span>' + (r.onlyChanged ? 'Show all' : 'Only ones that differ') + '</span></button></div>' +
      '<div class="chd"><span class="w18"></span><span class="grow">Collection</span><span class="w70">Backup</span><span class="w64">Differ</span><span class="w96">Plan</span></div><div class="ctree">';
    order.forEach(function (g) {
      var list = groups[g].filter(function (c) { return !r.onlyChanged || c.differ || c.onlyBackup || (r.cols[c.key] && r.cols[c.key].on); });
      if (!list.length) return;
      var open = r.open[g] !== false;
      var pickable = list.filter(function (c) { return c.inBackup !== null; });
      var allOn = pickable.length && pickable.every(function (c) { return r.cols[c.key] && r.cols[c.key].on; });
      var nOn = list.filter(function (c) { return r.cols[c.key] && r.cols[c.key].on; }).length;
      h += '<div class="cgh' + (open ? ' open' : '') + '" role="button" tabindex="0" aria-expanded="' + open + '" data-act="rs-group" data-g="' + esc(g) + '">' +
        '<input type="checkbox" aria-label="' + esc('Select every collection in ' + g) + '" data-act="rs-group-all" data-g="' + esc(g) + '"' + (allOn ? ' checked' : '') + (pickable.length ? '' : ' disabled') + '>' +
        B.ic('right', 's', 'chev') + '<span><b>' + esc(g) + '</b> <small>' + list.length + '</small></span><small>' + (nOn ? nOn + ' picked' : '') + '</small></div>';
      if (!open) return;
      list.forEach(function (c) {
        var st = r.cols[c.key] || {};
        var inB = c.inBackup !== null;
        var plan = !inB ? 'Leave as is' : st.on ? STRATS[st.strategy].pill : 'Leave as is';
        h += '<div class="cr' + (r.sel === c.key ? ' sel' : '') + '" role="button" tabindex="0" data-act="rs-sel" data-k="' + esc(c.key) + '">' +
          '<input type="checkbox" aria-label="' + esc('Restore ' + c.label) + '" data-act="rs-col" data-k="' + esc(c.key) + '"' + (st.on ? ' checked' : '') + (inB ? '' : ' disabled') + '>' +
          '<span>' + esc(c.label) + '</span><span class="num">' + esc(inB ? c.inBackup : '–') + '</span>' +
          '<span class="chg' + (c.differ ? '' : ' z') + '">' + esc(c.differ === null ? '?' : (c.differ || 0)) + '</span>' +
          '<span class="sl' + (st.on ? ' ' + ({ overwrite: 'merge', skip: 'keep', clean: 'wipe' })[st.strategy] : '') + '">' + esc(plan) + '</span></div>';
      });
    });
    h += '</div></div>';

    // right: selected collection
    var c = r.sel ? colByKey(r.sel) : null;
    if (!c) {
      h += '<div class="sect"><p class="emptyp">Pick a collection on the left to see what differs.</p></div></div>';
    } else {
      var st = r.cols[c.key] || { on: false, strategy: 'overwrite', recordChoices: {} };
      var d = r.diff && r.diff.key === c.key ? r.diff : null;
      h += '<div class="sect"><div class="sect-h"><b>' + esc(c.label) + '</b><small class="mono">' + esc(c.key) + '</small><span class="sp"></span>' +
        (c.inBackup !== null ? '<label class="tg"><input type="checkbox" data-act="rs-col" data-k="' + esc(c.key) + '"' + (st.on ? ' checked' : '') + '>Restore it</label>' : '<span class="hintr">Not in this backup</span>') + '</div><div class="cb">' +
        '<div class="dstat"><div><b>' + esc(c.inBackup === null ? '–' : c.inBackup) + '</b><span>in the backup</span></div><div class="bl"><b>' + esc(c.today) + '</b><span>in Muster today</span></div>' +
        '<div class="a"><b>' + esc(c.differ === null ? '?' : c.differ) + '</b><span>differ</span></div><div class="g"><b>' + esc(c.onlyToday === null ? '?' : c.onlyToday) + '</b><span>added since</span></div></div>';
      if (c.inBackup !== null) {
        h += '<div class="lblsm">When a record differs</div><div class="seg" role="group" aria-label="Plan for this collection">' + ['overwrite', 'skip', 'clean'].map(function (k) {
          return '<button class="' + (k === 'clean' ? 'dg' : '') + '" type="button" aria-pressed="' + (st.strategy === k) + '" data-act="rs-strat" data-k="' + esc(c.key) + '" data-s="' + k + '">' + esc(STRATS[k].l) + '</button>';
        }).join('') + '</div><p class="hintp">' + esc(STRATS[st.strategy].txt) + '</p>';
      }
      if (d && d.data && d.data.addedSince && d.data.addedSince.count) {
        var a = d.data.addedSince;
        h += '<div class="inf amb">' + B.ic('info', 's') + '<span>' + esc(util.plural(a.count, 'record was', 'records were') + ' added since the backup' + (a.newest ? ' (newest ' + util.when(a.newest) + ')' : '') + (a.sample.length ? ', e.g. ' + a.sample.join(', ') : '') + '. “Wipe & restore” deletes them.') + '</span></div>';
      }
      if (!c.compared && c.inBackup !== null) h += '<p class="hintp">This collection is too large to compare record by record. Counts only.</p>';
      if (d && d.loading) h += (window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<p class="emptyp"><span class="spin" aria-hidden="true"></span> Loading the records that differ…</p>');
      if (d && d.data && d.data.records && d.data.records.length) {
        var rd = d.rd || 0;
        var rec = d.data.records[rd] || d.data.records[0];
        var choice = (st.recordChoices || {})[rec.docKey] || 'plan';
        h += '<div class="drh"><b>Records that differ</b><small>' + esc(d.data.differ > d.data.records.length ? 'showing ' + d.data.records.length + ' of ' + d.data.differ : '') + '</small></div><div class="dgrid"><div>';
        d.data.records.forEach(function (x, i) {
          var ch = (st.recordChoices || {})[x.docKey];
          h += '<button class="drec' + (i === rd ? ' sel' : '') + '" type="button" data-act="rs-rec" data-i="' + i + '"><span><b>' + esc(x.name) + '</b><small>' + esc(x.updatedAt ? 'changed ' + util.when(x.updatedAt) : '') + '</small></span>' +
            '<span class="pick">' + esc(ch === 'today' ? 'Today’s' : ch === 'backup' ? 'Backup’s' : 'Plan') + '</span></button>';
        });
        h += '</div><div><div class="drt"><b>' + esc(rec.name) + '</b><span class="mono mono-faint">' + esc(rec.docKey) + '</span></div>' +
          '<div class="dtab"><div class="dh"><span>Field</span><span>Today</span><span>Backup</span></div>' + rec.fields.map(function (f) {
            return '<div class="dr"><span>' + esc(f.field) + '</span><span class="t">' + esc(f.today) + '</span><span class="b">' + esc(f.backup) + '</span></div>';
          }).join('') + '</div><div class="seg mt10" role="group" aria-label="Choose for this record">' + [['plan', 'Plan'], ['today', 'Today’s'], ['backup', 'Backup’s']].map(function (o) {
            return '<button type="button" aria-pressed="' + (choice === o[0]) + '" data-act="rs-rec-choice" data-k="' + esc(c.key) + '" data-doc="' + esc(rec.docKey) + '" data-v="' + o[0] + '">' + esc(o[1]) + '</button>';
          }).join('') + '</div></div></div>';
      } else if (d && d.data && !d.loading && c.differ === 0) {
        h += '<p class="hintp">No record differs from today.</p>';
      }
      h += '</div></div></div>';
    }
    var t = { back: 0, changed: 0, removed: 0 };
    colsOn().forEach(function (k) {
      var x = colByKey(k);
      if (x) {
        t.back += x.onlyBackup || 0;
        t.changed += x.differ || 0;
        if (r.cols[k] && r.cols[k].strategy === 'clean') {
          t.removed += x.onlyToday || 0;
        }
      }
    });
    h += '<div class="sect mt16"><div class="cf flat"><span><b>' + esc(util.plural(onN, 'collection') + ' · ' + t.back + ' back · ' + t.changed + ' changed · ' + t.removed + ' removed') + '</b></span><span class="sp"></span>' +
      '<button class="btn ghost" type="button" data-act="rs-step" data-step="1">' + B.ic('left', 's') + 'Backups</button>' +
      '<button class="btn pri" type="button" data-act="rs-plan"' + (onN ? '' : ' disabled') + '>Check the plan' + B.ic('right', 's') + '</button></div><div class="errline"' + (r.planError ? '' : ' hidden') + '>' + esc(r.planError) + '</div></div>';
    return h;
  }

  // ── step 3: plan ──
  function step3() {
    var r = R();
    var p = r.plan || { checks: [], dryRun: null };
    var dr = p.dryRun;
    var h = '<div class="rgrid wide"><div class="col16"><div class="sect"><div class="sect-h"><b>Checks</b><small>' + esc(util.plural(colsOn().length, 'collection')) + '</small></div><div class="cb chk2">';
    p.checks.forEach(function (x) {
      var st = ST_ICON[x.status] || ST_ICON.ok;
      h += '<div class="ck"><span class="st ' + (x.status === 'warn' ? 'warn' : x.status === 'bad' ? 'bad' : '') + '">' + B.ic(st[1], 'xs') + '</span><div><b>' + esc(x.label) + '</b><span>' + esc(x.detail) + '</span></div>' +
        (x.fix ? '<button class="btn sec sm" type="button" data-act="rs-fix" data-k="' + esc(x.fix) + '">' + esc(x.fixLabel) + '</button>' : '') + '</div>';
    });
    h += '</div></div><div class="sect"><div class="sect-h"><b>Safety</b></div><div class="cb">' +
      opt('Take a safety snapshot first', 'Always on. Undo puts it back for 24 hours.', true, true, '') +
      opt('Pause sign-ins and edits while restoring', 'Only Sudo Admins can change anything until it finishes.', r.safety.maintenance, false, 'maintenance') +
      opt('Email the report to Sudo Admins', 'Who, what, when and the totals.', r.safety.notify, false, 'notify') +
      '</div></div></div>';
    h += '<div class="sect"><div class="sect-h"><b>Dry run</b><small>Nothing is written</small></div><div class="cb">';
    if (!r.dryShown || !dr) {
      h += '<p class="hintp">Simulate the restore first. You’ll see exactly what would be added, changed and removed.</p><button class="btn sec" type="button" data-act="rs-dry">' + B.ic('flask', 's') + 'Run a dry run</button>';
    } else {
      h += '<div class="dstat two">' + [['g', dr.totals.back, 'records back'], ['a', dr.totals.changed, 'changed'], [dr.totals.removed ? 'r' : '', dr.totals.removed, 'removed'], ['', dr.totals.skipped, 'skipped']]
        .map(function (s) { return '<div class="' + s[0] + '"><b>' + esc(s[1]) + '</b><span>' + esc(s[2]) + '</span></div>'; }).join('') + '</div>';
      h += '<div class="kv">' + [['Collections', String(dr.collections)], ['About', util.plural(dr.estimateSec, 'second')], ['Snapshot', dr.snapshot + '…']]
        .map(function (k) { return '<span>' + esc(k[0]) + '</span><b>' + esc(k[1]) + '</b>'; }).join('') + '</div>';
      if (dr.needsTyped) {
        h += '<div class="typed">' + B.ic('alert', 's') + '<span>Wipe and restore deletes data first. Type <b>RESTORE</b>.</span><input id="rs-typed" type="text" aria-label="Type RESTORE" data-in="rs-typed" value="' + esc(r.typed) + '" autocomplete="off"></div>';
      }
    }
    var runOff = !r.dryShown || !dr || (dr.needsTyped && r.typed.trim() !== 'RESTORE');
    h += '<div class="errline"' + (r.planError ? '' : ' hidden') + '>' + esc(r.planError) + '</div></div><div class="cf"><button class="btn ghost" type="button" data-act="rs-step" data-step="2">' + B.ic('left', 's') + 'Collections</button><span class="sp"></span>' +
      '<button class="btn ' + (dr && dr.needsTyped ? 'danger' : 'pri') + '" id="rs-run" type="button" data-act="rs-run"' + (runOff ? ' disabled' : '') + '>' + B.ic('history', 's') + 'Restore now</button></div></div></div>';
    return h;
  }
  function opt(l, d, on, locked, key) {
    return '<button class="opt" type="button" role="switch" aria-checked="' + Boolean(on) + '"' + (locked ? ' disabled' : ' data-act="rs-safety" data-k="' + key + '"') + '><span><b>' + esc(l) + '</b><span>' + esc(d) + '</span></span><span class="sw' + (on ? ' on' : '') + '"></span></button>';
  }

  // ── step 4: running / done ──
  function step4() {
    var r = R();
    var run = r.run || {};
    var h = '<div class="col16">';
    if (run.status === 'running' || run.status === 'idle' || !run.status) {
      h += '<div class="sect"><div class="sect-h"><b>Restoring…</b><small>' + esc(r.safety.maintenance ? 'Sign-ins and edits are paused. Keep this tab open.' : 'Keep this tab open.') + '</small><span class="sp"></span><b class="pc" role="status">' + esc((run.pct || 0) + '%') + '</b></div>' +
        '<div class="cb runl">' + (run.phase === 'snapshot' ? '<p class="hintp"><span class="spin" aria-hidden="true"></span> Taking the safety snapshot…</p>' : '') + (run.rows || []).map(function (x) {
          return '<div class="runr"><b>' + esc(x.label) + '</b><div class="prog"><span data-w="' + (x.pct || 0) + '%"></span></div><span>' + esc(x.txt) + '</span></div>';
        }).join('') + '</div></div>';
    } else if (run.status === 'failed') {
      h += '<div class="card"><div class="cb"><div class="big"><span class="ok red">' + B.ic('alert') + '</span><span><b>The restore stopped</b><span>' + esc(run.error || '') + '</span></span></div>' +
        '<div class="links"><button class="btn sec sm" type="button" data-act="rs-again">' + B.ic('refresh', 's') + 'Restore something else</button></div></div></div>';
    } else {
      var res = run.result || {};
      var t = res.totals || {};
      h += '<div class="card"><div class="cb"><div class="big"><span class="ok">' + B.ic('check') + '</span><span><b>Restored</b><span>' + esc(util.plural(t.back || 0, 'record') + ' back, ' + (t.changed || 0) + ' changed, ' + (t.removed || 0) + ' removed. Snapshot ' + (res.snapshotId || '') + ' was taken first.') + '</span></span></div>' +
        '<div class="dstat">' + [['g', t.back || 0, 'back'], ['a', t.changed || 0, 'changed'], ['', t.removed || 0, 'removed'], ['', t.skipped || 0, 'skipped']].map(function (s) { return '<div class="' + s[0] + '"><b>' + esc(s[1]) + '</b><span>' + esc(s[2]) + '</span></div>'; }).join('') + '</div>' +
        '<div class="links"><button class="btn sec sm" type="button" data-act="rs-report">' + B.ic('download', 's') + 'Restore report</button><button class="btn sec sm" type="button" data-act="rs-again">' + B.ic('refresh', 's') + 'Restore something else</button></div></div></div>';
    }
    var latest = (r.history || [])[0];
    if (latest && latest.snapshotId && (run.status === 'done' || run.status === 'failed' || !r.run)) {
      var canUndo = latest.canUndo;
      h += '<div class="undo">' + B.ic('undo', 'l') + '<span><b>' + esc(latest.undoneAt ? 'Undone ' + util.when(latest.undoneAt) + ' by ' + latest.undoneBy : canUndo ? 'You can undo this for 24 hours' : 'Undo is no longer possible') + '</b><span>' +
        esc(canUndo ? 'Puts back the safety snapshot ' + latest.snapshotId + ', until ' + util.when(latest.undoUntil) + '. Allowed once.' : 'Snapshot ' + latest.snapshotId) + '</span></span>' +
        '<button class="btn sec" type="button" data-act="rs-undo" data-id="' + esc(latest.runId) + '"' + (canUndo ? '' : ' disabled') + '>' + B.ic('undo', 's') + '<span>' + esc(r.undoArmed ? 'Undo it? Click again' : 'Undo this restore') + '</span></button></div>';
    }
    h += history();
    return h + '<div class="errline" hidden></div></div>';
  }

  function history() {
    var r = R();
    var h = '<div class="sect"><div class="sect-h"><b>Restore history</b><small>Every restore is logged with who, what and when</small></div>';
    if (r.history === null) h += (window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<p class="emptyp"><span class="spin" aria-hidden="true"></span> Loading…</p>');
    else if (!r.history.length) h += '<p class="emptyp">No restores yet.</p>';
    (r.history || []).forEach(function (x, i) {
      var t = x.totals || {};
      h += '<div class="hist' + (i === 0 ? ' new' : '') + '"><span>' + esc(util.when(x.when)) + '</span><b>' + esc(x.by) + '</b><span>' + esc(x.what + ' · ' + (x.status === 'done' ? (t.back || 0) + ' back, ' + (t.changed || 0) + ' changed' : x.status)) + '</span>' +
        '<span>' + esc(x.undoneAt ? 'Undone' : x.canUndo ? 'Undo until ' + util.when(x.undoUntil) : '') + '</span></div>';
    });
    return h + '</div>';
  }

  function render() {
    if (S.role !== 'sudo') {
      return '<div class="lockp">' + B.ic('lock') + '<b>Only Sudo Admins can restore backups.</b><span>Ask a Sudo Admin if something needs to be put back.</span></div>';
    }
    var r = R();
    var body = r.step === 1 ? step1() : r.step === 2 ? step2() : r.step === 3 ? step3() : step4();
    return top() + '<div class="page"><div class="page-in rwide">' + body + (r.step < 4 && r.step > 1 ? '' : '') + '</div></div>';
  }

  // ── progress (SSE with polling fallback) ──
  var stopRun = null;
  function follow(sessionId) {
    if (stopRun) stopRun();
    var stopped = false;
    var ctrl = new AbortController();
    var poll = null;
    function onProgress(p) {
      var r = R();
      r.run = p;
      store.render();
      if (p && (p.status === 'done' || p.status === 'failed')) {
        cleanup();
        loadHistory();
      }
    }
    function cleanup() { stopped = true; try { ctrl.abort(); } catch (_) {} if (poll) clearInterval(poll); }
    var pollFailCount = 0;
    function startPolling() {
      if (stopped || poll) return;
      poll = setInterval(function () {
        api.progress(sessionId)
          .then(function (data) { pollFailCount = 0; onProgress(data); })
          .catch(function (err) {
            pollFailCount += 1;
            if (pollFailCount >= 3) {
              if (typeof dbToast === 'function') {
                dbToast('Lost connection while checking restore progress.', 'warn', err);
              }
              cleanup();
            }
          });
      }, 1500);
    }
    var token = sessionStorage.getItem('eams_token') || '';
    fetch('/api/system/restore/' + encodeURIComponent(sessionId) + '/events', { headers: { Authorization: 'Bearer ' + token }, signal: ctrl.signal }).then(function (res) {
      if (!res.ok || !res.body) throw new Error('no stream');
      var reader = res.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      (function read() {
        reader.read().then(function (x) {
          if (x.done) { startPolling(); return; }
          buf += dec.decode(x.value, { stream: true });
          var i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            var frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            var line = frame.split('\n').find(function (l) { return l.indexOf('data:') === 0; });
            if (line) { try { onProgress(JSON.parse(line.slice(5))); } catch (_) {} }
          }
          if (!stopped) read();
        }).catch(function () { startPolling(); });
      })();
    }).catch(function () { startPolling(); });
    stopRun = cleanup;
  }

  // ── actions ──
  function err(where, e) { R()[where] = (e && e.message) || 'Something went wrong.'; store.render(); }

  B.on('rs-step', function (el) {
    var n = Number(el.getAttribute('data-step'));
    var r = R();
    if (n === 1) { r.step = 1; } else if (n === 2 && r.session) { r.step = 2; } else if (n === 3 && r.plan) { r.step = 3; }
    store.render();
  });
  B.on('rs-up-toggle', function () { var r = R(); r.upOpen = !r.upOpen; store.render(); });
  B.on('rs-pick-file', function () {
    var input = document.getElementById('restore-file');
    input.onchange = function () {
      var f = input.files && input.files[0];
      input.value = '';
      if (f) { var r = R(); r.file = f; r.selected = null; r.session = null; r.inspectError = ''; store.render(); }
    };
    input.click();
  });
  B.on('rs-pick', function (el) { var r = R(); r.selected = el.getAttribute('data-id'); r.file = null; r.session = null; r.inspectError = ''; store.render(); });
  B.on('rs-key', function (el) { R().key = el.value; });
  B.on('rs-inspect', function (el) {
    var r = R();
    r.inspectError = '';
    B.busy(el, function () {
      var p = r.file ? api.inspectUpload(r.file, r.key.trim()) : api.inspect({ backupId: r.selected, backupPassword: r.key.trim() || undefined });
      return p.then(function (res) {
        r.session = res;
        r.sessionId = res.sessionId;
        r.cols = {};
        r.plan = null;
        r.dryShown = false;
        r.typed = '';
        if (res.blocked || (res.integrity || []).some(function (x) { return x.status === 'fail'; })) {
          r.inspectError = 'This backup failed its checks, so it can’t be restored.';
          store.render();
          return;
        }
        var firstDiff = (res.collections || []).find(function (c) { return c.differ || c.onlyBackup; });
        r.sel = firstDiff ? firstDiff.key : null;
        r.step = 2;
        store.render();
        if (r.sel) loadDiff(r.sel);
      }).catch(function (e) { err('inspectError', e); });
    });
  });
  function loadDiff(key) {
    var r = R();
    var c = colByKey(key);
    if (!c || c.inBackup === null || !c.compared || (!c.differ && !c.onlyToday)) { r.diff = { key: key, data: null }; store.render(); return; }
    r.diff = { key: key, loading: true, data: null, rd: 0 };
    store.render();
    api.diff(r.sessionId, key, 1).then(function (res) {
      if (r.diff && r.diff.key === key) { r.diff = { key: key, data: res, loading: false, rd: 0 }; store.render(); }
    }).catch(function (e) { r.diff = { key: key, data: null, loading: false }; B.toast(e.message); store.render(); });
  }
  B.on('rs-only-changed', function () { var r = R(); r.onlyChanged = !r.onlyChanged; store.render(); });
  B.on('rs-group', function (el) { var r = R(); var g = el.getAttribute('data-g'); r.open[g] = r.open[g] === false; store.render(); });
  B.on('rs-group-all', function (el, ev) {
    if (ev) ev.stopPropagation();
    var r = R();
    var g = el.getAttribute('data-g');
    (r.session.collections || []).filter(function (c) { return c.group === g && c.inBackup !== null; }).forEach(function (c) {
      r.cols[c.key] = Object.assign({ strategy: 'overwrite', recordChoices: {} }, r.cols[c.key] || {}, { on: el.checked });
    });
    r.plan = null;
    store.render();
  });
  B.on('rs-sel', function (el) { var r = R(); r.sel = el.getAttribute('data-k'); store.render(); loadDiff(r.sel); });
  B.on('rs-col', function (el, ev) {
    if (ev) ev.stopPropagation();
    var r = R();
    var k = el.getAttribute('data-k');
    r.cols[k] = Object.assign({ strategy: 'overwrite', recordChoices: {} }, r.cols[k] || {}, { on: el.checked });
    r.plan = null;
    store.render();
  });
  B.on('rs-strat', function (el) {
    var r = R();
    var k = el.getAttribute('data-k');
    r.cols[k] = Object.assign({ on: true, recordChoices: {} }, r.cols[k] || {}, { strategy: el.getAttribute('data-s'), on: true });
    r.plan = null;
    store.render();
  });
  B.on('rs-rec', function (el) { var r = R(); if (r.diff) r.diff.rd = Number(el.getAttribute('data-i')); store.render(); });
  B.on('rs-rec-choice', function (el) {
    var r = R();
    var k = el.getAttribute('data-k');
    var doc = el.getAttribute('data-doc');
    var v = el.getAttribute('data-v');
    var st = r.cols[k] = Object.assign({ on: true, strategy: 'overwrite', recordChoices: {} }, r.cols[k] || {});
    st.on = true;
    if (v === 'plan') delete st.recordChoices[doc]; else st.recordChoices[doc] = v;
    r.plan = null;
    store.render();
  });
  function runPlan(el, showDry) {
    var r = R();
    r.planError = '';
    return B.busy(el, function () {
      return api.plan(r.sessionId, planBody()).then(function (res) {
        r.plan = { checks: res.checks || [], dryRun: res.dryRun };
        r.step = 3;
        if (showDry) r.dryShown = true;
        store.render();
      }).catch(function (e) { err('planError', e); });
    });
  }
  B.on('rs-plan', function (el) { R().dryShown = false; runPlan(el, false); });
  B.on('rs-dry', function (el) { runPlan(el, true); });
  B.on('rs-fix', function (el) {
    var r = R();
    var k = el.getAttribute('data-k');
    var c = colByKey(k);
    if (!c || c.inBackup === null) { B.toast('That collection isn’t in this backup.'); return; }
    r.cols[k] = Object.assign({ strategy: 'overwrite', recordChoices: {} }, r.cols[k] || {}, { on: true });
    r.dryShown = false;
    runPlan(el, false);
  });
  B.on('rs-safety', function (el) { var r = R(); var k = el.getAttribute('data-k'); r.safety[k] = !r.safety[k]; store.render(); });
  B.on('rs-typed', function (el) {
    var r = R();
    r.typed = el.value;
    var run = document.getElementById('rs-run');
    if (run) run.disabled = el.value.trim() !== 'RESTORE';
  });
  B.on('rs-run', function (el) {
    var r = R();
    B.busy(el, function () {
      return api.execute(r.sessionId, { maintenance: r.safety.maintenance, notify: r.safety.notify, typed: r.typed.trim() }).then(function () {
        r.step = 4;
        r.run = { status: 'running', pct: 0, phase: 'snapshot', rows: [] };
        r.undoArmed = false;
        store.render();
        follow(r.sessionId);
      }).catch(function (e) { err('planError', e); });
    });
  });
  B.on('rs-undo', function (el) {
    var r = R();
    if (!r.undoArmed) { r.undoArmed = true; store.render(); return; }
    B.busy(el, function () {
      return api.undo(el.getAttribute('data-id')).then(function () {
        r.undoArmed = false;
        loadHistory();
      });
    });
  });
  B.on('rs-again', function () {
    var r = R();
    if (stopRun) stopRun();
    S.restore = null;
    R().history = r.history;
    load();
    store.render();
  });
  B.on('rs-report', function () {
    var r = R();
    if (!r.run) return;
    var rows = [['Collection', 'Progress', 'Result']].concat((r.run.rows || []).map(function (x) { return [x.label, x.pct + '%', x.txt]; }));
    var t = (r.run.result && r.run.result.totals) || {};
    rows.push([], ['Totals', '', (t.back || 0) + ' back, ' + (t.changed || 0) + ' changed, ' + (t.removed || 0) + ' removed, ' + (t.skipped || 0) + ' skipped'],
      ['Snapshot', '', (r.run.result && r.run.result.snapshotId) || ''], ['Backup', '', (r.session && r.session.meta && r.session.meta.backupId) || 'uploaded file']);
    root.MusterLibs.saveSheets(((r.run.result && r.run.result.runId) || 'restore') + '_report.xlsx', [{ name: 'Restore', rows: rows }])
      .catch(function (err) { B.toast(err.message); });
  });

  B.restore = { render: render, load: load };
})(window);
