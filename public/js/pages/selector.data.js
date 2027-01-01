/**
 * public/js/pages/selector.data.js
 * What /home shows: the workspaces with their pages and pictures, and what each role gets first.
 * Rights are not decided here. selector.page.js only shows what /api/auth/access allows this person to open.
 * Card colours live in pageLoader.css (.ws-*), shared with the loader a card turns into.
 */
(function (global) {
  'use strict';

  var shapes = global.MusterLoader.shapes;
  var rr = shapes.rr, cc = shapes.cc, cells = shapes.cells, block = shapes.block, tick = shapes.tick;
  var K = '#15173D', P = '#FFFFFF', T = '#FF5B3D', S = '#FFC72E', B = '#2B3BF0', PK = '#FF9ECB';

  var ticks = [[0, 0], [2, 0], [4, 0], [1, 1], [3, 1], [0, 2], [2, 2], [4, 2], [1, 3], [3, 3]]
    .map(function (c) { return tick(14 + 36 * c[0], 8 + 36 * c[1]); }).join('');
  function tiles(list) { return cells(14, 8, 29, 7, 8, list); }

  // A picture is a stack of shapes on a 200 x 160 stage: [path, fill, how it moves, delay in ms, line colour, line width]
  var ART = {
    teacher: [[tiles(block(5, 4)), 'rgba(255,255,255,.36)', '', 0], [tiles([[0, 0], [2, 0]]), P, 'pop', 0], [tiles([[1, 1], [3, 1], [4, 0]]), P, 'pop', 110], [tiles([[0, 2], [2, 2]]), P, 'pop', 220], [tiles([[4, 2], [1, 3], [3, 3]]), P, 'pop', 330], [ticks, 'none', 'draw', 460, K, 4.5]],
    controller: [[rr(14, 104, 22, 46, 7), K, 'grow', 0], [rr(44, 76, 22, 74, 7), K, 'grow', 70], [rr(74, 92, 22, 58, 7), T, 'grow', 140], [rr(104, 48, 22, 102, 7), K, 'grow', 210], [rr(134, 64, 22, 86, 7), K, 'grow', 280], [rr(164, 22, 22, 128, 7), K, 'grow', 350], ['M10 72h22l14-34 20 46 18-32 16 14 20-46 16 20h40', 'none', 'draw', 420, P, 7]],
    admin: [[cc(54, 62, 21), '#9AD4FF', 'rise', 0], ['M16 134a38 38 0 0 1 76 0z', '#9AD4FF', 'rise', 40], [cc(148, 62, 21), PK, 'rise', 100], ['M110 134a38 38 0 0 1 76 0z', PK, 'rise', 140], [cc(101, 78, 26), S, 'rise', 220], ['M54 158a47 47 0 0 1 94 0z', S, 'rise', 260], ['M88 138l10 11 18-21', 'none', 'draw', 560, K, 8]],
    manage: [[rr(28, 16, 146, 136, 18), P, 'drop', 0], ['M28 56v-22a18 18 0 0 1 18-18h110a18 18 0 0 1 18 18v22z', K, 'drop', 60], [cells(45, 70, 17, 10, 5, block(5, 3)), '#BFE0F9', 'pop', 200], [cells(99, 97, 17, 10, 5, [[0, 0]]), T, 'pop', 360], ['M83 105a24 24 0 1 0 48-1 24 22 0 0 0-46-6', 'none', 'draw', 460, T, 5]],
    timetable: [[rr(12, 10, 58, 42, 11), '#FF6B4A', 'left', 0], [rr(78, 10, 110, 42, 11), '#F3F2FF', 'right', 60], [rr(12, 60, 92, 42, 11), '#8A87BF', 'left', 120], [rr(112, 60, 76, 42, 11), '#FFD2C6', 'right', 180], [rr(12, 110, 68, 42, 11), '#F3F2FF', 'left', 240], [rr(88, 110, 100, 42, 11), '#FF6B4A', 'right', 300]],
    share: [[rr(16, 30, 98, 116, 16), P, 'left', 0], [rr(88, 12, 98, 116, 16), K, 'right', 80], ['M34 58h50M34 80h34', 'none', 'draw', 260, '#FFB48F', 8], [cc(142, 112, 32), T, 'pop', 240], ['M128 106h28M128 120h16', 'none', 'draw', 420, P, 6]],
    bulk: [[rr(48, 4, 104, 26, 8), P, 'drop', 240], [rr(48, 38, 104, 26, 8), T, 'drop', 120], [rr(48, 72, 104, 26, 8), P, 'drop', 0], ['M22 96v34a20 20 0 0 0 20 20h116a20 20 0 0 0 20-20V96', 'none', 'draw', 0, K, 15]],
    export: [[rr(34, 8, 104, 134, 14), P, 'rise', 0], ['M54 40h64M54 62h64M54 84h38', 'none', 'draw', 180, '#B5A3F5', 9], [cc(142, 112, 37), K, 'pop', 220], ['M142 92v36M126 114l16 16 16-16', 'none', 'draw', 420, S, 8]],
    control: [['M30 130a70 70 0 0 1 140 0', 'none', '', 0, 'rgba(255,255,255,.22)', 23], ['M30 130a70 70 0 0 1 107-59.5', 'none', 'draw', 60, PK, 23], ['M100 126L133 82', 'none', 'needle', 160, P, 11], [cc(100, 126, 15), P, 'pop', 0]],
    settings: [['M22 34h156M22 82h156M22 130h156', 'none', '', 0, 'rgba(21,23,61,.2)', 14], ['M22 34h98', 'none', 'draw', 0, K, 14], ['M22 82h46', 'none', 'draw', 90, K, 14], ['M22 130h122', 'none', 'draw', 180, K, 14], [cc(120, 34, 20), T, 'left', 0], [cc(68, 82, 20), P, 'left', 90], [cc(146, 130, 20), B, 'left', 180]],
    logs: [['M58 24h122', 'none', 'draw', 0, K, 13], ['M58 62h88', 'none', 'draw', 90, K, 13], ['M58 100h108', 'none', 'draw', 180, K, 13], ['M58 138h62', 'none', 'draw', 270, T, 13], [cc(26, 24, 12) + cc(26, 62, 12) + cc(26, 100, 12), '#9AA0D6', 'pop', 0], [cc(26, 138, 12), T, 'pop', 270]],
    rooms: [[rr(18, 12, 116, 142, 14), K, 'rise', 0], [cells(34, 28, 22, 11, 5, block(3, 3)), '#3A3E78', '', 0], [cells(34, 28, 22, 11, 5, [[0, 0], [2, 1]]), S, 'pop', 260], [cells(34, 28, 22, 11, 5, [[1, 0], [0, 2]]), S, 'pop', 380], [rr(122, 56, 62, 98, 10), P, 'right', 160], [cc(138, 108, 5), T, 'pop', 480]],
    hostel: [[rr(18, 48, 118, 106, 14), '#4A5CE0', 'rise', 0], [cells(36, 64, 21, 10, 5, block(3, 2)), '#2B3A9E', '', 0], [cells(36, 64, 21, 10, 5, [[1, 0]]), S, 'pop', 320], [cells(36, 64, 21, 10, 5, [[0, 1], [2, 0]]), S, 'pop', 440], [rr(66, 126, 22, 28, 6), P, 'pop', 540], ['M158 12a34 34 0 1 0 32 46 28 28 0 0 1-32-46z', S, 'rise', 160]]
  };

  // Line icons on a 24 x 24 stage
  var ICONS = {
    board: 'M4 5h16v11H4zM12 16v4M8 20h8', tick: 'M4 4h16v16H4zM8 12.5l3 3 5.5-7',
    inbox: 'M4 13l2.5-8h11L20 13v6H4zM4 13h5l1.5 3h3l1.5-3h5', swap: 'M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4',
    cal: 'M4 6h16v14H4zM4 10.5h16M8 3v5M16 3v5', calok: 'M4 6h16v14H4zM4 10.5h16M8 3v5M16 3v5M9 15l2 2 4-3.5',
    horn: 'M4 10v4h3l9 5V5l-9 5zM19.5 9.5v5', lock: 'M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9.5h-13zM12 15v2',
    people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.5-4 3-6 6.5-6s6 2 6.5 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5c2 .8 3.2 2.7 3.5 5.5',
    plus: 'M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3.5 20c.5-4 3-6 6.5-6s6 2 6.5 6M19 7v6M16 10h6',
    clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 8v4.5l3 2', phone: 'M7 2.5h10v19H7zM11 18.5h2',
    leave: 'M13 4H5v16h8M10 12h10M16.5 8.5L20 12l-3.5 3.5', chart: 'M5 20v-8M12 20V4M19 20v-5',
    doc: 'M6 3h8.5L19 7.5V21H6zM14 3v5h5', down: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14', up: 'M12 15V4M7.5 8.5L12 4l4.5 4.5M5 20h14',
    spark: 'M12 3l2 6.5 6.5 2.5-6.5 2.5L12 21l-2-6.5L3.5 12 10 9.5z', grid: 'M4 4h16v16H4zM4 9.5h16M4 15h16M9.5 4v16M15 4v16',
    book: 'M5 4h13v16H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h11', bell: 'M6 17v-6a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10 21h4',
    pulse: 'M3 12h4l3-8 4 16 3-8h4', disk: 'M4 7c0-4 16-4 16 0v10c0 4-16 4-16 0zM4 7c0 4 16 4 16 0M4 12c0 4 16 4 16 0',
    tool: 'M14.5 6a4 4 0 0 1 5-1L17 7.5 18.5 9 21 6.5a4 4 0 0 1-5.5 5L8 19a2.1 2.1 0 0 1-3-3l7.5-7.5A4 4 0 0 1 14.5 6z',
    eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    undo: 'M4 5v5h5M4.5 10a8 8 0 1 1-.5 4', qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5M20 14v6h-6v-2',
    moon: 'M20 14.5A8.5 8.5 0 1 1 9.5 4 7 7 0 0 0 20 14.5z', bed: 'M3 19v-9M3 15.5h18V19M21 15.5V13a3 3 0 0 0-3-3h-7v5.5',
    chat: 'M4 5h16v11H10l-5 4v-4H4z', tv: 'M3 5h18v12H3zM8 21h8', shield: 'M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6zM8.5 12l2.5 2.5 4.5-5',
    door: 'M6.5 21V3h11v18M3.5 21h17M14 12v.1', slide: 'M4 7h8M17 7h3M14.5 4.5v5M4 17h3M12 17h8M9.5 14.5v5',
    link: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.6-5.6L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.6 5.6L12 17',
    turn: 'M5 7h14M5 12h14M5 17h9'
  };

  // Workspaces. pages: [label, address, who the page is kept for ('ttc' or 'hod') when it is not everyone with the workspace]
  var SPACES = {
    teacher: { to: '/teacher', icon: 'board', about: 'Attendance, classes and your schedule', pages: [
      ['Take attendance', '/teacher/attendance'], ['My schedule', '/teacher/schedule'], ['My classes', '/teacher/classes'], ['Approvals inbox', '/teacher/approvals'],
      ['Leaves and subs', '/teacher/leaves'], ['Grievance', '/teacher/grievance'], ['Attendance roster', '/teacher/roster'], ['Attendance registry', '/teacher/registry'], ['Defaulters', '/teacher/classes/defaulters']] },
    controller: { to: '/hod', icon: 'pulse', about: 'Live classes, approvals and notices', pages: [
      ['Live classes', '/hod/live'], ['Approvals inbox', '/hod/inbox'], ['Defaulters', '/hod/attendance/shortage'], ['Staff leaves', '/hod/staff/leaves'],
      ['Write a notice', '/hod/notices/write'], ['Student directory', '/hod/students/directory'], ['Overview', '/hod/overview'], ['Management', '/hod/management'], ['Staff workload', '/hod/staff/workload'], ['Department activity', '/hod/department/activity']] },
    admin: { to: '/admin', icon: 'shield', about: 'Departments, people and access', pages: [
      ['Students', '/admin/student'], ['Teachers', '/admin/teacher'], ['Classes', '/admin/class'], ['Departments', '/admin/department'],
      ['Access requests', '/admin/access/requests'], ['Trust and devices', '/admin/trust'], ['Executive access', '/admin/access'], ['Grievances', '/admin/grievance'], ['Attendance', '/admin/attendance/students']] },
    manage: { to: '/manage', icon: 'cal', about: 'College days, exams and subjects', pages: [
      ['College days', '/manage/calendar'], ['Exam dates', '/manage/exam/dates'], ['Exam attendance', '/manage/exam/attendance'], ['Subjects', '/manage/subjects'], ['Years', '/manage/years'], ['Overview', '/manage/overview']] },
    timetable: { to: '/timetable/dashboard', icon: 'grid', about: 'Build, check and approve timetables', pages: [
      ['Timetable matrix', '/timetable/grid'], ['Conflicts and approvals', '/timetable/approvals', 'hod'], ['Faculty workload', '/timetable/workload'], ['Room allocations', '/timetable/rooms'],
      ['Auto Gen', '/timetable/autogen', 'ttc'], ['Rule book', '/timetable/rulebook'], ['Manage × Matrix', '/timetable/manage-matrix'], ['Subjects', '/timetable/subjects'], ['Timetable exports', '/timetable/exports']] },
    share: { to: '/timetable/share', icon: 'link', about: 'Timetables others shared with you', pages: [['Shared with me', '/timetable/share']] },
    bulk: { to: '/bulk', icon: 'up', about: 'Import people and classes from a sheet', pages: [
      ['New import', '/bulk/new'], ['Past imports', '/bulk/chat'], ['Import window', '/bulk/window'], ['Mail queue', '/bulk/mail'], ['Restore an import', '/bulk/restore']] },
    export: { to: '/export', icon: 'down', about: 'Registers and reports in Excel or PDF', pages: [
      ['Class reports', '/export/class'], ['Student reports', '/export/student'], ['Department reports', '/export/department'], ['Teacher reports', '/export/teacher'],
      ['Scheduled reports', '/export/scheduled'], ['Export history', '/export/history'], ['Subject reports', '/export/subject'], ['Saved templates', '/export/templates']] },
    control: { to: '/control', icon: 'pulse', about: 'System health, backups and users', pages: [
      ['System overview', '/control/overview'], ['User grid', '/control/users'], ['Pages and portals', '/control/pages'], ['Backup', '/control/backup'],
      ['Maintenance mode', '/control/maintenance'], ['Recycle bin', '/control/recycle-bin'], ['Drive and storage', '/control/drive'], ['Archive', '/control/archive'], ['Broadcasts', '/control/broadcasts']] },
    settings: { to: '/settings', icon: 'slide', about: 'Rules, security and portal switches', pages: [
      ['Institution info', '/settings/institution'], ['Attendance policy', '/settings/attendance'], ['Security', '/settings/security'], ['Models and features', '/settings/models'],
      ['Mail notifications', '/settings/mailer'], ['Change history', '/settings/history'], ['Academic setup', '/settings/academic']] },
    logs: { to: '/logs', icon: 'doc', about: 'Who did what, and when', pages: [
      ['Overview', '/logs/overview'], ['Admin logs', '/logs/admin'], ['Teacher logs', '/logs/teacher'], ['Student logs', '/logs/student'], ['System logs', '/logs/system']] },
    rooms: { to: '/rooms', icon: 'door', about: 'Rooms, smart boards and hall shifts', pages: [
      ['Blocks explorer', '/rooms/explorer'], ['Smart boards', '/rooms/boards'], ['Exam hall shifts', '/rooms/hall-shifts'], ['Maintenance', '/rooms/maintenance'], ['Audit trail', '/rooms/audit']] },
    hostel: { to: '/hostel', icon: 'bed', about: 'Night roll call, passes and rooms', pages: [
      ['Tonight’s roll call', '/hostel/tonight'], ['Passes and outings', '/hostel/leaves'], ['Rooms', '/hostel/rooms'], ['Past roll calls', '/hostel/history']] }
  };

  // Quick actions: [label, icon, workspace, address, rule]. A role has more than the page shows; rank() picks the eight.
  // rule.kinds: what the server counts for it (services/homeWork.js); it can put the action first and give it a number
  // rule.wait: only offered while something waits. rule.need: the page action it takes. rule.right: a Controller right it takes
  // rule.only: 'ttc' | 'hod' | 'advisor', the people it is for
  var TAKE = ['Take attendance', 'tick', 'teacher', '/teacher/attendance', { kinds: ['myRegister'] }];
  var DAY = ['See today’s classes', 'cal', 'teacher', '/teacher/schedule/day'];
  var LEAVE = ['Apply for leave', 'leave', 'teacher', '/teacher/leaves?pop=apply-leave'];
  var COVER = ['Answer cover requests', 'swap', 'teacher', '/teacher/leaves/substitutes', { kinds: ['substitution'] }];
  var DEVICES = ['Settle device disputes', 'phone', 'admin', '/admin/trust/queues', { kinds: ['deviceCase'] }];
  var DESK = ['Answer grievances', 'chat', 'admin', '/admin/grievance', { kinds: ['deskGrievance'] }];
  var ADVISORS = ['Assign class advisors', 'people', 'admin', '/admin/access/departments', { kinds: ['noAdvisor'] }];
  var COLLEGE_DAYS = ['Update college days', 'cal', 'manage', '/manage/calendar', { need: 'edit' }];
  var EXAMS = ['Set exam dates', 'calok', 'manage', '/manage/exam/dates', { need: 'edit' }];
  var SUBJECTS = ['Prepare semester subjects', 'book', 'manage', '/manage/subjects'];
  var SEMESTER = ['Check the semester switch', 'clock', 'manage', '/manage/years', { kinds: ['semesterSwitch'] }];
  var SHIFTS = ['Settle exam hall shifts', 'swap', 'rooms', '/rooms/hall-shifts', { kinds: ['hallShift'], need: 'edit' }];
  var BOARDS = ['Check the smart boards', 'board', 'rooms', '/rooms/boards'];
  var IMPORT = ['Import a spreadsheet', 'up', 'bulk', '/bulk/new'];
  var IMPORTS = ['Check waiting imports', 'up', 'bulk', '/bulk/chat', { kinds: ['importApproval', 'importOwn'], wait: true }];
  var BACKUP = ['Back up now', 'disk', 'control', '/control/backup', { kinds: ['backup'], need: 'create' }];

  // Roles, in the order the strip shows them. cards: the order they are dealt in. acts: the most useful first.
  var ROLES = {
    faculty: { name: 'Faculty', cards: ['teacher', 'share', 'timetable', 'bulk'], acts: [
      TAKE, DAY,
      ['Approve student leave', 'inbox', 'teacher', '/teacher/approvals/leaves', { kinds: ['studentLeave'], only: 'advisor' }],
      COVER,
      ['Check low attendance', 'chart', 'teacher', '/teacher/classes/defaulters'],
      ['Approve on-duty requests', 'calok', 'teacher', '/teacher/approvals/od', { kinds: ['od'] }],
      LEAVE,
      ['Verify a student’s phone', 'phone', 'teacher', '/teacher/approvals/devices', { kinds: ['phone'], only: 'advisor' }],
      ['Ask for group on-duty', 'people', 'teacher', '/teacher/od?pop=group-od'],
      ['Share class material', 'book', 'teacher', '/teacher/schedule/library'],
      ['Check the rep’s attendance list', 'tick', 'teacher', '/teacher/attendance', { kinds: ['repDraft'], wait: true }],
      ['Answer a class swap', 'swap', 'teacher', '/teacher/schedule', { kinds: ['swap'], wait: true }],
      ['Answer your grievance', 'chat', 'teacher', '/teacher/grievance', { kinds: ['grievance'], wait: true }],
      ['File leave for a student', 'leave', 'teacher', '/teacher/approvals/leaves?pop=file-leave', { only: 'advisor' }],
      ['Look up saved attendance', 'doc', 'teacher', '/teacher/roster', { only: 'advisor' }],
      ['Raise a grievance', 'chat', 'teacher', '/teacher/grievance?pop=grievance'],
      IMPORTS] },
    hod: { name: 'HOD', cards: ['controller', 'timetable'], acts: [
      ['Check live classes', 'pulse', 'controller', '/hod/live', { kinds: ['blankRegister'] }],
      ['Clear approvals', 'inbox', 'controller', '/hod/inbox', { kinds: ['staffLeave', 'studentRequest', 'staffRequest'] }],
      ['Assign a substitute', 'swap', 'controller', '/hod/staff/leaves', { kinds: ['needsSub'], right: 'assignSubstitute' }],
      ['Approve timetables', 'calok', 'timetable', '/timetable/approvals', { kinds: ['timetableCheck'], only: 'hod' }],
      ['Follow up low attendance', 'chart', 'controller', '/hod/attendance/shortage'],
      ['Message the department', 'horn', 'controller', '/hod/notices/write', { right: 'broadcast' }],
      ['Extend the attendance lock', 'lock', 'controller', '/hod/management/tools?pop=extend-lock', { right: 'extendLock' }],
      TAKE,
      ['Declare a holiday', 'cal', 'controller', '/hod/management/tools?pop=declare-holiday', { right: 'declareHoliday' }],
      ['Choose class advisors', 'plus', 'controller', '/hod/management/classes', { kinds: ['noAdvisor'], right: 'assignClassRoles' }],
      ['Look up a student', 'people', 'controller', '/hod/students/directory'],
      ['Check staff workload', 'chart', 'controller', '/hod/staff/workload'],
      ['Get attendance reports', 'down', 'controller', '/hod/attendance/reports'],
      ['Change the leave policy', 'slide', 'controller', '/hod/department/policy?pop=leave-policy', { right: 'setDeptLeavePolicy' }],
      ['Read recent activity', 'eye', 'controller', '/hod/department/activity']] },
    principal: { name: 'Principal', cards: ['controller', 'timetable', 'export', 'teacher'], acts: [
      ['See the college overview', 'pulse', 'controller', '/hod/overview'],
      ['Give final leave approval', 'inbox', 'controller', '/hod/staff/leaves', { kinds: ['staffLeave'] }],
      ['Check live classes', 'board', 'controller', '/hod/live', { kinds: ['blankRegister', 'needsSub'] }],
      ['Decide student requests', 'calok', 'controller', '/hod/inbox', { kinds: ['studentRequest'] }],
      ['Message the college', 'horn', 'controller', '/hod/notices/write', { right: 'broadcast' }],
      ['Compare departments', 'chart', 'controller', '/hod/department/scorecard'],
      ['Follow up low attendance', 'people', 'controller', '/hod/attendance/shortage'],
      ['Get department reports', 'down', 'export', '/export/department'],
      ['Declare a college holiday', 'cal', 'controller', '/hod/management/tools?pop=declare-holiday', { right: 'declareHoliday' }],
      ['Look up a staff member', 'people', 'controller', '/hod/staff/directory'],
      ['Look up a student', 'people', 'controller', '/hod/students/directory'],
      ['See HODs and who acts for them', 'shield', 'controller', '/hod/department/hods'],
      ['Read recent activity', 'eye', 'controller', '/hod/department/activity']] },
    ttc: { name: 'Timetable coordinator', cards: ['timetable', 'export', 'teacher'], acts: [
      ['Open the matrix', 'grid', 'timetable', '/timetable/grid'],
      ['Settle conflicts', 'swap', 'timetable', '/timetable/approvals', { only: 'hod' }],
      ['Fix a returned timetable', 'undo', 'timetable', '/timetable/approvals', { kinds: ['timetableReturned'], only: 'hod', wait: true }],
      ['Change one day’s classes', 'calok', 'timetable', '/timetable/manage-matrix'],
      ['Generate a draft', 'spark', 'timetable', '/timetable/autogen', { only: 'ttc' }],
      ['Check faculty workload', 'chart', 'timetable', '/timetable/workload'],
      ['Allocate rooms', 'door', 'timetable', '/timetable/rooms'],
      ['Prepare semester subjects', 'book', 'timetable', '/timetable/subjects'],
      ['Export timetables', 'down', 'timetable', '/timetable/exports'],
      TAKE,
      ['Make a missing timetable', 'cal', 'timetable', '/timetable/workspaces', { kinds: ['noTimetable'] }],
      ['Go back to an older version', 'undo', 'timetable', '/timetable/history'],
      ['Open the rule book', 'book', 'timetable', '/timetable/rulebook'],
      COVER] },
    super: { name: 'Super Admin', cards: ['admin', 'manage', 'timetable', 'export', 'teacher', 'bulk'], acts: [
      ['Look up a student', 'people', 'admin', '/admin/student'],
      ['Add a student', 'plus', 'admin', '/admin/student?pop=add-student'],
      DEVICES, DESK,
      ['Check low attendance', 'chart', 'admin', '/admin/attendance/students'],
      ['Add a teacher', 'plus', 'admin', '/admin/teacher?pop=add-teacher'],
      EXAMS,
      ['Get student reports', 'down', 'export', '/export/student'],
      ADVISORS, SEMESTER, IMPORTS,
      ['Add a class', 'board', 'admin', '/admin/class?pop=add-class'],
      IMPORT, SUBJECTS, COLLEGE_DAYS,
      ['Open phone registration', 'phone', 'admin', '/admin/trust/windows?pop=create-window'],
      TAKE, COVER] },
    sub: { name: 'Sub-Admin', cards: ['rooms', 'manage', 'export', 'logs', 'bulk', 'control', 'settings', 'timetable', 'teacher'], acts: [
      COLLEGE_DAYS, EXAMS, SHIFTS,
      ['Mark exam attendance', 'tick', 'manage', '/manage/exam/attendance', { need: 'edit' }],
      BOARDS,
      ['See rooms under repair', 'tool', 'rooms', '/rooms/maintenance'],
      ['Get class reports', 'down', 'export', '/export/class'],
      DEVICES, DESK, BACKUP, TAKE,
      ['Register a smart board', 'tv', 'rooms', '/rooms/boards?pop=register-board', { need: 'create' }],
      ['Browse rooms', 'door', 'rooms', '/rooms/explorer'],
      SEMESTER, SUBJECTS, IMPORTS, IMPORT, COVER, LEAVE] },
    sudo: { name: 'Sudo Admin', cards: ['admin', 'controller', 'timetable', 'bulk', 'control', 'manage', 'settings', 'rooms', 'export', 'hostel', 'logs'], acts: [
      ['Review access requests', 'shield', 'admin', '/admin/access/requests', { kinds: ['accessRequest'] }],
      ['Check system health', 'pulse', 'control', '/control/overview'],
      BACKUP,
      ['Look up a user', 'people', 'control', '/control/users'],
      DEVICES, IMPORT,
      ['Plan maintenance', 'tool', 'control', '/control/maintenance'],
      ['Restore a deleted record', 'undo', 'control', '/control/recycle-bin'],
      SEMESTER, IMPORTS,
      ['Look into page errors', 'eye', 'control', '/control/data-health', { kinds: ['pageError'] }],
      ADVISORS, SHIFTS,
      ['Show or hide a portal', 'eye', 'control', '/control/pages'],
      ['Message everyone', 'horn', 'control', '/control/broadcasts'],
      BOARDS,
      ['Change attendance rules', 'slide', 'settings', '/settings/attendance'],
      ['Check sign-in security', 'lock', 'logs', '/logs/security'],
      ['Read system logs', 'doc', 'logs', '/logs/system'],
      ['Name a warden', 'bed', 'admin', '/admin/access/wardens']] },
    warden: { name: 'Warden', cards: ['hostel', 'teacher'], acts: [
      ['Take tonight’s roll call', 'moon', 'hostel', '/hostel/tonight', { kinds: ['rollCall'] }],
      ['Approve outing passes', 'inbox', 'hostel', '/hostel/leaves', { kinds: ['outing', 'lateReturn'] }],
      ['Show the lobby check-in code', 'qr', 'hostel', '/hostel/tonight?pop=qr'],
      ['Allocate a room', 'bed', 'hostel', '/hostel/rooms', { kinds: ['bed'] }],
      ['See past roll calls', 'clock', 'hostel', '/hostel/history'],
      TAKE, DAY, LEAVE, COVER] }
  };

  // Requests that wait for an answer: the workspace that holds them, what they are called and where they are answered.
  // The other kinds (a register still blank, no backup) are not requests, so they only move their action up.
  var KINDS = {
    studentLeave: ['teacher', 'leave request', 'leave requests', '/teacher/approvals/leaves'],
    od: ['teacher', 'on-duty request', 'on-duty requests', '/teacher/approvals/od'],
    substitution: ['teacher', 'cover request', 'cover requests', '/teacher/leaves/substitutes'],
    swap: ['teacher', 'swap request', 'swap requests', '/teacher/schedule'],
    repDraft: ['teacher', 'class rep’s list', 'class reps’ lists', '/teacher/attendance'],
    phone: ['teacher', 'phone request', 'phone requests', '/teacher/approvals/devices'],
    grievance: ['teacher', 'grievance answer', 'grievance answers', '/teacher/grievance'], // the person who raised it replies or confirms
    staffLeave: ['controller', 'staff leave request', 'staff leave requests', '/hod/inbox'],
    studentRequest: ['controller', 'student request', 'student requests', '/hod/inbox'],
    staffRequest: ['controller', 'staff request', 'staff requests', '/hod/inbox'], // access, unavailable slots and subject sets
    blankRegister: ['controller', 'blank register', 'blank registers', '/hod/live'], // from the live board
    timetableCheck: ['timetable', 'timetable approval', 'timetable approvals', '/timetable/approvals'],
    timetableReturned: ['timetable', 'returned timetable', 'returned timetables', '/timetable/approvals'],
    accessRequest: ['admin', 'access request', 'access requests', '/admin/access/requests'],
    deviceCase: ['admin', 'device case', 'device cases', '/admin/trust/queues'],
    deskGrievance: ['admin', 'grievance', 'grievances', '/admin/grievance'],
    importApproval: ['bulk', 'import approval', 'import approvals', '/bulk/chat'],
    importOwn: ['bulk', 'unfinished import', 'unfinished imports', '/bulk/chat'],
    hallShift: ['rooms', 'hall shift', 'hall shifts', '/rooms/hall-shifts'],
    outing: ['hostel', 'outing pass', 'outing passes', '/hostel/leaves'],
    bed: ['hostel', 'room request', 'room requests', '/hostel/rooms']
  };

  /** How strongly an action is asked for: 3 cannot wait, 2 somebody waits for an answer, 1 worth doing now, 0 as usual. */
  function reason(act, work) {
    var w = work || {}, counts = w.counts || {}, now = w.now || [], due = w.due || [];
    return (act.kinds || []).reduce(function (top, kind) {
      return Math.max(top, now.indexOf(kind) > -1 ? 3 : due.indexOf(kind) > -1 ? 1 : counts[kind] ? 2 : 0);
    }, 0);
  }

  /**
   * The eight actions to show, from the longer list of a role (in its own order, already limited to what the person may do).
   * What cannot wait comes first, then requests. An action that is only due gets a place among the eight but does not jump ahead.
   */
  function rank(acts, work) {
    var seen = {};
    return acts.map(function (act, i) { return { act: act, at: i, why: reason(act, work) }; })
      .filter(function (x) { return x.why || !x.act.wait; })
      .sort(function (a, b) { return b.why - a.why || a.at - b.at; })
      .filter(function (x) { return !seen[x.act.to] && (seen[x.act.to] = true); }) // two actions can open one page: the one asked for stays
      .slice(0, 8)
      .sort(function (a, b) { return (b.why > 1 ? b.why : 0) - (a.why > 1 ? a.why : 0) || a.at - b.at; })
      .map(function (x) { return x.act; });
  }

  // The icon of an inner page, from its name; the workspace's own icon when no word fits
  var PAGE_ICONS = [[/schedule|days|dates|years|timetable/i, 'cal'], [/approval|inbox|request/i, 'inbox'], [/leave|pass/i, 'leave'], [/defaulter|report|analytic|workload|overview/i, 'chart'],
    [/student|teacher|classes|staff|user|director/i, 'people'], [/grievance/i, 'chat'], [/notice|broadcast|mail/i, 'horn'], [/log|history|audit|registry|roster|activity|past/i, 'doc'],
    [/room|block|hall/i, 'door'], [/subject|rule/i, 'book'], [/security|access|trust/i, 'shield'], [/board/i, 'tv'], [/maintenance/i, 'tool'], [/backup|storage|archive/i, 'disk'], [/bin|restore/i, 'undo']];
  function pageIcon(name, space) {
    var hit = PAGE_ICONS.find(function (p) { return p[0].test(name); });
    return hit ? hit[1] : SPACES[space].icon;
  }

  global.MusterHome = {
    pageIcon: pageIcon,
    ART: ART, ICONS: ICONS, SPACES: SPACES, ROLES: ROLES, KINDS: KINDS, rank: rank, reason: reason,
    MORE_ACTS: [TAKE, DAY, LEAVE] // fill free places in the quick actions, before the workspaces' own pages
  };
})(window);
