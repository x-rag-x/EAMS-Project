/**
 * public/js/pages/controller.manage.js
 * Management screen of the Controller page (/hod/management, v3.11 plan 9): what every class or department has and
 * lacks, the tools of the other pages, help with accounts, and the rights of each role.
 * The server decides what is allowed (services/controllerRights.js); this file only leaves out what it would refuse.
 */
(function (global) {
  'use strict';

  const esc = v => global.escapeHtml(String(v == null ? '' : v));
  const byId = id => document.getElementById(id);
  const can = key => Boolean(global.CtrlAccess && global.CtrlAccess.can(key));
  const many = (n, one, more) => n + ' ' + (n === 1 ? one : more);
  let canEditRights = false;
  let board = null, gap = '', find = '', year = '';
  let choice = null;      // the open popup: { cls, role, list, chosen }
  let peopleTimer = null;

  const put = (id, html) => { const el = byId(id); if (el) el.innerHTML = html; };
  const get = path => global.CtrlScreens.get(path).then(r => r.data);
  const send = (method, path, body) => global.apiCall(method, '/controller/' + path, body);
  const day = v => { const d = new Date(v); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }); };
  const failed = (id, what) => put(id, '<div class="cx-empty">Couldn’t load ' + what + '. <button type="button" class="cx-link" data-mg-retry>Try again</button></div>');

  /** One click on a button that changes something: busy text, a toast, and the answer (or null when refused). */
  async function change(btn, busy, task) {
    try {
      const r = await global.withBtn(btn, { busy, done: 'Done' }, task);
      global.dbToast(r.message, 'success');
      return r;
    } catch (err) {
      global.dbToast(err.message || 'That did not work', 'error');
      return null;
    }
  }

  // ── Classes and departments ──
  const CLASS_GAPS = [
    ['advisor', r => !r.advisor, n => many(n, 'class has', 'classes have') + ' no advisor'],
    ['reps', r => !r.reps.length, n => many(n, 'class has', 'classes have') + ' no class rep'],
    ['timetable', r => !r.timetable, n => many(n, 'class has', 'classes have') + ' no live timetable']
  ];
  const DEPT_GAPS = [
    ['hod', r => !r.hod && !r.actingUntil, n => many(n, 'department has', 'departments have') + ' no HOD'],
    ['noAdvisor', r => r.noAdvisor > 0, (n, rows) => many(rows.reduce((a, r) => a + r.noAdvisor, 0), 'class has', 'classes have') + ' no advisor'],
    ['noReps', r => r.noReps > 0, (n, rows) => many(rows.reduce((a, r) => a + r.noReps, 0), 'class has', 'classes have') + ' no class rep'],
    ['noTimetable', r => r.noTimetable > 0, (n, rows) => many(rows.reduce((a, r) => a + r.noTimetable, 0), 'class has', 'classes have') + ' no live timetable']
  ];
  const byDept = () => board.view === 'departments';
  const gapsNow = () => (byDept() ? DEPT_GAPS : CLASS_GAPS);
  const allRows = () => (byDept() ? board.departments : board.classes);

  function loadBoard() {
    if (!board) global.CtrlSkeleton.tableRows('mg-tbody', 8, 6);
    return get('management').then(data => {
      board = data;
      if (gap && !gapsNow().some(g => g[0] === gap)) gap = '';
      drawBoard();
    }).catch(() => { board = null; put('mg-gaps', ''); put('mg-tbody', ''); failed('mg-none', 'the list'); });
  }

  function drawBoard() {
    byId('mg-tab-classes').textContent = byDept() ? 'Departments' : 'Classes';
    byId('mg-back').style.display = global.CtrlAccess.isPrincipal && !byDept() ? '' : 'none';
    byId('mg-year').style.display = byDept() ? 'none' : '';
    byId('mg-find').placeholder = byDept() ? 'Find a department or HOD' : 'Find a class or advisor';

    const open = gapsNow().map(g => [g, allRows().filter(g[1])]).filter(x => x[1].length);
    put('mg-gaps', open.length
      ? open.map(([g, rows]) => '<button type="button" class="mg-gap" data-mg-gap="' + g[0] + '" aria-pressed="' + (gap === g[0]) + '">' + esc(g[2](rows.length, rows)) + '</button>').join('')
      : (allRows().length ? '<p class="mg-complete">' + (byDept() ? 'Every department has a HOD, and every class' : 'Every class') + ' has an advisor, a class rep and a live timetable.</p>' : ''));

    const rule = gapsNow().find(g => g[0] === gap), q = find.toLowerCase();
    const text = r => (byDept() ? [r.name, r.code, r.hod] : [r.name, r.advisor && r.advisor.name, r.second && r.second.name].concat(r.reps)).filter(Boolean).join(' ').toLowerCase();
    const rows = allRows().filter(r => (!rule || rule[1](r)) && (byDept() || !year || r.year === year) && (!q || text(r).includes(q)));
    put('mg-thead', '<tr>' + (byDept()
      ? ['Department', 'HOD', 'Classes', 'Missing', 'Marked today', 'Attendance', 'Short', 'Waiting']
      : ['Class', 'Advisor', 'Class reps', 'Timetable', 'Marked today', 'Attendance', 'Short', 'Waiting']).map((h, i) => '<th' + (i > 4 ? ' class="mg-num"' : '') + '>' + h + '</th>').join('') + '</tr>');
    put('mg-tbody', rows.map(byDept() ? deptRow : classRow).join(''));
    put('mg-none', rows.length ? '' : '<div class="cx-empty">' + (allRows().length ? 'Nothing matches. <button type="button" class="cx-link" data-mg-clear>Show all</button>' : (byDept() ? 'There are no departments yet.' : 'This department has no classes yet.')) + '</div>');
  }

  const today = r => (r.registers
    ? '<span class="mg-today"><span class="mg-meter" aria-hidden="true"><i style="width:' + Math.round(100 * r.taken / r.registers) + '%"></i></span>' + r.taken + ' of ' + r.registers + '</span>'
    : '<span class="mg-quiet">No classes</span>');
  const numbers = r => '<td class="mg-num' + (r.attendance !== null && r.attendance < board.minimum ? ' is-bad' : '') + '">' + (r.attendance === null ? '<span class="mg-quiet">None yet</span>' : r.attendance + '%') + '</td>' +
    '<td class="mg-num">' + (r.short || '<span class="mg-quiet">0</span>') + '</td><td class="mg-num">' + (r.waiting || '<span class="mg-quiet">0</span>') + '</td>';

  function classRow(r) {
    const may = can('assignClassRoles');
    const pick = (role, label, cls) => (may ? '<button type="button" class="' + cls + '" data-mg-pick="' + role + '" data-class="' + esc(r.id) + '">' + label + '</button>' : '<span class="' + cls + '">' + label + '</span>');
    const missing = label => (may ? label : 'None');
    return '<tr><td><button type="button" class="cx-link" data-ov-class="' + esc(r.id) + '">' + esc(r.name) + '</button><span class="cx-note">' + many(r.students, 'student', 'students') + '</span></td>' +
      '<td>' + (r.advisor ? pick('advisor', esc(r.advisor.name), 'mg-who') : pick('advisor', missing('Choose advisor'), 'mg-who is-missing')) +
        (r.second ? pick('second', 'Second: ' + esc(r.second.name), 'mg-who is-second') : (may && r.advisor ? pick('second', 'Add a second advisor', 'mg-who is-second is-add') : '')) + '</td>' +
      '<td>' + (r.reps.length ? pick('reps', r.reps.map(esc).join('<br>'), 'mg-who') : pick('reps', missing('Choose class reps'), 'mg-who is-missing')) + '</td>' +
      '<td>' + (r.timetable ? 'Version ' + esc(r.timetable.version) + (r.timetable.since ? '<span class="cx-note">since ' + day(r.timetable.since) + '</span>' : '') : '<span class="mg-who is-missing">None live</span>') + '</td>' +
      '<td>' + today(r) + '</td>' + numbers(r) + '</tr>';
  }

  function deptRow(r) {
    const lacks = [[r.noAdvisor, 'advisor', 'advisors'], [r.noReps, 'class rep', 'class reps'], [r.noTimetable, 'timetable', 'timetables']].filter(x => x[0]).map(x => many(x[0], x[1], x[2]));
    return '<tr><td><button type="button" class="cx-link" data-ov-dept="' + esc(r.id) + '">' + esc(r.name) + '</button><span class="cx-note">' + esc(r.code) + '</span></td>' +
      '<td>' + (r.hod ? esc(r.hod) : '<span class="mg-who is-missing">None</span>') + (r.actingUntil ? '<span class="cx-note">Acting HOD until ' + day(r.actingUntil + 'T00:00:00+05:30') + '</span>' : '') + '</td>' +
      '<td>' + r.classes + '<span class="cx-note">' + many(r.students, 'student', 'students') + '</span></td>' +
      '<td>' + (lacks.length ? '<span class="mg-lacks">' + lacks.join('<br>') + '</span>' : '<span class="mg-quiet">Nothing</span>') + '</td>' +
      '<td>' + today(r) + '</td>' + numbers(r) + '</tr>';
  }

  // ── Choosing an advisor or class reps ──
  const ASK = { advisor: ['Advisor', 'Choose one teacher of the department.'], second: ['Second advisor', 'Choose one teacher of the department.'], reps: ['Class reps', 'Choose one or two students. The first one you choose is the main rep.'] };

  function openChoice(classId, role) {
    const cls = board && board.classes.find(c => c.id === String(classId));
    if (!cls || !ASK[role]) return;
    choice = { cls, role, list: null, chosen: [] };
    byId('m-mg-choose-title').textContent = ASK[role][0] + ' of ' + cls.name;
    byId('mg-choose-hint').textContent = ASK[role][1];
    byId('mg-choose-find').value = '';
    byId('mg-choose-remove').style.display = 'none';
    byId('mg-choose-save').disabled = true;
    global.CtrlSkeleton.list(byId('mg-choose-list'), 5);
    global.openModal('m-mg-choose');
    const mine = choice;
    get('management/classes/' + cls.id + '/choices?role=' + role).then(d => {
      if (choice !== mine) return;
      choice.list = d.choices; choice.before = d.chosen.slice(); choice.chosen = d.chosen.slice();
      byId('mg-choose-remove').style.display = role !== 'reps' && d.chosen.length ? '' : 'none';
      drawChoice();
      byId('mg-choose-find').focus();
    }).catch(() => { if (choice === mine) put('mg-choose-list', '<div class="cx-empty">Couldn’t load the list. Close this and try again.</div>'); });
  }

  function drawChoice() {
    const q = byId('mg-choose-find').value.trim().toLowerCase(), many2 = choice.role === 'reps';
    const at = id => { const i = choice.chosen.indexOf(id); return i === -1 ? 9 : i; };
    const rows = choice.list.filter(p => !q || (p.name + ' ' + p.note).toLowerCase().includes(q)).sort((a, b) => at(a.id) - at(b.id));
    put('mg-choose-list', rows.length ? rows.map(p => '<label class="mg-opt"><input type="' + (many2 ? 'checkbox' : 'radio') + '" name="mg-opt" value="' + esc(p.id) + '"' + (at(p.id) < 9 ? ' checked' : '') + '>' +
      '<span><b>' + esc(p.name) + '</b><small>' + esc(p.note) + '</small></span>' + (many2 && at(p.id) === 0 ? '<em>Main rep</em>' : '') + '</label>').join('')
      : '<div class="cx-empty">' + (choice.list.length ? 'Nobody matches that.' : 'There is nobody to choose yet.') + '</div>');
    byId('mg-choose-save').disabled = !choice.chosen.length || choice.chosen.join() === choice.before.join();
  }

  function closeChoice() { choice = null; global.closeModal('m-mg-choose'); }

  async function saveChoice(btn, teacherId) {
    const { cls, role, chosen, before } = choice;
    const done = await change(btn, 'Saving…', () => (role === 'reps'
      ? send('PUT', 'management/classes/' + cls.id + '/reps', { studentIds: chosen })
      : send('PUT', 'management/classes/' + cls.id + '/advisor', { which: role, teacherId, expectedId: before[0] || null })));
    if (!done) return;
    global.closeMgChoice();
    loadBoard();
  }

  // ── Icons (18×18 stroke-based, matching Muster's sidebar icons) ──
  const TOOL_SVG = {
    // Sections
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    checkSquare: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m9 12 2 2 4-4"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M16 10h.01M8 10h.01M8 14h.01M12 14h.01M16 14h.01"/>',
    archive: '<rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9M10 13h4"/>',
    // Tools
    live: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5M19.1 4.9c3.9 3.9 3.9 10.3 0 14.2M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><circle cx="12" cy="12" r="2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    holiday: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M9 16h6"/>',
    notice: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
    approve: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="m9 11 2 2 4-4M8 16h8"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    workload: '<path d="M3 3v18h18"/><path d="M7 16v-4M12 16V8M17 16v-6"/>',
    calDates: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/>',
    shortage: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 11h-6"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
    eligible: '<circle cx="12" cy="8" r="5"/><path d="m9 12.5-1.5 8 4.5-2.5 4.5 2.5-1.5-8"/>',
    folderDown: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6m0 0-2.5-2.5M12 16l2.5-2.5"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3M17 6l3 3M14 9l2 2"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>',
    userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    board: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    door: '<path d="M13 4h3a2 2 0 0 1 2 2v14M2 20h3M13 20h9M10 12v.01"/><path d="M13 4.562v16.157a1 1 0 0 1-1.242.97L5 20V5.562a2 2 0 0 1 1.515-1.94l4-1A2 2 0 0 1 13 4.561Z"/>',
    bed: '<path d="M2 4v16M2 8h18a2 2 0 0 1 2 2v10M2 17h20M6 8v9"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5M12 7v5l4 2"/>',
    sliders: '<path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/>',
    // Button micro-icons
    chevron: '<path d="m9 18 6-6-6-6"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>'
  };
  const GROUP_ICON = { Today: 'sun', Timetable: 'calendar', Attendance: 'checkSquare', People: 'users', Campus: 'building', Records: 'archive' };
  const BTN_ICON = { Download: 'download', Write: 'pen', Review: 'eye', Extend: 'clock', Declare: 'calendar', Open: 'chevron' };
  const svgIcon = (name, size) => '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (TOOL_SVG[name] || '') + '</svg>';

  // ── Tools: [title, what it is now, button, address on this page | link | action, page it needs, right it needs] ──
  function toolGroups(n, rows, has) {
    const sum = k => rows.reduce((a, r) => a + r[k], 0);
    const left = sum('registers') - sum('taken'), short = sum('short');
    const waiting = (v, one, more, none) => (v === null || v === undefined ? '' : v ? many(v, one, more) : none);
    const list = [
      ['Today', [
        { t: 'Classes running now', ic: 'live', now: sum('registers') ? (left ? many(left, 'class', 'classes') + ' not marked yet' : 'Every class of today is marked') : 'No classes today', hot: left > 0, b: 'Open', go: ['live'] },
        { t: 'More time to mark', ic: 'clock', now: 'Give teachers extra hours after the lock', b: 'Extend', act: 'extend', need: 'extendLock' },
        { t: 'Holiday or half day', ic: 'holiday', now: 'Teachers and students see it at once', b: 'Declare', act: 'holiday', need: 'declareHoliday' },
        { t: 'Notice to staff or students', ic: 'notice', now: 'Write now or plan it for later', b: 'Write', go: ['notices', 'write'], need: 'broadcast' }
      ]],
      ['Timetable', [
        { t: 'Timetable approvals', ic: 'approve', now: waiting(n.commits, 'change is waiting', 'changes are waiting', 'Nothing is waiting'), hot: n.commits > 0, b: global.CtrlAccess.role === 'hod' ? 'Review' : 'Open', to: '/timetable/approvals', page: 'timetable' },
        { t: 'Class timetables', ic: 'grid', now: sum('noTimetable') ? many(sum('noTimetable'), 'class has', 'classes have') + ' none' : 'Every class has one', hot: sum('noTimetable') > 0, b: 'Open', to: '/timetable/dashboard', page: 'timetable' },
        { t: 'Teacher workload', ic: 'workload', now: 'Who has too much and who has room', b: 'Open', go: ['staff', 'workload'] },
        { t: 'Holidays and exam dates', ic: 'calDates', now: 'The academic calendar', b: 'Open', to: '/manage/calendar', page: 'manage' }
      ]],
      ['Attendance', [
        { t: 'Students short of attendance', ic: 'shortage', now: short ? many(short, 'student', 'students') + ' under ' + board.minimum + '%' : 'Nobody is under ' + board.minimum + '%', hot: short > 0, b: 'Open', go: ['attendance', 'shortage'] },
        { t: 'Shortage list as a file', ic: 'download', now: 'CSV for Excel', b: 'Download', act: 'csv', need: 'export' },
        { t: 'Exam eligibility', ic: 'eligible', now: 'Who may sit the exam', b: 'Open', act: 'eligible' },
        { t: 'All other downloads', ic: 'folderDown', now: 'Class, subject, teacher and department files', b: 'Open', to: '/export', page: 'export', need: 'export' }
      ]],
      ['People', [
        { t: 'Sign-in help', ic: 'key', now: 'One-time password, sign out, pause', b: 'Open', go: ['management', 'people'], any: ['helpSignIn', 'pauseAccounts'] },
        { t: 'Access requests', ic: 'shield', now: waiting(n.access, 'request is waiting', 'requests are waiting', 'Nothing is waiting'), hot: n.access > 0, b: 'Review', to: '/admin/access/requests', page: 'admin' },
        { t: 'Grievances', ic: 'chat', now: waiting(n.grievances, 'is open', 'are open', 'None are open'), hot: n.grievances > 0, b: 'Open', to: '/admin/grievance', page: 'admin' },
        { t: 'Add many people at once', ic: 'userPlus', now: 'Bulk upload', b: 'Open', to: '/bulk', page: 'bulk' }
      ]],
      ['Campus', [
        { t: 'Smart boards', ic: 'board', now: n.boards === null ? '' : n.boards ? (n.boardsOff ? n.boardsOff + ' of ' + n.boards + ' are offline' : 'All ' + n.boards + ' are online') : 'None are set up', hot: n.boardsOff > 0, b: 'Open', to: '/rooms/boards', page: 'rooms' },
        { t: 'Rooms and halls', ic: 'door', now: waiting(n.roomsClosed, 'room is closed', 'rooms are closed', 'All rooms can be used'), hot: n.roomsClosed > 0, b: 'Open', to: '/rooms/explorer', page: 'rooms' },
        { t: 'Hostel', ic: 'bed', now: 'Tonight’s attendance and leaves', b: 'Open', to: '/hostel', page: 'hostel' }
      ]],
      ['Records', [
        { t: 'Activity log', ic: 'history', now: waiting(n.changes, 'entry today', 'entries today', 'No entries today'), b: 'Open', go: ['department', 'activity'] },
        { t: 'Settings', ic: 'sliders', now: 'Rules for the whole college', b: 'Open', to: '/settings', page: 'settings' }
      ]]
    ];
    return list.map(g => [g[0], g[1].filter(t => (!t.page || has(t.page)) && (!t.need || can(t.need)) && (!t.any || t.any.some(can)))]).filter(g => g[1].length);
  }

  function loadTools() {
    if (!byId('mg-tools').children.length) global.CtrlSkeleton.list(byId('mg-tools'), 6);
    Promise.all([get('management/tools'), get('management')]).then(([d, b]) => {
      board = b;
      byId('mg-tab-classes').textContent = byDept() ? 'Departments' : 'Classes';
      const has = p => d.allPages || d.pages.includes(p);
      put('mg-tools', toolGroups(d.numbers, b.departments, has).map(([name, tools]) => {
        const hotCount = tools.filter(t => t.hot).length;
        const badge = hotCount
          ? '<span class="mg-group-badge is-hot">' + hotCount + ' need' + (hotCount === 1 ? 's' : '') + ' attention</span>'
          : '<span class="mg-group-badge">' + many(tools.length, 'tool', 'tools') + '</span>';
        const rows = tools.map(t => {
          const btnIc = BTN_ICON[t.b];
          const isOpen = t.b === 'Open';
          const btnLabel = btnIc ? (isOpen ? '<span>' + t.b + '</span>' + svgIcon(btnIc, 14) : svgIcon(btnIc, 14) + '<span>' + t.b + '</span>') : t.b;
          const btnCls = 'btn btn-sm mg-btn' + (t.hot ? ' mg-btn--hot' : ' btn-sec');
          const status = t.now
            ? (t.hot ? '<span class="mg-status is-hot"><i aria-hidden="true"></i>' + esc(t.now) + '</span>' : '<span class="mg-status">' + esc(t.now) + '</span>')
            : '';
          return '<div class="mg-tool' + (t.hot ? ' is-hot' : '') + '">' +
            '<span class="mg-tool-ic' + (t.hot ? ' is-hot' : '') + '">' + svgIcon(t.ic, 18) + '</span>' +
            '<div class="mg-tool-body"><b>' + esc(t.t) + '</b>' + status + '</div>' +
            (t.to ? '<a class="' + btnCls + '" href="' + t.to + '"' : '<button type="button" class="' + btnCls + '"' + (t.go ? ' data-go="' + t.go[0] + '"' + (t.go[1] ? ' data-go-tab="' + t.go[1] + '"' : '') : ' data-mg-act="' + t.act + '"')) +
            ' aria-label="' + esc(t.b + ': ' + t.t) + '">' + btnLabel + (t.to ? '</a>' : '</button>') +
            '</div>';
        }).join('');
        return '<section class="mg-group">' +
          '<header class="mg-group-hd"><span class="mg-group-ic">' + svgIcon(GROUP_ICON[name] || 'archive', 16) + '</span><h2>' + esc(name) + '</h2>' + badge + '</header>' +
          '<div class="mg-group-list">' + rows + '</div></section>';
      }).join(''));
    }).catch(() => failed('mg-tools', 'the tools'));
  }
  const ACT = {
    extend: () => global.openModal('m-extend-lock'), holiday: () => global.openDeclareHoliday(), csv: () => global.exportDefaultersCsv(),
    eligible: () => global.switchReportTab('exam-eligibility')
  };

  // ── People ──
  const STATE = { active: ['Can sign in', 'is-ok'], restricted: ['Paused', 'is-late'], suspended: ['Paused', 'is-late'], locked: ['Locked for a while', 'is-late'], inactive: ['Closed', 'is-off'], none: ['Never signed in', 'is-off'] };
  const mayHelp = () => can('helpSignIn') || can('pauseAccounts');

  function loadPeople() {
    byId('mg-people-find').disabled = !mayHelp();
    if (!mayHelp()) return put('mg-people', '<div class="cx-empty">Your role cannot change accounts here. The Sudo Admin decides that under Rights.</div>');
    const q = byId('mg-people-find').value.trim();
    if (q.length < 2) return put('mg-people', '<div class="cx-empty">Type a name, register number or username to find someone.</div>');
    get('management/people?q=' + encodeURIComponent(q)).then(list => {
      if (byId('mg-people-find').value.trim() !== q) return;
      put('mg-people', list.length ? list.map(personRow).join('') : '<div class="cx-empty">Nobody in your department matches “' + esc(q) + '”.</div>');
    }).catch(() => failed('mg-people', 'the people'));
  }

  function personRow(p) {
    const st = STATE[p.status] || STATE.none, paused = p.status === 'restricted' || p.status === 'suspended';
    const b = (act, label) => '<button type="button" class="btn btn-sec btn-sm" data-mg-person="' + act + '">' + label + '</button>';
    const acts = p.locked ? '<span class="cx-note">' + esc(p.locked) + '</span>'
      : (can('helpSignIn') ? b('password', 'One-time password') + b('sessions', 'Sign out everywhere') : '') +
        (can('pauseAccounts') && p.status !== 'inactive' && p.status !== 'none' ? b(paused ? 'resume' : 'pause', paused ? 'Resume' : 'Pause') : '');
    return '<div class="mg-person" data-kind="' + p.kind + '" data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '"><div><b>' + esc(p.name) + '</b><span>' + esc(p.note) + '</span></div>' +
      '<span class="mg-state ' + st[1] + '">' + st[0] + '</span><div class="mg-person-acts">' + acts + '</div></div>';
  }

  const PERSON = {
    async password(row, btn, path) {
      if (!await global.showConfirm('The present password of ' + row.dataset.name + ' stops working and they are signed out everywhere.', 'Make a one-time password?', null, null, { confirmText: 'Make password' })) return;
      const r = await change(btn, 'Making…', () => send('POST', path + '/password', {}));
      if (!r) return;
      row.querySelectorAll('.mg-pass').forEach(x => x.remove());
      row.insertAdjacentHTML('beforeend', '<div class="mg-pass"><code>' + esc(r.data.password) + '</code><button type="button" class="btn btn-sec btn-sm" data-mg-person="copy">Copy</button>' +
        '<span>Shown once. Give it to ' + esc(row.dataset.name) + '; they choose their own at the next sign-in.</span></div>');
    },
    async sessions(row, btn, path) {
      if (!await global.showConfirm(row.dataset.name + ' has to sign in again on every device.', 'Sign out everywhere?', null, null, { confirmText: 'Sign out' })) return;
      change(btn, 'Signing out…', () => send('POST', path + '/end-sessions', {}));
    },
    async pause(row, btn, path) {
      const reason = await global.showPrompt(row.dataset.name + ' cannot sign in until someone resumes the account. Why?', '', 'Pause this account?', { confirmText: 'Pause' });
      if (!reason || !reason.trim()) return;
      if (await change(btn, 'Pausing…', () => send('POST', path + '/access', { op: 'pause', reason: reason.trim() }))) loadPeople();
    },
    async resume(row, btn, path) { if (await change(btn, 'Resuming…', () => send('POST', path + '/access', { op: 'resume' }))) loadPeople(); },
    copy(row) { navigator.clipboard.writeText(row.querySelector('.mg-pass code').textContent).then(() => global.dbToast('Copied', 'success')).catch(() => global.dbToast('Select the password and copy it by hand', 'warn')); }
  };

  // ── Rights ──
  function loadRights() {
    if (!byId('mg-rights-body').children.length) global.CtrlSkeleton.tableRows('mg-rights-body', 4, 8);
    get('rights').then(d => {
      canEditRights = d.canEdit;
      byId('mg-rights-note').textContent = canEditRights
        ? 'A change works from the next click of the person. These rights count on the Controller page; other pages have their own access.'
        : 'The Sudo Admin decides these. They count on the Controller page; other pages have their own access.';
      put('mg-rights-head', '<tr><th>What the role may do</th>' + d.roles.map(r => '<th class="mg-role' + (r.key === d.mine ? ' is-mine' : '') + '">' + esc(r.label) + (r.key === d.mine ? '<span>Your role</span>' : '') + '</th>').join('') + '</tr>');
      let group = '';
      put('mg-rights-body', d.rights.map(x => {
        const head = x.group === group ? '' : '<tr class="mg-rights-group"><th colspan="' + (d.roles.length + 1) + '">' + esc(group = x.group) + '</th></tr>';
        return head + '<tr><td>' + esc(x.label) + '</td>' + d.roles.map(r => {
          const on = d.values[r.key][x.key], never = x.never.includes(r.key), mine = r.key === d.mine ? ' is-mine' : '';
          if (never) return '<td class="mg-role' + mine + '"><span class="mg-quiet">Never</span></td>';
          if (!canEditRights) return '<td class="mg-role' + mine + '">' + (on ? '<span class="mg-yes">Yes</span>' : '<span class="mg-quiet">No</span>') + '</td>';
          return '<td class="mg-role"><label class="mg-switch"><input type="checkbox" role="switch" data-role="' + r.key + '" data-key="' + x.key + '"' + (on ? ' checked' : '') + ' aria-label="' + esc(r.label + ': ' + x.label) + '"><i></i></label></td>';
        }).join('') + '</tr>';
      }).join(''));
    }).catch(() => put('mg-rights-body', '<tr><td colspan="4"><div class="cx-empty">Couldn’t load the rights. <button type="button" class="cx-link" data-mg-retry>Try again</button></div></td></tr>'));
  }

  async function flip(box) {
    box.disabled = true;
    try {
      const r = await send('PUT', 'rights', { role: box.dataset.role, key: box.dataset.key, on: box.checked });
      global.dbToast(r.message, 'success');
    } catch (err) {
      box.checked = !box.checked;
      global.dbToast(err.message || 'The right was not changed', 'error');
    }
    box.disabled = false;
  }

  // ── Events ──
  const LOAD = { classes: loadBoard, tools: loadTools, people: loadPeople, rights: loadRights };
  const retry = () => { const t = document.querySelector('#pg-management .cx-tab.act'); LOAD[t ? t.dataset.tab : 'classes'](); };

  document.addEventListener('click', e => {
    const hit = sel => e.target.closest(sel);
    let el;
    if (hit('[data-mg-retry]')) retry();
    else if ((el = hit('[data-mg-gap]'))) { gap = gap === el.dataset.mgGap ? '' : el.dataset.mgGap; drawBoard(); }
    else if (hit('[data-mg-clear]')) { gap = find = year = ''; byId('mg-find').value = ''; byId('mg-year').value = ''; drawBoard(); }
    else if (hit('#mg-back')) { byId('global-dept-select').value = ''; global.onGlobalDeptChange(''); }
    else if ((el = hit('[data-mg-pick]'))) global.openMgChoice(el.dataset.class, el.dataset.mgPick);
    else if (hit('[data-mg-close]') || e.target.id === 'm-mg-choose') global.closeMgChoice();
    else if ((el = hit('#mg-choose-save'))) saveChoice(el, choice.chosen[0]);
    else if ((el = hit('#mg-choose-remove'))) saveChoice(el, null);
    else if ((el = hit('[data-mg-act]'))) ACT[el.dataset.mgAct]();
    else if ((el = hit('[data-mg-person]'))) {
      const row = el.closest('.mg-person');
      PERSON[el.dataset.mgPerson](row, el, 'management/people/' + row.dataset.kind + '/' + row.dataset.id);
    }
  });

  document.addEventListener('input', e => {
    if (e.target.id === 'mg-find') { find = e.target.value.trim(); if (board) drawBoard(); }
    else if (e.target.id === 'mg-choose-find' && choice && choice.list) drawChoice();
    else if (e.target.id === 'mg-people-find') { clearTimeout(peopleTimer); peopleTimer = setTimeout(loadPeople, 250); }
  });

  document.addEventListener('change', e => {
    if (e.target.id === 'mg-year') { year = e.target.value; if (board) drawBoard(); }
    else if (e.target.name === 'mg-opt' && choice) {
      const id = e.target.value;
      if (choice.role !== 'reps') choice.chosen = [id];
      else if (!e.target.checked) choice.chosen = choice.chosen.filter(x => x !== id);
      else if (choice.chosen.length === 2) { e.target.checked = false; return global.dbToast('A class has at most two reps. Untick one first.', 'warn'); }
      else choice.chosen.push(id);
      const top = byId('mg-choose-list').scrollTop;
      drawChoice();
      byId('mg-choose-list').scrollTop = top;
      const again = byId('mg-choose-list').querySelector('input[value="' + id + '"]');
      if (again) again.focus({ preventScroll: true });
    }
    else if (e.target.closest('#mg-rights-body') && e.target.dataset.key) flip(e.target);
  });

  global.CtrlAccess.onReady(() => { byId('mg-tab-people').style.display = mayHelp() ? '' : 'none'; });

  global.openMgChoice = openChoice;
  global.closeMgChoice = closeChoice;
  global.CtrlManage = { load: tab => (LOAD[tab] || loadBoard)() };
})(window);
