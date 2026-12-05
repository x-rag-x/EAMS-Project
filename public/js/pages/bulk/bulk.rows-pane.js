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
    h += '<div class="srch">' + B.ic('search', 's') + '<input id="pane-q" type="search" placeholder="Search name, register no or email" aria-label="Search rows" data-in="pane-q" value="' + esc(p.q) + '" autocomplete="off" data-lpignore="true" data-form-type="other"></div></div>';

    var list = filtered(b);
    h += '<div class="plist">';
    if (!S.chat.rows) h += '<p class="emptyp"><span class="spin" aria-hidden="true"></span> Loading rows…</p>';
    list.forEach(function (r) {
      var d = r.data || {};
      var name = d.fullName || d.name || '(no name)';
      var can = canApprove(b, r);
      var picked = Boolean(p.picked[r.rowNumber]);
      var who = isMine(r) ? 'yours' : 'for ' + util.firstName(holderName(r));
      h += '<div class="pr' + (p.rowNumber === r.rowNumber ? ' sel' : '') + '" role="button" tabindex="0" data-act="pane-row" data-key="row' + esc(r.rowNumber) + '" data-row="' + esc(r.rowNumber) + '">' +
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

  // ── editor mode (matches Edit Student modal layout) ──
  function kvRow(label, value, mono, fallback) {
    var empty = !value;
    return '<div class="ed-kv"><span>' + esc(label) + '</span><b class="' +
      (mono ? 'mono ' : '') + (empty && fallback ? 'pd' : '') + '">' + esc(value || fallback || '—') + '</b></div>';
  }

  function field(f, rowKey) {
    var span = f.col ? 'c' + f.col : (f.full ? 'c12' : 'c6');
    var rk = rowKey ? 'r' + rowKey + '-' : '';
    var label = '<label' + (f.id ? ' for="' + f.id + '"' : '') + '>' + esc(f.label) + (f.note ? ' <i>· ' + esc(f.note) + '</i>' : '') + '</label>';
    if (f.auto || !f.editable) {
      var shownValue = f.value;
      if (f.options) {
        var o = f.options.find(function (x) { return String(x[0]).toLowerCase() === String(f.value || '').toLowerCase(); });
        if (o) shownValue = o[1];
      }
      return '<div class="f ' + span + '">' + label + '<div class="v auto' + (f.mono ? ' mono' : '') + '"' + (f.id ? ' id="' + f.id + '" data-key="' + esc(rk + f.id) + '"' : '') + '>' + esc(shownValue || '–') + '</div></div>';
    }
    if (f.seg && f.options) {
      var curVal = String(f.value || '');
      var matched = f.options.find(function (x) { return String(x[0]).toLowerCase() === curVal.toLowerCase(); });
      var activeVal = matched ? matched[0] : curVal;
      return '<div class="f ' + span + '">' + label +
        '<div class="stu-seg" role="group" aria-label="' + esc(f.label) + '" data-seg-field="' + esc(f.key) + '" data-key="' + esc(rk + 'seg-' + f.key) + '">' +
        f.options.map(function (o) {
          var on = String(o[0]) === String(activeVal);
          return '<button type="button" class="stu-seg-btn' + (on ? ' act' : '') + '" data-act="pane-seg" data-val="' + esc(o[0]) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(o[1]) + '</button>';
        }).join('') +
        '</div><input type="hidden" class="v" id="' + esc(f.id) + '" data-key="' + esc(rk + f.id) + '" data-field="' + esc(f.key) + '" value="' + esc(activeVal) + '"></div>';
    }
    if (f.options) {
      return '<div class="f ' + span + '">' + label + '<select class="v" id="' + esc(f.id) + '" data-key="' + esc(rk + f.id) + '" data-field="' + esc(f.key) + '" data-ch="pane-field">' + f.options.map(function (o) {
        return '<option value="' + esc(o[0]) + '"' + (String(o[0]).toLowerCase() === String(f.value || '').toLowerCase() ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
      }).join('') + '</select></div>';
    }
    return '<div class="f ' + span + '">' + label + '<input class="v' + (f.mono ? ' mono' : '') + '" id="' + esc(f.id) + '" data-key="' + esc(rk + f.id) + '" data-field="' + esc(f.key) + '" data-in="pane-field" value="' + esc(f.value) + '" autocomplete="off" spellcheck="false"></div>';
  }

  function editor(b) {
    var all = rows();
    var idx = all.findIndex(function (r) { return r.rowNumber === S.pane.rowNumber; });
    var r = all[idx];
    if (!r) { S.pane.mode = 'list'; return list(b); }
    var rk = r.rowNumber;
    var draft = (S.pane.draftRow === rk && S.pane.draft) ? S.pane.draft : null;
    var d = draft ? Object.assign({}, r.data || {}, draft) : (r.data || {});
    var name = d.fullName || d.name || '(no name)';
    var can = canApprove(b, r);
    var sc = b.uploadedBy && b.uploadedBy.scope;
    var locked = Boolean(sc && sc.locked);
    var isStudent = b.type === 'student';
    var regText = isStudent ? (d.registerNo || d.rollNo || '—') : (d.employeeNo || '—');
    var batchChip = isStudent
      ? ((sc && sc.batch ? util.dash(sc.batch) : util.dash(d.batch)) ? (sc && sc.batch ? util.dash(sc.batch) : util.dash(d.batch)) + ' batch' : (d.class || d.department || 'Student'))
      : (d.designation || d.department || 'Staff');

    var h = '<div class="p-top ed-hd" data-key="r' + esc(rk) + '-hd">' +
      '<button class="ib" type="button" aria-label="Back to all rows" data-act="pane-back">' + B.ic('left') + '</button>' +
      '<span class="ed-hd-ic">' + B.ic(isStudent ? 'student' : 'teacher') + '</span>' +
      '<div><b>Row ' + esc(r.rowNumber) + ' · ' + esc(name) + '</b><small>' + esc((idx + 1) + ' of ' + all.length + ' · ' + (isMine(r) ? 'your row' : 'for ' + holderName(r))) + '</small></div>' +
      '<button class="ib" type="button" aria-label="Previous row" data-act="pane-prev">' + B.ic('left', 's') + '</button>' +
      '<button class="ib" type="button" aria-label="Next row" data-act="pane-next">' + B.ic('right', 's') + '</button>' +
      '<button class="ib stu-x" type="button" aria-label="Close rows" data-act="pane-close">' + B.ic('x') + '</button></div>';

    h += '<div class="ed-grid" data-key="r' + esc(rk) + '-grid"><aside class="ed-left" data-key="r' + esc(rk) + '-left">' +
      '<div class="ed-pv">' +
      '<div class="ed-pv-av" id="ed-pv-av" data-key="r' + esc(rk) + '-pv-av">' + esc(util.ini(name)) + '</div>' +
      '<h4 id="ed-pv-name" data-key="r' + esc(rk) + '-pv-name">' + esc(name) + '</h4>' +
      '<p id="ed-pv-reg" data-key="r' + esc(rk) + '-pv-reg">' + esc(regText) + '</p>' +
      '<span class="ed-pv-chip">' + esc(batchChip) + '</span>' +
      '<span class="pill ' + (r.isVerified ? 'ok' : 'wait') + '">' + esc(r.isVerified ? 'Approved · ' + util.firstName(r.verifiedBy || '') : 'To check') + '</span>' +
      '</div>' +
      '<div class="ed-au"><h5>Auto-filled &amp; locked</h5><div class="ed-kv-list">';

    if (isStudent) {
      h += kvRow('Track ID', d.trackId, true, 'From register no') +
        kvRow('Department', d.department, false, '—') +
        kvRow('Class', d.class, false, '—');
      if (locked) {
        h += kvRow('Batch', util.dash(d.batch), false, '—') +
          kvRow('Academic year', d.academicYear, false, '—');
      }
      h += kvRow('Username', d.username, false, 'From sheet') +
        kvRow('First password', 'Created on approval', false, '');
    } else {
      h += kvRow('Department', d.department, false, '—') +
        kvRow('Username', d.username, false, 'From sheet') +
        kvRow('First password', 'Created on approval', false, '');
    }
    h += '</div></div></aside>';

    h += '<div class="ed ed-right" data-key="r' + esc(rk) + '-right">';
    var mailOn = S.mailEnabled;
    var sudo = B.cardHelpers.sudoName(b);
    h += '<div class="inf ed-mail ' + (mailOn ? 'blu' : 'amb') + '">' + B.ic(mailOn ? 'mail' : 'mailoff', 's') + '<span>' + esc(mailOn
      ? 'Approving emails ' + (d.email || 'them') + ' their username and a first password. They change it at first sign-in.'
      : 'Mail is off in Settings. Their login waits until ' + sudo + ' sends it, today or any later day.') + '</span></div>';

    var ed = can;
    if (isStudent) {
      h += '<section class="ed-sc"><h3>Personal details</h3><div class="fg">' +
        field({ key: 'fullName', id: 'f-fullName', label: 'Full name', value: d.fullName, col: 12, editable: ed }, rk) +
        field({ key: 'registerNo', id: 'f-registerNo', label: 'Register number', value: d.registerNo, col: 4, mono: true, editable: ed }, rk) +
        field({ key: 'rollNo', id: 'f-rollNo', label: 'Roll number', value: d.rollNo, col: 4, mono: true, editable: ed }, rk) +
        field({ key: 'gender', id: 'f-gender', label: 'Gender', value: d.gender, col: 4, editable: ed, seg: true, options: [['Male', 'Male'], ['Female', 'Female'], ['Other', 'Other']] }, rk) +
        '</div></section>';
      h += '<section class="ed-sc"><h3>Academic placement</h3><div class="fg">' +
        (!locked ? field({ key: 'batch', id: 'f-batch', label: 'Batch', value: util.dash(d.batch), col: 6, editable: ed }, rk) : '') +
        (!locked ? field({ key: 'academicYear', id: 'f-academicYear', label: 'Academic year', value: d.academicYear, col: 6, editable: ed }, rk) : '') +
        field({ key: 'courseType', id: 'f-courseType', label: 'Course type', value: d.courseType, col: 6, editable: ed, options: [['UG', 'UG'], ['PG', 'PG'], ['None', 'None']] }, rk) +
        field({ key: 'branch', id: 'f-branch', label: 'Branch', value: d.branch, col: 6, editable: ed, options: [['B.E', 'B.E'], ['B.TECH', 'B.TECH'], ['M.E', 'M.E'], ['M.TECH', 'M.TECH'], ['None', 'None']] }, rk) +
        field({ key: 'admissionType', id: 'f-admissionType', label: 'Admission type', value: d.admissionType, col: 6, editable: ed, seg: true, options: [['Regular', 'Regular'], ['Lateral Entry', 'Lateral']] }, rk) +
        field({ key: 'residency', id: 'f-residency', label: 'Dayscholar / Hosteller', value: d.residency, col: 6, editable: ed, seg: true, options: [['dayscholar', 'Dayscholar'], ['hostel', 'Hosteller']] }, rk) +
        '</div></section>';
    } else {
      h += '<section class="ed-sc"><h3>Personal &amp; role details</h3><div class="fg">' +
        field({ key: 'fullName', id: 'f-fullName', label: 'Full name', value: d.fullName || d.name, col: 12, editable: ed }, rk) +
        field({ key: 'employeeNo', id: 'f-employeeNo', label: 'Employee number', value: d.employeeNo, col: 6, mono: true, editable: ed }, rk) +
        field({ key: 'designation', id: 'f-designation', label: 'Designation', value: d.designation, col: 6, editable: ed }, rk) +
        field({ key: 'gender', id: 'f-gender', label: 'Gender', value: d.gender, col: 12, editable: ed, seg: true, options: [['Male', 'Male'], ['Female', 'Female'], ['Other', 'Other'], ['unspecified', 'Unspecified']] }, rk) +
        '</div></section>';
    }
    h += '<section class="ed-sc"><h3>Login details</h3><div class="fg">' +
      field({ key: 'email', id: 'f-email', label: 'Email', value: d.email, col: 12, editable: ed }, rk) +
      '</div></section><div class="errline" hidden></div></div></div>';

    h += '<div class="ed-f" data-key="r' + esc(rk) + '-ft">';
    if (can) {
      h += '<button class="btn sec" type="button" data-act="pane-next">Skip for now</button><span class="sp"></span><small>Enter ↵</small>' +
        '<button class="btn pri" type="button" id="pane-approve" data-key="r' + esc(rk) + '-approve" data-act="pane-approve">' + B.ic('check', 's') + '<span>Approve &amp; next</span></button>';
    } else {
      h += '<span class="why">' + esc(whyNot(b, r)) + '</span><span class="sp"></span><button class="btn sec" type="button" data-act="pane-close">Close</button>';
    }
    return h + '</div>';
  }

  function render() {
    var b = batch();
    if (!b) return '';
    var isEdit = S.pane.mode === 'edit';
    var paneKey = isEdit ? ('pane-edit-' + S.pane.rowNumber) : 'pane-list';
    return '<div class="modal rows-modal">' +
      '<aside class="pane' + (isEdit ? ' is-edit' : '') + '" data-key="' + esc(paneKey) + '" role="dialog" aria-modal="true" aria-label="Rows">' +
      (isEdit ? editor(b) : list(b)) + '</aside></div>';
  }

  // ── open / close ──
  function open(opts) {
    opts = opts || {};
    var b = batch();
    if (!b) return;
    var patch = { open: true, mode: opts.rowNumber ? 'edit' : 'list', tab: opts.tab || S.pane.tab || 'todo', who: opts.who || S.pane.who || 'mine', rowNumber: opts.rowNumber || null, picked: {}, draftRow: null, draft: null };
    if (patch.who === 'mine' && !(b.can && b.can.verify)) patch.who = 'all';
    store.setPane(patch);
    if (!S.chat.rows) B.loadRows();
    if (opts.rowNumber) focusEditor();
  }
  function close() { store.setPane({ open: false, mode: 'list', rowNumber: null, draftRow: null, draft: null }); }
  function focusEditor() {
    setTimeout(function () {
      var el = document.querySelector('#bulk-app .pane .ed input.v:not([type="hidden"]), #bulk-app .pane .ed select.v') || document.getElementById('pane-approve');
      if (el) el.focus();
    }, 40);
  }

  function step(delta, onlyApprovable) {
    var b = batch();
    var all = rows();
    var idx = all.findIndex(function (r) { return r.rowNumber === S.pane.rowNumber; });
    for (var i = idx + delta; i >= 0 && i < all.length; i += delta) {
      if (!onlyApprovable || canApprove(b, all[i])) {
        store.setPane({ rowNumber: all[i].rowNumber, mode: 'edit', draftRow: null, draft: null });
        focusEditor();
        return true;
      }
    }
    return false;
  }

  // ── actions ──
  B.on('pane-close', function () { close(); });
  B.on('pane-back', function () { store.setPane({ mode: 'list', draftRow: null, draft: null }); });
  B.on('pane-tab', function (el) { store.setPane({ tab: el.getAttribute('data-tab'), picked: {} }); });
  B.on('pane-who', function (el) { store.setPane({ who: el.getAttribute('data-who'), picked: {} }); });
  B.on('pane-q', function (el) { S.pane.q = el.value; store.render(); });
  B.on('pane-row', function (el) { store.setPane({ mode: 'edit', rowNumber: Number(el.getAttribute('data-row')), draftRow: null, draft: null }); focusEditor(); });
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
  B.on('pane-next', function () { if (!step(1, false)) store.setPane({ mode: 'list', draftRow: null, draft: null }); });
  function setDraftField(key, val) {
    if (!key || !S.pane.rowNumber) return;
    if (S.pane.draftRow !== S.pane.rowNumber || !S.pane.draft) {
      S.pane.draftRow = S.pane.rowNumber;
      S.pane.draft = {};
    }
    S.pane.draft[key] = val;
  }
  B.on('pane-seg', function (el) {
    var wrap = el.closest('.stu-seg');
    if (!wrap) return;
    var fieldKey = wrap.getAttribute('data-seg-field');
    var val = el.getAttribute('data-val') || '';
    wrap.querySelectorAll('.stu-seg-btn').forEach(function (btn) {
      var on = btn === el;
      btn.classList.toggle('act', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var hid = document.getElementById('f-' + fieldKey);
    if (hid) hid.value = val;
    setDraftField(fieldKey, val);
  });
  B.on('pane-field', function (el) {
    var key = el.getAttribute('data-field');
    setDraftField(key, el.value);
    if (key === 'fullName') {
      var pvName = document.getElementById('ed-pv-name');
      var pvAv = document.getElementById('ed-pv-av');
      var nm = el.value.trim() || '(no name)';
      if (pvName) pvName.textContent = nm;
      if (pvAv) pvAv.textContent = util.ini(nm);
    } else if (key === 'registerNo' || key === 'employeeNo') {
      var pvReg = document.getElementById('ed-pv-reg');
      if (pvReg) pvReg.textContent = el.value.trim() || '—';
    }
  });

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
        if (!step(1, true)) store.setPane({ mode: 'list', tab: 'todo', draftRow: null, draft: null });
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
