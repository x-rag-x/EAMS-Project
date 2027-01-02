/**
 * public/js/shared/route.shared.js
 * Muster page addresses (URL plan, dev/plan/ongoing/url-routing/PLAN.md, Task 1).
 * UMD module: runs in the browser (window.MusterRoute) and on the server (require), like ttAddress.shared.js.
 *
 * Address format
 *   /<portal>                                   the page picks its default tab
 *   /<portal>/<tab>                             /admin/department
 *   /<portal>/<tab>/<sub>                       /hod/attendance/daily
 *   /<portal>/<tab>[/<sub>]/<record>            /admin/class/cse
 *   ...?pop=<popup>[&pt=<tab inside popup>]     /admin/department/cse?pop=edit-dept
 *
 * Record and popup codes use short, readable lowercase slugs (e.g. "cse", "26-30-cse-a", "edit-dept").
 * Old random codes (7-char record / 6-char popup from CODE_ALPHABET) stay accepted for backward compatibility
 * and are rewritten to their readable slug. A record code is only an address: the record behind it is looked
 * up through /api/links, and every data endpoint keeps its own access checks.
 *
 * Pages keep speaking their own tab ids ("depts", "my-classes", "policy-audit"): parse() returns them as
 * legacyTab / legacySub, and build() accepts them. Only this file knows the path segments.
 *
 * Never put names, registration numbers, e-mails, tokens or database ids in an address. The one exception is
 * the timetable grid, which keeps workspace and class *names* (user decision, see ttAddress.shared.js).
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MusterRoute = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CODE_ALPHABET = 'bcdfghjkmnpqrstvwxz23456789';
  const LEGACY_RECORD_RE = /^[bcdfghjkmnpqrstvwxz2-9]{7}$/;
  const LEGACY_POP_RE = /^[bcdfghjkmnpqrstvwxz2-9]{6}$/;
  const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
  const RECORD_RE = SLUG_RE;
  const POP_RE = SLUG_RE;
  const NAME_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
  const OBJECT_ID_RE = /^[0-9a-f]{24}$/i;
  const TRACK_ID_RE = /^(?:TR-[A-Z]+-\d{4,6}|[A-Z]{2,5}-\d{2}-\d{6,})$/; // CODE-YY-NNNNNN and legacy TR-WKSP-0001
  const MONTH_RE = /^\d{4}-(?:0[1-9]|1[0-2])$/;
  const DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
  const ROUTING_KEYS = ['tab', 'page', 'pop', 'pt'];

  /** Normalize text into a clean lowercase URL slug (max 64 chars). */
  function slugify(text) {
    return String(text === null || text === undefined ? '' : text)
      .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64)
      .replace(/-+$/, '');
  }

  // ── Registry ──────────────────────────────────────────────────────────────────────────────────────────
  // tabs : "segment:legacyId" pairs, first is the default tab.
  // subs : per tab segment, "segment:legacyId" pairs.
  // moved: old "<tab>" or "<tab>/<sub>" -> the new one, for a portal whose screens were rearranged.
  // alias: legacy page ids that mean "<tab segment>/<sub segment>".
  // pops : "code:element-id[:record kind]" (no kind = the popup needs no record).
  // popTabs: tabs inside a popup, by element id.
  const RAW = {
    admin: {
      file: 'admin.html',
      wired: true,
      tabs: 'dashboard:dash department:depts class:struct student:students teacher:teachers attendance:reports access:roles trust:trust grievance:grievance notifications:notifications profile:profile logs:logs',
      subs: {
        attendance: 'students:students departments:departments',
        access: 'departments:departments wardens:wardens institution:institution requests:requests portal-admins:portal-admins',
        trust: 'settings:settings students:students windows:windows queues:queues history:history'
      },
      moved: { reports: 'attendance' }, // the old Analytics & Reports page, removed in 3.13
      pops: 'add-dept:m-add-dept edit-dept:m-edit-dept:department add-class:m-add-class-quick class-detail:m-cls-detail:class ' +
        'assign-advisor:m-assign-advisor:class assign-reps:m-assign-representatives:class subject-detail:m-subj-unified:subject ' +
        'add-class-subject:m-add-subj-ctx:class assign-subject:m-asgn-subj:class add-student:m-add-student edit-student:m-stu-edit:student ' +
        'student-detail:m-stu-detail:student add-teacher:m-add-teacher teacher-detail:m-tch-detail:teacher add-assignment:m-add-asgn-t:teacher ' +
        'defaulters:m-defaulters notify:m-notify:teacher assign-principal:m-assign-principal ' +
        'assign-hod:m-assign-hod:department grant-subadmin:m-grant-subadmin privileges:drawer-backdrop-privileges:department ' +
        'advisors:drawer-backdrop-advisors:department delegate-grant:modal-delegate-grant:teacher approve-changes:modal-approve-with-changes:request ' +
        'trust-detail:m-trust-drawer:student adjust-trust:m-adjust-trust:student create-window:m-create-window revoke-device:m-revoke-device:device ' +
        'dispute-detail:m-admin-dispute-drawer:dispute device-case:m-admin-case-drawer:case portal-admin:modal-portal-admin ' +
        'teacher-account:m-account-tch:teacher student-account:m-account-stu:student',
      legacyPops: '4g69pc:add-dept sttzg5:edit-dept rbstj8:add-class k8c4zc:class-detail j49zbw:assign-advisor ' +
        'g6t5h3:assign-reps z25663:subject-detail qh649f:add-class-subject 8brd94:assign-subject 9m78rj:add-student ' +
        'nk9jpb:edit-student 524mf6:student-detail rd92hh:add-teacher 5gbfmm:teacher-detail 6zpzzp:add-assignment ' +
        'ct9jwn:defaulters rp6mhg:notify r2gf8n:assign-principal 8wf7vd:assign-hod b5wc6p:grant-subadmin ' +
        '3v5q7x:privileges rhrjrk:advisors fd7hkq:delegate-grant p6j757:approve-changes ndp2n5:trust-detail ' +
        'hck8vx:adjust-trust qxtc82:create-window 4kdxs7:revoke-device fvjvxd:dispute-detail p796ht:device-case ' +
        '7c62zd:portal-admin 9mm6ds:teacher-account sk5pnf:student-account',
      popTabs: {
        'm-edit-dept': 'overview classes subjects faculty edit',
        'm-cls-detail': 'overview subjects students edit',
        'm-subj-unified': 'overview assign edit',
        'm-stu-detail': 'overview attendance days academic leaves trust actions',
        'm-tch-detail': 'overview allocations edit',
        'm-trust-drawer': 'ledger devices'
      }
    },
    teacher: {
      file: 'teacher.html',
      wired: true,
      tabs: 'dashboard:dash schedule:sched attendance:att classes:my-classes approvals:approvals od:od events:events leaves:my-leaves grievance:griev ' +
        'roster:roster registry:registry class-timetable:advisor-tt workload:workload timetable-verify:tt-verify device-verify:device-verify reports:rep notifications:notifications profile:profile',
      subs: {
        schedule: 'timetable:tt week:week day:day library:library',
        classes: 'students:stu attendance:att defaulters:def insights:insights',
        approvals: 'leaves:leaves od:od devices:devices timetable:timetable',
        leaves: 'applications:apps duties:duties substitutes:duties hod-pending:hod-pending',
        registry: 'forensic:forensic roster:roster',
        reports: 'attendance:rep-att defaulters:rep-def students:rep-stu insights:rep-insights'
      },
      alias: { 'rep-att': 'reports/attendance', 'rep-def': 'reports/defaulters', 'rep-stu': 'reports/students', 'rep-insights': 'reports/insights' },
      moved: { materials: 'schedule' }, // Class Materials became the class plan inside My Schedule (2026-12)
      // teacher.page.js keeps the approvals queue in ?queue= (not in tab), so that sub-tab maps to that parameter
      subParam: { approvals: 'queue' },
      pops: 'device-dispute:dv-dispute-modal:dispute device-verify:dv-modal:student edit-slot:msched grievance:mgriev leave-review:m-leave-review:leave ' +
        'apply-leave:m-teacher-apply-leave free-slots:m-free-slot-finder change-pw:changePwModal file-leave:m-advisor-file-leave ' +
        'od-review:m-od-stage-review:od od-verify:m-od-outcome-verify:od group-od:m-faculty-group-od roster:roster-drawer:student',
      legacyPops: 'ms6srx:device-dispute t3nrz6:device-verify 67rh9s:edit-slot csk3f3:grievance 975phq:leave-review ' +
        'd9mgsw:apply-leave htrtkv:free-slots pv5bn6:change-pw f4brxz:file-leave wdqw32:od-review d275z6:od-verify ' +
        'n2vk6n:group-od wj53bs:roster'
    },
    controller: {
      file: 'controller.html',
      wired: true,
      paths: ['/controller', '/controller.html', '/hod', '/hod.html'],
      legacy: 'hash',
      tabs: 'overview:overview management:management inbox:inbox live:live attendance:attendance students:students staff:staff notices:notices department:department notifications:notifications profile:profile',
      subs: {
        management: 'classes:classes tools:tools people:people rights:rights',
        attendance: 'summary:summary shortage:shortage log:log reports:reports',
        students: 'directory:directory activities:activities leaves:leaves',
        staff: 'directory:directory workload:workload leaves:leaves',
        notices: 'write:write sent:sent',
        department: 'scorecard:scorecard hods:hods policy:policy delegations:delegations activity:activity'
      },
      // Pages and tabs from before the 2026-12 redesign, and where each one lives now. Old links, bookmarks and
      // notifications keep working; controller.page.js nav() reads the same table.
      moved: {
        dashboard: 'overview', 'dashboard/overview': 'overview', 'dashboard/board': 'live', 'dashboard/alerts': 'live',
        'live/now': 'live', 'live/grid': 'live', 'live/alerts': 'live',
        timetable: 'inbox', 'timetable/view': 'inbox', 'timetable/verify': 'inbox', 'timetable/calendar': 'inbox',
        'attendance/overview': 'attendance/summary', 'attendance/daily': 'attendance/summary',
        'attendance/defaulters': 'attendance/shortage', 'attendance/records': 'attendance/log',
        'students/participation': 'students/activities', 'staff/compliance': 'staff/directory', 'staff/marking': 'staff/directory', 'staff/management': 'staff/directory',
        broadcast: 'notices', 'broadcast/compose': 'notices/write', 'broadcast/history': 'notices/sent',
        'policy-audit': 'department/policy', 'policy-audit/policy': 'department/policy', 'policy-audit/audit': 'department/activity',
        board: 'live', dash: 'overview', leaves: 'students/leaves', 'faculty-leave': 'staff/leaves',
        participation: 'students/activities', teachers: 'staff/directory', records: 'attendance/log',
        defaulters: 'attendance/shortage', reports: 'attendance/reports', audit: 'department/activity',
        'tt-verify': 'inbox', workload: 'staff/workload', calendar: 'inbox', settings: 'department/policy'
      },
      pops: 'meet:meet-modal leave-action:leave-action-modal:leave substitute:substitute-picker-modal:session ' +
        'cancel-session:cancel-session-modal:session move-room:move-room-modal:session session-note:session-note-modal:session ' +
        'student-record:student-record-modal:student warning-letter:warning-letter-modal:student class-live:class-live-drawer:class ' +
        'activity-detail:m-part-detail:activity reject-od:m-part-reject-od:od faculty-leave:m-fl-review:leave assign-sub:m-fl-assign-sub:leave ' +
        'leave-policy:m-fl-policy-edit choose-class:m-mg-choose:class declare-holiday:m-declare-holiday extend-lock:m-extend-lock search:m-global-search',
      legacyPops: 'npr2m4:meet 93s6rt:leave-action t278gh:substitute m3mp5p:cancel-session f5xmpb:move-room ' +
        'b9txbk:session-note f5brpz:student-record n4qp6s:warning-letter 4rpgtr:class-live 5rp98r:activity-detail ' +
        'kr62sb:reject-od gnprsn:faculty-leave mdjdf7:assign-sub sgccf5:leave-policy 7rk4mz:choose-class ' +
        '9t3x76:declare-holiday 9g86b6:extend-lock kqh4j3:search'
    },
    student: {
      file: 'student.html',
      wired: true,
      legacy: 'hash',
      tabs: 'dashboard:dashboard attendance:attendance requests:requests timetable:timetable events:events reports:rep-att notifications:notifications profile:profile',
      subs: { requests: 'leave:leave od:od' },
      moved: { 'rep-att': 'reports' }, // the address in older notices and in the menu
      alias: { leave: 'requests/leave', od: 'requests/od' },
      pops: 'change-password:m-chpw login-activity:m-activity od-outcome:modal-od-outcome:od ' +
        'replace-device:modal-replacement-request self-absent:m-self-absent',
      legacyPops: 'pwggkh:change-password sxthsc:login-activity j62g68:od-outcome njvgb3:replace-device 3p6xk4:self-absent'
    },
    timetable: {
      file: 'timetable.html',
      wired: true, // own address code (timetable.page.js ttSearch/ttUrlFor), no MusterRouter.start
      tabs: 'workspaces:hub workspace:workspace dashboard:dashboard grid:grid classes:grid manage-matrix:mxm workload:workload rooms:rooms exports:exports ' +
        'autogen:autogen subjects:subjects approvals:approvals history:history notifications:notifications share:share rulebook:rulebook',
      pops: 'slot:slot-modal:slot comment:comment-modal:slot faculty-conflict:faculty-conflict-modal:teacher subject:tt-subject-modal:subject',
      legacyPops: 'mqq388:slot dkfm5s:comment qhjwfz:faculty-conflict wxxvxt:subject'
    },
    control: {
      file: 'control.html',
      wired: true,
      tabs: 'overview:overview users:usergrid pages:pages maintenance:maintenance ' +
        'data-safety:data-safety backup:backup drive:drive archive:archive data-health:data-health recycle-bin:recycle-bin data:data broadcasts:broadcasts',
      subs: {
        'data-safety': 'overview:overview backups:backups recover:recover export:export cleanup:cleanup',
        users: 'students:student teachers:teacher admins:admin attendance:attendance restriction-history:restriction-history'
      },
      pops: 'edit-user:ug-edit-modal:user edit-attendance:ug-att-modal:user inspect-item:recycle-inspect-modal:record ' +
        'attendance-date:m-attendance-date',
      legacyPops: '9wpptv:edit-user hpw6kp:edit-attendance mwfq22:inspect-item 2jt7dh:attendance-date'
    },
    settings: {
      file: 'settings.html',
      wired: true,
      tabs: 'institution:institution academic:academic attendance:attendance teachers:teachers models:models broadcast:broadcast ' +
        'drive-sync:driveSync mailer:mailer security:security trust:trust history:history advanced:advanced',
      pops: ''
    },
    manage: {
      file: 'manage.html',
      wired: true,
      tabs: 'overview:overview calendar:calendar exam:exam subjects:subjects years:years events:events',
      subs: { exam: 'dates:dates attendance:attendance' },
      pops: 'day:day-modal-bg:day exam:exam-modal-bg:exam exam-attendance:view-att-bg:exam ' +
        'year:year-modal-bg regulation:reg-modal-bg new-subject-set:modal-sm-new-set ' +
        'add-set-subject:modal-sm-add-subj:subjectset amend-subject-set:modal-sm-amend:subjectset clone-subject-set:modal-sm-clone:subjectset',
      legacyPops: '483vh9:day vwffrn:exam p3b7nf:exam-attendance nkwhc4:year fc8ffn:regulation ' +
        'cfm7r9:new-subject-set m5nnhb:add-set-subject 3gjfc6:amend-subject-set tsk7r5:clone-subject-set'
    },
    export: {
      file: 'export.html',
      wired: true,
      tabs: 'dashboard:dash student:student class:class subject:subject teacher:teacher department:dept bulk:bulk timetable:tt scheduled:scheduled ' +
        'templates:templates history:history authorize:authorize',
      pops: 'report-config:modal-report-config',
      legacyPops: 'b86f9m:report-config'
    },
    logs: {
      file: 'logs.html',
      wired: true,
      tabs: 'overview:overview admin:admin teacher:teacher student:student system:system security:security',
      pops: 'log-detail:m-log-detail:log',
      legacyPops: 'p7vqw4:log-detail'
    },
    rooms: {
      file: 'rooms.html',
      wired: true,
      tabs: 'explorer:explorer maintenance:maintenance boards:boards hall-shifts:hall-shifts audit:audit',
      pops: 'block:modal-block:block floor:modal-floor:block room:modal-unit:room link-board:modal-link-board:room ' +
        'board-logs:modal-board-logs:board register-board:modal-register-board prebook-hall:modal-prebook-hall',
      legacyPops: 'fjcdfv:block 585p6r:floor rgnhjp:room x792n4:link-board d2wp5n:board-logs tdpbzr:register-board 47pvdb:prebook-hall'
    },
    bulk: {
      file: 'bulk.html',
      wired: true,
      bare: true,
      tabs: 'chat:chat restore:restore window:window mail:mail new:new',
      pops: 'share:share-dialog:chat',
      legacyPops: '7hj3z6:share'
    },
    hostel: {
      file: 'hostel.html',
      wired: true,
      tabs: 'tonight:tonight leaves:leaves rooms:rooms history:history',
      pops: 'qr:qr-modal parent-call:parent-call-modal:student',
      legacyPops: 'ccvqpw:qr bhtxgv:parent-call'
    },
    home: {
      file: 'selector.html',
      wired: true,
      bare: true,
      tabs: 'main:main',
      pops: ''
    }
  };

  function pairs(str) {
    return String(str || '').split(/\s+/).filter(Boolean).map(p => p.split(':'));
  }

  // Compile RAW into lookup tables.
  const PORTALS = {};
  const BY_FILE = {};
  const BY_PATH = {};
  Object.keys(RAW).forEach(name => {
    const r = RAW[name];
    const tabs = pairs(r.tabs).map(([seg, legacy]) => ({ seg, legacy }));
    const subs = {};
    Object.keys(r.subs || {}).forEach(tabSeg => {
      subs[tabSeg] = pairs(r.subs[tabSeg]).map(([seg, legacy]) => ({ seg, legacy }));
    });
    const pops = {};
    const popById = {};
    pairs(r.pops).forEach(([code, id, kind]) => {
      const pt = r.popTabs && r.popTabs[id] ? r.popTabs[id].split(/\s+/) : [];
      pops[code] = { code, id, kind: kind || null, tabs: pt };
      popById[id] = pops[code];
    });
    const legacyPops = {};
    pairs(r.legacyPops).forEach(([oldCode, newCode]) => {
      if (oldCode && newCode && pops[newCode]) legacyPops[oldCode] = newCode;
    });
    PORTALS[name] = {
      // wired: the page runs MusterRouter (URL plan Task 7). Unwired pages get the bridge in router.shared.js.
      name, file: r.file, base: '/' + name, legacy: r.legacy || 'query', bare: !!r.bare, wired: !!r.wired,
      def: tabs[0].seg, tabs, subs, alias: r.alias || {}, moved: r.moved || {}, subParam: r.subParam || {}, pops, popById, legacyPops
    };
    BY_FILE['/' + r.file] = name;
    (r.paths || ['/' + name]).forEach(p => { BY_PATH[p] = name; });
    BY_PATH['/' + name] = name;
  });

  const isRecordCode = v => typeof v === 'string' && RECORD_RE.test(v) && !OBJECT_ID_RE.test(v);
  const isPopCode = v => typeof v === 'string' && POP_RE.test(v) && !OBJECT_ID_RE.test(v);
  const isLegacyRecordCode = v => typeof v === 'string' && LEGACY_RECORD_RE.test(v);
  const isLegacyPopCode = v => typeof v === 'string' && LEGACY_POP_RE.test(v);
  const isName = v => typeof v === 'string' && NAME_RE.test(v) && !OBJECT_ID_RE.test(v);

  function tabBySeg(P, seg) { return P.tabs.find(t => t.seg === seg) || null; }
  function tabByLegacy(P, legacy) { return P.tabs.find(t => t.legacy === legacy) || null; }
  function subBySeg(P, tabSeg, seg) { return (P.subs[tabSeg] || []).find(s => s.seg === seg) || null; }
  function subByLegacy(P, tabSeg, legacy) { return (P.subs[tabSeg] || []).find(s => s.legacy === legacy) || null; }

  /** [tab, sub] after a page or tab moved (portal `moved` table); unchanged when it did not. */
  function movedTo(P, tab, sub) {
    const to = (sub && P.moved[tab + '/' + sub]) || P.moved[tab];
    if (!to) return [tab, sub || null];
    const [t, s] = to.split('/');
    return [t, s || (sub && subBySeg(P, t, sub) ? sub : null)];
  }

  /** The portal an address belongs to: old file name (/admin.html), clean path (/admin) or new path (/admin/teacher). */
  function portalOf(pathname) {
    const path = String(pathname || '').toLowerCase().replace(/\/+$/, '') || '/';
    if (BY_FILE[path]) return BY_FILE[path];
    if (BY_PATH[path]) return BY_PATH[path];
    const first = '/' + path.split('/')[1];
    return BY_PATH[first] || null;
  }

  function splitQuery(search) {
    const out = {};
    const p = new URLSearchParams(search || '');
    p.forEach((v, k) => { out[k] = v; });
    return out;
  }

  /**
   * Read an address.
   * @returns {null | {portal, tab, sub, record, ws, cls, pop, popId, popKind, popTab, legacyTab, legacySub, query, unknown}}
   *   null when the path is not a routed portal. `unknown` is true when part of the address was not understood
   *   (the page should say so); what was not understood is left out, so the result is always safe to show.
   */
  function parse(pathname, search) {
    const path = String(pathname || '');
    const portal = portalOf(path);
    if (!portal) return null;
    if (/\.html$/i.test(path)) return null; // old file addresses go through fromLegacy
    const P = PORTALS[portal];
    const segs = path.split('/').filter(Boolean).slice(1).map(s => {
      try { return decodeURIComponent(s); } catch (_) { return ''; }
    });
    if (segs.length && (P.moved[segs[0]] || P.moved[segs[0] + '/' + segs[1]])) {
      const usesSub = Boolean(segs[1] && P.moved[segs[0] + '/' + segs[1]]);
      const [t, s] = movedTo(P, segs[0], usesSub ? segs[1] : null);
      segs.splice(0, usesSub ? 2 : 1, ...(s ? [t, s] : [t]));
    }
    const q = splitQuery(search);
    const res = {
      portal, tab: P.def, sub: null, record: null, ws: null, cls: null, wsTrackId: null,
      mxmDept: null, mxmCls: null, mxmMonth: null, mxmMode: null, mxmDate: null,
      pop: null, popId: null, popKind: null, popTab: null,
      legacyTab: null, legacySub: null, query: {}, unknown: false
    };
    Object.keys(q).forEach(k => { if (ROUTING_KEYS.indexOf(k) === -1) res.query[k] = q[k]; });

    let i = 0;
    if (segs.length) {
      let t = tabBySeg(P, segs[0]);
      if (!t && portal === 'timetable' && segs[0] === 'mxm') t = tabBySeg(P, 'manage-matrix');
      if (t) { res.tab = t.seg; i = 1; } else { res.unknown = true; i = segs.length; }
    }
    // /timetable/share/... → dedicated shared timetable viewer
    if (portal === 'timetable' && res.tab === 'share' && i < segs.length) {
      res.shareSegs = segs.slice(i).filter(s => /^[A-Za-z0-9_-]{1,80}$/.test(s));
      if (res.shareSegs.length !== segs.length - i) res.unknown = true;
      i = segs.length;
    }
    // /timetable/workspace/TR-WKSP-0021 → workspace hub with workspace open
    if (portal === 'timetable' && res.tab === 'workspace' && i < segs.length) {
      const trackId = segs[i];
      if (TRACK_ID_RE.test(trackId)) { res.wsTrackId = trackId; i++; }
      else { res.unknown = true; i = segs.length; }
    }
    // /timetable/grid/workspace-name/class-name or /timetable/grid/class-name → class matrix
    if (portal === 'timetable' && res.tab === 'grid' && i < segs.length) {
      const rest = segs.slice(i);
      if (rest.length === 2 && isName(rest[0]) && isName(rest[1])) { res.ws = rest[0]; res.cls = rest[1]; }
      else if (rest.length === 1 && isName(rest[0])) { res.cls = rest[0]; }
      else res.unknown = true;
      i = segs.length;
    }
    // /timetable/manage-matrix[/<dept>[/<month>|<class>[/<month>|/week/<date>|/day/<date>]|/faculty/<teacher>[/<month>|/week/<date>|/day/<date>]]]
    if (portal === 'timetable' && res.tab === 'manage-matrix') {
      if (q.view === 'cards') res.mxmMode = 'cards';
      else if (q.view === 'faculty') res.mxmMode = 'faculty-cards';
      else if (q.view === 'faculty-radar') res.mxmMode = 'faculty-radar';
      else if (q.view === 'rooms') res.mxmMode = 'room-cards';
      else if (q.view === 'board') res.mxmMode = 'board';
      if (i < segs.length) {
        const rest = segs.slice(i);
        if (isName(rest[0]) && !MONTH_RE.test(rest[0]) && !DATE_RE.test(rest[0])) {
          res.mxmDept = rest[0];
          if (rest.length >= 3 && (rest[1] === 'faculty' || rest[1] === 'room') && isName(rest[2]) && !MONTH_RE.test(rest[2]) && !DATE_RE.test(rest[2])) {
            const isRoom = rest[1] === 'room';
            if (isRoom) res.mxmRoom = rest[2];
            else res.mxmFaculty = rest[2];
            const prefix = isRoom ? 'room-' : 'faculty-';
            if (rest.length === 3) {
              res.mxmMode = prefix + 'month';
            } else if (rest.length === 4) {
              if (MONTH_RE.test(rest[3])) {
                res.mxmMonth = rest[3];
                res.mxmMode = prefix + 'month';
              } else if (DATE_RE.test(rest[3])) {
                res.mxmDate = rest[3];
                res.mxmMonth = rest[3].slice(0, 7);
                res.mxmMode = prefix + 'day';
              } else {
                res.unknown = true;
              }
            } else if (rest.length === 5 && (rest[3] === 'week' || rest[3] === 'day') && DATE_RE.test(rest[4])) {
              res.mxmMode = prefix + rest[3];
              res.mxmDate = rest[4];
              res.mxmMonth = rest[4].slice(0, 7);
            } else {
              res.unknown = true;
            }
          } else if (rest.length === 2) {
            if (MONTH_RE.test(rest[1])) {
              res.mxmMonth = rest[1];
            } else if (isName(rest[1]) && !DATE_RE.test(rest[1])) {
              res.mxmCls = rest[1];
              res.mxmMode = 'month';
            } else {
              res.unknown = true;
            }
          } else if (rest.length === 3 && isName(rest[1]) && !MONTH_RE.test(rest[1]) && !DATE_RE.test(rest[1])) {
            res.mxmCls = rest[1];
            if (MONTH_RE.test(rest[2])) {
              res.mxmMonth = rest[2];
              res.mxmMode = 'month';
            } else if (DATE_RE.test(rest[2])) {
              res.mxmDate = rest[2];
              res.mxmMonth = rest[2].slice(0, 7);
              res.mxmMode = 'day';
            } else {
              res.unknown = true;
            }
          } else if (rest.length === 4 && isName(rest[1]) && !MONTH_RE.test(rest[1]) && (rest[2] === 'week' || rest[2] === 'day') && DATE_RE.test(rest[3])) {
            res.mxmCls = rest[1];
            res.mxmMode = rest[2];
            res.mxmDate = rest[3];
            res.mxmMonth = rest[3].slice(0, 7);
          } else if (rest.length > 1) {
            res.unknown = true;
          }
        } else {
          res.unknown = true;
        }
        i = segs.length;
      }
    }
    if (i < segs.length) {
      const s = subBySeg(P, res.tab, segs[i]);
      if (s) { res.sub = s.seg; i++; }
    }
    if (i < segs.length) {
      if (isRecordCode(segs[i]) && i === segs.length - 1) { res.record = segs[i]; i++; }
      else { res.unknown = true; i = segs.length; }
    }
    if (q.pop) {
      const popKey = (P.legacyPops && P.legacyPops[q.pop]) || q.pop;
      const pop = isPopCode(popKey) ? P.pops[popKey] : null;
      if (pop) {
        res.pop = pop.code; res.popId = pop.id; res.popKind = pop.kind;
        if (q.pt && pop.tabs.indexOf(q.pt) !== -1) res.popTab = q.pt;
      } else res.unknown = true;
    }
    res.legacyTab = tabBySeg(P, res.tab).legacy;
    if (res.sub) res.legacySub = subBySeg(P, res.tab, res.sub).legacy;
    // A tab whose sub-tabs are separate legacy pages (teacher rep-att, rep-def, ...)
    if (res.sub && P.alias) {
      const key = Object.keys(P.alias).find(a => P.alias[a] === res.tab + '/' + res.sub && tabByLegacy(P, a) === null && subBySeg(P, res.tab, res.sub).legacy === a);
      if (key) res.legacyTab = key;
    }
    return res;
  }

  /**
   * Write an address.
   * @param {{portal, tab?, sub?, legacyTab?, legacySub?, record?, ws?, cls?, wsTrackId?, pop?, popId?, popTab?, query?}} parts
   *   tab/sub are segments; legacyTab/legacySub are the page's own ids. pop is a code, or popId an element id.
   */
  function build(parts) {
    const P = parts && PORTALS[parts.portal];
    if (!P) return null;
    let tab = parts.tab && tabBySeg(P, parts.tab) ? parts.tab : null;
    let sub = null;
    if (!tab && parts.legacyTab) {
      const t = tabByLegacy(P, parts.legacyTab);
      if (t) tab = t.seg;
      else if (P.alias[parts.legacyTab]) {
        const [ts, ss] = P.alias[parts.legacyTab].split('/');
        tab = ts; sub = ss;
      }
    }
    if (!tab) tab = P.def;
    if (parts.sub && subBySeg(P, tab, parts.sub)) sub = parts.sub;
    else if (parts.legacySub) {
      const s = subByLegacy(P, tab, parts.legacySub);
      if (s) sub = s.seg;
    }
    let record = isRecordCode(parts.record) ? parts.record : null;
    let pop = null;
    if (parts.pop) {
      const popKey = (P.legacyPops && P.legacyPops[parts.pop]) || parts.pop;
      if (P.pops[popKey]) pop = P.pops[popKey];
    } else if (parts.popId && P.popById[parts.popId]) pop = P.popById[parts.popId];

    const segs = [P.base];
    const bareOk = P.bare && tab === P.def && !sub && !record;
    if (!bareOk) segs.push(tab);
    // /timetable/share/...
    if (P.name === 'timetable' && tab === 'share' && Array.isArray(parts.shareSegs)) {
      parts.shareSegs.forEach(s => { if (/^[A-Za-z0-9_-]{1,80}$/.test(String(s || ''))) segs.push(String(s)); });
    }
    // /timetable/workspace/TR-WKSP-0021
    if (P.name === 'timetable' && tab === 'workspace' && parts.wsTrackId && TRACK_ID_RE.test(parts.wsTrackId)) {
      segs.push(parts.wsTrackId);
    }
    // /timetable/grid/workspace-name/class-name or /timetable/grid/class-name
    if (P.name === 'timetable' && tab === 'grid' && isName(parts.cls)) {
      if (isName(parts.ws)) segs.push(parts.ws);
      segs.push(parts.cls);
    }
    // /timetable/manage-matrix[/<dept>[/<month>|<class>[/<month>|/week/<date>|/day/<date>]|/faculty/<teacher>[/<month>|/week/<date>|/day/<date>]]]
    if (P.name === 'timetable' && tab === 'manage-matrix' && isName(parts.mxmDept) && !MONTH_RE.test(parts.mxmDept) && !DATE_RE.test(parts.mxmDept)) {
      segs.push(parts.mxmDept);
      if (isName(parts.mxmRoom) && !MONTH_RE.test(parts.mxmRoom) && !DATE_RE.test(parts.mxmRoom)) {
        segs.push('room', parts.mxmRoom);
        if ((parts.mxmMode === 'room-week' || parts.mxmMode === 'room-day') && DATE_RE.test(String(parts.mxmDate || ''))) {
          segs.push(parts.mxmMode.replace('room-', ''), parts.mxmDate);
        } else if (MONTH_RE.test(String(parts.mxmMonth || ''))) {
          segs.push(parts.mxmMonth);
        }
      } else if (isName(parts.mxmFaculty) && !MONTH_RE.test(parts.mxmFaculty) && !DATE_RE.test(parts.mxmFaculty)) {
        segs.push('faculty', parts.mxmFaculty);
        if ((parts.mxmMode === 'faculty-week' || parts.mxmMode === 'faculty-day') && DATE_RE.test(String(parts.mxmDate || ''))) {
          segs.push(parts.mxmMode.replace('faculty-', ''), parts.mxmDate);
        } else if (MONTH_RE.test(String(parts.mxmMonth || ''))) {
          segs.push(parts.mxmMonth);
        }
      } else if (isName(parts.mxmCls) && !MONTH_RE.test(parts.mxmCls) && !DATE_RE.test(parts.mxmCls)) {
        segs.push(parts.mxmCls);
        if ((parts.mxmMode === 'week' || parts.mxmMode === 'day') && DATE_RE.test(String(parts.mxmDate || ''))) {
          segs.push(parts.mxmMode, parts.mxmDate);
        } else if (MONTH_RE.test(String(parts.mxmMonth || ''))) {
          segs.push(parts.mxmMonth);
        }
      } else if (MONTH_RE.test(String(parts.mxmMonth || ''))) {
        segs.push(parts.mxmMonth);
      }
    }
    if (sub) segs.push(sub);
    if (record) segs.push(record);

    const q = new URLSearchParams();
    const extra = parts.query || {};
    Object.keys(extra).forEach(k => {
      if (ROUTING_KEYS.indexOf(k) === -1 && extra[k] !== undefined && extra[k] !== null && extra[k] !== '') q.set(k, String(extra[k]));
    });
    if (pop) {
      q.set('pop', pop.code);
      if (parts.popTab && pop.tabs.indexOf(parts.popTab) !== -1) q.set('pt', parts.popTab);
    }
    const qs = q.toString();
    return segs.join('/') + (qs ? '?' + qs : '');
  }

  /**
   * The new address for an old one (admin.html?tab=depts, student.html#requests/od, controller.html#attendance/daily),
   * or null when the old address is not a routed page. Parameters other than tab/page are kept as they are.
   */
  function fromLegacy(pathname, search, hash) {
    const path = String(pathname || '');
    const portal = portalOf(path);
    if (!portal) return null;
    const P = PORTALS[portal];
    const q = splitQuery(search);
    const query = {};
    Object.keys(q).forEach(k => { if (k !== 'tab' && k !== 'page') query[k] = q[k]; });

    let legacyTab = null;
    let legacySub = null;
    if (P.legacy === 'hash') {
      const h = String(hash || '').replace(/^#\/?/, '').trim();
      if (h) {
        const bits = h.split('/');
        legacyTab = bits[0];
        legacySub = bits[1] || null;
        // student: #requests/od/<request id> - the id is dropped (never put database ids in an address)
        if (portal === 'student' && legacyTab === 'requests') legacySub = legacySub === 'od' ? 'od' : 'leave';
      }
    } else {
      legacyTab = q.tab || q.page || null;
      const t = legacyTab && tabByLegacy(P, legacyTab);
      const sp = t && P.subParam[t.seg];
      if (sp && q[sp]) { legacySub = q[sp]; delete query[sp]; }
    }

    if (!legacyTab) {
      const qs = new URLSearchParams(query).toString();
      return P.base + (qs ? '?' + qs : '');
    }

    const asked = legacyTab;
    [legacyTab, legacySub] = movedTo(P, legacyTab, legacySub);
    // `moved` names address segments; on some portals the page's own id differs (teacher: schedule -> sched)
    if (legacyTab !== asked && !tabByLegacy(P, legacyTab)) legacyTab = (tabBySeg(P, legacyTab) || {}).legacy || legacyTab;

    const parts = { portal, legacyTab, legacySub, query };
    if (!tabByLegacy(P, legacyTab) && !P.alias[legacyTab]) parts.legacyTab = tabBySeg(P, P.def).legacy;
    if (portal === 'timetable' && legacyTab === 'grid') {
      parts.cls = isName(q.class) ? q.class : null;
      parts.ws = parts.cls && isName(q.ws) ? q.ws : null;
      delete query.class;
      delete query.ws;
    }
    return build(parts);
  }

  /** The popup entry for an element id on a portal, or null when that popup gets no address. */
  function popupFor(portal, elementId) {
    const P = PORTALS[portal];
    return (P && P.popById[elementId]) || null;
  }

  /** Record kinds any popup can need, per portal (used by /api/links to refuse unknown kinds). */
  function recordKinds() {
    const kinds = new Set(['chat']);
    Object.keys(PORTALS).forEach(n => Object.values(PORTALS[n].pops).forEach(p => { if (p.kind) kinds.add(p.kind); }));
    return Array.from(kinds).sort();
  }

  /** Every path a routed portal page is served under, for the server. */
  function servedPaths() {
    return Object.keys(BY_PATH);
  }

  /**
   * The page key the access rules use (guard.js): the portal's file name without .html for a routed portal
   * (/hod/attendance -> 'controller'), otherwise the last path segment as before ('/index.html' -> 'index').
   */
  function pageKeyOf(pathname) {
    const pNorm = String(pathname || '').toLowerCase().replace(/\/+$/, '');
    if (pNorm === '/timetable-share.html' || pNorm === '/timetable/share' || pNorm.indexOf('/timetable/share/') === 0) {
      return 'timetable-share';
    }
    const portal = portalOf(pathname);
    if (portal) return PORTALS[portal].file.replace(/\.html$/, '');
    const last = String(pathname || '').split('/').pop().replace(/\.html$/i, '').toLowerCase();
    if (!last || last === 'signin') return 'index';
    return last;
  }

  /** True only on the teacher portal itself (never /admin/teacher or /admin/teachers). */
  function isTeacherPortal(pathname) {
    return portalOf(pathname) === 'teacher';
  }

  /**
   * A return-after-sign-in address in the new form, rebuilt from its parsed parts so it can only ever be a
   * same-site portal path; null for anything else (other sites, schemes, backslashes, unrouted pages).
   * Old "name.html?..." return addresses are still checked by their own allow-lists in guard.js / login.page.js.
   */
  function safeReturn(url) {
    if (typeof url !== 'string') return null;
    if (!/^\/[A-Za-z0-9]/.test(url)) return null;
    if (/[\\\s]|%2f|%5c|\/\//i.test(url)) return null;
    const q = url.indexOf('?');
    const pathname = q === -1 ? url : url.slice(0, q);
    const search = q === -1 ? '' : url.slice(q);
    const parsed = parse(pathname, search);
    if (!parsed) return null;
    return build(parsed);
  }

  /**
   * The address to navigate to for a page value, which may be in the old file form the server still sends
   * (landing: 'teacher.html', 'student.html#profile'). Old routed file addresses become new ones; other local
   * pages (index.html, board.html) get a leading slash; anything that is not a local page becomes /index.html.
   */
  function toAddress(url) {
    if (typeof url !== 'string' || !url.trim()) return '/index.html';
    const u = url.trim();
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\\)/i.test(u) || /[\\\s]/.test(u)) return '/index.html';
    const h = u.indexOf('#');
    const hash = h === -1 ? '' : u.slice(h);
    const noHash = h === -1 ? u : u.slice(0, h);
    const q = noHash.indexOf('?');
    const search = q === -1 ? '' : noHash.slice(q);
    let pathname = q === -1 ? noHash : noHash.slice(0, q);
    if (pathname.charAt(0) !== '/') pathname = '/' + pathname;
    if (!/^\/[A-Za-z0-9/_.-]*$/.test(pathname)) return '/index.html';
    if (/\.html$/i.test(pathname)) {
      const next = fromLegacy(pathname, search, hash);
      if (next) return next;
      return pathname + search + hash;
    }
    return safeReturn(pathname + search) || (pathname + search + hash);
  }

  /**
   * Bridge for a page not yet wired to the router (URL plan): the old form that page still reads, for a new
   * address. /manage/years -> /manage?tab=years, /student/profile -> /student#profile, /hod/attendance/daily ->
   * /hod#attendance/daily. Null when there is nothing to bridge (bare portal, unknown tab, not a portal).
   * Popups and record codes are dropped: an unwired page cannot open them.
   */
  function toLegacy(pathname, search) {
    const p = parse(pathname, search);
    if (!p) return null;
    const segs = String(pathname).split('/').filter(Boolean);
    const P = PORTALS[p.portal];
    if (segs.length < 2 || !tabBySeg(P, segs[1])) return null;
    const base = P.base;
    const tab = p.legacyTab;
    if (P.legacy === 'hash') {
      let h = tab;
      if (p.portal === 'student' && p.tab === 'requests') h = 'requests/' + (p.legacySub || 'leave');
      else if (p.portal === 'student' && (tab === 'leave' || tab === 'od')) h = 'requests/' + tab;
      else if (p.legacySub) h += '/' + p.legacySub;
      const qs = new URLSearchParams(p.query).toString();
      return base + (qs ? '?' + qs : '') + '#' + h;
    }
    const q = new URLSearchParams(p.query);
    q.set('tab', tab);
    if (p.legacySub && P.subParam[p.tab]) q.set(P.subParam[p.tab], p.legacySub);
    if (p.portal === 'timetable' && p.tab === 'grid' && p.cls) {
      if (p.ws) q.set('ws', p.ws);
      q.set('class', p.cls);
    }
    return base + '?' + q.toString();
  }

  /**
   * The old-style query parameters a page reads (tab=..., queue=..., classId=...), whichever form the address
   * is in. Lets page code that does params.get('tab') keep working on new addresses. Browser: defaults to
   * the current location.
   */
  function legacyParams(pathname, search) {
    if (pathname === undefined && typeof location !== 'undefined') { pathname = location.pathname; search = location.search; }
    const s = String(search || '');
    if (/\.html$/i.test(String(pathname)) || /[?&](tab|page)=/.test(s)) return new URLSearchParams(s);
    const l = toLegacy(pathname, s);
    return new URLSearchParams(l && l.indexOf('?') !== -1 ? l.slice(l.indexOf('?') + 1).split('#')[0] : s);
  }

  /** Browser: a URL object for the current page whose query holds the old-style parameters (see legacyParams). */
  function legacyUrl() {
    const u = new URL(location.href);
    const qs = legacyParams().toString();
    u.search = qs ? '?' + qs : '';
    return u;
  }

  return {
    CODE_ALPHABET, PORTALS, movedTo, parse, build, fromLegacy, portalOf, popupFor, recordKinds, servedPaths,
    slugify, isRecordCode, isPopCode, isLegacyRecordCode, isLegacyPopCode, isName, pageKeyOf, isTeacherPortal, safeReturn, toAddress, toLegacy, legacyParams,
    legacyUrl
  };
}));
