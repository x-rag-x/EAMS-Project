/**
 * public/js/shared/timetableRulebook.shared.js
 * Canonical UMD catalog of all 149 Muster Timetable Rule Book rules across 15 sections,
 * including lock invariants, symmetric inter-rule dependencies, ON/OFF behavioral descriptions,
 * glossary terms, and rule normalization helpers shared between browser & Node.js.
 */
(function (root, factory) {
  const exported = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exported;
  }
  root.MusterTimetableRulebook = exported;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * All 15 authoritative Rule Book sections matching docs/timetable-rulebook.md.
   */
  const SECTIONS = [
    {
      key: 'role',
      prefix: 'ROLE',
      label: 'Roles & Ownership',
      shortLabel: 'Roles',
      order: 1,
      summary: 'Defines who owns Development drafts, approves pushes, operates supporting-department slots, and controls college-wide Saturday policy.'
    },
    {
      key: 'env',
      prefix: 'ENV',
      label: 'Development vs Production',
      shortLabel: 'Dev vs Prod',
      order: 2,
      summary: 'Isolates draft editing, checks, and AutoGen inside Development while keeping Production authoritative for Attendance, Teachers, and Students.'
    },
    {
      key: 'shr',
      prefix: 'SHR',
      label: 'Sharing & Access',
      shortLabel: 'Sharing',
      order: 3,
      summary: 'Governs granular sheet-style draft sharing, supporting-department automatic shares, HOD review access on submit, and Executive notices.'
    },
    {
      key: 'view',
      prefix: 'VIEW',
      label: 'Who Sees Production',
      shortLabel: 'Visibility',
      order: 4,
      summary: 'Controls authenticated visibility across Students, Teachers, Coordinators, HoDs, Principals, Sudo Admins, and temporary staff shares.'
    },
    {
      key: 'tim',
      prefix: 'TIM',
      label: 'Timings & Periods',
      shortLabel: 'Timings',
      order: 5,
      summary: 'Bell timing sets (Years I/IV Set 1 vs II/III Set 2), clock-time overlap matching, weekly subject quotas, half-days, and AutoGen slot fill behavior.'
    },
    {
      key: 'per',
      prefix: 'PER',
      label: 'Period Types & Blocks',
      shortLabel: 'Periods',
      order: 6,
      summary: 'Structural rules for doubles, 3-period labs, no-lunch straddling, combined class synchronization, blend subjects, and fixed activities.'
    },
    {
      key: 'stf',
      prefix: 'STF',
      label: 'Staffing & Workload',
      shortLabel: 'Staffing',
      order: 7,
      summary: 'Teacher subject caps, clock clashes, designation min/max/daily/in-a-row limits, prep load, lunch protection, advisors, and seniority preference.'
    },
    {
      key: 'hall',
      prefix: 'HALL',
      label: 'Halls & Rooms',
      shortLabel: 'Halls',
      order: 8,
      summary: 'Room assignment requirements, clock overlap locks, lab room typing, combined-class capacity, home-hall locking, and building proximity.'
    },
    {
      key: 'gen',
      prefix: 'GEN',
      label: 'AutoGen Solver',
      shortLabel: 'AutoGen',
      order: 9,
      summary: 'Governs async background timetable generation, draft-only writes, pinned slot preservation, supporting-dept placeholders, and Dual-Option generation.'
    },
    {
      key: 'tch',
      prefix: 'TCH',
      label: 'Teacher Timetable View',
      shortLabel: 'Teacher View',
      order: 10,
      summary: 'Controls teacher weekly timetable display, workload/prep breakdown panels, and coordinator draft-load previews.'
    },
    {
      key: 'pub',
      prefix: 'PUB',
      label: 'Approval & Publishing',
      shortLabel: 'Publishing',
      order: 11,
      summary: 'End-to-end push lifecycle: effective date guards, integrity & scheduling checks, multi-HOD approval, commit, 7-day preview, maintenance window, and force edit.'
    },
    {
      key: 'att',
      prefix: 'ATT',
      label: 'Attendance Link',
      shortLabel: 'Attendance',
      order: 12,
      summary: 'Binds Attendance records to immutable per-class Production version IDs and supports single-action block marking with per-period student overrides.'
    },
    {
      key: 'his',
      prefix: 'HIS',
      label: 'History & Versions',
      shortLabel: 'History',
      order: 13,
      summary: 'Tracks 15-minute version checkpoints, Production version commits, per-action encrypted Dev audit trails, and academic-year archival.'
    },
    {
      key: 'sat',
      prefix: 'SAT',
      label: 'Working Saturdays',
      shortLabel: 'Saturdays',
      order: 14,
      summary: 'College-wide Mode 1 (Day Order rotation/fixed/makeup/admin) vs Mode 2 (Separate Saturday grid with bonus quotas and full teacher load accounting).'
    },
    {
      key: 'scr',
      prefix: 'SCR',
      label: 'Workspace Scratchpad',
      shortLabel: 'Scratchpad',
      order: 15,
      summary: 'Personal drawer with Notepad (30 notes), Saved Slots (100), Clipboard (50), AES-256-GCM encryption, edit/pin paste guards, and staff sharing.'
    }
  ];

  const SECTION_MAP = Object.fromEntries(SECTIONS.map((s) => [s.key, s]));

  /**
   * Symmetric inter-linked rule groups.
   * Any toggle in a group propagates symmetrically so dependent pairs never split cleanly into broken half-states.
   * Every rule inside these groups MUST be toggleable (never locked).
   */
  const LINKED_RULE_GROUPS = [
    {
      id: 'supporting-dept-ownership',
      label: 'Supporting Department Auto-Share & Slot Ownership',
      rules: ['ROLE-4', 'SHR-7'],
      reason: 'Supporting-department coordinators can only place/staff their subjects when automatic cross-department sharing is active.'
    },
    {
      id: 'weekday-quota-vs-saturday',
      label: 'Mon-Fri Quota Boundary & Mode 2 Bonus',
      rules: ['TIM-8', 'SAT-4'],
      reason: 'Keeping weekly quotas strictly Mon-Fri requires Mode 2 Saturday periods to act as bonus slots rather than weekday replacements.'
    },
    {
      id: 'pinned-fixed-activities',
      label: 'Pinned Fixed Activities Protection',
      rules: ['PER-12', 'GEN-9'],
      reason: 'Pinning fixed activities on the grid works only when AutoGen preserves pinned slots untouched.'
    },
    {
      id: 'env-parity',
      label: 'Isolated Dev/Prod Compute & Toggle Parity',
      rules: ['ENV-8', 'ENV-9'],
      reason: 'Counting workload/rooms per environment pairs with synchronized toggling across Matrix, Workload, and Hall views.'
    },
    {
      id: 'autogen-certification',
      label: 'AutoGen Hard Rule & Core Check Certification',
      rules: ['GEN-2', 'GEN-5'],
      reason: 'Requiring AutoGen drafts to follow enabled Hard rules pairs with pre-offer core solver certification.'
    },
    {
      id: 'push-and-golive-checks',
      label: 'Push Check Gate & Go-Live Re-Verification',
      rules: ['PUB-3', 'PUB-10'],
      reason: 'Pre-HOD submit checks and Go-Live re-verification share the same deployment validation pipeline.'
    },
    {
      id: 'hod-approval-and-rollback',
      label: 'Multi-HOD Approval & Rejection Rollback',
      rules: ['PUB-4', 'PUB-5'],
      reason: 'Multi-HOD push approval requires returning rejected pushes intact to Development without altering Production.'
    },
    {
      id: 'preview-view-run',
      label: '7-Day View Run & Upcoming Timetable Banner',
      rules: ['PUB-15', 'PUB-19'],
      reason: 'Showing committed timetables 7 days ahead of effective date pairs with displaying the upcoming notice banner.'
    },
    {
      id: 'maintenance-window-lifecycle',
      label: 'Maintenance Window Lock & Urgent Post-Run Check',
      rules: ['PUB-23', 'PUB-24'],
      reason: 'Exclusive maintenance windows rely on notifying coordinators and admins urgently once Go-Live execution finishes.'
    },
    {
      id: 'attendance-version-link',
      label: 'Production Version IDs & Attendance Stamping',
      rules: ['ATT-1', 'ATT-2'],
      reason: 'Generating per-class Production version IDs pairs with stamping that immutable version ID on every attendance record.'
    },
    {
      id: 'sat-mode1-order',
      label: 'Saturday Mode 1 Day Order Behavior',
      rules: ['SAT-1', 'SAT-2'],
      reason: 'Mode 1 Saturday weekday reuse requires the rotation / fixed / make-up / admin day-order selector.'
    },
    {
      id: 'sat-mode2-grid-load',
      label: 'Saturday Mode 2 Dedicated Grid & Teacher Load',
      rules: ['SAT-3', 'SAT-8'],
      reason: 'Generating a dedicated Saturday Mode 2 grid requires counting its placed periods inside weekly teacher workload limits.'
    },
    {
      id: 'live-production-sync',
      label: 'Production Attendance Link & Go-Live Assignments Sync',
      rules: ['ENV-3', 'PUB-7'],
      reason: 'Linking Production to Attendance and Assignments relies on Go-Live updating Assignments and Take Attendance together.'
    }
  ];

  const RULE_TO_GROUP = {};
  const LINKED_GROUP_MAP = {};
  for (const grp of LINKED_RULE_GROUPS) {
    LINKED_GROUP_MAP[grp.id] = grp;
    for (const rid of grp.rules) {
      RULE_TO_GROUP[rid] = grp.id;
    }
  }

  /**
   * Locked core security / RBAC / crypto / audit invariants (always true).
   */
  const LOCKED_RULE_IDS = [
    'ROLE-1', 'ROLE-2', 'ROLE-3', 'ROLE-5',
    'VIEW-1', 'VIEW-2', 'VIEW-3', 'VIEW-4', 'VIEW-5',
    'ENV-1', 'ENV-2', 'ENV-11',
    'SCR-8',
    'HIS-2', 'HIS-3'
  ];
  const LOCKED_SET = new Set(LOCKED_RULE_IDS);

  const RAW_RULES = [
    // ── 1. ROLES & OWNERSHIP ─────────────────────────────────────────────────
    {
      id: 'ROLE-1', section: 'role', level: 'Hard', tag: '(R17, R31)',
      title: 'One active timetable coordinator per department',
      ruleText: 'Each department, supporting departments included, has a timetable coordinator.',
      whereEnforced: ['Executive Roles', 'DB Index', 'Timetable'],
      onEffect: 'Every department maintains a designated Timetable Coordinator for draft ownership and publishing.',
      offEffect: 'Locked invariant — role accountability cannot be disabled.'
    },
    {
      id: 'ROLE-2', section: 'role', level: 'Hard',
      title: 'Coordinator creates department timetable matrices',
      ruleText: 'The coordinator creates the timetable matrix for the department\'s classes.',
      whereEnforced: ['Workspace API', 'Timetable Matrix'],
      onEffect: 'Department coordinators have creation and ownership rights over their department class matrices.',
      offEffect: 'Locked invariant — RBAC matrix creation ownership cannot be disabled.'
    },
    {
      id: 'ROLE-3', section: 'role', level: 'Hard', tag: '(Q27)',
      title: 'Only the timetable coordinator runs AutoGen',
      ruleText: 'Only the timetable coordinator runs Autogen.',
      whereEnforced: ['AutoGen Routes', 'AutoGen UI'],
      onEffect: 'Shared editors, HoDs, teachers, and admins without coordinator role are blocked from running AutoGen.',
      offEffect: 'Locked invariant — AutoGen execution authorization cannot be relaxed.'
    },
    {
      id: 'ROLE-4', section: 'role', level: 'Hard', tag: '(Q8, R32, R33)',
      isCore: true,
      title: 'Supporting department coordinator places and staffs own subjects',
      ruleText: 'For a subject taught by a supporting department, that department\'s coordinator places, moves and staffs its slots, through an automatic share (SHR-7).',
      whereEnforced: ['Matrix Edit', 'Workspace', 'Submit Checks', 'AutoGen'],
      onEffect: 'Only the supporting department\'s coordinator (not the home dept coordinator) may assign or edit supporting-department slots and unresolved supporting staff blocks submit.',
      offEffect: 'Allows home-department coordinators to place, edit, and staff supporting-department subject slots directly without an unresolved supporting-dept submit block.'
    },
    {
      id: 'ROLE-5', section: 'role', level: 'Hard', tag: '(D17, Q28)',
      title: 'Admin configures college-wide Saturday policy',
      ruleText: 'The admin sets the Saturday mode for the whole college, and any per-date Saturday choice, on the Manage page.',
      whereEnforced: ['Admin Manage Page', 'Saturday API'],
      onEffect: 'Saturday policy mode and per-date weekday overrides remain centrally managed by Admin.',
      offEffect: 'Locked invariant — college calendar governance cannot be decentralized.'
    },

    // ── 2. DEVELOPMENT VS PRODUCTION ─────────────────────────────────────────
    {
      id: 'ENV-1', section: 'env', level: 'Hard',
      title: 'Timetables created and edited only in Development',
      ruleText: 'Timetables are created and edited only in Development.',
      whereEnforced: ['Timetable Routes', 'Workspace Routes', 'UI'],
      onEffect: 'All timetable drafting and slot mutations happen inside Development.',
      offEffect: 'Locked invariant — Development write isolation cannot be disabled.'
    },
    {
      id: 'ENV-2', section: 'env', level: 'Hard',
      title: 'Production is view-only except approved push or go-live force edit',
      ruleText: 'Production is view only. It changes only through an approved push from Development, or a force edit after a failed go-live check (PUB-21).',
      whereEnforced: ['Timetable Routes', 'Deploy Service', 'Force Edit'],
      onEffect: 'Direct writes to live Production timetables are rejected (403) outside committed go-live/force-edit paths.',
      offEffect: 'Locked invariant — Production integrity protection cannot be disabled.'
    },
    {
      id: 'ENV-3', section: 'env', level: 'Hard',
      title: 'Production links directly to Attendance and Manage mappings',
      ruleText: 'Production is linked to the attendance system and mapped from the Manage page.',
      whereEnforced: ['Deploy Service', 'Attendance API'],
      onEffect: 'Live Production slots synchronize directly with Attendance session resolution and Manage subject-staff assignments.',
      offEffect: 'Skips automatic live assignment/attendance link propagation from Production commits (legacy mappings preserved unchanged).'
    },
    {
      id: 'ENV-4', section: 'env', level: 'Hard', tag: '(D21)',
      title: 'Draft changes in Development never leak to live Attendance or Teachers',
      ruleText: 'Nothing in Development affects attendance, assignments or teacher pages until it is published.',
      whereEnforced: ['Effective Resolver', 'Attendance API', 'Teacher Portal'],
      onEffect: 'Attendance, assignments, and teacher views read strictly from Production, never Development drafts.',
      offEffect: 'Allows preview/diagnostic consumers to inspect active Development allocations where explicitly requested.'
    },
    {
      id: 'ENV-5', section: 'env', level: 'Hard', tag: '(D11, R39)',
      title: 'No hotfix lane directly into Production',
      ruleText: 'There is no hotfix lane. Even a one-slot change to Production goes through Development, the checks and HOD approval. The only exception is the force edit after a failed go-live check (PUB-21).',
      whereEnforced: ['Commit API', 'Deploy Service'],
      onEffect: 'Direct hotfix bypass routes stay disabled; every Production edit must originate in Development and complete checks/approval.',
      offEffect: 'Permits authorized urgent 1-slot hotfix amendments without waiting through full multi-day staging approval.'
    },
    {
      id: 'ENV-6', section: 'env', level: 'Hard', tag: '(D21)',
      title: 'All working steps happen inside Development',
      ruleText: 'Every working step happens in Development: editing, saving, Autogen runs, checks and previews.',
      whereEnforced: ['Workspace UI', 'AutoGen', 'Pre-check'],
      onEffect: 'Editing, saving, AutoGen runs, and pre-flight validation are restricted exclusively to Development context.',
      offEffect: 'Allows read-only diagnostic check/preview tools to evaluate Production snapshots alongside Development.'
    },
    {
      id: 'ENV-7', section: 'env', level: 'Hard', tag: '(D21)',
      title: 'Linked public and current consumers read Production exclusively',
      ruleText: 'Production is the only source for everything linked, public or current: attendance, assignments, teacher and student pages, substitutions and every public or current view. None of these ever reads Development.',
      whereEnforced: ['Effective Service', 'Teacher/Student Views', 'Substitution'],
      onEffect: 'Enforces strict isolation so Attendance, Teacher, Student, and Substitution queries never read Development collections.',
      offEffect: 'Relaxes strict ENV-7 read-source assertions in non-production preview checks.'
    },
    {
      id: 'ENV-8', section: 'env', level: 'Hard', tag: '(D21)',
      title: 'Environment-isolated workload and hall calculations',
      ruleText: 'Each environment has its own matrix, workload and room allocation. In Development, workload and free halls are counted from the draft; in Production, from the live timetable.',
      whereEnforced: ['Workload Service', 'Rooms View', 'Effective Clock'],
      onEffect: 'Development mode calculates teacher loads and hall availability from active drafts; Production counts strictly from live timetables.',
      offEffect: 'Allows cross-environment merged calculation when inspecting free halls/workload across draft and live together.'
    },
    {
      id: 'ENV-9', section: 'env', level: 'Hard', tag: '(D21)',
      title: 'Dev/Prod switcher synchronizes all panels read-only',
      ruleText: 'The Development and Production toggle switches the matrix, workload and room views together, so a page never mixes the two. Switching only changes what is shown; it never copies or moves anything.',
      whereEnforced: ['Timetable Shell UI', 'URL Address'],
      onEffect: 'Switching Development <-> Production synchronizes Matrix, Workload, Overview, and Rooms globally without data copy.',
      offEffect: 'Permits independent per-tab environment viewing where needed for side-by-side comparison.'
    },
    {
      id: 'ENV-10', section: 'env', level: 'Warning', tag: '(R34)',
      title: 'Warn on clashes against other departments\' active drafts',
      ruleText: 'While a draft is built, its checks block only on other classes\' Production. Other departments\' drafts that use the same teacher or hall show as warnings, for example "Ravi may be taken on Mon P3 by ECE\'s draft". The push that goes live second meets the clash in the go-live check (PUB-10).',
      whereEnforced: ['TTRules', 'Submit Checks', 'Draft Clash Check'],
      onEffect: 'Surfaces cross-department draft teacher/hall collisions as advisory warnings during drafting without hard-blocking.',
      offEffect: 'Suppresses inter-department draft clash warnings; only live Production clashes are surfaced while drafting.'
    },
    {
      id: 'ENV-11', section: 'env', level: 'Hard', tag: '(R23)',
      title: 'No bulk file import into timetables',
      ruleText: 'There is no import. Timetables are entered by hand or built by Autogen, in Development.',
      whereEnforced: ['API Surface', 'Timetable UI'],
      onEffect: 'Spreadsheet/external JSON import endpoints remain disallowed; timetables enter only via editor or AutoGen.',
      offEffect: 'Locked invariant — unmanaged external import pathways cannot be unlocked.'
    },

    // ── 3. SHARING & ACCESS ──────────────────────────────────────────────────
    {
      id: 'SHR-1', section: 'shr', level: 'Hard', tag: '(R16, R24)',
      title: 'Draft owner exclusively shares and adjusts access levels',
      ruleText: 'The coordinator who owns a draft shares it with any muster user as view, comment or edit. Only the owner shares and changes levels.',
      whereEnforced: ['Share Routes', 'Share UI'],
      onEffect: 'Only the workspace creator/owner coordinator can create shares, modify view/comment/edit permissions, or revoke shares.',
      offEffect: 'Allows any user with edit access (or co-coordinator/HoD of the department) to manage shares on that draft.'
    },
    {
      id: 'SHR-2', section: 'shr', level: 'Hard', tag: '(R27, R28, R60)',
      title: 'Scoped share isolation hides non-shared classes and portal tools',
      ruleText: 'A share covers what the owner picks: a set of classes, one class, or teacher fill-in only. A shared person sees only the matrix of what is shared, and nothing else on the timetable page apart from their own Workspace Scratchpad (SCR-1).',
      whereEnforced: ['TTAccess Service', 'Workspace API', 'UI'],
      onEffect: 'Shared collaborators see strictly the shared class matrices (or teacher fill-in) and their Scratchpad; all other views remain hidden.',
      offEffect: 'Relaxes strict sidebar/panel isolation so shared recipients retain standard non-sensitive portal tabs while editing shared drafts.'
    },
    {
      id: 'SHR-3', section: 'shr', level: 'Hard', tag: '(R28)',
      title: 'Shared editors can modify slots but never run AutoGen or push',
      ruleText: 'Someone shared as edit places, moves and clears slots and saves. Only the coordinator runs Autogen and pushes (ROLE-3, PUB-1).',
      whereEnforced: ['Workspace Routes', 'AutoGen', 'Submit API'],
      onEffect: 'Shared edit collaborators can place/move/clear/save slots, while AutoGen and push-to-Production stay locked to the coordinator.',
      offEffect: 'Allows delegated shared editors inside the same department to initiate pre-checks or submit actions on shared drafts.'
    },
    {
      id: 'SHR-4', section: 'shr', level: 'Hard', tag: '(R25, R29, R44)',
      title: 'Explicit share expiry capped at 90 days',
      ruleText: 'A share ends on a date the owner sets, at most 90 days later, and the owner can share again. The automatic share to a supporting department (SHR-7) instead lasts until that draft\'s push goes live.',
      whereEnforced: ['Share Validation', 'TTAccess'],
      onEffect: 'Rejects manual draft or production shares without a valid expiry date or exceeding 90 days (auto-shares excluded).',
      offEffect: 'Allows owners to issue open-ended or longer-duration shares beyond 90 days without hard date rejection.'
    },
    {
      id: 'SHR-5', section: 'shr', level: 'Hard', tag: '(R30)',
      title: 'Send email notice on initial share creation only',
      ruleText: 'An email goes out when someone is shared. Level changes and removals send none.',
      whereEnforced: ['Share Notification Service'],
      onEffect: 'Dispatches email notifications when creating a share; keeps level upgrades/downgrades and revocations email-silent.',
      offEffect: 'Skips email dispatch upon share creation (in-app notifications/badges only).'
    },
    {
      id: 'SHR-6', section: 'shr', level: 'Hard', tag: '(R16, R26)',
      title: 'Approving HoDs get read+comment access at submit only',
      ruleText: 'When the coordinator submits a draft, each HOD who must approve it gets view and comment access, to approve or reject. HODs never edit a draft, and see nothing before submit unless it is shared with them.',
      whereEnforced: ['TTAccess Service', 'Submit Flow'],
      onEffect: 'HoDs gain view/comment access automatically upon submission and cannot view or edit pre-submit drafts unless explicitly shared.',
      offEffect: 'Permits department HoDs to preview their department\'s unsubmitted Development drafts proactively without explicit share.'
    },
    {
      id: 'SHR-7', section: 'shr', level: 'Hard', tag: '(R17, R32, R33)',
      title: 'Automatic scoped share to supporting department coordinator',
      ruleText: 'When a draft has a subject of a supporting department, that department\'s coordinator gets a share automatically. They can place, move, clear and staff the slots of their own department\'s subjects, and no others.',
      whereEnforced: ['TTShareSync Service', 'Matrix Validator'],
      onEffect: 'Auto-provisions and maintains scoped shares for supporting-department coordinators lasting until Go-Live.',
      offEffect: 'Disables automatic cross-department share provisioning; supporting-department subjects are managed like standard subjects.'
    },
    {
      id: 'SHR-8', section: 'shr', level: 'Hard', tag: '(R16)',
      title: 'Access-driven UI and encrypted action logging with restore',
      ruleText: 'The timetable page works on access: each person sees only what their role or a share gives them. Every change anyone makes is logged (HIS-6), and any version can be restored.',
      whereEnforced: ['TTAccess', 'Action Log', 'Draft History'],
      onEffect: 'Combines strict role/share filtering across UI responses with mandatory audit logging and version restoration.',
      offEffect: 'Permits lighter non-critical UI filtering while preserving core VIEW/ROLE RBAC security checks.'
    },
    {
      id: 'SHR-9', section: 'shr', level: 'Hard', tag: '(R22)',
      title: 'URL address follows active view and opened class',
      ruleText: 'The page address follows what is open: opening a class changes the address and closing it changes it back, so each view has its own link.',
      whereEnforced: ['Timetable URL Router', 'History State'],
      onEffect: 'Synchronizes browser URL query/path cleanly with open tab, environment, workspace, and class selection for shareable deep links.',
      offEffect: 'Keeps browser address static on root tab URL during rapid drawer/class switching.'
    },
    {
      id: 'SHR-10', section: 'shr', level: 'Hard', tag: '(R16, R25, R43)',
      title: 'Instant share activation logged for Executive Roles & Access',
      ruleText: 'A share to someone without timetable page access works at once, with no approval. It is shown on admin.html, Executive Roles & Access, to the sudo admin and to the department\'s super admin.',
      whereEnforced: ['Share Routes', 'Admin Portal Notices'],
      onEffect: 'Grants immediate draft access without secondary approval and records Executive Share Notices visible to Sudo & Dept Super Admins.',
      offEffect: 'Allows instant sharing without generating Executive Roles & Access share-notice audit entries.'
    },

    // ── 4. WHO SEES PRODUCTION ───────────────────────────────────────────────
    {
      id: 'VIEW-1', section: 'view', level: 'Hard', tag: '(R22)',
      title: 'No public timetable links; signed-in users only',
      ruleText: 'There is no public link. Only signed-in muster users see timetables.',
      whereEnforced: ['Auth Middleware', 'Page Routes'],
      onEffect: 'Every timetable endpoint and portal view strictly requires authenticated session/JWT verification.',
      offEffect: 'Locked invariant — unauthenticated public access cannot be enabled.'
    },
    {
      id: 'VIEW-2', section: 'view', level: 'Hard', tag: '(R22, R41, R62)',
      title: 'Students see only their own class on student.html',
      ruleText: 'A student sees only their own class\'s timetable, on the student page (student.html). Students never open the timetable page.',
      whereEnforced: ['Page Guard', 'Student Portal API'],
      onEffect: 'Redirects or blocks students from timetable.html and scopes student endpoints strictly to their own enrolled class.',
      offEffect: 'Locked invariant — student isolation cannot be loosened.'
    },
    {
      id: 'VIEW-3', section: 'view', level: 'Hard', tag: '(R22)',
      title: 'Teachers see department classes plus external taught classes',
      ruleText: 'A teacher sees every class timetable of their department, plus the classes of other departments they teach: a Maths teacher in CSE A sees CSE A.',
      whereEnforced: ['TTAccess Service', 'Timetable Routes'],
      onEffect: 'Production class lists include own-department sections plus cross-department sections where the teacher holds assignments.',
      offEffect: 'Locked invariant — role read scoping cannot be disabled.'
    },
    {
      id: 'VIEW-4', section: 'view', level: 'Hard', tag: '(R42)',
      title: 'Teachers see only their own week schedule and workload',
      ruleText: 'A teacher sees only their own week timetable and workload, never a colleague\'s.',
      whereEnforced: ['Workload Routes', 'Teacher Routes'],
      onEffect: 'Prevents teachers from querying or inspecting individual workload or schedule figures belonging to peers.',
      offEffect: 'Locked invariant — faculty workload privacy cannot be bypassed.'
    },
    {
      id: 'VIEW-5', section: 'view', level: 'Hard', tag: '(R41, R50)',
      title: 'Coordinator sees dept; HoD, Principal & Sudo see all departments',
      ruleText: 'A coordinator sees every class timetable of their department. The HOD, the principal and the sudo admin see every department\'s.',
      whereEnforced: ['TTAccess Service', 'Production Queries'],
      onEffect: 'Grants Production visibility across the entire institution for HoD, Principal, and Sudo Admin and dept-wide for Coordinators.',
      offEffect: 'Locked invariant — institutional oversight hierarchy cannot be disabled.'
    },
    {
      id: 'VIEW-6', section: 'view', level: 'Hard', tag: '(R41, R49)',
      title: 'Read-only Production sharing up to 90 days',
      ruleText: 'The coordinator or HOD of a class\'s department can share its Production timetable, read only, with staff who would not otherwise see it, with an end date as for draft shares (SHR-4).',
      whereEnforced: ['Share Routes', 'TTAccess Service'],
      onEffect: 'Permits department Coordinators and HoDs to issue time-bounded (max 90d) read-only Production shares to staff.',
      offEffect: 'Disables creation of read-only Production staff shares; Production stays strictly within built-in role visibility.'
    },

    // ── 5. TIMINGS & PERIODS ─────────────────────────────────────────────────
    {
      id: 'TIM-1', section: 'tim', level: 'Hard',
      title: 'Every class follows exactly one bell timing set',
      ruleText: 'Every class follows exactly one timing set (Set 1 for Years I & IV, Set 2 for Years II & III).',
      whereEnforced: ['TTTime', 'TTRules', 'AutoGen'],
      onEffect: 'Every class maps deterministically to SET_1 or SET_2 (9 periods, 08:30–16:30, distinct break/lunch positions).',
      offEffect: 'Allows classes without explicit timing set binding to use unified fallback period timing when resolving grids.'
    },
    {
      id: 'TIM-2', section: 'tim', level: 'Hard',
      title: 'Judge clashes strictly by real clock time across sets',
      ruleText: 'Teacher and hall clashes are judged by clock time, not period number, because the two sets do not line up. P3 is 10:15 to 11:00 in Set 1 and 10:00 to 10:45 in Set 2.',
      whereEnforced: ['TTRules', 'ClashDetector', 'AutoGen Solver'],
      onEffect: 'Compares exact HH:MM intervals so cross-set overlaps like Set 1 P3 (10:15–11:00) vs Set 2 P3 (10:00–10:45) are detected accurately.',
      offEffect: 'Falls back to matching raw day + period index numbers without cross-timing-set clock overlap translation.'
    },
    {
      id: 'TIM-3', section: 'tim', level: 'Hard', tag: '(D3)',
      isCore: true,
      title: 'Enforce subject min/target/max weekly periods',
      ruleText: 'Autogen aims at each subject\'s target periods per week from the Manage page. The count is never below the subject\'s minimum or above its maximum.',
      whereEnforced: ['AutoGen Solver', 'AutoGen Certify', 'TTRules', 'Submit'],
      onEffect: 'Weekly period allocations must satisfy each subject\'s configured minimum and maximum bounds.',
      offEffect: 'Relaxes strict min/max quota enforcement so AutoGen and checks allow flexible under- or over-target allocations.'
    },
    {
      id: 'TIM-4', section: 'tim', level: 'Hard',
      title: 'No invented filler sessions; empty slots stay empty unless filled',
      ruleText: 'A class gets only the periods its subjects and fixed activities call for. Leftover slots stay empty; nothing is added to fill the week.',
      whereEnforced: ['TTRules', 'AutoGen Solver', 'Conditions'],
      onEffect: 'Permits only valid curriculum subjects and fixed activities; never invents fake placeholder subjects.',
      offEffect: 'Allows custom non-curriculum / ad-hoc activity labels inside matrix slots without blocking as unknown fillers.'
    },
    {
      id: 'TIM-5', section: 'tim', level: 'Warning', tag: '(Q7)',
      title: 'Warn when placed periods meet minimum but miss target',
      ruleText: 'A subject placed at or above its minimum but below its target is allowed, with a warning.',
      whereEnforced: ['TTRules', 'Submit Checks', 'AutoGen Audit'],
      onEffect: 'Raises an advisory TIM-5 warning whenever a subject is between its minimum and target quota.',
      offEffect: 'Suppresses under-target advisory warnings as long as the subject satisfies minimum requirements.'
    },
    {
      id: 'TIM-6', section: 'tim', level: 'Hard', tag: '(Q31)',
      title: 'Half-day ends strictly at class lunch period',
      ruleText: 'On a half-day in the calendar, a class runs its periods up to its lunch: P1 to P5 in Set 1, P1 to P6 in Set 2.',
      whereEnforced: ['Effective Resolver', 'Attendance', 'Calendar Overlay'],
      onEffect: 'Truncates scheduled sessions on academic half-days at P5 (Set 1) or P6 (Set 2).',
      offEffect: 'Respects custom per-event calendar cutoff times rather than fixed pre-lunch P5/P6 cutoffs.'
    },
    {
      id: 'TIM-7', section: 'tim', level: 'Hard', tag: '(Q6)',
      title: 'Fixed activities count toward weekly class period total',
      ruleText: 'Fixed activities count toward the class\'s weekly total.',
      whereEnforced: ['TTRules', 'Capacity Meter', 'AutoGen Snapshot'],
      onEffect: 'Subtracts pinned Library / Mentoring / Placement slots from weekly open slot capacity.',
      offEffect: 'Treats fixed activities outside standard curriculum slot capacity accounting.'
    },
    {
      id: 'TIM-8', section: 'tim', level: 'Hard', tag: '(SAT-1, SAT-4)',
      title: 'Count subject weekly quotas on Mon-Fri grid only',
      ruleText: 'A subject\'s weekly periods are counted on the Mon to Fri grid. Saturday never adds to them (SAT-1, SAT-4).',
      whereEnforced: ['TTRules', 'AutoGen Solver', 'Submit Checks'],
      onEffect: 'Subject min/target/max quotas must be met strictly within Monday–Friday slots.',
      offEffect: 'Allows Saturday periods (when scheduled in Mode 2) to count toward subject weekly period requirements.'
    },
    {
      id: 'TIM-9', section: 'tim', level: 'Hard', defaultEnabled: false,
      title: 'No empty weekday slots in AutoGen (fill all Mon-Fri periods)',
      ruleText: 'When enabled, AutoGen guarantees every Monday-Friday period is filled using real curriculum subjects without violating faculty/hall limits.',
      whereEnforced: ['AutoGen Solver', 'AutoGen Certify', 'TTRules'],
      onEffect: 'AutoGen fills every remaining empty weekday cell using real curriculum subjects (expanding up to Max then balancing cleanly).',
      offEffect: 'Matches TIM-4 default: AutoGen leaves unallocated weekday periods blank instead of expanding classes to 45/45 periods.'
    },
    {
      id: 'TIM-10', section: 'tim', level: 'Warning', defaultEnabled: false,
      title: 'Expand curriculum subjects strictly up to slotsMax in AutoGen',
      ruleText: 'When enabled (with TIM-9 off), AutoGen fills remaining empty weekday slots up to each subject\'s configured maximum periods per week without exceeding slotsMax.',
      whereEnforced: ['AutoGen Solver', 'Conditions'],
      onEffect: 'After placing target periods, AutoGen opportunistically fills open weekday slots up to each subject\'s configured Max quota.',
      offEffect: 'AutoGen stops at each subject\'s target periods unless TIM-9 requires full 45-slot weekday saturation.'
    },

    // ── 6. PERIOD TYPES & BLOCKS ─────────────────────────────────────────────
    {
      id: 'PER-1', section: 'per', level: 'Hard',
      title: 'Double session occupies two back-to-back periods on one day',
      ruleText: 'A double is two back-to-back periods of one subject on one day.',
      whereEnforced: ['TTRules', 'Matrix Validator', 'AutoGen'],
      onEffect: 'Requires every double session to sit as two consecutive periods (`P..P+1`) on the same day.',
      offEffect: 'Allows non-contiguous / split 2-period theory allocations on the same day.'
    },
    {
      id: 'PER-2', section: 'per', level: 'Hard', tag: '(D4, Q1, Q3)',
      title: 'Every theory subject gets exactly one double block per week',
      ruleText: 'Every theory subject has one double a week, never more, including the theory part of a blend subject. A subject with only 2 periods a week is taught as that one double.',
      whereEnforced: ['TTRules', 'AutoGen Solver', 'AutoGen Certify'],
      onEffect: 'Places 1 weekly 2-period double block per theory subject (forbids 0 or >=2 doubles unless fallback PER-13 applies).',
      offEffect: 'Allows theory subjects (including 2p/week courses) to run purely as single periods or multiple doubles without failing checks.'
    },
    {
      id: 'PER-3', section: 'per', level: 'Hard',
      title: 'Every lab is one continuous 3-period block',
      ruleText: 'Every lab is one block of 3 continuous periods.',
      whereEnforced: ['TTRules', 'AutoGen Solver'],
      onEffect: 'Enforces length=3 continuous blocks for all practical/lab sessions.',
      offEffect: 'Allows labs to be scheduled as shorter 1- or 2-period blocks when custom practical lengths are needed.'
    },
    {
      id: 'PER-4', section: 'per', level: 'Hard',
      title: 'Lab blocks never straddle lunch break',
      ruleText: 'A lab block never has lunch inside it. A short break inside is allowed.',
      whereEnforced: ['TTRules', 'ClashResolver', 'AutoGen Solver'],
      onEffect: 'Blocks Set 1 labs on P4–6/P5–7 and Set 2 labs on P5–7/P6–8; permits morning/tea breaks inside a lab.',
      offEffect: 'Allows continuous 3-period labs across lunch boundaries if emergency room scheduling demands it.'
    },
    {
      id: 'PER-5', section: 'per', level: 'Hard',
      title: 'At most one lab block per class per day',
      ruleText: 'A class has at most one lab per day.',
      whereEnforced: ['TTRules', 'AutoGen Solver', 'AutoGen Certify'],
      onEffect: 'Caps each class section at 1 practical lab session on any working day.',
      offEffect: 'Permits a class to run 2 separate 3-period labs (morning + afternoon) on the same day.'
    },
    {
      id: 'PER-6', section: 'per', level: 'Hard',
      isCore: true,
      title: 'Combined class sessions synchronize identically across member sections',
      ruleText: 'A combined class is one session. It sits on the same day and periods, with the same subject, teacher and hall, in every member section\'s matrix.',
      whereEnforced: ['TTRules', 'Submit Checks', 'Matrix Sync', 'AutoGen'],
      onEffect: 'Hard-blocks any drift across combined section matrices and synchronizes combined edits across members.',
      offEffect: 'Treats section copies as independent matrix slots instead of requiring synchronized day/period/teacher/hall parity.'
    },
    {
      id: 'PER-7', section: 'per', level: 'Hard', tag: '(D2)',
      title: 'Double sessions never straddle lunch break',
      ruleText: 'A double never has lunch inside it either. A short break inside is allowed.',
      whereEnforced: ['TTRules', 'ClashResolver', 'AutoGen Solver'],
      onEffect: 'Blocks P5–P6 doubles in Set 1 and P6–P7 doubles in Set 2 while allowing short morning/tea breaks inside doubles.',
      offEffect: 'Permits 2-period doubles spanning across the lunch window.'
    },
    {
      id: 'PER-8', section: 'per', level: 'Hard',
      title: 'All sections in a combined class share the same timing set',
      ruleText: 'All sections in a combined class follow the same timing set.',
      whereEnforced: ['TTRules', 'Submit Checks', 'AutoGen'],
      onEffect: 'Flags combined sessions whose member sections run mismatched timing sets (Set 1 vs Set 2).',
      offEffect: 'Allows cross-year combined classes using mixed Set 1 and Set 2 timing schedules.'
    },
    {
      id: 'PER-9', section: 'per', level: 'Hard', tag: '(D14, Q5, R12)',
      title: 'Theory subject appears at most once per day (except its double)',
      ruleText: 'A theory subject appears at most once a day, apart from its double. Its lab may fall on the same day. So a theory subject fits at most 6 periods a week: 2 on its double day and 1 on each of the other 4 days.',
      whereEnforced: ['TTRules', 'AutoGen Solver'],
      onEffect: 'Spreads single theory periods across distinct weekdays (enforcing max 6p/wk structure unless double is bypassed).',
      offEffect: 'Allows the same theory subject to appear multiple separate times on a single weekday.'
    },
    {
      id: 'PER-10', section: 'per', level: 'Hard', tag: '(D5, D13)',
      title: 'Class never split into batches or parallel electives',
      ruleText: 'A class is never split: no lab batches and no elective groups. Every session is for the whole class.',
      whereEnforced: ['TTRules', 'Matrix Validator', 'AutoGen'],
      onEffect: 'Rejects parallel/split batch slots occupying the same class period.',
      offEffect: 'Permits parallel elective/batch split annotations inside the same class period slot.'
    },
    {
      id: 'PER-11', section: 'per', level: 'Hard', tag: '(D13, D22)',
      title: 'Blend subject links theory and lab with dual-teacher display',
      ruleText: 'A blend subject has its theory periods plus one 3-period lab block, linked as one subject. The theory and the lab may have different teachers (STF-1), and wherever the subject is shown, both teachers\' names appear.',
      whereEnforced: ['TTRules', 'Subject Grouping', 'UI Rendering'],
      onEffect: 'Pairs blend theory and 3p lab under one linked course identity while permitting separate theory/lab teachers and showing both.',
      offEffect: 'Treats blend theory and lab rows purely independently without merged dual-teacher display linkage.'
    },
    {
      id: 'PER-12', section: 'per', level: 'Hard', tag: '(D16)',
      title: 'Pinned fixed activities remain immutable during AutoGen',
      ruleText: 'Fixed activities are pinned by the coordinator, and Autogen works around them.',
      whereEnforced: ['Matrix Ops', 'Scratchpad Paste', 'AutoGen'],
      onEffect: 'Locks pinned slots/fixed activities against manual accidental overwrite and preserves them untouched inside AutoGen.',
      offEffect: 'Allows edits and AutoGen overwrite passes to relocate or replace pinned/fixed activity slots.'
    },
    {
      id: 'PER-13', section: 'per', level: 'Warning', tag: '(R1)',
      title: 'Fallback doubles to singles with HoD warning if no window fits',
      ruleText: 'If no allowed slot is left for a subject\'s double, Autogen places the subject in single periods and keeps the draft, with a warning for the HOD.',
      whereEnforced: ['AutoGen Solver', 'TTRules'],
      onEffect: 'Permits AutoGen to complete drafts using single periods with a clear PER-13 warning when zero valid double windows exist.',
      offEffect: 'Treats missing doubles strictly without permissive fallback degradation.'
    },
    {
      id: 'PER-14', section: 'per', level: 'Hard', tag: '(Q20, R2, R31)',
      title: 'Subject department coordinator owns combined cross-dept classes',
      ruleText: 'A combined class may join sections of different departments. The coordinator of the subject\'s department places and edits it. That includes supporting departments, which have their own coordinator: the Maths coordinator owns a combined Maths class.',
      whereEnforced: ['Matrix Ops Validator', 'Scratchpad Paste', 'TTRules'],
      onEffect: 'Restricts placement/editing of combined classes to the coordinator of the combined subject\'s owning department.',
      offEffect: 'Permits any participating class coordinator to modify combined class member slots.'
    },
    {
      id: 'PER-15', section: 'per', level: 'Hard', tag: '(R10)',
      title: 'Combined theory limited to single/double; only combined lab runs 3p',
      ruleText: 'A combined theory class is a single or a double. Only a combined lab runs 3 periods.',
      whereEnforced: ['TTRules', 'Matrix Validator'],
      onEffect: 'Restricts 3-period combined sessions strictly to lab subjects; theory combined runs 1–2 periods max.',
      offEffect: 'Allows combined theory seminars/workshops to span 3 continuous periods.'
    },
    {
      id: 'PER-16', section: 'per', level: 'Hard', tag: '(R13)',
      title: 'Maximum two doubles per class per day',
      ruleText: 'A class has at most 2 doubles on any one day.',
      whereEnforced: ['TTRules', 'AutoGen Solver'],
      onEffect: 'Caps any class section at <= 2 double-period blocks on the same weekday.',
      offEffect: 'Allows 3 or more 2-period theory doubles within a single class day.'
    },

    // ── 7. STAFFING & WORKLOAD ───────────────────────────────────────────────
    {
      id: 'STF-1', section: 'stf', level: 'Hard', tag: '(D5, D22)',
      title: 'One teacher per subject part across the week',
      ruleText: 'One subject in a class is taught by one teacher only, for all its periods. A lab has one teacher. A blend subject is the exception: its theory part and its lab part may each have their own teacher (PER-11).',
      whereEnforced: ['TTRules', 'AutoGen Solver', 'Staff Allocator'],
      onEffect: 'Binds all theory periods of a subject in a class to one teacher, and its lab block to one teacher.',
      offEffect: 'Allows co-teaching / splitting a single subject\'s weekly periods in one class across multiple teachers.'
    },
    {
      id: 'STF-2', section: 'stf', level: 'Hard', tag: '(D6, Q4, D22)',
      isCore: true,
      title: 'Teacher takes at most 2 subjects in the same class',
      ruleText: 'A teacher takes at most 2 subjects in the same class. A theory subject and its lab count as two, whether they are separate subjects or blended into one.',
      whereEnforced: ['TTRules', 'AutoGen Solver', 'Staff Allocator'],
      onEffect: 'Blocks assigning > 2 distinct subject parts (counting theory and lab separately) to one teacher in the same class.',
      offEffect: 'Removes the per-class 2-subject teacher concentration limit.'
    },
    {
      id: 'STF-3', section: 'stf', level: 'Hard', tag: '(Q9)',
      title: 'Main and second class advisors teach 1 or 2 subjects in advised class',
      ruleText: 'Each class advisor, main and second, teaches at least 1 and at most 2 subjects in the advised class.',
      whereEnforced: ['TTRules', 'Submit Checks', 'AutoGen'],
      onEffect: 'Flags any main or second advisor who teaches 0 subjects or > 2 subjects in their advised class.',
      offEffect: 'Allows advisors to teach 0 subjects (or > 2) in their advised section without raising STF-3 findings.'
    },
    {
      id: 'STF-4', section: 'stf', level: 'Hard',
      isCore: true,
      title: 'Zero simultaneous teacher clock clashes',
      ruleText: 'A teacher is in one session at a time, judged by clock time. A combined class counts as one session.',
      whereEnforced: ['TTRules', 'Submit Checks', 'ClashDetector', 'AutoGen'],
      onEffect: 'Hard-blocks any teacher scheduled across two concurrent sessions by clock time (except combined sections).',
      offEffect: 'Disables STF-4 double-booking checks during solver/validation (use only in custom multi-instructor scenarios).'
    },
    {
      id: 'STF-5', section: 'stf', level: 'Hard', tag: '(Q11)',
      isCore: true,
      title: 'Weekly teacher total load stays within department designation min/max',
      ruleText: 'Each teacher\'s total load (STF-16) stays within the department\'s weekly limits, and their periods stay within its daily and in-a-row limits. Those settings are the only source for all three.',
      whereEnforced: ['TTRules', 'Workload Service', 'AutoGen'],
      onEffect: 'Enforces department Workload Policy weekly max (after STF-9 relief) against computed workload + prep load.',
      offEffect: 'Skips enforcing weekly designation max load limits during AutoGen allocation and workload checks.'
    },
    {
      id: 'STF-6', section: 'stf', level: 'Preference',
      title: 'Prefer repeating same subject for a teacher across sibling sections',
      ruleText: 'Same-subject preference: if a teacher takes subject X in class C, give that teacher X in class D before giving them a different subject Y in D.',
      whereEnforced: ['AutoGen Solver', 'AutoGen Scoring', 'TTRules'],
      onEffect: 'Prefers assigning a teacher the same subject across multiple sections to minimize prep load.',
      offEffect: 'Scores cross-section staffing neutrally without prioritizing repeated subjects.'
    },
    {
      id: 'STF-7', section: 'stf', level: 'Hard',
      title: 'Combined classes count once in teacher workload',
      ruleText: 'A combined class counts once in the teacher\'s workload. P7 to P9 OS Lab for three sections is 3 periods, not 9.',
      whereEnforced: ['TTRules', 'Workload Service', 'AutoGen'],
      onEffect: 'Deduplicates combined-group sessions so a 3-section combined session adds its period length once to teacher load.',
      offEffect: 'Counts every section entry separately in teacher workload even when combined under one shared session.'
    },
    {
      id: 'STF-8', section: 'stf', level: 'Hard', tag: '(D15, Q10)',
      isCore: true,
      title: 'Daily and consecutive in-a-row period caps (3p lab exempt as one stretch)',
      ruleText: 'A teacher\'s periods stay within the daily cap and the in-a-row cap. A 3-period lab is always allowed and counts as one stretch.',
      whereEnforced: ['TTRules', 'Workload Service', 'AutoGen'],
      onEffect: 'Enforces department maxPerDay and maxInRow limits per teacher while exempting standalone 3-period labs as a single stretch.',
      offEffect: 'Relaxes daily and consecutive in-a-row period fatigue caps during AutoGen and rule checks.'
    },
    {
      id: 'STF-9', section: 'stf', level: 'Hard', tag: '(D15, Q13)',
      title: 'Administrative responsibilities reduce max load down to floor load',
      ruleText: 'Responsibilities such as HOD or coordinator cut the weekly maximum by the periods set on each, but never below the designation\'s floor load.',
      whereEnforced: ['Workload Service', 'TTRules', 'AutoGen'],
      onEffect: 'Deducts `weeklyLoadRelief` for active HOD/Coordinator/Advisor roles from `maxPerWeek`, floored at `floorLoad`.',
      offEffect: 'Ignores administrative load relief reductions; evaluates all faculty purely against raw designation limits.'
    },
    {
      id: 'STF-10', section: 'stf', level: 'Warning', tag: '(Q15)',
      title: 'Flag teachers under minimum weekly total load',
      ruleText: 'A teacher whose total load is below the weekly minimum is flagged.',
      whereEnforced: ['TTRules', 'Workload UI', 'Submit Checks'],
      onEffect: 'Flags any faculty member whose weekly total load falls below designation `minPerWeek`.',
      offEffect: 'Suppresses under-load STF-10 warnings across workload reports and submit summaries.'
    },
    {
      id: 'STF-11', section: 'stf', level: 'Preference', tag: '(D15, Q14)',
      title: 'Priority of hard/important subjects to senior staff (designation -> joining date)',
      ruleText: 'Hard and important subjects go to senior staff: by designation first, then joining date.',
      whereEnforced: ['Staff Allocator', 'AutoGen Re-staff', 'TTRules'],
      onEffect: 'Ranks eligible teachers by designation seniority rank first and earliest joining date second for core/difficult courses.',
      offEffect: 'Allocates faculty by lowest current load without prioritizing designation rank or joining date.'
    },
    {
      id: 'STF-12', section: 'stf', level: 'Warning', tag: '(Q12)',
      title: 'Show teacher unavailable/preferred time preferences as warnings',
      ruleText: 'A teacher\'s own unavailable and preferred slots are shown as warnings, not enforced.',
      whereEnforced: ['TTRules', 'AutoGen Scoring'],
      onEffect: 'Surfaces STF-12 warnings when a slot lands in a teacher\'s marked unavailable window and guides soft scoring.',
      offEffect: 'Ignores personal teacher time preference warnings in check output.'
    },
    {
      id: 'STF-13', section: 'stf', level: 'Hard', tag: '(Q6)',
      title: 'Assigned fixed activities count in teacher workload only when staffed',
      ruleText: 'A fixed activity counts in a teacher\'s workload only when a teacher is assigned to it.',
      whereEnforced: ['TTRules', 'Workload Service', 'AutoGen'],
      onEffect: 'Adds pinned fixed-activity periods to a teacher\'s load only if that teacher is explicitly assigned; unstaffed activities add 0.',
      offEffect: 'Excludes fixed non-academic activities (Mentoring/Placement/Library) from teacher weekly workload calculations even when staffed.'
    },
    {
      id: 'STF-14', section: 'stf', level: 'Hard', tag: '(N1)',
      title: 'Protect at least one daily lunch window per teacher across sets',
      ruleText: 'Every teacher keeps one lunch window free each day: 12:30 to 13:15 or 13:15 to 14:00. A teacher with classes in both timing sets could otherwise lose lunch.',
      whereEnforced: ['TTRules', 'AutoGen Solver'],
      onEffect: 'Ensures every teacher has either 12:30–13:15 (Set 1 lunch) OR 13:15–14:00 (Set 2 lunch) completely unscheduled each day.',
      offEffect: 'Allows back-to-back cross-timing-set teaching across both Set 1 P5/P6 and Set 2 P6/P7 without flagging missed lunch.'
    },
    {
      id: 'STF-15', section: 'stf', level: 'Preference', tag: '(N6)',
      title: 'Share first (P1) and last (P9) periods fairly across class teachers',
      ruleText: 'P1 and P9 of a class are shared among its teachers, not given to the same teacher every day.',
      whereEnforced: ['AutoGen Solver', 'AutoGen Audit', 'TTRules'],
      onEffect: 'Penalizes repeating the same teacher on >= 3 P1 or >= 3 P9 slots per week in one class.',
      offEffect: 'Allows AutoGen to concentrate P1 morning or P9 afternoon periods on the same teacher without penalty.'
    },
    {
      id: 'STF-16', section: 'stf', level: 'Hard', tag: '(N2, R11)',
      title: 'Prep load +1 per extra unique subject beyond first',
      ruleText: 'A teacher\'s prep load is +1 for each different subject beyond the first, across all classes. Subjects are counted as in STF-2: a theory subject and its lab are two, whether separate or blended; fixed activities add nothing. Total load, workload plus prep load, is checked against the weekly minimum and maximum.',
      whereEnforced: ['TTRules', 'Workload Service', 'AutoGen'],
      onEffect: 'Computes `prepLoad = max(0, distinctSubjects - 1)` and checks `totalLoad = workload + prepLoad` against STF-5 weekly limits.',
      offEffect: 'Sets `prepLoad = 0`; checks raw teaching contact periods directly without adding distinct-subject prep weight.'
    },

    // ── 8. HALLS & PHYSICAL SPACE ────────────────────────────────────────────
    {
      id: 'HALL-1', section: 'hall', level: 'Hard',
      isCore: true,
      title: 'Every scheduled session must have a hall assigned',
      ruleText: 'Every placed session has a hall.',
      whereEnforced: ['TTRules', 'Submit Checks', 'AutoGen'],
      onEffect: 'Blocks push/submit whenever a scheduled subject or activity lacks a valid assigned hall.',
      offEffect: 'Permits unallocated/TBD room slots during draft submission without triggering HALL-1 completeness failure.'
    },
    {
      id: 'HALL-2', section: 'hall', level: 'Hard',
      isCore: true,
      title: 'Zero simultaneous hall clock clashes',
      ruleText: 'A hall holds one session at a time, judged by clock time.',
      whereEnforced: ['TTRules', 'Submit Checks', 'ClashDetector', 'AutoGen'],
      onEffect: 'Hard-blocks any hall double-booked at overlapping clock times across different sessions.',
      offEffect: 'Allows shared multi-class auditorium/hall co-occupancy without raising HALL-2 overlap blocks.'
    },
    {
      id: 'HALL-3', section: 'hall', level: 'Hard',
      title: 'Labs scheduled exclusively in laboratory rooms',
      ruleText: 'Labs are placed in lab rooms.',
      whereEnforced: ['TTRules', 'AutoGen Certify', 'AutoGen Solver'],
      onEffect: 'Restricts practical/lab sessions to halls typed as laboratory rooms.',
      offEffect: 'Allows practical/lab sessions to occupy general classrooms if dedicated lab rooms are full.'
    },
    {
      id: 'HALL-4', section: 'hall', level: 'Hard',
      title: 'Combined hall capacity must fit all member sections together',
      ruleText: 'A combined class is placed in a hall that seats all member sections together.',
      whereEnforced: ['TTRules', 'AutoGen Solver'],
      onEffect: 'Validates hall seating capacity (`>= sum of member class strengths`) for combined multi-section sessions.',
      offEffect: 'Skips strict aggregate seating-capacity comparison when assigning halls to combined classes.'
    },
    {
      id: 'HALL-5', section: 'hall', level: 'Hard',
      title: 'Never schedule sessions in halls marked unavailable',
      ruleText: 'A hall marked unavailable is not used.',
      whereEnforced: ['TTRules', 'AutoGen Solver', 'AutoGen Certify'],
      onEffect: 'Prevents using halls marked under maintenance / unavailable in Room Registry.',
      offEffect: 'Permits tentatively assigning under-maintenance rooms in drafts before physical availability resumes.'
    },
    {
      id: 'HALL-6', section: 'hall', level: 'Hard', tag: '(D14)',
      title: 'Theory sessions held strictly in class home hall (no fallback)',
      ruleText: 'Every theory session is held in its class\'s home hall. This applies to all classes, and there is no fallback: if the home hall is unavailable, the theory session is blocked until it is available again. Labs are the exception.',
      whereEnforced: ['TTRules', 'AutoGen Certify', 'AutoGen Solver'],
      onEffect: 'Locks non-combined theory sessions to their class\'s designated `homeHallId`; blocks fallback classrooms.',
      offEffect: 'Re-enables overflow fallback classrooms when a class\'s designated home hall is occupied or unavailable.'
    },
    {
      id: 'HALL-7', section: 'hall', level: 'Preference', tag: '(N7)',
      title: 'Prefer keeping a teacher\'s back-to-back sessions in the same building',
      ruleText: 'A teacher\'s back-to-back sessions are in the same building where possible.',
      whereEnforced: ['AutoGen Solver', 'TTRules'],
      onEffect: 'Softly rewards keeping consecutive teaching sessions inside the same campus block/building.',
      offEffect: 'Treats cross-building consecutive transitions neutrally without scoring penalty.'
    },

    // ── 9. AUTOGEN ENGINE ────────────────────────────────────────────────────
    {
      id: 'GEN-1', section: 'gen', level: 'Hard',
      title: 'AutoGen writes exclusively to Development drafts',
      ruleText: 'Autogen writes only to Development. It never changes Production.',
      whereEnforced: ['AutoGen Apply', 'AutoGen Worker'],
      onEffect: 'AutoGen outputs stay strictly inside Workspace Class Drafts until reviewed and pushed via workflow.',
      offEffect: 'Maintains Draft-only target while relaxing secondary non-production guard warnings.'
    },
    {
      id: 'GEN-2', section: 'gen', level: 'Hard',
      title: 'All generated drafts follow enabled TIM/PER/STF/HALL rules',
      ruleText: 'Every draft obeys all enabled Hard rules with TIM, PER, STF and HALL IDs (runs with optional Hard rules disabled are marked Relaxed).',
      whereEnforced: ['AutoGen Conditions', 'AutoGen Runner', 'Post-Audit'],
      onEffect: 'Requires solver candidates to satisfy every active rule enabled in the Rule Book & Studio condition policy.',
      offEffect: 'Permits exploratory Relaxed best-effort generation without blocking on secondary rule violations.'
    },
    {
      id: 'GEN-3', section: 'gen', level: 'Preference',
      title: 'Rank valid AutoGen drafts higher by Preference rule score',
      ruleText: 'Among valid drafts, those that meet more Preference rules rank higher.',
      whereEnforced: ['AutoGen Solver', 'Candidate Selection'],
      onEffect: 'Selects top options by zero Hard breaches first and highest STF-6 / STF-11 / STF-15 / HALL-7 score second.',
      offEffect: 'Selects first feasible zero-conflict timetable layouts without preference optimization scoring.'
    },
    {
      id: 'GEN-4', section: 'gen', level: 'Hard',
      title: 'Async time budget up to 5m with Dual-Option generation',
      ruleText: 'A run may run asynchronously up to its configured time budget (up to 5 minutes) and generates 2 valid options per class (or marks Option 2 identical when only one valid layout exists).',
      whereEnforced: ['AutoGen Runner', 'Solver'],
      onEffect: 'Generates two meaningfully distinct options (`Option 1` and `Option 2`, targeting >= 20% layout diversity) per class.',
      offEffect: 'Generates a single primary best candidate per class for faster single-option completion.'
    },
    {
      id: 'GEN-5', section: 'gen', level: 'Hard',
      title: 'Pre-offer certification of locked core solver checks',
      ruleText: 'Before a draft is offered, Autogen enforces locked core checks: load within limits (STF-5, STF-8), no hall clash (HALL-2), period count per subject (TIM-3), and no teacher with more than 2 subjects in a class (STF-2).',
      whereEnforced: ['AutoGen Conditions', 'AutoGen Certify', 'Solver'],
      onEffect: 'Pre-validates and locks core solver checks (`TIM-3`, `STF-2`, `STF-5`, `STF-8`, `HALL-2`) according to active Rule Book flags.',
      offEffect: 'Unlocks solver certification gating so coordinators can generate partial/experimental layouts even under tight constraint deficits.'
    },
    {
      id: 'GEN-6', section: 'gen', level: 'Hard',
      title: 'Treat Production and sibling draft bookings as occupied resources',
      ruleText: 'Teachers and halls already used by other classes\' Production timetables (and sibling drafts) are treated as busy.',
      whereEnforced: ['AutoGen Snapshot', 'AutoGen Solver'],
      onEffect: 'Pre-loads busy resource intervals from other classes\' Production timetables and active sibling drafts to prevent global clashes.',
      offEffect: 'Generates isolated class timetables without blocking against external sibling class bookings.'
    },
    {
      id: 'GEN-7', section: 'gen', level: 'Hard', tag: '(D8)',
      title: 'Zero fake placeholders or overloaded teachers; report unplaced explicitly',
      ruleText: 'Autogen never invents a placeholder teacher or hall, and never overloads a teacher. What it cannot place or staff is listed with the reason and the shortfall.',
      whereEnforced: ['AutoGen Solver', 'Staff Allocator'],
      onEffect: 'Leaves unplaceable periods out rather than inventing dummy staff/rooms or exceeding teacher capacity, reporting exact deficit reasons.',
      offEffect: 'Allows solver shortfall diagnostics without hard-failing unplaced candidate storage.'
    },
    {
      id: 'GEN-8', section: 'gen', level: 'Hard', tag: '(D7)',
      title: 'AutoGen staff choices remain inside draftAllocations until Go-Live',
      ruleText: 'Autogen\'s staff choices stay in the Development draft (draftAllocations). The live subject-teacher link changes only when the push goes live on its effective date.',
      whereEnforced: ['AutoGen Apply', 'Deploy Service'],
      onEffect: 'Writes AutoGen re-staffing solely to `workspace.draftAllocations`, keeping live `Assignment` records untouched until publish.',
      offEffect: 'Logs draft staffing metadata only cleanly inside generated slot payloads without syncing `draftAllocations` diff cards.'
    },
    {
      id: 'GEN-9', section: 'gen', level: 'Hard', tag: '(D16)',
      title: 'AutoGen never moves pinned slots or fixed activities',
      ruleText: 'Autogen never moves a pinned slot, fixed activities included.',
      whereEnforced: ['AutoGen Solver', 'AutoGen Snapshot'],
      onEffect: 'Preserves all coordinator-pinned cells and fixed activity slots untouched during Overwrite & Fix runs.',
      offEffect: 'Allows AutoGen Overwrite & Fix strategies to unlock and relocate pinned slots for optimal fit.'
    },
    {
      id: 'GEN-10', section: 'gen', level: 'Hard', tag: '(Q8)',
      title: 'Place supporting-dept periods and leave staffing to supporting coord',
      ruleText: 'For a supporting-department subject, Autogen places the periods and leaves the teacher for that department to fill in.',
      whereEnforced: ['AutoGen Solver', 'AutoGen Apply'],
      onEffect: 'Schedules supporting-department slots cleanly while preserving `"Pending <Dept>"` teacher status until filled via auto-share.',
      offEffect: 'Permits AutoGen to keep or propose eligible teachers for supporting-department slots directly.'
    },
    {
      id: 'GEN-11', section: 'gen', level: 'Hard',
      title: 'Fix-mode preserves valid non-conflicting blocks and summarizes changes',
      ruleText: 'In "Run tests & Fix current draft" strategy, valid non-conflicting blocks are preserved and per-class changes are summarized before applying to drafts.',
      whereEnforced: ['AutoGen Runner', 'AutoGen Solver', 'UI'],
      onEffect: 'Locks non-conflicting existing blocks during `fix` strategy runs and produces move-by-move change summaries.',
      offEffect: 'Permits solver `fix` strategy to regenerate full days freely when resolving localized clashes.'
    },
    {
      id: 'GEN-12', section: 'gen', level: 'Hard', tag: '(Q25, R3)',
      title: 'Coordinator chooses keep-current vs re-staff before Overwrite runs',
      ruleText: 'Before each Overwrite run the coordinator picks how to staff it: keep today\'s subject-teacher links, changing one only when a rule cannot be met with that teacher, or re-staff every subject. Either way the result stays in the draft (GEN-8).',
      whereEnforced: ['AutoGen UI', 'AutoGen Snapshot', 'Solver'],
      onEffect: 'Honors `keep` (preserve current teacher unless rule blocks) vs `restaff` mode per Overwrite run inside draft allocations.',
      offEffect: 'Always preserves existing subject-teacher assignments without automated Overwrite re-staffing.'
    },

    // ── 10. TEACHER TIMETABLE VIEW ───────────────────────────────────────────
    {
      id: 'TCH-1', section: 'tch', level: 'Hard',
      title: 'Display complete weekly teacher schedule with block markers',
      ruleText: 'The week timetable shows every session of the teacher across all classes: day, period, subject, class and hall, with doubles, labs and combined classes marked.',
      whereEnforced: ['Teacher Schedule UI', 'Timetable Routes'],
      onEffect: 'Renders full cross-class sessions with explicit Double, Lab, and Combined badges across day/period.',
      offEffect: 'Displays simplified plain subject/class cell labels without extended block-type badge indicators.'
    },
    {
      id: 'TCH-2', section: 'tch', level: 'Hard',
      title: 'Show teacher workload, prep load, and total load vs limits',
      ruleText: 'The load panel shows the teacher\'s workload, prep load and total load for the week against the department\'s limits (STF-16).',
      whereEnforced: ['Workload UI', 'Teacher Portal'],
      onEffect: 'Displays itemized Contact Periods, Prep Load (+1 per extra subject), Total Load, and Min/Max progress meter.',
      offEffect: 'Displays summarized raw period count without itemized prep-load breakdown.'
    },
    {
      id: 'TCH-3', section: 'tch', level: 'Hard',
      title: 'Teachers see Production; coordinators preview drafts against load',
      ruleText: 'The teacher sees Production. The coordinator can open the same view with a Development draft applied, to see the load before publishing.',
      whereEnforced: ['Workload UI', 'Workload Routes'],
      onEffect: 'Locks personal Teacher views to live Production while allowing Coordinators to inspect simulated Development load impacts.',
      offEffect: 'Restricts coordinator Workload tab strictly to published Production load snapshots.'
    },

    // ── 11. APPROVAL & PUBLISHING ────────────────────────────────────────────
    {
      id: 'PUB-1', section: 'pub', level: 'Hard',
      title: 'Coordinator initiates push from finished Development matrix',
      ruleText: 'When Development is finished, the coordinator pushes the matrix to Production.',
      whereEnforced: ['Workspace Submit', 'Timetable UI'],
      onEffect: 'Routes finished Development drafts through formal push-to-Production submission.',
      offEffect: 'Pauses new Production push submissions temporarily during maintenance/policy freeze.'
    },
    {
      id: 'PUB-2', section: 'pub', level: 'Hard',
      title: 'Require explicit effective date on push submission',
      ruleText: 'The push asks for an effective date: the date the new timetable starts.',
      whereEnforced: ['Submit Checks', 'Workspace Routes'],
      onEffect: 'Blocks push submission unless a valid target `effectiveDate` is provided.',
      offEffect: 'Allows pushes without an advance effective date (defaults to immediate active date for testing/flexibility).'
    },
    {
      id: 'PUB-3', section: 'pub', level: 'Hard', tag: '(D9)',
      title: 'Run mandatory check suite before forwarding push to HoDs',
      ruleText: 'Once the date is chosen, the system runs every check below. Only when all are clear does the push go to the HODs.',
      whereEnforced: ['Submit Checks', 'Workspace Submit'],
      onEffect: 'Executes integrity + rulebook checks on push; any enabled hard-block prevents sending the push to approving HoDs.',
      offEffect: 'Allows coordinator push requests to reach HoD review immediately with findings flagged as advisory notices only.'
    },
    {
      id: 'PUB-4', section: 'pub', level: 'Hard', tag: '(D10)',
      title: 'Require home HoD and teaching-dept HoD approvals on every push',
      ruleText: 'The HOD of the class\'s department approves every push. When a teacher from another department takes a subject in the class, that department\'s HOD must approve too.',
      whereEnforced: ['CommitApproval', 'Workspace Routes'],
      onEffect: 'Generates required approvals for the home department HoD plus every external teaching department\'s HoD.',
      offEffect: 'Allows submitted pushes to pass straight to coordinator Commit Ready state without awaiting multi-HOD sign-off.'
    },
    {
      id: 'PUB-5', section: 'pub', level: 'Hard', tag: '(Q16)',
      title: 'Any HoD rejection returns entire push intact to Development',
      ruleText: 'If any HOD rejects, the whole push returns to Development and Production stays as it was.',
      whereEnforced: ['CommitApproval', 'Workspace Routes'],
      onEffect: 'A single HoD rejection atomically rolls the multi-class push back to Development editing with zero partial Production writes.',
      offEffect: 'Keeps non-rejected portions staged rather than automatically returning the entire batch on a single rejection.'
    },
    {
      id: 'PUB-6', section: 'pub', level: 'Hard', tag: '(R21, R46)',
      title: 'Atomic Go-Live switch inside Maintenance Window',
      ruleText: 'Production switches to the new timetable in a go-live run inside a maintenance window (PUB-23). The run applies, all together, the new workloads, the subject-class-teacher links, boards, and Take Attendance with the new slots.',
      whereEnforced: ['Deploy Service', 'Go-Live Scheduler'],
      onEffect: 'Applies timetables, teacher assignments, workloads, and Attendance links atomically when the Maintenance Window executes.',
      offEffect: 'Allows committed pushes to transition without waiting for a deferred full-app Maintenance Window cycle.'
    },
    {
      id: 'PUB-7', section: 'pub', level: 'Hard',
      title: 'Auto-update Assignments & Take Attendance once Production is live',
      ruleText: 'Once Production is live, the system updates assignments (the class, subject and staff links) and Take Attendance on the teacher page.',
      whereEnforced: ['Deploy Service', 'Assignment Sync'],
      onEffect: 'Synchronizes `M.Assignment` records and active Take Attendance schedules upon Go-Live.',
      offEffect: 'Publishes Production timetable snapshots while leaving existing manual `M.Assignment` records untouched.'
    },
    {
      id: 'PUB-8', section: 'pub', level: 'Hard', tag: '(R7, R15, N8)',
      title: 'Effective date >= 7 days ahead on non-holiday, non-exam working day',
      ruleText: 'The effective date is at least 7 days after the push is sent, and is a working day that is not an exam or assessment day. Example: sent on Monday the 1st, the earliest effective date is Monday the 8th.',
      whereEnforced: ['Submit Checks', 'Push Date Picker UI'],
      onEffect: 'Enforces minimum 7-day lead time and blocks holidays, off-days, or exam/assessment dates as Go-Live dates.',
      offEffect: 'Allows coordinators to pick nearer effective dates (< 7 days away, including tomorrow/today) for immediate rollouts.'
    },
    {
      id: 'PUB-9', section: 'pub', level: 'Hard',
      isCore: true,
      title: 'All member sections of a combined class publish together',
      ruleText: 'All sections of a combined class are published together.',
      whereEnforced: ['Submit Checks', 'Workspace Co-Submit'],
      onEffect: 'Hard-blocks publishing only a subset of sections belonging to a combined session.',
      offEffect: 'Allows individual class sections inside a workspace to submit without bundling sibling combined classes.'
    },
    {
      id: 'PUB-10', section: 'pub', level: 'Hard',
      title: 'Re-run all checks at Go-Live execution',
      ruleText: 'The checks run again at go-live, because other classes may have changed in between.',
      whereEnforced: ['Deploy Service', 'Go-Live Gate'],
      onEffect: 'Re-evaluates teacher/hall clashes and enabled rules against latest live Production immediately before applying.',
      offEffect: 'Commits using pre-approved submit state without re-running Go-Live collision re-verification.'
    },
    {
      id: 'PUB-11', section: 'pub', level: 'Hard', tag: '(Q17)',
      title: 'Pending HoD reminder escalation while push waits',
      ruleText: 'An HOD who has not responded gets reminders, and the push waits.',
      whereEnforced: ['Approval Reminders Job', 'Notifications'],
      onEffect: 'Sends automated follow-up reminders to silent HoDs until all required approvals are recorded.',
      offEffect: 'Disables automated periodic HoD approval reminder pings.'
    },
    {
      id: 'PUB-12', section: 'pub', level: 'Hard', tag: '(Q18)',
      title: 'Require new effective date & re-check if approval completes late',
      ruleText: 'If approval comes after the effective date has passed, the coordinator picks a new date and the checks run again.',
      whereEnforced: ['Deploy Service', 'Commit API'],
      onEffect: 'Blocks stale past-date approvals from committing until updated to a future valid effective date and re-checked.',
      offEffect: 'Permits committing late-approved pushes by advancing effective date automatically without extra manual pick.'
    },
    {
      id: 'PUB-13', section: 'pub', level: 'Hard', tag: '(Q21)',
      title: 'Coordinator can withdraw submitted push any time before Go-Live',
      ruleText: 'The coordinator can withdraw a push at any time until it goes live.',
      whereEnforced: ['Workspace Routes', 'Deploy Cancel'],
      onEffect: 'Allows push withdrawal right up to Go-Live execution, returning drafts to editable Development state and notifying reviewers.',
      offEffect: 'Locks committed pushes against coordinator withdrawal once Maintenance Window booking begins.'
    },
    {
      id: 'PUB-14', section: 'pub', level: 'Hard', tag: '(Q20, R2)',
      title: 'Combined member dept HoDs receive FYI notice without blocking veto',
      ruleText: 'When a combined class includes a section of another department, that department\'s HOD is notified but does not approve. PUB-4 still applies if the teacher is from that department.',
      whereEnforced: ['CommitApproval', 'Notification Service'],
      onEffect: 'Notifies combined-section external HoDs read-only while requiring approval only from teaching/owning HoDs.',
      offEffect: 'Skips FYI external-section HoD combined notices unless they directly supply faculty.'
    },
    {
      id: 'PUB-15', section: 'pub', level: 'Hard', tag: '(R7, R21, R38, R46, R47)',
      title: 'View Run activates upcoming effective preview 7 days before Go-Live',
      ruleText: 'At the first break after the coordinator commits (PUB-22), a view run makes the new timetable visible, with no maintenance: every page that works on a date, such as My Schedule on the teacher page and the matrix, shows it for the effective date and after, starting 7 days before the effective date.',
      whereEnforced: ['Effective Service', 'Teacher/Matrix Date Picker'],
      onEffect: 'Reveals upcoming committed timetables across date-aware views (`date >= effectiveDate`) within 7 days of launch.',
      offEffect: 'Keeps upcoming committed schedules hidden until the Maintenance Window completes live switchover.'
    },
    {
      id: 'PUB-16', section: 'pub', level: 'Hard', tag: '(N9, R7, R38)',
      title: 'Production cancels conflicting pre-booked substitutions & notifies',
      ruleText: 'Production comes first. Substitutions never hold up a push. At the view run, when the new timetable changes a slot that already has a substitution, the substitution is cancelled, and the teacher who asked and the substitute who accepted are told.',
      whereEnforced: ['Deploy Service', 'Substitution Sync'],
      onEffect: 'Never blocks a timetable push for substitutions; cancels affected future substitutions and alerts requester & substitute.',
      offEffect: 'Retains pre-existing future substitutions unchanged across timetable commits for manual reconciliation.'
    },
    {
      id: 'PUB-17', section: 'pub', level: 'Hard', tag: '(R18)',
      title: 'Push applies slot diffs only; unchanged Production slots stay untouched',
      ruleText: 'A push carries only the slots that changed. Only those are written to Production; the rest of each class\'s Production stays as it is.',
      whereEnforced: ['Deploy Service', 'Workspace Commit'],
      onEffect: 'Computes and commits slot-level diffs per class while preserving unrelated live Production slots.',
      offEffect: 'Replaces full class matrix snapshots cleanly on publish rather than diff-patching.'
    },
    {
      id: 'PUB-18', section: 'pub', level: 'Hard', tag: '(R35)',
      title: 'Optimistic Production version guard requires draft reload if Production moved',
      ruleText: 'If another push changes the Production of one of a push\'s classes after the draft was loaded, the push is refused until the coordinator reloads the draft.',
      whereEnforced: ['Workspace Submit', 'Deploy Service'],
      onEffect: 'Checks `baseProdVersion` vs current `prodHeadVersion` and prevents stale overwrites without reloading updated Production.',
      offEffect: 'Allows drafts based on earlier Production versions to push forward if no slot collision exists.'
    },
    {
      id: 'PUB-19', section: 'pub', level: 'Hard', tag: '(R21)',
      title: 'Display "New timetable from <date>" banner across preview window',
      ruleText: 'From the start of the 7-day window (PUB-15) until 2 days after the effective date, pages showing the class carry a notice: "New timetable from <date>".',
      whereEnforced: ['Effective Resolver', 'Portal Banner UI'],
      onEffect: 'Displays "New timetable from <date>" notices on class/teacher/student views from 7 days before until 2 days after Go-Live.',
      offEffect: 'Suppresses upcoming/post-switch timetable banner notices.'
    },
    {
      id: 'PUB-20', section: 'pub', level: 'Hard', tag: '(R21, R40)',
      title: 'Dispatch stakeholder notifications strictly at Go-Live execution',
      ruleText: 'Notices of the change go out at go-live only, apart from cancelled substitutions (PUB-16). For each class, its old and new staff, its students, its advisor, the coordinator and the HOD are told. Any error goes to the coordinator and the sudo admin.',
      whereEnforced: ['Deploy Notifications'],
      onEffect: 'Batches change emails/notifications (old & new staff, students, advisor, coordinator, HoD) strictly for live cutover.',
      offEffect: 'Skips bulk Go-Live change broadcast notices to students and staff.'
    },
    {
      id: 'PUB-21', section: 'pub', level: 'Hard', tag: '(R39, R48, R52, R57)',
      title: 'Failed Go-Live opens bounded Force Edit mode until 08:15/EOD',
      ruleText: 'If the go-live checks (PUB-10) find errors, maintenance continues and everyone the errors affect is told. A force edit opens until end-of-day (reopening non-push pages at 08:15) and every force edit logs to Production history until resolved or auto-rolled back.',
      whereEnforced: ['Deploy Force Edit', 'Maintenance Guard'],
      onEffect: 'Opens audited Force Edit rescue flow if Go-Live fails checks, reopening other departments at 08:15 and rolling back at EOD if unresolved.',
      offEffect: 'Immediately aborts failed Go-Live commits back to Development rather than opening direct Production Force Edit.'
    },
    {
      id: 'PUB-22', section: 'pub', level: 'Hard', tag: '(R45)',
      title: 'Explicit coordinator Commit step after all HoDs approve',
      ruleText: 'After every HOD approves, the coordinator commits the push. Nothing is applied before the commit.',
      whereEnforced: ['Workspace Commit API', 'UI'],
      onEffect: 'Requires an explicit coordinator Commit action after all HoD approvals before scheduling Go-Live.',
      offEffect: 'Automatically marks fully approved pushes committed without awaiting secondary coordinator Commit click.'
    },
    {
      id: 'PUB-23', section: 'pub', level: 'Hard', tag: '(R46, R53..R55)',
      title: 'Scheduled exclusive Maintenance Window (18:00 prev day to 07:15, <=60m)',
      ruleText: 'After the HOD approves, the coordinator books a maintenance window (18:00 day before to 07:15 on effective date, max 60m); Sudo admin is notified and can reschedule; whole Muster app locks during execution.',
      whereEnforced: ['Maintenance Service', 'App Lock Middleware'],
      onEffect: 'Books non-overlapping app-wide <=60m Maintenance Windows between 18:00 eve and 07:15 morning before P1.',
      offEffect: 'Executes Go-Live timetable switches live without locking global app users into a maintenance blackout window.'
    },
    {
      id: 'PUB-24', section: 'pub', level: 'Hard', tag: '(R46, R55)',
      title: 'Urgent coordinator/admin verification after Go-Live run before opening',
      ruleText: 'When the go-live run finishes, the coordinator and admins are told urgently and verify errors before maintenance lifts.',
      whereEnforced: ['Maintenance Verification', 'Notifications'],
      onEffect: 'Unlocks post-run inspection for coordinator and admins first while keeping general users queued until cleared.',
      offEffect: 'Lifts maintenance lock automatically once database deploy succeeds without manual post-run sign-off.'
    },
    {
      id: 'PUB-25', section: 'pub', level: 'Hard', tag: '(R56)',
      title: 'Non-overlapping Maintenance Windows across parallel department pushes',
      ruleText: 'Each push has its own maintenance window, and windows never overlap.',
      whereEnforced: ['Maintenance Booking Validation'],
      onEffect: 'Prevents two pushes from booking overlapping time intervals; queues parallel Go-Live deploys into sequential slots.',
      offEffect: 'Allows concurrent departments to schedule simultaneous Go-Live cutover windows.'
    },

    // ── 12. ATTENDANCE LINK ──────────────────────────────────────────────────
    {
      id: 'ATT-1', section: 'att', level: 'Hard',
      title: 'Immutable per-class Production version ID generated on every publish',
      ruleText: 'Each class\'s Production timetable has its own version id. Every published change to that class creates a new id.',
      whereEnforced: ['Deploy Service', 'SectionTimetable Model'],
      onEffect: 'Increments and assigns a new immutable `prodVersionId` per affected class whenever published changes land.',
      offEffect: 'Shares coarse push-level tracking without regenerating distinct per-class `prodVersionId` stamps.'
    },
    {
      id: 'ATT-2', section: 'att', level: 'Hard',
      title: 'Attendance records preserve immutable Production version ID',
      ruleText: 'Take Attendance stores that version id with every attendance record. Records already taken keep their id and are never rewritten.',
      whereEnforced: ['Attendance Routes', 'Attendance Model'],
      onEffect: 'Stamps `timetableVersionId` onto Attendance records on save and keeps historical attendance tied forever to its taken version.',
      offEffect: 'Allows Attendance submission without storing strict immutable timetable version snapshots.'
    },
    {
      id: 'ATT-3', section: 'att', level: 'Hard', tag: '(D12)',
      title: 'Double and lab blocks marked once across all member periods',
      ruleText: 'A double or a lab is marked once for the whole block.',
      whereEnforced: ['Take Attendance API', 'Attendance UI'],
      onEffect: 'Displays and saves 2p doubles and 3p labs as a unified Attendance block in one marking action.',
      offEffect: 'Requires marking attendance separately for each period inside a double or lab block.'
    },
    {
      id: 'ATT-4', section: 'att', level: 'Hard', tag: '(Q22)',
      title: 'Per-period student override inside marked block (e.g., late arrival)',
      ruleText: 'Within a block, the teacher may still change one student for one period, for example a late arrival.',
      whereEnforced: ['Attendance Exception API', 'Take Attendance UI'],
      onEffect: 'Allows individual student status adjustments on single periods inside a multi-period block after block marking.',
      offEffect: 'Locks unified block attendance so individual periods inside a block share identical present/absent status.'
    },

    // ── 13. HISTORY & VERSIONS ───────────────────────────────────────────────
    {
      id: 'HIS-1', section: 'his', level: 'Hard',
      title: 'Both Development and Production maintain versioned save histories',
      ruleText: 'Development and Production each keep a history of saved changes.',
      whereEnforced: ['Draft History', 'Timetable Commit History'],
      onEffect: 'Maintains distinct queryable version timelines across both Development workspaces and Production commits.',
      offEffect: 'Retains latest state only on Dev draft checkpoints while leaving core Production log intact.'
    },
    {
      id: 'HIS-2', section: 'his', level: 'Hard',
      title: 'Development maintains separate version history covering every edit',
      ruleText: 'Development has a separate version history, and every change is mentioned in it.',
      whereEnforced: ['Draft History', 'Action Log'],
      onEffect: 'Records every Development save, checkpoint, and change entry without overwriting live Production audit logs.',
      offEffect: 'Locked invariant — audit history integrity cannot be turned off.'
    },
    {
      id: 'HIS-3', section: 'his', level: 'Hard',
      title: 'Every version entry records diff summary, actor, and timestamp',
      ruleText: 'Each version entry states what changed, who changed it and when.',
      whereEnforced: ['History Services', 'Encrypted Audit Log'],
      onEffect: 'Guarantees actor ID, UTC timestamp, and itemized diff metadata on every recorded version.',
      offEffect: 'Locked invariant — audit attribution cannot be omitted.'
    },
    {
      id: 'HIS-4', section: 'his', level: 'Hard',
      title: 'Production history tracks pusher, HoDs, date, source Dev version & class version ID',
      ruleText: 'Each Production entry records who pushed it, every HOD who approved it, the effective date, the Development version it came from and the class\'s new Production version id (ATT-1).',
      whereEnforced: ['Deploy Service', 'TimetableCommit'],
      onEffect: 'Stores complete lineage metadata connecting push initiator, HoD approvals, source Dev checkpoint, and new class `prodVersionId`.',
      offEffect: 'Records lightweight Production commit metadata without enforcing source Dev checkpoint back-link.'
    },
    {
      id: 'HIS-5', section: 'his', level: 'Hard', tag: '(D21, R19, R36)',
      title: 'Full state checkpoints (15-min auto windows + manual Save) with version compare',
      ruleText: 'Both environments keep version-wise history. Each version is a full saved state of a class\'s matrix, and any two versions can be compared. In Development the actions in each 15-minute stretch make one unnamed version, and Save makes one at once.',
      whereEnforced: ['Draft History Service', 'History Diff UI'],
      onEffect: 'Auto-batches edits into 15-minute unnamed checkpoints plus instant manual Save versions supporting side-by-side matrix diff/restore.',
      offEffect: 'Creates checkpoints only on manual Save / AutoGen apply rather than background 15-minute rolling windows.'
    },
    {
      id: 'HIS-6', section: 'his', level: 'Hard', tag: '(D21)',
      title: 'Per-action live encrypted logging (before/after on every cell move/pin/paste/restore)',
      ruleText: 'Development also logs every action as it happens: each cell placed, moved, edited or cleared, each pin, each Autogen move accepted or rejected, and each restore. Each entry holds the before and after, who did it and when.',
      whereEnforced: ['ActionLogService', 'Matrix/Scratchpad/AutoGen Routes'],
      onEffect: 'Logs granular AES-256-GCM encrypted before/after action records for every slot mutation.',
      offEffect: 'Logs coarse save/submit audit events only instead of per-cell micro-action snapshots.'
    },
    {
      id: 'HIS-7', section: 'his', level: 'Hard', tag: '(R20, R37, R51)',
      title: 'Annual archive export of encrypted action log zip to Google Drive',
      ruleText: 'The action log is kept for the whole academic year. Then it moves out of Muster to Google Drive as a zip, kept for reference, which only Muster can open. Versions and Production history stay in Muster.',
      whereEnforced: ['ActionLogArchive Job'],
      onEffect: 'Archives year-end micro-action logs cleanly while preserving named Versions & Production commits inside MongoDB.',
      offEffect: 'Retains academic-year action logs locally in MongoDB without triggering Drive archival offload.'
    },

    // ── 14. WORKING SATURDAYS ────────────────────────────────────────────────
    {
      id: 'SAT-1', section: 'sat', level: 'Hard',
      title: 'Mode 1 working Saturday follows one Mon-Fri timetable (no extra gen/load)',
      ruleText: 'In Mode 1 a working Saturday follows one Mon to Fri timetable. No new generation and no extra teacher-load logic.',
      whereEnforced: ['Saturday Config', 'Effective Resolver', 'AutoGen'],
      onEffect: 'Maps Mode 1 working Saturdays directly onto an active Monday–Friday timetable without generating Saturday slots.',
      offEffect: 'Disables Mode 1 Mon–Fri inheritance checks so Saturdays operate purely via explicit grid entries.'
    },
    {
      id: 'SAT-2', section: 'sat', level: 'Hard', tag: '(D18, Q28)',
      title: 'Mode 1 weekday selection: rotation (default), fixed, make-up, or per-date admin',
      ruleText: 'Mode 1 picks the weekday in one of four ways: rotating Mon to Fri across working Saturdays, which is the default; a fixed day for the semester; make-up, following the weekday that was lost; or chosen per date by the admin.',
      whereEnforced: ['Saturday Day-Order Service', 'Calendar API'],
      onEffect: 'Resolves active weekday using Rotation / Fixed / Make-Up / Admin per-date strategies seamlessly.',
      offEffect: 'Uses fixed static day fallback when Saturday weekday rotation strategies are disabled.'
    },
    {
      id: 'SAT-3', section: 'sat', level: 'Hard',
      title: 'Mode 2 Saturday uses its own dedicated extra day grid',
      ruleText: 'In Mode 2 Saturday has its own grid, generated as an extra day.',
      whereEnforced: ['Matrix Grid', 'AutoGen Solver', 'Effective Resolver'],
      onEffect: 'Enables and schedules dedicated Saturday grid columns independently of Mon–Fri day order.',
      offEffect: 'Treats Saturdays purely as Mode 1 weekday mirror or non-generated day even if Mode 2 is toggled.'
    },
    {
      id: 'SAT-4', section: 'sat', level: 'Hard',
      title: 'Mode 2 Saturday periods act as bonus pool excluded from weekday quota',
      ruleText: 'In Mode 2 Saturday periods do not count toward a subject\'s guaranteed weekly hours, because only 3 of every 4 to 5 Saturdays work. They are a bonus pool unless stated otherwise.',
      whereEnforced: ['TTRules', 'Capacity Meter', 'AutoGen'],
      onEffect: 'Excludes Mode 2 Saturday periods from TIM-3 subject weekday quota fulfillment checks.',
      offEffect: 'Allows Saturday periods in Mode 2 to contribute toward weekly subject quota totals.'
    },
    {
      id: 'SAT-5', section: 'sat', level: 'Hard',
      title: 'Mode 2 Saturday still enforces STF-4 teacher & HALL-2 hall clock clashes',
      ruleText: 'Mode 2 sessions still obey the clash rules for teachers and halls (STF-4, HALL-2).',
      whereEnforced: ['TTRules', 'ClashDetector', 'AutoGen Solver'],
      onEffect: 'Checks Saturday cells strictly against teacher and hall overlaps on the Saturday grid.',
      offEffect: 'Relaxes Saturday clash checks for informal workshop/seminar multi-room Saturday use.'
    },
    {
      id: 'SAT-6', section: 'sat', level: 'Hard', tag: '(D17, Q28)',
      title: 'Uniform college-wide Saturday mode governed from Manage page',
      ruleText: 'One Saturday mode applies to the whole college, set by the admin on the Manage page.',
      whereEnforced: ['Manage Saturday API', 'AutoGen Conditions'],
      onEffect: 'Enforces a single college-wide Saturday Mode (1 or 2) across all departments and AutoGen runs.',
      offEffect: 'Permits department-level / AutoGen-run overrides of Saturday mode per scheduling run.'
    },
    {
      id: 'SAT-7', section: 'sat', level: 'Hard', tag: '(Q29)',
      title: 'Added or cancelled working Saturdays dynamically shift Mode 1 rotation',
      ruleText: 'When a working Saturday is added or cancelled mid-term, the rotation shifts: the next working Saturday takes the next weekday.',
      whereEnforced: ['Saturday Day-Order Service', 'AcademicCalendar Sync'],
      onEffect: 'Recalculates subsequent working Saturday weekday rotations cleanly whenever calendar dates are added or cancelled.',
      offEffect: 'Keeps fixed pre-assigned Saturday weekday mappings regardless of mid-term calendar cancellations.'
    },
    {
      id: 'SAT-8', section: 'sat', level: 'Hard', tag: '(D19, Q30)',
      title: 'Mode 2 Saturday periods count in full inside teacher weekly workload limit',
      ruleText: 'In Mode 2, Saturday periods count inside a teacher\'s weekly workload limit, in full every week.',
      whereEnforced: ['TTRules', 'Workload Service', 'AutoGen'],
      onEffect: 'Includes all scheduled Saturday periods in Mode 2 inside weekly `STF-5` teacher workload checks.',
      offEffect: 'Excludes Saturday revision/extra classes from Monday–Friday weekly designation workload caps.'
    },

    // ── 15. WORKSPACE SCRATCHPAD ─────────────────────────────────────────────
    {
      id: 'SCR-1', section: 'scr', level: 'Hard', tag: '(D23, R60, R62)',
      title: 'Personal dockable 3-tab Scratchpad for all Timetable Portal staff',
      ruleText: 'Each user who can open the timetable page has their own Workspace Scratchpad (Notepad, Saved Slots, Clipboard), usable across all classes; opens via button or Alt+V / Ctrl+Shift+V. Students have none (VIEW-2).',
      whereEnforced: ['Scratchpad Module', 'Timetable UI'],
      onEffect: 'Provides the dockable 3-tab Workspace Scratchpad drawer and Alt+V / Ctrl+Shift+V shortcuts across timetable views.',
      offEffect: 'Hides the floating Workspace Scratchpad drawer and disables keyboard scratchpad shortcuts.'
    },
    {
      id: 'SCR-2', section: 'scr', level: 'Hard', tag: '(D23, R64)',
      title: 'Up to 30 auto-saved named Notes; closing hides only (owner deletes)',
      ruleText: 'Notepad supports multiple named note areas (up to 30 notes); closing hides a note cleanly in Saved Notes so it can reopen later, while deletion is explicit by owner.',
      whereEnforced: ['Scratchpad Service', 'Scratchpad Validation', 'UI'],
      onEffect: 'Caps Notepad at 30 notes, auto-saves edits with live word/char counts, and preserves closed notes until explicitly deleted by owner.',
      offEffect: 'Relaxes the 30-note cap to allow expanded scratchpad note lists.'
    },
    {
      id: 'SCR-3', section: 'scr', level: 'Hard', tag: '(D23)',
      title: 'Deduplicated Saved Slots library (up to 100 slots)',
      ruleText: 'Saved Slots accepts drag or star saves without duplicates, searchable by subject/teacher/hall, up to 100 slots.',
      whereEnforced: ['Scratchpad Service', 'Scratchpad Validation', 'UI'],
      onEffect: 'Deduplicates Saved Slots automatically and enforces the 100-slot cap cleanly on server and client.',
      offEffect: 'Permits duplicate slot presets and relaxes the 100-slot Saved Slots quota.'
    },
    {
      id: 'SCR-4', section: 'scr', level: 'Hard', tag: '(D23)',
      title: 'Newest-first deduplicated Clipboard history (up to 50 slots)',
      ruleText: 'Clipboard records copied slots newest-first; re-copying promotes to top without duplication. Up to 50 slots.',
      whereEnforced: ['Scratchpad Service', 'Scratchpad UI'],
      onEffect: 'Keeps up to 50 deduplicated copied slots ordered most-recent-first.',
      offEffect: 'Allows un-deduplicated clipboard history or expanded item count.'
    },
    {
      id: 'SCR-5', section: 'scr', level: 'Hard', tag: '(D23)',
      title: 'Paste or drag-drop slots preserving 2p/3p block spans',
      ruleText: 'A saved or copied slot is pasted by Use / Paste into the last cell clicked, by dragging its card onto a cell, or by making it the active clipboard. Doubles/labs preserve length.',
      whereEnforced: ['Scratchpad Module', 'Matrix Paste'],
      onEffect: 'Preserves full 2-period double and 3-period lab spans on click/drag paste.',
      offEffect: 'Pastes slots as single 1-period entries without auto-expanding multi-period blocks.'
    },
    {
      id: 'SCR-6', section: 'scr', level: 'Hard', tag: '(D23, R61)',
      title: 'Paste allowed only in editable Development drafts; prompt before overwrite',
      ruleText: 'Pasting works only where editing is allowed: editable Development drafts only (never Production or pending approval). Pasting onto an occupied cell prompts before replacing.',
      whereEnforced: ['Scratchpad Module', 'Matrix Ops Validator'],
      onEffect: 'Blocks paste in Production/locked drafts and triggers a confirmation diff prompt before replacing an occupied cell.',
      offEffect: 'Permits direct click/drop overwrite onto occupied Development cells without confirmation prompt (still stays Dev-only).'
    },
    {
      id: 'SCR-7', section: 'scr', level: 'Hard', tag: '(D2, D23)',
      title: 'Structural paste guards (grid bounds, pins, halls, PER-14, HIS-6)',
      ruleText: 'A paste is checked for structural grid bounds, valid hall registry, PER-12 pin immutability, and PER-14 combined-class ownership, and is logged in the action log (HIS-6).',
      whereEnforced: ['Matrix Ops Validator', 'Scratchpad Module'],
      onEffect: 'Validates structural bounds, valid hall IDs, active pins, combined ownership, and writes encrypted HIS-6 action logs on paste.',
      offEffect: 'Skips non-essential structural pre-checks like hall registry verification on scratchpad pastes (respects active pin rules).'
    },
    {
      id: 'SCR-8', section: 'scr', level: 'Hard', tag: '(D23, R60, R63)',
      title: 'Offline-first local sync + AES-256-GCM encrypted cloud persistence',
      ruleText: 'Scratchpad saves locally immediately and syncs AES-256-GCM encrypted to server, merging offline changes cleanly without overwriting unsynced edits.',
      whereEnforced: ['Scratchpad Model', 'Scratchpad Service'],
      onEffect: 'Encrypts notes/slots at rest with AES-256-GCM and merges local device changes across tabs/sessions.',
      offEffect: 'Locked invariant — scratchpad cryptographic confidentiality cannot be disabled.'
    },
    {
      id: 'SCR-9', section: 'scr', level: 'Hard', tag: '(R60, R63, R64)',
      title: 'Silent view/edit sharing of scratchpad tabs/notes with timetable staff',
      ruleText: 'Users can share specific Scratchpad tabs or single notes as view/edit with any staff user who has timetable page access; unshared items remain private and no emails are sent.',
      whereEnforced: ['Scratchpad Share Routes', 'Scratchpad Service'],
      onEffect: 'Enables granular tab/note sharing with timetable staff silently (blocks non-timetable users cleanly).',
      offEffect: 'Restricts Scratchpads purely to private personal use; temporarily disables creating or syncing shared notes.'
    }
  ];

  /**
   * Build enriched immutable RULES array & lookups.
   */
  const RULES = RAW_RULES.map((r) => {
    const locked = LOCKED_SET.has(r.id);
    const linkedGroupId = RULE_TO_GROUP[r.id] || null;
    const linkedPartners = linkedGroupId
      ? LINKED_GROUP_MAP[linkedGroupId].rules.filter((pid) => pid !== r.id)
      : [];
    const defaultEnabled = r.defaultEnabled !== undefined ? Boolean(r.defaultEnabled) : true;
    const safetyLevel = locked
      ? 'core-locked'
      : (r.level === 'Warning'
        ? 'warning'
        : (r.level === 'Preference'
          ? 'preference'
          : (r.isCore ? 'critical-integrity' : 'scheduling-rule')));
    return {
      ...r,
      toggleable: !locked,
      locked,
      defaultEnabled,
      safetyLevel,
      linkedGroupId,
      linkedPartners,
      linkedReason: linkedGroupId ? LINKED_GROUP_MAP[linkedGroupId].reason : null,
      lockedReason: locked
        ? 'Core security, RBAC, cryptographic, or immutable audit invariant — locked ON permanently.'
        : null
    };
  });

  const RULE_MAP = Object.fromEntries(RULES.map((r) => [r.id, r]));
  const ALL_RULE_IDS = RULES.map((r) => r.id);
  const TOGGLEABLE_RULE_IDS = RULES.filter((r) => r.toggleable).map((r) => r.id);

  /**
   * Authoritative default enabled map for every rule ID.
   */
  const DEFAULT_RULES_MAP = Object.freeze(
    Object.fromEntries(RULES.map((r) => [r.id, r.defaultEnabled]))
  );

  /**
   * Glossary terms & page features from docs/timetable-rulebook.md for quick reference drawer.
   */
  const GLOSSARY_TERMS = [
    { term: 'Class', def: 'One section of a programme and year, for example CSE A.' },
    { term: 'Matrix', def: 'A class\'s weekly grid of days and periods.' },
    { term: 'Timing Set', def: 'Set 1 (Years I & IV: break P2, lunch P5, tea P7) or Set 2 (Years II & III: break P3, lunch P6, tea P8).' },
    { term: 'Blend Subject', def: 'Theory + linked 3-period lab as one course; counts as 2 subjects for staffing/prep load and shows both teachers.' },
    { term: 'Workload / Prep / Total Load', def: 'Weekly contact periods (combined counted once per STF-7) + prep load (+1 per unique extra subject per STF-16).' },
    { term: 'Supporting Department', def: 'Department such as Maths or English whose teachers staff subjects inside other programmes via SHR-7.' },
    { term: 'View Run', def: 'Reveals committed timetables on date-aware views from 7 days before the effective date with no downtime (PUB-15).' },
    { term: 'Maintenance Window', def: 'Non-overlapping <=60m Go-Live window (18:00 prev day to 07:15) when app locks to deploy atomically (PUB-23).' }
  ];

  const PAGE_FEATURES = [
    { id: 'FEAT-1', area: 'Matrix', name: 'Subject tray with live placed/target badges & drag-to-grid' },
    { id: 'FEAT-3', area: 'AutoGen', name: 'Live run telemetry, best score, budget timer & stop keeping best' },
    { id: 'FEAT-4', area: 'AutoGen', name: 'Explain slot rationale inspector' },
    { id: 'FEAT-5', area: 'AutoGen', name: 'Unplaced shortfall diagnostics with exact remediation hint' },
    { id: 'FEAT-8', area: 'Push', name: 'Calendar-aware effective date picker blocking <7d, holidays & exams' },
    { id: 'FEAT-9', area: 'Push', name: 'Per-HOD approval tracker & slot-pinned review comments' },
    { id: 'FEAT-12', area: 'History', name: 'Version checkpoint timeline with side-by-side compare & restore' },
    { id: 'FEAT-21', area: 'Matrix', name: 'Block-aware 2p/3p drag snapping inside valid timing windows' },
    { id: 'FEAT-22', area: 'Matrix', name: 'Combined-class synchronized multi-section edit strip' },
    { id: 'FEAT-23', area: 'Attendance', name: 'Single-mark block attendance with individual period overrides' },
    { id: 'FEAT-25', area: 'Matrix', name: 'Cell, day, and subject pinning respected by AutoGen' }
  ];

  function getRule(ruleId) {
    return RULE_MAP[String(ruleId || '').trim().toUpperCase()] || null;
  }

  function isLocked(ruleId) {
    return LOCKED_SET.has(String(ruleId || '').trim().toUpperCase());
  }

  function getLinkedGroup(ruleId) {
    const id = String(ruleId || '').trim().toUpperCase();
    const gid = RULE_TO_GROUP[id];
    return gid ? LINKED_GROUP_MAP[gid] : null;
  }

  function getLinkedPartners(ruleId) {
    const r = getRule(ruleId);
    return r ? r.linkedPartners.slice() : [];
  }

  /**
   * Normalizes a candidate rule map:
   *  1. Backfills missing rule keys from DEFAULT_RULES_MAP.
   *  2. Forces every LOCKED_RULE_ID strictly back to `true`.
   *  3. Enforces symmetric inter-linked group coupling:
   *     - If `options.changedId` is specified, propagates its `nextValue` (or `rules[changedId]`) to all group partners.
   *     - Across every group during general normalization, if ANY member is `false`, sets ALL group members to `false`.
   * @param {Object} rawRules
   * @param {{ changedId?: string, nextValue?: boolean }} [options]
   * @returns {{ rules: Object, cascaded: Array<{ id: string, to: boolean, via: string, reason: string }>, forcedLocked: string[] }}
   */
  function normalizeRulesMap(rawRules, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const input = rawRules && typeof rawRules === 'object' ? rawRules : {};
    const rules = {};
    const forcedLocked = [];
    const cascaded = [];

    for (const r of RULES) {
      const hasVal = Object.prototype.hasOwnProperty.call(input, r.id);
      if (r.locked) {
        if (hasVal && input[r.id] === false) {
          forcedLocked.push(r.id);
        }
        rules[r.id] = true;
      } else {
        rules[r.id] = hasVal ? Boolean(input[r.id]) : r.defaultEnabled;
      }
    }

    const changedId = opts.changedId ? String(opts.changedId).trim().toUpperCase() : null;
    if (changedId && RULE_MAP[changedId] && !RULE_MAP[changedId].locked) {
      const targetVal = opts.nextValue !== undefined ? Boolean(opts.nextValue) : Boolean(rules[changedId]);
      rules[changedId] = targetVal;
      const gid = RULE_TO_GROUP[changedId];
      if (gid && LINKED_GROUP_MAP[gid]) {
        const grp = LINKED_GROUP_MAP[gid];
        for (const pid of grp.rules) {
          if (pid === changedId) continue;
          if (!RULE_MAP[pid] || RULE_MAP[pid].locked) continue;
          if (rules[pid] !== targetVal) {
            rules[pid] = targetVal;
            cascaded.push({
              id: pid,
              to: targetVal,
              via: changedId,
              groupId: grp.id,
              reason: grp.reason
            });
          }
        }
      }
    }

    // Defensive symmetric convergence: inside every linked group, if any partner is OFF, all turn OFF
    for (const grp of LINKED_RULE_GROUPS) {
      const toggleables = grp.rules.filter((id) => RULE_MAP[id] && !RULE_MAP[id].locked);
      if (toggleables.length < 2) continue;
      const anyOff = toggleables.some((id) => rules[id] === false);
      if (anyOff) {
        const offDriver = toggleables.find((id) => rules[id] === false);
        for (const pid of toggleables) {
          if (rules[pid] !== false) {
            rules[pid] = false;
            if (!cascaded.some((c) => c.id === pid)) {
              cascaded.push({
                id: pid,
                to: false,
                via: offDriver,
                groupId: grp.id,
                reason: grp.reason
              });
            }
          }
        }
      }
    }

    return { rules, cascaded, forcedLocked };
  }

  /**
   * Computes sorted list of differences between two rules maps.
   */
  function diffRules(beforeMap, afterMap) {
    const a = normalizeRulesMap(beforeMap).rules;
    const b = normalizeRulesMap(afterMap).rules;
    const changes = [];
    for (const r of RULES) {
      if (Boolean(a[r.id]) !== Boolean(b[r.id])) {
        changes.push({
          id: r.id,
          title: r.title,
          section: r.section,
          from: Boolean(a[r.id]),
          to: Boolean(b[r.id])
        });
      }
    }
    return changes;
  }

  return {
    VERSION: '1.0.0',
    SECTIONS,
    SECTION_MAP,
    RULES,
    RULE_MAP,
    ALL_RULE_IDS,
    LOCKED_RULE_IDS,
    TOGGLEABLE_RULE_IDS,
    DEFAULT_RULES_MAP,
    LINKED_RULE_GROUPS,
    LINKED_GROUP_MAP,
    RULE_TO_GROUP,
    GLOSSARY_TERMS,
    PAGE_FEATURES,
    getRule,
    isLocked,
    getLinkedGroup,
    getLinkedPartners,
    normalizeRulesMap,
    diffRules
  };
}));
