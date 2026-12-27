/* public/js/pages/admin.accounts.js
 * Executive Roles & Access > Portal Admins, "People" view, and the account popup (v3.11 plan 6).
 * One row per person. The server says what may be done to each account (`can`) and checks it again.
 * Every value goes through esc().
 */
(function (window, document) {
  'use strict';

  var esc = function (s) { return window.escapeHtml(s === null || s === undefined ? '' : String(s)); };
  var icon = function (name, size) { return '<re-icon icon="' + name + '" size="' + (size || 14) + '"></re-icon>'; };
  var STATUS = { active: ['Active', 'ok'], paused: ['Paused', 'warn'], locked: ['Locked', 'bad'], closed: ['Closed', 'off'], none: ['No sign-in', 'off'] };
  var SCOPE = { institution: 'Whole college', department: 'Department', own: 'Own records', assigned: 'Assigned' };
  var TEACHER_TABS = [['details', 'Details', 'user'], ['access', 'Access', 'shield'], ['signin', 'Sign-in', 'lock'], ['activity', 'Activity', 'activity'], ['advanced', 'Advanced', 'sliders']];
  var STUDENT_TABS = TEACHER_TABS.filter(function (t) { return t[0] !== 'access'; });
  var list = { q: '', status: '', group: '', page: 1, timer: 0, asked: 0 };
  var acc = null; // the open account: { kind, id, tab, data, box }

  function call(method, path, body) { return window.apiCall(method, '/accounts' + path, body).then(function (r) { return r.data; }); }
  function toast(msg, state, err) { if (window.dbToast) window.dbToast(msg, state, err); }
  function day(v) { var d = new Date(v); return !v || isNaN(d) ? '' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function moment(v) { var d = new Date(v); return !v || isNaN(d) ? '' : day(v) + ', ' + d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }); }
  function forInput(v) { var d = new Date(v); return !v || isNaN(d) ? '' : d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function initials(name) { var w = String(name || '?').trim().split(/\s+/); return (w[0][0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase(); }
  function badge(status) { var s = STATUS[status] || [status, 'off']; return '<span class="ac-st is-' + s[1] + '">' + esc(s[0]) + '</span>'; }
  function chips(items, cls, max) {
    var shown = items.slice(0, max || items.length);
    var more = items.length - shown.length;
    return shown.map(function (t) { return '<span class="ac-chip ' + (cls || '') + '">' + esc(t) + '</span>'; }).join('') +
      (more > 0 ? '<span class="ac-chip is-more" title="' + esc(items.slice(shown.length).join(', ')) + '">+' + more + '</span>' : '');
  }

  // ── People list ──────────────────────────────────────────────────────────────────────────────────────
  function rowHtml(r) {
    var who = r.kind + '/' + r.id;
    var paused = r.status !== 'active' && r.status !== 'none';
    return '<li class="ac-row" data-who="' + who + '">' +
      '<button type="button" class="ac-who" data-open="details"><span class="ac-av' + (r.kind === 'student' ? ' is-stu' : '') + '">' + esc(initials(r.name)) + '</span>' +
        '<span><b>' + esc(r.name) + (r.you ? ' <i>You</i>' : '') + '</b><small>@' + esc(r.username) + '</small></span></button>' +
      '<div class="ac-place"><span>' + esc(r.dept || 'No department') + '</span><small>' + esc(r.meta) + '</small></div>' +
      '<div class="ac-chips">' + chips(r.roles, 'is-role', 3) + chips(r.pages.map(function (p) { return p.name; }), '', 3) + '</div>' +
      '<div>' + badge(r.status) + '</div>' +
      '<div class="ac-act">' + (r.can.edit
        ? '<button type="button" class="ac-btn" data-open="details">' + icon('edit-3', 13) + 'Edit</button>' +
          (r.status === 'none' ? '' : '<button type="button" class="ac-btn" data-access="' + (paused ? (r.status === 'closed' ? 'reopen' : 'resume') : 'pause') + '">' + icon(paused ? 'play' : 'pause', 13) + (r.status === 'closed' ? 'Reopen' : paused ? 'Resume' : 'Pause') + '</button>')
        : '<button type="button" class="ac-btn" data-open="details">' + icon('eye', 13) + 'View</button>') + '</div></li>';
  }

  function groupHtml(g) {
    if (!g.total && !list.q && !list.status && !list.group) return '';
    var all = Boolean(list.group);
    var pages = Math.ceil(g.total / 50);
    var foot = '';
    if (all && pages > 1) {
      foot = '<div class="ac-foot"><span>Page ' + list.page + ' of ' + pages + '</span><button type="button" class="ac-btn" data-page="-1"' + (list.page < 2 ? ' disabled' : '') + '>Previous</button><button type="button" class="ac-btn" data-page="1"' + (list.page >= pages ? ' disabled' : '') + '>Next</button></div>';
    } else if (g.total > g.rows.length) {
      foot = '<div class="ac-foot"><span>Showing ' + g.rows.length + ' of ' + g.total + '</span><button type="button" class="ac-btn" data-group="' + g.key + '">See all</button></div>';
    }
    return '<section class="ac-group"><header><h3>' + esc(g.label) + '</h3><span>' + g.total + '</span>' +
      (all ? '<button type="button" class="ac-link" data-group="">' + icon('chevron-left', 13) + 'All groups</button>' : '') + '</header>' +
      (g.rows.length ? '<ul>' + g.rows.map(rowHtml).join('') + '</ul>' : '<p class="ac-none">Nobody matches.</p>') + foot + '</section>';
  }

  function root() { return document.getElementById('acc-people'); }

  function frame() {
    root().innerHTML = '<div class="ac-tools"><label class="ac-search">' + icon('search', 15) + '<input type="search" id="ac-q" placeholder="Name, username, register number, role or page" aria-label="Search people"></label>' +
      '<select id="ac-status" class="fc" aria-label="Status"><option value="">Any status</option><option value="active">Active</option><option value="paused">Paused</option><option value="locked">Locked</option><option value="closed">Closed</option></select></div>' +
      '<div id="ac-groups" aria-live="polite"></div>';
    document.getElementById('ac-q').addEventListener('input', function (e) {
      clearTimeout(list.timer);
      list.timer = setTimeout(function () { list.q = e.target.value.trim(); list.page = 1; load(); }, 300);
    });
    document.getElementById('ac-status').addEventListener('change', function (e) { list.status = e.target.value; list.page = 1; load(); });
    document.getElementById('ac-groups').addEventListener('click', onListClick);
  }

  function load(quiet) {
    var box = document.getElementById('ac-groups');
    var asked = ++list.asked;
    if (!quiet) box.innerHTML = '<div class="ui-skeleton-list">' + new Array(5).join('<div class="ui-skeleton-row"><div class="ui-skeleton ui-skeleton-avatar" style="width:36px;height:36px"></div><div style="flex:1"><div class="ui-skeleton ui-skeleton-title" style="width:40%;height:13px"></div></div></div>') + '</div>';
    var p = new URLSearchParams();
    if (list.q.length > 1) p.set('q', list.q);
    if (list.status) p.set('status', list.status);
    if (list.group) { p.set('group', list.group); p.set('page', list.page); }
    return call('GET', '/?' + p).then(function (data) {
      if (asked !== list.asked) return;
      box.innerHTML = data.groups.map(groupHtml).join('') || '<p class="ac-none">Nobody matches.</p>';
    }).catch(function (err) {
      if (asked !== list.asked) return;
      box.innerHTML = '<p class="ac-none">The list could not be loaded. <button type="button" class="ac-link" data-again>Try again</button></p>';
      toast('Unable to load the people list', 'error', err);
    });
  }

  function onListClick(e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.again !== undefined) return load();
    if (b.dataset.group !== undefined) { list.group = b.dataset.group; list.page = 1; return load(); }
    if (b.dataset.page) { list.page += Number(b.dataset.page); return load(); }
    var row = b.closest('.ac-row').dataset.who.split('/');
    if (b.dataset.access) return changeAccess(row[0], row[1], b.dataset.access, b.closest('.ac-row').querySelector('b').firstChild.textContent, b).then(function (ok) { if (ok) load(true); });
    (row[0] === 'student' ? window.openStudentAccount : window.openTeacherAccount)(row[1]);
  }

  function show() {
    if (!document.getElementById('ac-groups')) frame();
    return load();
  }

  // ── Pause, resume, close, reopen ─────────────────────────────────────────────────────────────────────
  var ASK = {
    pause: ['Pause this account?', 'cannot sign in until you resume the account. Any open sessions end now. Nothing is deleted.', 'Pause'],
    close: ['Close this account?', 'cannot sign in any more. Records stay, and you can reopen the account later.', 'Close account']
  };
  function changeAccess(kind, id, op, name, btn) {
    var ask = ASK[op];
    var reason = ask ? Promise.resolve(window.showPrompt({ title: ask[0], message: name + ' ' + ask[1] + ' You can write the reason; it goes to the logs.', defaultValue: '', confirmText: ask[2] })) : Promise.resolve('');
    return reason.then(function (text) {
      if (text === null || text === undefined || text === false) return false;
      return window.withBtn(btn, { busy: 'Saving…', done: 'Done' }, function () {
        return call('POST', '/' + kind + '/' + id + '/access', { op: op, reason: String(text).trim().slice(0, 300) });
      }).then(function () {
        toast({ pause: 'Account paused', resume: 'Account resumed', close: 'Account closed', reopen: 'Account reopened' }[op], 'success');
        return true;
      });
    }).catch(function (err) { toast(err.message || 'Unable to change this account', 'error', err); return false; });
  }

  // ── Account popup ────────────────────────────────────────────────────────────────────────────────────
  function field(label, name, value, o) {
    o = o || {};
    var id = 'ac-f-' + name;
    var attrs = ' id="' + id + '" name="' + name + '"' + (o.off ? ' disabled' : '');
    var input = o.options
      ? '<select class="fc"' + attrs + '>' + o.options.map(function (x) { return '<option value="' + esc(x[0]) + '"' + (String(x[0]) === String(value) ? ' selected' : '') + '>' + esc(x[1]) + '</option>'; }).join('') + '</select>'
      : '<input class="fc" type="' + (o.type || 'text') + '"' + attrs + ' value="' + esc(value) + '" autocomplete="off"' + (o.max ? ' maxlength="' + o.max + '"' : '') + '>';
    return '<div class="ac-f"><label for="' + id + '">' + esc(label) + '</label>' + input + (o.note ? '<small>' + esc(o.note) + '</small>' : '') + '</div>';
  }

  function detailsHtml(d) {
    var v = d.details, off = !d.can.edit;
    var depts = [['', 'No department']].concat(d.departments.map(function (x) { return [x.id, x.name]; }));
    var userNote = off || d.can.username ? '' : 'An admin username cannot be changed.';
    var accessCount = (d.roles ? d.roles.length : 0) + (d.grants ? d.grants.length : 0);
    var glance = '<div class="ac-glance">' +
      '<div class="ac-glance-card"><span>Last sign-in</span><b>' + esc(d.lastSignIn ? day(d.lastSignIn) : 'Not yet') + '</b></div>' +
      '<div class="ac-glance-card"><span>Open sessions</span><b>' + esc(d.sessions ? d.sessions + ' active' : 'None') + '</b></div>' +
      '<div class="ac-glance-card"><span>' + (d.kind === 'teacher' ? 'Roles &amp; grants' : 'Class') + '</span><b>' + esc(d.kind === 'teacher' ? (accessCount ? accessCount + ' assigned' : 'Faculty only') : (v.className || 'Not set')) + '</b></div>' +
      '<div class="ac-glance-card"><span>Track ID</span><b class="ac-mono">' + esc(d.trackId || '—') + '</b></div>' +
      '</div>';
    var identityFields = field('Full name', 'fullName', v.fullName, { off: off, max: 120 }) +
      field('Username', 'username', v.username, { off: !d.can.username, max: 64, note: userNote }) +
      field('Email', 'email', v.email, { off: off, type: 'email', max: 254 });
    var orgFields = '';
    if (d.kind === 'teacher') {
      identityFields += field('Name shown to others', 'displayName', v.displayName, { off: off, max: 160, note: 'Shown on timetables and attendance sheets.' });
      orgFields = field('Employee number', 'employeeNo', v.employeeNo, { off: off, max: 32 }) +
        field('Designation', 'designation', v.designation, { off: off, max: 64 }) +
        field('Department', 'deptId', v.deptId, { off: off, options: depts }) +
        field('Gender', 'gender', v.gender, { off: off, options: [['unspecified', 'Not given'], ['female', 'Female'], ['male', 'Male'], ['other', 'Other']] });
    } else {
      identityFields += field('Gender', 'gender', v.gender, { off: off, options: [['Male', 'Male'], ['Female', 'Female'], ['Other', 'Other']] });
      orgFields = field('Register number', 'registerNo', v.registerNo, { off: off, max: 32 }) +
        field('Roll number', 'rollNo', v.rollNo, { off: off, max: 32 }) +
        field('Department', 'deptId', v.deptId, { off: off, options: depts.slice(1) }) +
        field('Class', 'classId', v.classId, { off: off, options: classOptions(d.classes, v) }) +
        field('Stays in', 'residency', v.residency, { off: off, options: [['dayscholar', 'Day scholar'], ['hostel', 'Hostel']] }) +
        field('Admission', 'admissionType', v.admissionType, { off: off, options: [['Regular', 'Regular'], ['Lateral Entry', 'Lateral entry']] }) +
        field('Class representative', 'isRep', String(v.isRep), { off: off, options: [['false', 'No'], ['true', 'Yes']] });
    }
    return glance +
      '<form id="ac-form" class="ac-sections" novalidate>' +
      '<section class="ac-sec-card"><div class="ac-sec-hd">' + icon('user', 15) + '<span>Identity &amp; Contact</span><small>Basic profile</small></div><div class="ac-form-grid">' + identityFields + '</div></section>' +
      '<section class="ac-sec-card"><div class="ac-sec-hd">' + icon(d.kind === 'teacher' ? 'briefcase' : 'graduation-cap', 15) + '<span>' + (d.kind === 'teacher' ? 'Position &amp; Department' : 'Academic Placement') + '</span><small>' + (d.kind === 'teacher' ? 'Staff record' : 'Enrollment') + '</small></div><div class="ac-form-grid">' + orgFields + '</div></section>' +
      '</form>';
  }
  function classOptions(classes, v) {
    var known = classes.some(function (c) { return c.id === v.classId; });
    return (known ? [] : [['', v.className ? v.className + ' (not in the list)' : 'Choose a class']]).concat(classes.map(function (c) { return [c.id, c.name + (c.batch ? ' (' + c.batch + ')' : '')]; }));
  }

  function changedFields() {
    var form = acc.box.querySelector('#ac-form');
    if (!form) return {};
    var out = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.disabled) return;
      var was = acc.data.details[el.name];
      if (el.name === 'gender' && !was) was = 'unspecified';
      if (el.value.trim() === String(was === undefined || was === null ? '' : was)) return;
      if ((el.name === 'deptId' || el.name === 'classId') && !el.value) return;
      out[el.name] = el.name === 'isRep' ? el.value === 'true' : el.value.trim();
    });
    return out;
  }

  function accessHtml(d) {
    var given = d.grants.map(function (g) {
      var state = g.paused ? ['Off', 'off'] : g.live ? [g.until ? 'Until ' + day(g.until) : 'No end date', 'ok'] : ['Ended ' + day(g.until), 'off'];
      return '<div class="ac-grant" data-grant="' + esc(g.id) + '"><div class="ac-item"><span class="ac-item-ic">' + icon('key', 15) + '</span><div><b>' + esc(g.name) + '</b><small>' + esc(SCOPE[g.scope] || g.scope) + (g.by ? ' · given by ' + esc(g.by) : '') + (g.at ? ', ' + day(g.at) : '') + '</small></div>' +
        '<span class="ac-st is-' + state[1] + '">' + esc(state[0]) + '</span>' +
        (d.can.grants ? '<button type="button" class="ac-btn" data-do="grant-edit">Change</button><button type="button" class="ac-btn is-red" data-do="grant-off">Take away</button>' : '') + '</div></div>';
    }).join('');
    var roles = d.roles.map(function (r) {
      return '<div class="ac-item"><span class="ac-item-ic">' + icon('shield', 15) + '</span><div><b>' + esc(r.label) + '</b><small>' + esc([r.where, r.since ? 'since ' + day(r.since) : '', r.until ? 'until ' + day(r.until) : ''].filter(Boolean).join(' · ')) + '</small></div>' +
        (d.can.roles && r.key && r.deptId ? '<button type="button" class="ac-btn is-red" data-do="role-off" data-role="' + esc(r.key) + '" data-dept="' + esc(r.deptId) + '">Remove role</button>' : '') + '</div>';
    }).join('');
    var byRole = d.pages.filter(function (p) { return p.from !== 'Given'; });
    return '<section class="ac-box"><h4>' + icon('key', 15) + 'Pages given to this person' + (d.can.grants ? '<button type="button" class="ac-btn is-pri" data-do="grant-add">' + icon('plus', 13) + 'Give a page</button>' : '') + '</h4>' + (given || '<p class="ac-none">No extra pages granted yet.</p>') + '</section>' +
      '<section class="ac-box"><h4>' + icon('shield', 15) + 'Assigned Roles</h4>' + (roles || '<p class="ac-none">No special roles assigned.</p>') + '</section>' +
      (byRole.length ? '<section class="ac-box"><h4>' + icon('layout-grid', 15) + 'Pages that come with a role</h4><div class="ac-chips is-pad">' + chips(byRole.map(function (p) { return p.name; }), 'is-role') + '</div></section>' : '');
  }

  function grantEditor(g) {
    var checks = function (name, all, on, every) {
      return '<fieldset><legend>' + (name === 'tabs' ? 'Tabs' : 'What they can do') + '</legend>' + all.map(function (x) {
        return '<label><input type="checkbox" name="' + name + '" value="' + esc(x) + '"' + (every || on.indexOf(x) !== -1 ? ' checked' : '') + '>' + esc(x.charAt(0).toUpperCase() + x.slice(1).replace(/-/g, ' ')) + '</label>';
      }).join('') + '</fieldset>';
    };
    return '<form class="ac-edit">' + (g.allTabs.length ? checks('tabs', g.allTabs, g.tabs, !g.tabs.length || g.tabs.indexOf('*') !== -1) : '') + checks('actions', g.allActions, g.actions, g.actions.indexOf('*') !== -1) +
      '<div class="ac-f"><label for="ac-until">Ends on</label><input class="fc" type="date" id="ac-until" value="' + forInput(g.until) + '"><small>Leave empty for no end date.</small></div>' +
      '<div class="ac-edit-ft"><button type="button" class="ac-btn" data-do="grant-cancel">Cancel</button><button type="button" class="ac-btn is-pri" data-do="grant-save">Save</button></div></form>';
  }

  function signInHtml(d) {
    var s = d.status, stopped = s !== 'active' && s !== 'none';
    var line = function (icName, icCls, title, text, btn) {
      return '<div class="ac-item"><span class="ac-item-ic ' + icCls + '">' + icon(icName, 15) + '</span><div><b>' + title + '</b><small>' + text + '</small></div>' + btn + '</div>';
    };
    var stats = '<div class="ac-signin-stats">' +
      '<div class="ac-glance-card"><span>Status</span><b>' + badge(s) + '</b></div>' +
      '<div class="ac-glance-card"><span>Open sessions</span><b>' + esc(d.sessions ? d.sessions + ' active now' : 'None active') + '</b></div>' +
      '<div class="ac-glance-card"><span>Last sign-in</span><b>' + esc(d.lastSignIn ? moment(d.lastSignIn) : 'Not recorded') + '</b></div>' +
      '</div>';
    var out = stats + '<section class="ac-box"><h4>' + icon('lock', 15) + 'Sign-in Controls</h4>';
    if (s !== 'none' && s !== 'closed' && d.can.pause) {
      out += stopped
        ? line('play', '', 'Resume account', 'Lets this person sign in again immediately.', '<button type="button" class="ac-btn is-pri" data-access="resume">Resume</button>')
        : line('pause', 'is-warn', 'Pause account', 'Stops sign-in for now and ends open sessions.', '<button type="button" class="ac-btn is-red" data-access="pause">Pause</button>');
    }
    out += line('log-out', d.sessions ? 'is-red' : '', 'Open sessions', d.sessions ? d.sessions + ' device session' + (d.sessions === 1 ? '' : 's') + ' active now.' : 'No active sessions right now.', d.can.sessions && d.sessions ? '<button type="button" class="ac-btn is-red" data-do="end">Sign out everywhere</button>' : '');
    if (d.can.password) out += line('key', 'is-warn', 'One-time password', 'Shown to you once. They choose their own at the next sign-in.', '<button type="button" class="ac-btn" data-do="password">Make one</button>');
    out += '</section><div id="ac-pass"></div>';
    if (d.can.signIns) out += '<section class="ac-box"><h4>' + icon('clock', 15) + 'Recent Sign-ins</h4><div id="ac-signins">' + (window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<p class="ac-none">Loading…</p>') + '</div></section>';
    return out;
  }

  function activityHtml() {
    return '<section class="ac-box"><h4>' + icon('activity', 15) + 'Latest Entries<button type="button" class="ac-btn" data-do="logs">' + icon('external-link', 13) + 'Open in Logs</button></h4><div id="ac-logs">' + (window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<p class="ac-none">Loading…</p>') + '</div></section>';
  }

  function advancedHtml(d) {
    var kv = function (k, v) { return v ? '<div><span>' + k + '</span><b>' + esc(v) + '</b></div>' : ''; };
    var out = '<section class="ac-box"><h4>' + icon('info', 15) + 'Record Details</h4><div class="ac-kv-grid">' + (d.trackId ? '<div><span>Track ID</span><b class="ac-mono">' + esc(d.trackId) + '</b></div>' : '') + kv('Account Type', d.kind === 'teacher' ? (d.tier || 'Teacher') : 'Student') + kv('Created On', moment(d.createdAt)) + kv('Last Updated', moment(d.updatedAt)) + '</div></section>';
    var risky = '';
    if (d.can.grants && d.grants.length) risky += '<div class="ac-item"><span class="ac-item-ic is-red">' + icon('ban', 15) + '</span><div><b>Take away all given pages</b><small>Roles such as HOD stay. ' + d.grants.length + ' given now.</small></div><button type="button" class="ac-btn is-red" data-do="pages-off">Take away</button></div>';
    if (d.can.pause && d.status !== 'none') {
      risky += d.status === 'closed'
        ? '<div class="ac-item"><span class="ac-item-ic">' + icon('play', 15) + '</span><div><b>Reopen account</b><small>Lets this person sign in again.</small></div><button type="button" class="ac-btn is-pri" data-access="reopen">Reopen</button></div>'
        : '<div class="ac-item"><span class="ac-item-ic is-red">' + icon('trash2', 15) + '</span><div><b>Close account</b><small>For people who left. Records stay and it can be reopened.</small></div><button type="button" class="ac-btn is-red" data-access="close">Close account</button></div>';
    }
    if (risky) out += '<section class="ac-box is-danger"><h4>' + icon('alert-triangle', 15) + 'Remove Access</h4>' + risky + '</section>';
    return out + '<button type="button" class="ac-full-card" data-do="full"><span>' + icon('external-link', 15) + 'Open the full ' + d.kind + ' page</span>' + icon('arrow-right', 15) + '</button>';
  }

  function draw() {
    var d = acc.data;
    var tabs = d.kind === 'teacher' ? TEACHER_TABS : STUDENT_TABS;
    var body = { details: detailsHtml, access: accessHtml, signin: signInHtml, activity: activityHtml, advanced: advancedHtml }[acc.tab](d);
    var why = d.can.edit ? '' : d.can.self ? 'This is your own account. Change it in My Profile.' : d.can.admin ? 'Only a Sudo Admin can change this account.' : 'You can look at this account but not change it.';
    var stClass = (STATUS[d.status] || [d.status, 'off'])[1];
    var paused = d.status !== 'active' && d.status !== 'none';
    var quickBtn = d.can.pause && d.status !== 'none'
      ? '<button type="button" class="ac-btn' + (paused ? ' is-pri' : '') + '" data-access="' + (paused ? (d.status === 'closed' ? 'reopen' : 'resume') : 'pause') + '">' + icon(paused ? 'play' : 'pause', 13) + (d.status === 'closed' ? 'Reopen' : paused ? 'Resume' : 'Pause') + '</button>'
      : '';
    var tabCount = function (key) {
      if (key === 'access') { var n = (d.roles ? d.roles.length : 0) + (d.grants ? d.grants.length : 0); return n ? '<span class="ac-tab-n">' + n + '</span>' : ''; }
      if (key === 'signin' && d.sessions) return '<span class="ac-tab-n">' + d.sessions + '</span>';
      return '';
    };
    var footer = acc.tab === 'details' && d.can.edit
      ? '<footer><div class="ac-footer-status"><span id="ac-count"></span></div><button type="button" class="ac-btn" data-do="close">Cancel</button><button type="button" class="ac-btn is-pri" data-do="save" disabled>Save changes</button></footer>'
      : '<footer><div class="ac-footer-status"></div><button type="button" class="ac-btn" data-do="close">Close</button></footer>';
    acc.box.innerHTML = '<div class="modal ac-modal" role="dialog" aria-modal="true" aria-labelledby="ac-title">' +
      '<header class="ac-hero"><div class="ac-av-wrap"><span class="ac-av is-big' + (d.kind === 'student' ? ' is-stu' : '') + '">' + esc(initials(d.name)) + '</span><span class="ac-av-dot is-' + stClass + '" aria-hidden="true"></span></div>' +
      '<div class="ac-hero-main"><div class="ac-hero-title-row"><h3 id="ac-title">' + esc(d.name) + '</h3>' + (d.you ? '<span class="ac-you-pill">You</span>' : '') + '</div>' +
      '<p class="ac-hero-meta"><span class="ac-handle">@' + esc(d.username) + '</span>' + badge(d.status) + chips(d.roles.map(function (r) { return r.label; }), 'is-role', 3) + '</p></div>' +
      '<div class="ac-hero-actions">' + quickBtn + '<button type="button" class="ac-x" data-do="close" aria-label="Close">' + icon('x', 16) + '</button></div></header>' +
      '<div class="ac-tabs" role="tablist">' + tabs.map(function (t) { return '<button type="button" role="tab" aria-selected="' + (t[0] === acc.tab) + '" data-tab="' + t[0] + '">' + icon(t[2], 14) + t[1] + tabCount(t[0]) + '</button>'; }).join('') + '</div>' +
      '<div class="ac-body" role="tabpanel">' + (why ? '<p class="ac-why">' + icon('info', 14) + esc(why) + '</p>' : '') + body + '</div>' +
      footer + '</div>';
    if (acc.tab === 'signin' && d.can.signIns) loadSignIns();
    if (acc.tab === 'activity') loadLogs();
  }

  function loadSignIns() {
    var mine = acc;
    window.apiCall('GET', '/logs/security?kind=login&trackId=' + encodeURIComponent(acc.data.trackId)).then(function (r) {
      var box = document.getElementById('ac-signins');
      if (acc !== mine || !box) return;
      box.innerHTML = r.data.rows.slice(0, 5).map(function (e) {
        var isMob = /mobile|iphone|ipad|android|ios/i.test(e.device || '');
        return '<div class="ac-item"><span class="ac-item-ic">' + icon(isMob ? 'smartphone' : 'monitor', 15) + '</span><div><b>' + esc(e.device || 'Unknown device') + '</b><small>' + esc(e.place || e.ip || 'Location not known') + '</small></div><span class="ac-time-pill">' + esc(moment(e.at)) + '</span></div>';
      }).join('') || '<p class="ac-none">No sign-ins recorded yet.</p>';
    }).catch(function () { var box = document.getElementById('ac-signins'); if (box) box.innerHTML = '<p class="ac-none">Could not load the sign-ins.</p>'; });
  }

  function loadLogs() {
    var mine = acc;
    call('GET', '/' + acc.kind + '/' + acc.id + '/logs').then(function (rows) {
      var box = document.getElementById('ac-logs');
      if (acc !== mine || !box) return;
      box.innerHTML = rows.map(function (l) {
        return '<div class="ac-item"><span class="ac-item-ic">' + icon('activity', 14) + '</span><div><b>' + esc(l.action) + '</b><small>' + esc(l.details) + (l.by ? ' · by ' + esc(l.by) : '') + '</small></div><span class="ac-time-pill">' + esc(moment(l.at)) + '</span></div>';
      }).join('') || '<p class="ac-none">Nothing recorded yet.</p>';
    }).catch(function (err) {
      var box = document.getElementById('ac-logs');
      if (box) box.innerHTML = '<p class="ac-none">' + (err && err.status === 403 ? 'You need the Logs page to see this.' : 'Could not load the entries.') + '</p>';
    });
  }

  function boxOf(kind) { return document.getElementById(kind === 'student' ? 'm-account-stu' : 'm-account-tch'); }

  function open(kind, id, tab) {
    var box = boxOf(kind);
    if (!box) return;
    if (!box._acReady) { box._acReady = true; box.addEventListener('click', onPopupClick); box.addEventListener('input', onInput); box.addEventListener('change', onChange); }
    acc = { kind: kind, id: id, tab: tab || 'details', box: box, data: null };
    var mine = acc;
    box.innerHTML = '<div class="modal ac-modal" role="dialog" aria-modal="true" aria-label="Account"><div class="ac-body">' + (window.MusterSkeleton ? window.MusterSkeleton.modal(4) : '<p class="ac-none">Loading…</p>') + '</div></div>';
    window.openModalBg(box.id);
    return call('GET', '/' + kind + '/' + id).then(function (data) {
      if (acc !== mine) return;
      acc.data = data;
      if (kind === 'student' && acc.tab === 'access') acc.tab = 'details';
      draw();
    }).catch(function (err) { closeAccount(); toast(err.message || 'Unable to open this account', 'error', err); });
  }

  function closeAccount() {
    if (!acc) return;
    var id = acc.box.id;
    acc = null;
    window.closeModalBg(id, true);
  }

  function reload(quietList) {
    var tab = acc.tab, mine = acc;
    if (!quietList && document.getElementById('ac-groups')) load(true);
    return call('GET', '/' + acc.kind + '/' + acc.id).then(function (data) { if (acc === mine) { acc.data = data; acc.tab = tab; draw(); } });
  }

  function onInput() {
    if (!acc || !acc.data || acc.tab !== 'details') return;
    var dirty = changedFields();
    var form = acc.box.querySelector('#ac-form');
    if (form) {
      Array.prototype.forEach.call(form.elements, function (el) {
        if (!el.name) return;
        var wrap = el.closest('.ac-f');
        if (wrap) wrap.classList.toggle('is-changed', Object.prototype.hasOwnProperty.call(dirty, el.name));
      });
    }
    var n = Object.keys(dirty).length;
    var save = acc.box.querySelector('[data-do="save"]');
    if (save) save.disabled = !n;
    var count = document.getElementById('ac-count');
    if (count) {
      count.className = n ? 'ac-dirty-pill' : '';
      count.textContent = n ? n + (n === 1 ? ' unsaved change' : ' unsaved changes') : '';
    }
  }

  // A student's class list follows the department.
  function onChange(e) {
    if (e.target.name !== 'deptId' || !acc || acc.kind !== 'student') return onInput();
    var sel = document.getElementById('ac-f-classId');
    sel.disabled = true;
    call('GET', '/classes?deptId=' + e.target.value).then(function (rows) {
      sel.innerHTML = '<option value="">Choose a class</option>' + rows.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name + (c.batch ? ' (' + c.batch + ')' : '')) + '</option>'; }).join('');
    }).catch(function (err) { toast('Unable to load the classes', 'error', err); }).then(function () { sel.disabled = false; onInput(); });
  }

  function act(btn, words, task, message) {
    return window.withBtn(btn, words, task).then(function (r) { toast(message, 'success'); return r; })
      .catch(function (err) { toast(err.message || 'That did not work', 'error', err); });
  }
  function sure(title, text, yes) { return Promise.resolve(window.showConfirm(text, title, null, null, { danger: true, confirmText: yes })); }

  var DO = {
    close: closeAccount,
    save: function (btn) {
      var body = changedFields();
      if (body.deptId && acc.kind === 'student' && !body.classId) return toast('Choose a class of the new department', 'warn');
      act(btn, { busy: 'Saving…', done: 'Saved' }, function () { return call('PUT', '/' + acc.kind + '/' + acc.id, body); }, 'Account updated').then(function (r) { if (r && acc) reload(); });
    },
    end: function (btn) {
      sure('Sign out everywhere?', acc.data.name + ' will have to sign in again on every device.', 'Sign out').then(function (yes) {
        if (yes) act(btn, { busy: 'Ending…', done: 'Ended' }, function () { return call('POST', '/' + acc.kind + '/' + acc.id + '/end-sessions', {}); }, 'Sessions ended').then(function () { reload(true); });
      });
    },
    password: function (btn) {
      sure('Make a one-time password?', 'The present password of ' + acc.data.name + ' stops working and all sessions end.', 'Make password').then(function (yes) {
        if (!yes) return;
        act(btn, { busy: 'Making…', done: 'Made' }, function () { return call('POST', '/' + acc.kind + '/' + acc.id + '/password', {}); }, 'One-time password made').then(function (r) {
          var box = document.getElementById('ac-pass');
          if (r && box) box.innerHTML = '<section class="ac-box is-pass"><h4>One-time password</h4><code>' + esc(r.password) + '</code><button type="button" class="ac-btn" data-do="copy">' + icon('copy', 13) + 'Copy</button><small>Write it down now. It is not shown again.</small></section>';
        });
      });
    },
    copy: function (btn) { navigator.clipboard.writeText(btn.parentNode.querySelector('code').textContent).then(function () { toast('Copied', 'success'); }, function () { toast('Copy it by hand', 'warn'); }); },
    logs: function () { openLogs(acc.data); },
    full: function () {
      var kind = acc.kind, id = acc.id;
      closeAccount();
      if (kind === 'student') window.openStuDetail(id, 'overview'); else window.openTeacherModal(id, 'overview');
    },
    'pages-off': function (btn) {
      sure('Take away all given pages?', acc.data.name + ' loses: ' + acc.data.grants.map(function (g) { return g.name; }).join(', ') + '.', 'Take away').then(function (yes) {
        if (yes) act(btn, { busy: 'Saving…', done: 'Done' }, function () { return call('POST', '/teacher/' + acc.id + '/remove-pages', {}); }, 'Page access taken away').then(function () { reload(); });
      });
    },
    'grant-add': function () { var id = acc.id; closeAccount(); window.openGrantModal(id); },
    'grant-edit': function (btn) {
      var row = btn.closest('.ac-grant');
      DO['grant-cancel']();
      row.insertAdjacentHTML('beforeend', grantEditor(grantOf(row)));
    },
    'grant-cancel': function () { var f = acc.box.querySelector('.ac-edit'); if (f) f.remove(); },
    'grant-save': function (btn) {
      var form = btn.closest('form'), row = btn.closest('.ac-grant'), g = grantOf(row);
      var picked = function (n) { return Array.prototype.map.call(form.querySelectorAll('[name="' + n + '"]:checked'), function (x) { return x.value; }); };
      var body = { actions: picked('actions'), validTo: form.querySelector('#ac-until').value ? form.querySelector('#ac-until').value + 'T23:59:59+05:30' : null };
      if (g.allTabs.length) body.tabs = picked('tabs');
      if (!body.actions.length || (body.tabs && !body.tabs.length)) return toast('Choose at least one tab and one action, or take the page away', 'warn');
      if (body.validTo) body.validTo = new Date(body.validTo).toISOString();
      act(btn, { busy: 'Saving…', done: 'Saved' }, function () { return window.apiCall('PATCH', '/roles/grants/' + acc.id + '/' + g.id, body); }, 'Page access changed').then(function (r) { if (r) reload(); });
    },
    'grant-off': function (btn) {
      var g = grantOf(btn.closest('.ac-grant'));
      sure('Take away ' + g.name + '?', acc.data.name + ' will not be able to open it any more.', 'Take away').then(function (yes) {
        if (yes) act(btn, { busy: 'Saving…', done: 'Done' }, function () { return window.apiCall('DELETE', '/roles/grants/' + acc.id + '/' + g.id); }, 'Page access taken away').then(function (r) { if (r) reload(); });
      });
    },
    'role-off': function (btn) {
      var label = btn.closest('.ac-item').querySelector('b').textContent;
      sure('Remove the role ' + label + '?', acc.data.name + ' loses this role and the pages that come with it.', 'Remove role').then(function (yes) {
        if (yes) act(btn, { busy: 'Saving…', done: 'Done' }, function () { return window.apiCall('DELETE', '/roles/departments/' + btn.dataset.dept + '/' + btn.dataset.role, {}); }, 'Role removed').then(function (r) { if (r) reload(); });
      });
    }
  };
  function grantOf(row) { return acc.data.grants.find(function (g) { return g.id === row.dataset.grant; }); }

  function onPopupClick(e) {
    if (acc && e.target === acc.box) return closeAccount();
    var b = e.target.closest('button');
    if (!b || !acc || !acc.data) return;
    if (b.dataset.tab) { acc.tab = b.dataset.tab; return draw(); }
    if (b.dataset.access) return changeAccess(acc.kind, acc.id, b.dataset.access, acc.data.name, b).then(function (ok) { if (ok && acc) reload(); });
    if (b.dataset.do && DO[b.dataset.do]) DO[b.dataset.do](b);
  }

  /** The Logs page for one person. The person travels in this tab's storage, never in the address. */
  function openLogs(d) {
    try { sessionStorage.setItem('muster_logs_person', JSON.stringify({ trackId: d.trackId, name: d.name })); } catch (e) { /* the page opens unfiltered */ }
    window.location.href = '/logs';
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && acc) { e.preventDefault(); closeAccount(); }
  });

  window.AdminAccounts = { show: show };
  window.openTeacherAccount = function (id, tab) { return open('teacher', id, tab); };
  window.openStudentAccount = function (id, tab) { return open('student', id, tab); };
  window.closeAccount = closeAccount;
})(window, document);
