/**
 * bulk.rows-pane.js
 * Rows panel: a 540 px right split pane (overlays the chat under 1100 px) that replaces the old
 * verify modal and drawer. List mode (tabs, whose rows, search, select and approve) and editor mode
 * (field groups, mail note, Skip for now / Enter = Approve & next). PROMPT §4 Rows panel.
 */
(function (root) {
  'use strict';
  var B = root.Bulk;
  var store = B.store;
  var S = store.S;
  var api = B.api;
  var util = B.util;
  var esc = util.esc;
  var cfg = B.config;

  function myId() { return String((S.caps && S.caps.user && S.caps.user._id) || ''); }
  function batch() { return S.chat && S.chat.batch; }
  function rows() { return ((S.chat && S.chat.rows) || []).filter(function (r) { return !r.returned; }); }
  function verifying(b) { return b.status === 'verifying' || b.status === 'sudo_initial_approved'; }

  function inMyRanges(b, n) {
    var mr = b.myRows;
    if (mr === 'all') return true;
    return Array.isArray(mr) && mr.some(function (a) { return n >= a.fromRow && n <= a.toRow; });
  }
  function canApprove(b, r) {
    return verifying(b) && b.can && b.can.verify && !r.isVerified && !r.returned && inMyRanges(b, r.rowNumber);
  }
  function holderName(r) { return (r.holder && r.holder.name) || ''; }
  function isMine(r) { return r.holder && String(r.holder.userId) === myId(); }

  function whyNot(b, r) {
    if (b.myRole === 'sudo' || b.myRole === 'super') return 'Sudo Admins review every change at final approval.';
    if (!verifying(b)) return 'Verification is closed for this import.';
    if (r.isVerified) return 'Approved · ' + util.firstName(r.verifiedBy || '');
    if (b.myRole === 'chat' || b.myRole === 'viewer') return 'You can read and chat in this import, but not approve rows.';
    return 'Assigned to ' + holderName(r) + '. ' + util.firstName((b.uploadedBy && b.uploadedBy.name) || '') + ' can reassign it.';
  }

  function verifiers(b) {
    return [{ userId: String(b.uploadedBy.userId), name: b.uploadedBy.name || '' }]
      .concat((b.shares || []).filter(function (s) { return s.perm === 'verify'; }).map(function (s) { return { userId: String(s.userId), name: s.name }; }));
  }

  function filtered(b) {
    var p = S.pane;
    var q = String(p.q || '').trim().toLowerCase();
    return rows().filter(function (r) {
      if (p.tab === 'todo' && r.isVerified) return false;
      if (p.tab === 'done' && !r.isVerified) return false;
      if (p.who === 'mine' && !isMine(r)) return false;
      if (p.who && p.who !== 'mine' && p.who !== 'all' && !(r.holder && String(r.holder.userId) === p.who)) return false;
      if (!q) return true;
      var d = r.data || {};
      return [d.fullName, d.name, d.registerNo, d.employeeNo, d.email, String(r.rowNumber)].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }

  // ── list mode ──
  function list(b) {
    var p = S.pane;
    var all = rows();
    var mineCount = function (pred) { return all.filter(pred).length; };
    var tabs = [['todo', 'To check', mineCount(function (r) { return !r.isVerified; })], ['done', 'Approved', mineCount(function (r) { return r.isVerified; })], ['all', 'All', all.length]];
    var vs = verifiers(b);
    var me = myId();
    var h = '<div class="p-top"><span class="tic t-green">' + B.ic('rows', 's') + '</span><div><b>Rows</b><small>' + esc((b.originalFileName || '') + ' · ' + all.length + ' ready') + '</small></div>' +
      '<button class="ib" type="button" aria-label="Close rows" data-act="pane-close">' + B.ic('x') + '</button></div>';
    h += '<div class="tabs" role="tablist">' + tabs.map(function (t) {
      return '<button type="button" role="tab" aria-selected="' + (p.tab === t[0]) + '" data-act="pane-tab" data-tab="' + t[0] + '">' + esc(t[1]) + '<span class="cnt">' + t[2] + '</span></button>';
    }).join('') + '</div>';
    h += '<div class="ptool">';
    if (vs.length > 1) {
      var opts = [['mine', 'Mine']].concat(vs.filter(function (v) { return v.userId !== me; }).map(function (v) { return [v.userId, util.firstName(v.name) + '’s']; })).concat([['all', 'Everyone']]);
      h += '<div class="seg" role="group" aria-label="Whose rows">' + opts.map(function (o) {
        return '<button type="button" aria-pressed="' + (p.who === o[0]) + '" data-act="pane-who" data-who="' + esc(o[0]) + '">' + esc(o[1]) + '</button>';
      }).join('') + '</div>';
    }
    h += '<div class="srch">' + B.ic('search', 's') + '<input id="pane-q" type="search" placeholder="Search name, register no or email" aria-label="Search rows" data-in="pane-q" value="' + esc(p.q) + '"></div></div>';

    var list = filtered(b);
    h += '<div class="plist">';
    if (!S.chat.rows) h += '<p class="emptyp"><span class="spin" aria-hidden="true"></span> Loading rows…</p>';
    list.forEach(function (r) {
      var d = r.data || {};
      var name = d.fullName || d.name || '(no name)';
      var can = canApprove(b, r);
      var picked = Boolean(p.picked[r.rowNumber]);
      var who = isMine(r) ? 'yours' : 'for ' + util.firstName(holderName(r));
      h += '<div class="pr' + (p.rowNumber === r.rowNumber ? ' sel' : '') + '" role="button" tabindex="0" data-act="pane-row" data-row="' + esc(r.rowNumber) + '">' +
        '<input type="checkbox" aria-label="' + esc('Select row ' + r.rowNumber) + '" data-act="pane-pick" data-row="' + esc(r.rowNumber) + '"' + (picked ? ' checked' : '') + (can ? '' : ' disabled') + '>' +
        '<span class="ini">' + esc(util.ini(name)) + '</span>' +
        '<span><b>' + esc(name) + '</b><small><span class="mono">' + esc(d.registerNo || d.employeeNo || d.code || '') + '</span> · row ' + esc(r.rowNumber) + ' · ' + esc(who) + '</small></span>' +
        '<span class="pill ' + (r.isVerified ? 'ok' : 'wait') + '">' + esc(r.isVerified ? 'Approved · ' + util.firstName(r.verifiedBy || '') : (verifying(b) ? 'To check' : 'Ready')) + '</span></div>';
    });
    if (S.chat.rows && !list.length) h += '<p class="emptyp">' + (p.tab === 'todo' ? 'Nothing left to check here.' : 'No rows match.') + '</p>';
    h += '</div>';
    if (verifying(b) && b.can && b.can.verify) {
      var n = Object.keys(p.picked).filter(function (k) { return p.picked[k]; }).length;
      h += '<div class="pbulk"><button class="btn ghost sm" type="button" data-act="pane-pick-all">Select all here</button><span>' + (n ? n + ' selected' : 'Tick rows to approve several') + '</span><span class="sp"></span>' +
        '<button class="btn pri sm" type="button" data-act="pane-approve-picked"' + (n ? '' : ' disabled') + '>' + B.ic('check', 'xs') + 'Approve selected</button></div>';
    }
    return h + '<div class="errline" hidden></div>';
  }

  // ── editor mode ──
  function field(f) {
    var cls = 'f' + (f.full ? ' full' : '');
    var label = '<label' + (f.id ? ' for="' + f.id + '"' : '') + '>' + esc(f.label) + (f.note ? ' <i>· ' + esc(f.note) + '</i>' : '') + '</label>';
    if (f.auto || !f.editable) {
      var shownValue = f.value;
      if (f.options) {
        var o = f.options.find(function (x) { return String(x[0]).toLowerCase() === String(f.value || '').toLowerCase(); });
        if (o) shownValue = o[1];
      }
      return '<div class="' + cls + '">' + label + '<div class="v auto' + (f.mono ? ' mono' : '') + '"' + (f.id ? ' id="' + f.id + '"' : '') + '>' + esc(shownValue || '–') + '</div></div>';
    }
    if (f.options) {
      return '<div class="' + cls + '">' + label + '<select class="v" id="' + f.id + '" data-field="' + f.key + '">' + f.options.map(function (o) {
        return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(f.value) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
      }).join('') + '</select></div>';
    }
    return '<div class="' + cls + '">' + label + '<input class="v' + (f.mono ? ' mono' : '') + '" id="' + f.id + '" data-field="' + f.key + '" value="' + esc(f.value) + '" autocomplete="off" spellcheck="false"></div>';
  }

  function editor(b) {
    var all = rows();
    var idx = all.findIndex(function (r) { return r.rowNumber === S.pane.rowNumber; });
    var r = all[idx];
    if (!r) { S.pane.mode = 'list'; return list(b); }
    var d = r.data || {};
    var name = d.fullName || d.name || '(no name)';
    var can = canApprove(b, r);
    var sc = b.uploadedBy && b.uploadedBy.scope;
    var locked = Boolean(sc && sc.locked);
    var h = '<div class="p-top"><button class="ib" type="button" aria-label="Back to all rows" data-act="pane-back">' + B.ic('left') + '</button>' +
      '<div><b>Row ' + esc(r.rowNumber) + '</b><small>' + esc((idx + 1) + ' of ' + all.length + ' · ' + (isMine(r) ? 'your row' : 'for ' + holderName(r))) + '</small></div>' +
      '<button class="ib" type="button" aria-label="Previous row" data-act="pane-prev">' + B.ic('left', 's') + '</button>' +
      '<button class="ib" type="button" aria-label="Next row" data-act="pane-next">' + B.ic('right', 's') + '</button>' +
      '<button class="ib" type="button" aria-label="Close rows" data-act="pane-close">' + B.ic('x') + '</button></div>';
    h += '<div class="ed"><div class="ed-h"><span class="ini">' + esc(util.ini(name)) + '</span><span><b>' + esc(name) + '</b><small>' +
      esc((sc && sc.className ? sc.className + ' · ' + util.dash(sc.batch) + ' batch' : (d.department || ''))) + '</small></span>' +
      '<span class="pill ' + (r.isVerified ? 'ok' : 'wait') + '">' + esc(r.isVerified ? 'Approved · ' + util.firstName(r.verifiedBy || '') : 'To check') + '</span></div>';

    // The mail note comes first
    var mailOn = S.mailEnabled;
    var sudo = B.cardHelpers.sudoName(b);
    h += '<div class="inf ed-mail ' + (mailOn ? 'blu' : 'amb') + '">' + B.ic(mailOn ? 'mail' : 'mailoff', 's') + '<span>' + esc(mailOn
      ? 'Approving emails ' + (d.email || 'them') + ' their username and a first password. They change it at first sign-in.'
      : 'Mail is off in Settings. Their login waits until ' + sudo + ' sends it, today or any later day.') + '</span></div>';

    var ed = can;
    if (b.type === 'student') {
      h += '<fieldset class="fs"><legend>Identity</legend><div class="fg">' +
        field({ key: 'fullName', id: 'f-fullName', label: 'Full name', value: d.fullName, full: true, editable: ed }) +
        field({ key: 'registerNo', id: 'f-registerNo', label: 'Register number', value: d.registerNo, mono: true, editable: ed }) +
        field({ key: 'rollNo', id: 'f-rollNo', label: 'Roll number', value: d.rollNo, mono: true, editable: ed }) +
        field({ label: 'Track ID', note: 'from register number', value: d.trackId, auto: true, mono: true }) +
        '</div></fieldset>';
      h += '<fieldset class="fs"><legend>Class &amp; profile</legend><div class="fg">' +
        field({ label: 'Department', note: 'locked', value: d.department, auto: true }) +
        field({ label: 'Class', note: 'locked', value: d.class, auto: true }) +
        field({ key: 'batch', id: 'f-batch', label: 'Batch', value: util.dash(d.batch), auto: locked, editable: ed }) +
        field({ key: 'academicYear', id: 'f-academicYear', label: 'Academic year', value: d.academicYear, auto: locked, editable: ed }) +
        field({ key: 'gender', id: 'f-gender', label: 'Gender', value: d.gender, editable: ed, options: [['Male', 'Male'], ['Female', 'Female'], ['Other', 'Other']] }) +
        field({ key: 'residency', id: 'f-residency', label: 'Residency', value: d.residency, editable: ed, options: [['dayscholar', 'Day scholar'], ['hostel', 'Hosteller']] }) +
        field({ key: 'admissionType', id: 'f-admissionType', label: 'Admission', value: d.admissionType, editable: ed, options: [['Regular', 'Regular'], ['Lateral Entry', 'Lateral entry']] }) +
        field({ key: 'courseType', id: 'f-courseType', label: 'Course', value: d.courseType, editable: ed, options: [['UG', 'UG'], ['PG', 'PG'], ['None', 'None']] }) +
        field({ key: 'branch', id: 'f-branch', label: 'Branch', value: d.branch, editable: ed, options: [['B.E', 'B.E'], ['B.TECH', 'B.TECH'], ['M.E', 'M.E'], ['M.TECH', 'M.TECH'], ['None', 'None']] }) +
        '</div></fieldset>';
    } else {
      h += '<fieldset class="fs"><legend>Identity</legend><div class="fg">' +
        field({ key: 'fullName', id: 'f-fullName', label: 'Full name', value: d.fullName || d.name, full: true, editable: ed }) +
        field({ key: 'employeeNo', id: 'f-employeeNo', label: 'Employee number', value: d.employeeNo, mono: true, editable: ed }) +
        field({ label: 'Department', value: d.department, auto: true }) +
        field({ key: 'designation', id: 'f-designation', label: 'Designation', value: d.designation, editable: ed }) +
        field({ key: 'gender', id: 'f-gender', label: 'Gender', value: d.gender, editable: ed, options: [['Male', 'Male'], ['Female', 'Female'], ['Other', 'Other'], ['unspecified', 'Unspecified']] }) +
        '</div></fieldset>';
    }
    h += '<fieldset class="fs"><legend>Login</legend><div class="fg">' +
      field({ key: 'email', id: 'f-email', label: 'Email', value: d.email, full: true, editable: ed }) +
      field({ label: 'Username', note: 'from the sheet', value: d.username, auto: true }) +
      field({ label: 'First password', value: 'Made for them, never shown', auto: true }) +
      '</div></fieldset><div class="errline" hidden></div></div>';

    h += '<div class="ed-f">';
    if (can) {
      h += '<button class="btn sec" type="button" data-act="pane-next">Skip for now</button><span class="sp"></span><small>Enter ↵</small>' +
        '<button class="btn pri" type="button" id="pane-approve" data-act="pane-approve">' + B.ic('check', 's') + '<span>Approve &amp; next</span></button>';
    } else {
      h += '<span class="why">' + esc(whyNot(b, r)) + '</span>';
    }
    return h + '</div>';
  }

  function render() {
    var b = batch();
    if (!b) return '';
    return '<aside class="pane" aria-label="Rows">' + (S.pane.mode === 'edit' ? editor(b) : list(b)) + '</aside>';
  }

  // ── open / close ──
  function open(opts) {
    opts = opts || {};
    var b = batch();
    if (!b) return;
    var patch = { open: true, mode: opts.rowNumber ? 'edit' : 'list', tab: opts.tab || S.pane.tab || 'todo', who: opts.who || S.pane.who || 'mine', rowNumber: opts.rowNumber || null, picked: {} };
    if (patch.who === 'mine' && !(b.can && b.can.verify)) patch.who = 'all';
    store.setPane(patch);
    if (!S.chat.rows) B.loadRows();
    if (opts.rowNumber) focusEditor();
  }
  function close() { store.setPane({ open: false, mode: 'list', rowNumber: null }); }
  function focusEditor() {
    setTimeout(function () {
      var el = document.querySelector('#bulk-app .pane .ed input.v, #bulk-app .pane .ed select.v') || document.getElementById('pane-approve');
      if (el) el.focus();
    }, 40);
  }

  function step(delta, onlyApprovable) {
    var b = batch();
    var all = rows();
    var idx = all.findIndex(function (r) { return r.rowNumber === S.pane.rowNumber; });
    for (var i = idx + delta; i >= 0 && i < all.length; i += delta) {
      if (!onlyApprovable || canApprove(b, all[i])) { store.setPane({ rowNumber: all[i].rowNumber, mode: 'edit' }); focusEditor(); return true; }
    }
    return false;
  }

  // ── actions ──
  B.on('pane-close', function () { close(); });
  B.on('pane-back', function () { store.setPane({ mode: 'list' }); });
  B.on('pane-tab', function (el) { store.setPane({ tab: el.getAttribute('data-tab'), picked: {} }); });
  B.on('pane-who', function (el) { store.setPane({ who: el.getAttribute('data-who'), picked: {} }); });
  B.on('pane-q', function (el) { S.pane.q = el.value; store.render(); });
  B.on('pane-row', function (el) { store.setPane({ mode: 'edit', rowNumber: Number(el.getAttribute('data-row')) }); focusEditor(); });
  B.on('pane-pick', function (el, ev) {
    if (ev) ev.stopPropagation();
    var n = el.getAttribute('data-row');
    S.pane.picked[n] = el.checked;
    store.render();
  });
  B.on('pane-pick-all', function () {
    var b = batch();
    var picked = {};
    filtered(b).forEach(function (r) { if (canApprove(b, r)) picked[r.rowNumber] = true; });
    store.setPane({ picked: picked });
  });
  B.on('pane-prev', function () { step(-1, false); });
  B.on('pane-next', function () { if (!step(1, false)) store.setPane({ mode: 'list' }); });

  function approvedToast(b, name, res) {
    if (res.movedToFinal) return 'All ' + util.plural(res.total || 0, b.type === 'student' ? 'student' : 'row') + ' approved. Sent to ' + B.cardHelpers.sudoName(b) + ' for final approval.';
    if (res.mail === 'queued') return 'Approved ' + name + '. Login is waiting (mail is off).';
    if (res.mail === 'sent') return 'Approved ' + name + '. Login emailed.';
    if (res.mail === 'failed') return 'Approved ' + name + '. The login email could not be sent, so it waits in Login emails waiting.';
    return 'Approved ' + name + '.';
  }

  B.on('pane-approve', function (el) {
    var b = batch();
    var r = rows().find(function (x) { return x.rowNumber === S.pane.rowNumber; });
    if (!b || !r) return;
    var d = r.data || {};
    var updated = {};
    document.querySelectorAll('#bulk-app .pane .ed [data-field]').forEach(function (inp) {
      var k = inp.getAttribute('data-field');
      var v = String(inp.value || '').trim();
      var cur = k === 'batch' ? util.dash(d[k]) : String(d[k] === undefined || d[k] === null ? '' : d[k]);
      if (v !== cur) updated[k] = k === 'batch' ? v.replace(/–/g, '-') : v;
    });
    var body = { rowNumber: r.rowNumber };
    if (Object.keys(updated).length) body.updatedData = updated;
    B.busy(el, function () {
      return api.verifyEntry(b._id, body).then(function (res) {
        r.isVerified = true;
        r.verifiedBy = (S.me && (S.me.name || S.me.fullName)) || '';
        Object.assign(r.data, updated);
        B.toast(approvedToast(b, d.fullName || d.name || 'the row', res));
        if (!step(1, true)) store.setPane({ mode: 'list', tab: 'todo' });
        B.refreshBatch();
      });
    });
  });

  B.on('pane-approve-picked', function (el) {
    var b = batch();
    var nums = Object.keys(S.pane.picked).filter(function (k) { return S.pane.picked[k]; }).map(Number);
    if (!nums.length) return;
    B.busy(el, function () {
      return api.verifyEntries(b._id, nums).then(function (res) {
        store.setPane({ picked: {} });
        B.toast(res.movedToFinal ? approvedToast(b, '', res)
          : 'Approved ' + util.plural(res.approved || 0, b.type === 'student' ? 'student' : 'row') + '.' + (res.queued ? ' ' + util.plural(res.queued, 'login is', 'logins are') + ' waiting (mail is off).' : ''));
        return B.refreshBatch();
      });
    });
  });

  B.pane = { render: render, open: open, close: close, canApprove: canApprove };
})(window);
