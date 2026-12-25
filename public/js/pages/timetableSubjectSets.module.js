/**
 * public/js/pages/timetableSubjectSets.module.js
 * Weft-themed Semester Subject Sets Manager for Timetable > Subjects (toggle tab).
 * Mirrors Manage > Subjects Manager using /api/semester-sets with full CRUD, workflow stepper,
 * capacity meter, clone, add/edit/remove subject, submit/approve/lock/amend, and combined classes.
 */
(function (root) {
  'use strict';

  var YEAR_LIST = ['I', 'II', 'III', 'IV'];
  var SEM_BY_YEAR = {
    I: ['I', 'II'],
    II: ['III', 'IV'],
    III: ['V', 'VI'],
    IV: ['VII', 'VIII']
  };
  var ROMAN_LABEL = {
    I: 'Year I', II: 'Year II', III: 'Year III', IV: 'Year IV'
  };

  var _state = {
    activeTab: 'catalog', // 'catalog' | 'sets'
    loaded: false,
    loading: false,
    departments: [],
    classes: [],
    subjects: [],
    regulations: [],
    batches: [],
    filter: {
      regulation: '',
      deptId: '',
      batch: '',
      year: 'II',
      semester: 'III'
    },
    sets: [],
    currentSet: null,
    capacity: null,
    host: null,
    modalEl: null
  };

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isServiceDept(d) {
    var cat = String((d && d.category) || 'programme').trim().toLowerCase();
    return cat === 'supporting' || cat === 'service';
  }

  function programmeDepts() {
    return _state.departments.filter(function (d) { return !isServiceDept(d); });
  }

  function fmtBatch(b) {
    var s = String(b || '').trim();
    var m = s.match(/^(\d{4})-(\d{2}|\d{4})$/);
    if (!m) return s || '—';
    var end = m[2].length === 2 ? m[1].slice(0, 2) + m[2] : m[2];
    return m[1] + ' \u2013 ' + end;
  }

  function toast(msg, type) {
    if (typeof root.dbToast === 'function') root.dbToast(msg, type || 'info');
    else if (typeof root.showToast === 'function') root.showToast(msg, type || 'info');
  }

  function currentUser() {
    if (root.state && root.state.user) return root.state.user;
    if (typeof root.getUser === 'function') return root.getUser();
    try { return JSON.parse(localStorage.getItem('eams_user') || 'null'); } catch (_) { return null; }
  }

  function isHodOnly() {
    var u = currentUser() || {};
    var isAdmin = Boolean(u.isSudoAdmin || u.isAdmin || u.isSuperAdmin || u.role === 'admin' || u.role === 'sudo');
    return Boolean(u.isHod && !isAdmin);
  }

  function authHeaders(isJson) {
    var h = {};
    if (isJson) h['Content-Type'] = 'application/json';
    try {
      var tok = (typeof root.getToken === 'function' ? root.getToken() : '') || localStorage.getItem('eams_token') || '';
      if (tok) h.Authorization = 'Bearer ' + tok;
    } catch (_) {}
    return h;
  }

  async function req(method, url, body) {
    var opts = { method: method, headers: authHeaders(body !== undefined), credentials: 'same-origin' };
    if (body !== undefined) opts.body = JSON.stringify(body);
    var res = await fetch('/api' + url, opts);
    var data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok) {
      throw new Error((data && (data.error || data.message)) || ('Request failed (' + res.status + ')'));
    }
    return data;
  }

  function iconSvg(name, size) {
    var s = Number(size) || 15;
    var p = {
      book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>',
      layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline>',
      plus: '<path d="M12 5v14M5 12h14"></path>',
      copy: '<rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>',
      refresh: '<path d="M21 2v6h-6"></path><path d="M3 12a9 9 0 0 1 15-6.7L21 8"></path><path d="M3 22v-6h6"></path><path d="M21 12a9 9 0 0 1-15 6.7L3 16"></path>',
      lock: '<rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path>',
      unlock: '<rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 7.8-1"></path>',
      edit: '<path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path>',
      trash: '<path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path>',
      send: '<line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>',
      check: '<path d="M20 6 9 17l-5-5"></path>',
      alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><path d="M12 9v4"></path><path d="M12 17h.01"></path>',
      x: '<path d="M18 6 6 18M6 6l12 12"></path>'
    }[name] || '';
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }

  function renderToggle(activeTab) {
    var cur = activeTab || _state.activeTab || 'catalog';
    return '<div class="ttss-toggle" role="tablist" aria-label="Subjects workspace view">'
      + '<button type="button" class="ttss-toggle-btn' + (cur === 'catalog' ? ' is-active' : '') + '" role="tab" aria-selected="' + (cur === 'catalog' ? 'true' : 'false') + '" data-ttss-tab="catalog">' + iconSvg('book', 14) + '<span>Catalog</span></button>'
      + '<button type="button" class="ttss-toggle-btn' + (cur === 'sets' ? ' is-active' : '') + '" role="tab" aria-selected="' + (cur === 'sets' ? 'true' : 'false') + '" data-ttss-tab="sets">' + iconSvg('layers', 14) + '<span>Subject Sets</span></button>'
      + '</div>';
  }

  async function ensureCatalogData(force) {
    if (_state.loaded && !force) return;
    var md = root._masterData || {};
    if (Array.isArray(md.departments) && md.departments.length && !force) {
      _state.departments = md.departments.slice();
      _state.classes = Array.isArray(md.classes) ? md.classes.slice() : [];
      _state.subjects = Array.isArray(md.subjects) ? md.subjects.slice() : [];
      _state.regulations = Array.isArray(md.regulations) ? md.regulations.slice() : [];
    } else {
      var results = await Promise.allSettled([
        req('GET', '/departments'),
        req('GET', '/classes'),
        req('GET', '/subjects')
      ]);
      if (results[0].status === 'fulfilled') _state.departments = Array.isArray(results[0].value) ? results[0].value : (results[0].value?.data || []);
      if (results[1].status === 'fulfilled') _state.classes = Array.isArray(results[1].value) ? results[1].value : (results[1].value?.data || []);
      if (results[2].status === 'fulfilled') _state.subjects = Array.isArray(results[2].value) ? results[2].value : (results[2].value?.data || []);
    }

    // Extract unique regulations
    var regSet = new Set();
    _state.regulations.forEach(function (r) { var v = typeof r === 'object' ? (r.code || r.name) : r; if (v) regSet.add(String(v)); });
    _state.subjects.forEach(function (s) { if (s.regulation) regSet.add(String(s.regulation)); });
    if (!regSet.size) regSet.add('2025');
    _state.regulations = Array.from(regSet).sort().reverse();

    // Extract unique batches from classes
    var batchSet = new Set();
    _state.classes.forEach(function (c) { if (c.batch) batchSet.add(String(c.batch)); });
    _state.batches = Array.from(batchSet).sort().reverse();

    // Default filter values
    var pDepts = programmeDepts();
    if (!_state.filter.regulation) _state.filter.regulation = _state.regulations[0] || '';
    if (!_state.filter.deptId && pDepts.length) _state.filter.deptId = String(pDepts[0]._id);
    if (!_state.filter.batch && _state.batches.length) _state.filter.batch = _state.batches[0];
    var validSems = SEM_BY_YEAR[_state.filter.year] || ['I', 'II'];
    if (validSems.indexOf(_state.filter.semester) === -1) _state.filter.semester = validSems[0];

    _state.loaded = true;
  }

  async function loadCurrentSet() {
    var f = _state.filter;
    if (!f.deptId || !f.batch || !f.year || !f.semester) {
      _state.sets = [];
      _state.currentSet = null;
      _state.capacity = null;
      render();
      return;
    }
    _state.loading = true;
    render();
    try {
      var qs = '?deptId=' + encodeURIComponent(f.deptId)
        + '&batch=' + encodeURIComponent(f.batch)
        + '&year=' + encodeURIComponent(f.year)
        + '&semester=' + encodeURIComponent(f.semester);
      if (f.regulation) qs += '&regulation=' + encodeURIComponent(f.regulation);
      var listRes = await req('GET', '/semester-sets' + qs);
      var sets = Array.isArray(listRes?.data) ? listRes.data : [];
      _state.sets = sets;
      if (!sets.length) {
        _state.currentSet = null;
        _state.capacity = null;
      } else {
        var detail = await req('GET', '/semester-sets/' + sets[0]._id);
        _state.currentSet = detail?.data || sets[0];
        var cap = await req('GET', '/semester-sets/' + sets[0]._id + '/capacity').catch(function () { return null; });
        _state.capacity = cap?.data || null;
      }
    } catch (err) {
      _state.currentSet = null;
      _state.capacity = null;
      toast(err.message || 'Could not load semester subject set', 'error');
    } finally {
      _state.loading = false;
      render();
    }
  }

  function renderActiveSetHtml() {
    if (_state.loading) {
      return window.MusterSkeleton ? window.MusterSkeleton.table(5, 5) : '<div class="ttss-card ttss-empty"><p>Loading semester subject set…</p></div>';
    }
    var set = _state.currentSet;
    var f = _state.filter;
    if (!set) {
      var deptObj = programmeDepts().find(function (d) { return String(d._id) === String(f.deptId); });
      var dName = deptObj ? (deptObj.name || deptObj.code) : 'Department';
      return '<div class="ttss-card ttss-empty">'
        + '<div class="ttss-empty-ic">' + iconSvg('book', 24) + '</div>'
        + '<h3>No semester subject set configured</h3>'
        + '<p>No semester set exists yet for <b>' + esc(dName) + '</b> (' + esc(fmtBatch(f.batch)) + ' &middot; ' + esc(ROMAN_LABEL[f.year] || ('Year ' + f.year)) + ' &middot; Sem ' + esc(f.semester) + '). Create a set or clone from an existing term to start timetable planning.</p>'
        + '<div class="ttss-head-actions" style="justify-content:center;">'
        + '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-act="new-set">' + iconSvg('plus', 14) + ' Create new set</button>'
        + '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-act="clone-set">' + iconSvg('copy', 14) + ' Clone from previous</button>'
        + '</div></div>';
    }

    var isLocked = set.status === 'Locked';
    var isDraft = set.status === 'Draft';
    var isApproved = set.status === 'HOD_Approved' || set.status === 'Approved';
    var canEdit = !isLocked && !isApproved;
    var stepIdx = isLocked ? 4 : (isApproved ? 3 : (set.status === 'Submitted' ? 2 : 1));
    var subjects = Array.isArray(set.subjects) ? set.subjects : [];
    var cap = _state.capacity;
    var capAllotted = cap && typeof cap.allotted === 'number' ? cap.allotted : null;
    var capTotal = cap && typeof cap.totalCapacity === 'number' ? cap.totalCapacity : null;
    var capText = capAllotted !== null && capTotal !== null
      ? (capAllotted + ' of ' + capTotal + ' periods planned')
      : (subjects.length + ' subject' + (subjects.length === 1 ? '' : 's') + ' planned');
    var capClass = cap && cap.isOverCapacity ? 'is-over' : (capAllotted !== null ? 'is-ok' : '');

    var deptRef = set.deptId && typeof set.deptId === 'object' ? set.deptId : _state.departments.find(function (d) { return String(d._id) === String(set.deptId); });
    var deptName = set.deptName || (deptRef && deptRef.name) || 'Department';
    var regText = /^regulation/i.test(String(set.regulation || '')) ? set.regulation : ('Regulation ' + (set.regulation || '2025'));

    var steps = [
      { n: 1, label: 'Draft' },
      { n: 2, label: 'Submitted' },
      { n: 3, label: 'HOD approved' },
      { n: 4, label: 'Locked' }
    ];
    var stepperHtml = steps.map(function (st, idx) {
      var cls = st.n === stepIdx ? 'is-active' : (st.n < stepIdx ? 'is-done' : '');
      var item = '<span class="ttss-step ' + cls + '"><span class="ttss-step-num">' + st.n + '</span><span>' + esc(st.label) + '</span></span>';
      return idx < steps.length - 1 ? item + '<span class="ttss-step-line ' + (st.n < stepIdx ? 'is-done' : '') + '"></span>' : item;
    }).join('');

    var actionsHtml = '';
    if (isDraft) {
      actionsHtml = '<button type="button" class="ttss-btn ttss-btn-danger" data-ttss-act="delete-set">' + iconSvg('trash', 14) + ' Delete</button>'
        + '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-act="add-subject">' + iconSvg('plus', 14) + ' Add subject</button>'
        + '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-act="submit-set">' + iconSvg('send', 14) + ' Submit for HOD approval</button>';
    } else if (set.status === 'Submitted') {
      actionsHtml = '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-act="add-subject">' + iconSvg('plus', 14) + ' Add subject</button>'
        + (isHodOnly()
          ? '<a class="ttss-btn ttss-btn-pri" href="/controller/inbox">' + iconSvg('check', 14) + ' Approve in Inbox</a>'
          : '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-act="approve-set">' + iconSvg('check', 14) + ' HOD approve set</button>');
    } else if (isApproved) {
      actionsHtml = '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-act="amend-set">' + iconSvg('edit', 14) + ' Revert to draft</button>'
        + '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-act="lock-set">' + iconSvg('lock', 14) + ' Lock set</button>';
    } else if (isLocked) {
      actionsHtml = '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-act="amend-set">' + iconSvg('unlock', 14) + ' Unlock for amendment</button>';
    }

    var alerts = [];
    if (cap && Array.isArray(cap.flagged)) {
      cap.flagged.forEach(function (fl) {
        if (fl && fl.message && fl.type !== 'info') alerts.push({ blocker: fl.type === 'blocker', text: fl.message });
      });
    }
    var alertsHtml = alerts.length
      ? '<div class="ttss-alerts ' + (alerts.some(function (a) { return a.blocker; }) ? 'is-blocker' : '') + '">'
        + alerts.map(function (a) { return '<div class="ttss-alert-row">' + iconSvg('alert', 14) + '<span>' + esc(a.text) + '</span></div>'; }).join('')
        + '</div>'
      : '';

    var rowsHtml = !subjects.length
      ? '<tr><td colspan="8" style="text-align:center;padding:34px 16px;color:#5c5a80;">No subjects added to this set yet. Click <b>Add subject</b> to add courses from the catalog.</td></tr>'
      : subjects.map(function (entry) {
          var sub = entry.subjectId && typeof entry.subjectId === 'object' ? entry.subjectId : (_state.subjects.find(function (x) { return String(x._id) === String(entry.subjectId); }) || {});
          var subId = String(sub._id || entry.subjectId || '');
          var code = sub.code || sub.courseCode || '—';
          var name = sub.name || 'Subject';
          var type = sub.type || 'Theory';
          var credits = sub.credits != null ? sub.credits : 3;
          var isBlend = Boolean(entry.isBlend || sub.isBlend);
          var tSlots = Number(entry.blendTheorySlots || sub.blendTheorySlots || 4);
          var lSlots = Number(entry.blendLabSlots || sub.blendLabSlots || 3);
          var blk = Number(entry.blockLength || sub.blockLength || (type === 'Lab' ? 3 : 1));
          var target = Number(entry.slotsTarget != null ? entry.slotsTarget : 5);
          var min = Number(entry.slotsMin != null ? entry.slotsMin : target);
          var max = Number(entry.slotsMax != null ? entry.slotsMax : Math.max(target, 7));
          var catRaw = String(entry.category || sub.category || 'easy').toLowerCase();
          var catKey = catRaw === 'hard' ? 'hard' : (catRaw === 'important' ? 'important' : 'easy');
          var catLabel = catKey.charAt(0).toUpperCase() + catKey.slice(1);
          var teachDept = entry.teachingDeptName || (entry.teachingDeptId && entry.teachingDeptId.name) || deptName;
          var cg = (set.combinedGroups || []).find(function (g) {
            return String((g.subjectId && g.subjectId._id) || g.subjectId) === subId;
          });
          var combinedHtml = cg && Array.isArray(cg.classNames) && cg.classNames.length
            ? '<span class="ttss-comb-pill">' + esc(cg.classNames.join(', ')) + '</span>'
            : '<span class="ttss-comb-single">Single</span>';
          var metaText = (isBlend && type !== 'Lab')
            ? ('Blend \u00b7 Theory ' + tSlots + ' + Lab ' + lSlots)
            : (type + ' \u00b7 ' + credits + ' ' + (credits === 1 ? 'credit' : 'credits'));
          var slotsMain = (isBlend && type !== 'Lab') ? (tSlots + ' + ' + lSlots) : String(target);
          var slotsSub = (isBlend && type !== 'Lab') ? 'theory + lab' : (min + ' \u2013 ' + max);
          var blockCell = (isBlend && type !== 'Lab') ? ('1 / ' + blk) : String(blk);
          var rowActions = canEdit
            ? '<div class="ttss-row-actions">'
              + '<button type="button" class="ttss-icon-btn" data-ttss-edit-subj="' + esc(subId) + '" title="Edit subject" aria-label="Edit ' + esc(name) + '">' + iconSvg('edit', 14) + '</button>'
              + '<button type="button" class="ttss-icon-btn" data-ttss-rm-subj="' + esc(subId) + '" title="Remove subject" aria-label="Remove ' + esc(name) + '">' + iconSvg('trash', 14) + '</button>'
              + '</div>'
            : '<span class="ttss-lock-tag" title="' + esc(isLocked ? 'Set is locked' : 'Approved by HOD — revert to draft to edit') + '">' + iconSvg('lock', 13) + '</span>';
          return '<tr>'
            + '<td><span class="ttss-code">' + esc(code) + '</span></td>'
            + '<td><div class="ttss-sub-name">' + esc(name) + '</div><div class="ttss-sub-meta">' + esc(metaText) + '</div></td>'
            + '<td><div class="ttss-slots-main">' + esc(slotsMain) + '</div><div class="ttss-slots-sub">' + esc(slotsSub) + '</div></td>'
            + '<td><span class="ttss-cat-pill is-' + catKey + '">' + esc(catLabel) + '</span></td>'
            + '<td>' + esc(blockCell) + '</td>'
            + '<td>' + esc(teachDept) + '</td>'
            + '<td>' + combinedHtml + '</td>'
            + '<td>' + rowActions + '</td>'
            + '</tr>';
        }).join('');

    return '<section class="ttss-card ttss-set-panel">'
      + '<div class="ttss-set-top">'
      + '<div>'
      + '<h2 class="ttss-set-title">' + esc(deptName) + ' &middot; Batch ' + esc(fmtBatch(set.batch)) + ' &middot; ' + esc(ROMAN_LABEL[set.year] || ('Year ' + set.year)) + ' &middot; Sem ' + esc(set.semester) + '</h2>'
      + '<div class="ttss-set-meta">' + esc(regText) + (set.trackId ? ' &middot; Track ID <b>' + esc(set.trackId) + '</b>' : '') + '</div>'
      + '</div>'
      + '<span class="ttss-cap-badge ' + capClass + '">' + esc(capText) + '</span>'
      + '</div>'
      + '<div class="ttss-flow-bar"><div class="ttss-stepper">' + stepperHtml + '</div><div class="ttss-flow-actions">' + actionsHtml + '</div></div>'
      + alertsHtml
      + '<div class="ttss-table-wrap"><table class="ttss-table">'
      + '<thead><tr><th>Code</th><th>Subject</th><th>Weekly Slots</th><th>Category</th><th>Block</th><th>Teaching Dept</th><th>Combined</th><th></th></tr></thead>'
      + '<tbody>' + rowsHtml + '</tbody>'
      + '</table></div>'
      + '</section>';
  }

  function render() {
    var host = _state.host;
    if (!host) return;
    var f = _state.filter;
    var pDepts = programmeDepts();
    var validSems = SEM_BY_YEAR[f.year] || ['I', 'II'];

    host.innerHTML = '<div class="ttss-root">'
      + '<div class="ttss-head">'
      + '<div>'
      + '<div class="ttss-eyebrow">Academic Curriculum</div>'
      + '<h1 class="ttss-title">Subjects Manager</h1>'
      + '<p class="ttss-sub">Define, approve, and lock semester subject allocations, slots, and combined sections per batch.</p>'
      + '</div>'
      + '<div class="ttss-head-actions">'
      + '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-act="clone-set">' + iconSvg('copy', 14) + ' Clone set</button>'
      + '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-act="new-set">' + iconSvg('plus', 14) + ' New semester set</button>'
      + '</div></div>'
      + '<div class="ttss-card ttss-filter-card"><div class="ttss-filter-ribbon">'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-f-reg">Regulation</label><select id="ttss-f-reg" class="ttss-select">'
      + _state.regulations.map(function (r) { return '<option value="' + esc(r) + '"' + (r === f.regulation ? ' selected' : '') + '>' + esc(/^regulation/i.test(r) ? r : ('Regulation ' + r)) + '</option>'; }).join('')
      + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-f-dept">Department</label><select id="ttss-f-dept" class="ttss-select">'
      + pDepts.map(function (d) { return '<option value="' + esc(d._id) + '"' + (String(d._id) === String(f.deptId) ? ' selected' : '') + '>' + esc(d.name || d.code) + (d.code ? ' (' + esc(d.code) + ')' : '') + '</option>'; }).join('')
      + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-f-batch">Batch</label><select id="ttss-f-batch" class="ttss-select">'
      + _state.batches.map(function (b) { return '<option value="' + esc(b) + '"' + (b === f.batch ? ' selected' : '') + '>' + esc(fmtBatch(b)) + '</option>'; }).join('')
      + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-f-year">Year</label><select id="ttss-f-year" class="ttss-select">'
      + YEAR_LIST.map(function (y) { return '<option value="' + y + '"' + (y === f.year ? ' selected' : '') + '>' + esc(ROMAN_LABEL[y]) + '</option>'; }).join('')
      + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-f-sem">Semester</label><select id="ttss-f-sem" class="ttss-select">'
      + validSems.map(function (s) { return '<option value="' + s + '"' + (s === f.semester ? ' selected' : '') + '>Semester ' + s + '</option>'; }).join('')
      + '</select></div>'
      + '<button type="button" class="ttss-icon-btn" data-ttss-act="refresh" title="Refresh" aria-label="Refresh subject set">' + iconSvg('refresh', 15) + '</button>'
      + '</div></div>'
      + renderActiveSetHtml()
      + '</div>';
  }

  function closeModal() {
    if (_state.modalEl && _state.modalEl.parentNode) _state.modalEl.parentNode.removeChild(_state.modalEl);
    _state.modalEl = null;
  }

  function openModal(title, bodyHtml, footerHtml, onBind) {
    closeModal();
    var wrap = document.createElement('div');
    wrap.className = 'ttss-modal-bg';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.innerHTML = '<div class="ttss-modal">'
      + '<div class="ttss-modal-hd"><h3>' + esc(title) + '</h3><button type="button" class="ttss-icon-btn" data-ttss-close="1" aria-label="Close modal">' + iconSvg('x', 16) + '</button></div>'
      + '<div class="ttss-modal-body">' + bodyHtml + '</div>'
      + '<div class="ttss-modal-ft">' + footerHtml + '</div>'
      + '</div>';
    wrap.addEventListener('click', function (e) {
      if (e.target === wrap || e.target.closest('[data-ttss-close]')) closeModal();
    });
    document.body.appendChild(wrap);
    _state.modalEl = wrap;
    if (typeof onBind === 'function') onBind(wrap);
  }

  function openNewSetModal() {
    var f = _state.filter;
    var pDepts = programmeDepts();
    var validSems = SEM_BY_YEAR[f.year] || ['I', 'II'];
    openModal(
      'New Semester Subject Set',
      '<div class="ttss-modal-grid">'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-ns-reg">Regulation</label><select id="ttss-ns-reg" class="ttss-select">' + _state.regulations.map(function (r) { return '<option value="' + esc(r) + '"' + (r === f.regulation ? ' selected' : '') + '>' + esc(r) + '</option>'; }).join('') + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-ns-dept">Department</label><select id="ttss-ns-dept" class="ttss-select">' + pDepts.map(function (d) { return '<option value="' + esc(d._id) + '"' + (String(d._id) === String(f.deptId) ? ' selected' : '') + '>' + esc(d.name || d.code) + '</option>'; }).join('') + '</select></div>'
      + '</div>'
      + '<div class="ttss-modal-grid-3">'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-ns-batch">Batch</label><select id="ttss-ns-batch" class="ttss-select">' + _state.batches.map(function (b) { return '<option value="' + esc(b) + '"' + (b === f.batch ? ' selected' : '') + '>' + esc(fmtBatch(b)) + '</option>'; }).join('') + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-ns-year">Year</label><select id="ttss-ns-year" class="ttss-select">' + YEAR_LIST.map(function (y) { return '<option value="' + y + '"' + (y === f.year ? ' selected' : '') + '>' + esc(ROMAN_LABEL[y]) + '</option>'; }).join('') + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-ns-sem">Semester</label><select id="ttss-ns-sem" class="ttss-select">' + validSems.map(function (s) { return '<option value="' + s + '"' + (s === f.semester ? ' selected' : '') + '>Sem ' + s + '</option>'; }).join('') + '</select></div>'
      + '</div>',
      '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-close="1">Cancel</button>'
      + '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-save="new-set">Create set</button>',
      function (el) {
        var yr = el.querySelector('#ttss-ns-year');
        var sem = el.querySelector('#ttss-ns-sem');
        yr.addEventListener('change', function () {
          var sems = SEM_BY_YEAR[yr.value] || ['I', 'II'];
          sem.innerHTML = sems.map(function (s) { return '<option value="' + s + '">Sem ' + s + '</option>'; }).join('');
        });
        el.querySelector('[data-ttss-save="new-set"]').addEventListener('click', async function () {
          var body = {
            regulation: el.querySelector('#ttss-ns-reg').value,
            deptId: el.querySelector('#ttss-ns-dept').value,
            batch: el.querySelector('#ttss-ns-batch').value,
            year: yr.value,
            semester: sem.value,
            subjects: []
          };
          try {
            await req('POST', '/semester-sets', body);
            _state.filter = { regulation: body.regulation, deptId: body.deptId, batch: body.batch, year: body.year, semester: body.semester };
            closeModal();
            toast('Semester subject set created', 'success');
            await loadCurrentSet();
          } catch (err) { toast(err.message, 'error'); }
        });
      }
    );
  }

  async function openCloneSetModal() {
    var listRes = await req('GET', '/semester-sets' + (_state.filter.deptId ? '?deptId=' + encodeURIComponent(_state.filter.deptId) : '')).catch(function () { return { data: [] }; });
    var sources = Array.isArray(listRes?.data) ? listRes.data : [];
    if (!sources.length) { toast('No existing subject sets found to clone from', 'warn'); return; }
    var f = _state.filter;
    var validSems = SEM_BY_YEAR[f.year] || ['I', 'II'];
    openModal(
      'Clone Subject Set',
      '<div class="ttss-field"><label class="ttss-label" for="ttss-cl-src">Source Set</label><select id="ttss-cl-src" class="ttss-select">'
      + sources.map(function (s) { return '<option value="' + esc(s._id) + '">' + esc((s.deptId && s.deptId.name) || 'Dept') + ' \u00b7 ' + esc(fmtBatch(s.batch)) + ' \u00b7 Year ' + esc(s.year) + ' \u00b7 Sem ' + esc(s.semester) + '</option>'; }).join('')
      + '</select></div>'
      + '<div class="ttss-modal-grid-3">'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-cl-batch">Target Batch</label><select id="ttss-cl-batch" class="ttss-select">' + _state.batches.map(function (b) { return '<option value="' + esc(b) + '"' + (b === f.batch ? ' selected' : '') + '>' + esc(fmtBatch(b)) + '</option>'; }).join('') + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-cl-year">Target Year</label><select id="ttss-cl-year" class="ttss-select">' + YEAR_LIST.map(function (y) { return '<option value="' + y + '"' + (y === f.year ? ' selected' : '') + '>' + esc(ROMAN_LABEL[y]) + '</option>'; }).join('') + '</select></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-cl-sem">Target Sem</label><select id="ttss-cl-sem" class="ttss-select">' + validSems.map(function (s) { return '<option value="' + s + '"' + (s === f.semester ? ' selected' : '') + '>Sem ' + s + '</option>'; }).join('') + '</select></div>'
      + '</div>',
      '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-close="1">Cancel</button>'
      + '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-save="clone">Clone set</button>',
      function (el) {
        var yr = el.querySelector('#ttss-cl-year');
        var sem = el.querySelector('#ttss-cl-sem');
        yr.addEventListener('change', function () {
          var sems = SEM_BY_YEAR[yr.value] || ['I', 'II'];
          sem.innerHTML = sems.map(function (s) { return '<option value="' + s + '">Sem ' + s + '</option>'; }).join('');
        });
        el.querySelector('[data-ttss-save="clone"]').addEventListener('click', async function () {
          var srcId = el.querySelector('#ttss-cl-src').value;
          try {
            await req('POST', '/semester-sets/' + srcId + '/clone', {
              targetBatch: el.querySelector('#ttss-cl-batch').value,
              targetYear: yr.value,
              targetSemester: sem.value
            });
            _state.filter.batch = el.querySelector('#ttss-cl-batch').value;
            _state.filter.year = yr.value;
            _state.filter.semester = sem.value;
            closeModal();
            toast('Subject set cloned', 'success');
            await loadCurrentSet();
          } catch (err) { toast(err.message, 'error'); }
        });
      }
    );
  }

  function openSubjectModal(editSubjectId) {
    var set = _state.currentSet;
    if (!set) return;
    var existing = editSubjectId
      ? (set.subjects || []).find(function (e) { return String((e.subjectId && e.subjectId._id) || e.subjectId) === String(editSubjectId); })
      : null;
    var existingSub = existing && existing.subjectId && typeof existing.subjectId === 'object' ? existing.subjectId : null;
    var existingCg = existing ? (set.combinedGroups || []).find(function (g) { return String((g.subjectId && g.subjectId._id) || g.subjectId) === String(editSubjectId); }) : null;
    var selectedClassIds = new Set((existingCg && Array.isArray(existingCg.classIds) ? existingCg.classIds : []).map(function (c) { return String((c && c._id) || c); }));

    var usedIds = new Set((set.subjects || []).map(function (e) { return String((e.subjectId && e.subjectId._id) || e.subjectId); }));
    var catalogOpts = _state.subjects.filter(function (s) {
      return existing ? String(s._id) === String(editSubjectId) : !usedIds.has(String(s._id));
    });
    if (!catalogOpts.length) { toast('All catalog subjects are already in this set', 'warn'); return; }

    var setDeptId = String((set.deptId && set.deptId._id) || set.deptId || '');
    var deptClasses = _state.classes.filter(function (c) { return String((c.deptId && c.deptId._id) || c.deptId || '') === setDeptId; });
    var curTeachDept = String((existing && existing.teachingDeptId && (existing.teachingDeptId._id || existing.teachingDeptId)) || setDeptId);
    var curCat = String((existing && existing.category) || (existingSub && existingSub.category) || 'easy').toLowerCase();

    openModal(
      existing ? 'Edit Subject in Set' : 'Add Subject to Set',
      '<div class="ttss-field"><label class="ttss-label" for="ttss-sm-subj">Subject</label><select id="ttss-sm-subj" class="ttss-select"' + (existing ? ' disabled' : '') + '>'
      + catalogOpts.map(function (s) { return '<option value="' + esc(s._id) + '">' + esc((s.courseCode || s.code || '') + ' \u2014 ' + (s.name || 'Subject')) + '</option>'; }).join('')
      + '</select></div>'
      + '<div class="ttss-modal-grid-3">'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-sm-min">Min Slots</label><input id="ttss-sm-min" type="number" min="0" max="20" class="ttss-input" value="' + esc(existing && existing.slotsMin != null ? existing.slotsMin : 3) + '"></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-sm-tgt">Target Slots</label><input id="ttss-sm-tgt" type="number" min="0" max="20" class="ttss-input" value="' + esc(existing && existing.slotsTarget != null ? existing.slotsTarget : 5) + '"></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-sm-max">Max Slots</label><input id="ttss-sm-max" type="number" min="0" max="20" class="ttss-input" value="' + esc(existing && existing.slotsMax != null ? existing.slotsMax : 6) + '"></div>'
      + '</div>'
      + '<div class="ttss-modal-grid">'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-sm-blk">Block Length</label><input id="ttss-sm-blk" type="number" min="1" max="8" class="ttss-input" value="' + esc(existing && existing.blockLength != null ? existing.blockLength : 1) + '"></div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-sm-cat">Category</label><select id="ttss-sm-cat" class="ttss-select">'
      + ['easy', 'important', 'hard'].map(function (c) { return '<option value="' + c + '"' + (c === curCat ? ' selected' : '') + '>' + c.charAt(0).toUpperCase() + c.slice(1) + '</option>'; }).join('')
      + '</select></div>'
      + '</div>'
      + '<div class="ttss-field"><label class="ttss-label" for="ttss-sm-tdept">Teaching Department</label><select id="ttss-sm-tdept" class="ttss-select">'
      + _state.departments.map(function (d) { return '<option value="' + esc(d._id) + '"' + (String(d._id) === curTeachDept ? ' selected' : '') + '>' + esc(d.name || d.code) + (isServiceDept(d) ? ' (Service)' : '') + '</option>'; }).join('')
      + '</select></div>'
      + (deptClasses.length
        ? '<div class="ttss-field"><span class="ttss-label">Combined Sections (optional)</span><div class="ttss-pill-list" id="ttss-sm-comb">'
          + deptClasses.map(function (c) {
              var on = selectedClassIds.has(String(c._id));
              return '<button type="button" class="ttss-pill-chk' + (on ? ' is-on' : '') + '" data-cls-id="' + esc(c._id) + '" data-cls-name="' + esc(c.name) + '">' + esc(c.name) + '</button>';
            }).join('')
          + '</div></div>'
        : ''),
      '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-close="1">Cancel</button>'
      + '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-save="subject">' + (existing ? 'Save changes' : 'Add subject') + '</button>',
      function (el) {
        el.querySelectorAll('.ttss-pill-chk').forEach(function (btn) {
          btn.addEventListener('click', function () { btn.classList.toggle('is-on'); });
        });
        el.querySelector('[data-ttss-save="subject"]').addEventListener('click', async function () {
          var subId = el.querySelector('#ttss-sm-subj').value;
          var tDeptId = el.querySelector('#ttss-sm-tdept').value;
          var tDept = _state.departments.find(function (d) { return String(d._id) === String(tDeptId); });
          var entry = {
            subjectId: subId,
            teachingDeptId: tDeptId || null,
            teachingDeptName: tDept ? tDept.name : '',
            slotsMin: Number(el.querySelector('#ttss-sm-min').value) || 0,
            slotsTarget: Number(el.querySelector('#ttss-sm-tgt').value) || 0,
            slotsMax: Number(el.querySelector('#ttss-sm-max').value) || 0,
            blockLength: Math.max(1, Number(el.querySelector('#ttss-sm-blk').value) || 1),
            category: el.querySelector('#ttss-sm-cat').value
          };
          var nextSubjects = (set.subjects || []).map(function (e) {
            return {
              subjectId: String((e.subjectId && e.subjectId._id) || e.subjectId),
              teachingDeptId: e.teachingDeptId ? String((e.teachingDeptId && e.teachingDeptId._id) || e.teachingDeptId) : null,
              teachingDeptName: e.teachingDeptName || '',
              slotsMin: e.slotsMin,
              slotsTarget: e.slotsTarget,
              slotsMax: e.slotsMax,
              blockLength: e.blockLength,
              isBlend: Boolean(e.isBlend),
              blendTheorySlots: e.blendTheorySlots,
              blendLabSlots: e.blendLabSlots,
              category: e.category,
              component: e.component
            };
          });
          var idx = nextSubjects.findIndex(function (e) { return e.subjectId === String(subId); });
          if (idx >= 0) nextSubjects[idx] = Object.assign({}, nextSubjects[idx], entry);
          else nextSubjects.push(entry);

          var picked = Array.from(el.querySelectorAll('.ttss-pill-chk.is-on'));
          var nextCombined = (set.combinedGroups || []).filter(function (g) {
            return String((g.subjectId && g.subjectId._id) || g.subjectId) !== String(subId);
          }).map(function (g) {
            return {
              subjectId: String((g.subjectId && g.subjectId._id) || g.subjectId),
              subjectName: g.subjectName || '',
              classIds: (g.classIds || []).map(function (c) { return String((c && c._id) || c); }),
              classNames: Array.isArray(g.classNames) ? g.classNames : []
            };
          });
          if (picked.length >= 2) {
            var subObj = _state.subjects.find(function (s) { return String(s._id) === String(subId); });
            nextCombined.push({
              subjectId: String(subId),
              subjectName: subObj ? subObj.name : '',
              classIds: picked.map(function (b) { return b.getAttribute('data-cls-id'); }),
              classNames: picked.map(function (b) { return b.getAttribute('data-cls-name'); })
            });
          }

          try {
            await req('PUT', '/semester-sets/' + set._id, { subjects: nextSubjects, combinedGroups: nextCombined });
            closeModal();
            toast(existing ? 'Subject updated' : 'Subject added to set', 'success');
            await loadCurrentSet();
          } catch (err) { toast(err.message, 'error'); }
        });
      }
    );
  }

  function openAmendModal() {
    var set = _state.currentSet;
    if (!set) return;
    openModal(
      set.status === 'Locked' ? 'Unlock for Amendment' : 'Revert to Draft',
      '<div class="ttss-field"><label class="ttss-label" for="ttss-am-reason">Reason (optional)</label><textarea id="ttss-am-reason" class="ttss-textarea" placeholder="Explain why this subject set needs changes…"></textarea></div>',
      '<button type="button" class="ttss-btn ttss-btn-out" data-ttss-close="1">Cancel</button>'
      + '<button type="button" class="ttss-btn ttss-btn-pri" data-ttss-save="amend">Confirm</button>',
      function (el) {
        el.querySelector('[data-ttss-save="amend"]').addEventListener('click', async function () {
          try {
            await req('POST', '/semester-sets/' + set._id + '/amend', { reason: el.querySelector('#ttss-am-reason').value.trim() });
            closeModal();
            toast('Subject set returned to Draft', 'success');
            await loadCurrentSet();
          } catch (err) { toast(err.message, 'error'); }
        });
      }
    );
  }

  async function removeSubject(subId) {
    var set = _state.currentSet;
    if (!set) return;
    var ok = typeof root.showConfirm === 'function' ? await root.showConfirm('Remove this subject from the semester set?', 'Remove Subject') : window.confirm('Remove this subject from the semester set?');
    if (!ok) return;
    var nextSubjects = (set.subjects || []).filter(function (e) {
      return String((e.subjectId && e.subjectId._id) || e.subjectId) !== String(subId);
    }).map(function (e) {
      return {
        subjectId: String((e.subjectId && e.subjectId._id) || e.subjectId),
        teachingDeptId: e.teachingDeptId ? String((e.teachingDeptId && e.teachingDeptId._id) || e.teachingDeptId) : null,
        teachingDeptName: e.teachingDeptName || '',
        slotsMin: e.slotsMin, slotsTarget: e.slotsTarget, slotsMax: e.slotsMax,
        blockLength: e.blockLength, isBlend: Boolean(e.isBlend),
        blendTheorySlots: e.blendTheorySlots, blendLabSlots: e.blendLabSlots,
        category: e.category, component: e.component
      };
    });
    try {
      await req('PUT', '/semester-sets/' + set._id, { subjects: nextSubjects });
      toast('Subject removed from set', 'success');
      await loadCurrentSet();
    } catch (err) { toast(err.message, 'error'); }
  }

  function bindHost(host) {
    if (!host || host._ttssBound) return;
    host._ttssBound = true;
    host.addEventListener('change', function (e) {
      var id = e.target && e.target.id;
      if (id === 'ttss-f-reg') _state.filter.regulation = e.target.value;
      else if (id === 'ttss-f-dept') _state.filter.deptId = e.target.value;
      else if (id === 'ttss-f-batch') _state.filter.batch = e.target.value;
      else if (id === 'ttss-f-year') {
        _state.filter.year = e.target.value;
        var sems = SEM_BY_YEAR[_state.filter.year] || ['I', 'II'];
        if (sems.indexOf(_state.filter.semester) === -1) _state.filter.semester = sems[0];
      } else if (id === 'ttss-f-sem') _state.filter.semester = e.target.value;
      else return;
      loadCurrentSet();
    });
    host.addEventListener('click', async function (e) {
      var editBtn = e.target.closest('[data-ttss-edit-subj]');
      if (editBtn) { openSubjectModal(editBtn.getAttribute('data-ttss-edit-subj')); return; }
      var rmBtn = e.target.closest('[data-ttss-rm-subj]');
      if (rmBtn) { removeSubject(rmBtn.getAttribute('data-ttss-rm-subj')); return; }
      var actBtn = e.target.closest('[data-ttss-act]');
      if (!actBtn) return;
      var act = actBtn.getAttribute('data-ttss-act');
      if (act === 'new-set') openNewSetModal();
      else if (act === 'clone-set') openCloneSetModal();
      else if (act === 'add-subject') openSubjectModal(null);
      else if (act === 'amend-set') openAmendModal();
      else if (act === 'refresh') { await ensureCatalogData(true); await loadCurrentSet(); }
      else if (act === 'submit-set' && _state.currentSet) {
        try { await req('POST', '/semester-sets/' + _state.currentSet._id + '/submit', {}); toast('Submitted for HOD approval', 'success'); await loadCurrentSet(); } catch (err) { toast(err.message, 'error'); }
      } else if (act === 'approve-set' && _state.currentSet) {
        try { await req('POST', '/semester-sets/' + _state.currentSet._id + '/approve', {}); toast('Subject set approved', 'success'); await loadCurrentSet(); } catch (err) { toast(err.message, 'error'); }
      } else if (act === 'lock-set' && _state.currentSet) {
        try { await req('POST', '/semester-sets/' + _state.currentSet._id + '/lock', {}); toast('Subject set locked', 'success'); await loadCurrentSet(); } catch (err) { toast(err.message, 'error'); }
      } else if (act === 'delete-set' && _state.currentSet) {
        var ok = typeof root.showConfirm === 'function' ? await root.showConfirm('Delete this draft semester subject set?', 'Delete Set') : window.confirm('Delete this draft semester subject set?');
        if (!ok) return;
        try { await req('DELETE', '/semester-sets/' + _state.currentSet._id); toast('Subject set deleted', 'success'); await loadCurrentSet(); } catch (err) { toast(err.message, 'error'); }
      }
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && _state.modalEl) closeModal();
  });

  async function mount(hostEl) {
    if (!hostEl) return;
    _state.host = hostEl;
    bindHost(hostEl);
    hostEl.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.page(2, 4) : '<div class="ttss-card ttss-empty"><p>Loading Subjects Manager…</p></div>';
    await ensureCatalogData(false);
    await loadCurrentSet();
  }

  function getActiveTab() {
    return _state.activeTab;
  }

  function setActiveTab(tab) {
    _state.activeTab = tab === 'sets' ? 'sets' : 'catalog';
    return _state.activeTab;
  }

  root.TTSubjectSets = {
    mount: mount,
    renderToggle: renderToggle,
    getActiveTab: getActiveTab,
    setActiveTab: setActiveTab,
    refresh: loadCurrentSet
  };
})(typeof window !== 'undefined' ? window : globalThis);
