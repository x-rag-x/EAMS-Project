## 🔹 `v3.19` — 02 January 2027 *(Campus Events)*

This release introduces the end-to-end **Campus Events** platform—covering custom college lists, per-department HOD/Principal approvals, live QR/code check-in, student registration with waitlists, DB-backed options, and Control portal tri-state gating—alongside period-level **OD Entitlements**, global **Sign-In Restriction**, dynamic academic year defaults, and popup close-button polish.

### **Campus Events Platform & Control Gating**
- **7-Step Event Builder & DB-Strict Options**: Added the full Event Builder (*Basics*, *Blocks*, *Groups*, *Grid*, *Classes*, *Form*, *Preview*) styled to match the Events screens with Muster typography (`Poppins`, `Playfair Display`, `JetBrains Mono`), smooth GPU-accelerated animations, fixed pill search focus rings, and MXM-style `.ev-sk` skeleton shimmer loaders. Replaced all hardcoded departments, years, period counts, and mock subjects with live database records from `GET /api/events/options`.
- **Poster Uploads, Event Detail & Check-In**: Added `< 2 MB` event poster image upload and drag-and-drop preview (`POST /api/events/poster`, `GET /api/events/poster/:fileId`) with server-side PNG/JPEG/WebP magic-byte verification stored in MongoDB GridFS. Upgraded the Event detail view (cancel confirmation banner, *Overview* / *Registrations* / *Substitutes* tabs, CSV export) and Check-in screen (block tabs, live search, online/offline queued tick sync, rotating 6-char code with expiry).
- **Student Registration, Lists & Post-Event Flows**: Added the student *Events* and *My events and OD* portal views (strict CSP, dynamic form questions, team invitations, waitlist promotion, seat release), *Manage → Event lists* (rename, merge, hide), *Events* tab in *Controller* inbox with preview/decision actions, background R4 check-in follow-up (`jobs/eventTick.js`), event copying, outcomes, reports, and archive data-map sync.
- **Control Tri-State Gating (`pageEvents`)**: Added *Campus Events & OD* (`pageEvents`) under *Control → Pages & Portals* with `Enabled`, `Disabled`, and `Hidden` modes enforced across `Guard`, portal views, and `/api/events/*` middleware (`404` when hidden, `503` when disabled).

### **OD Entitlements & Attendance Safety**
- **Period-Level OD Entitlements & Backfill**: Added `services/odEntitlements.js` for FN/AN/custom-period OD entitlement grant and revocation, updated OD rejection/cancel routes so approved ODs only become rejected when zero active entitlements remain, fixed multi-period `T6` reconciliation, and added dry-run-by-default `scripts/backfillOdEntitlements.js` (`--apply` for future entitlements only).
- **Timetable & Leave Integration**: Updated `MxM` substitution sync to cancel/restore event days, preserved confirmed attendance over pending OD, unlocked `"OD, event"` attendance labels, scoped `staffAwayOn` and `todayPlan` to applied event duties, and filtered timetable overrides cleanly during semester switches.

### **Security, Academic Year Defaults & Core UI Polish**
- **Global Sign-In Restriction**: Added `security.allowSignIn` in Settings and enforced Sudo-Admin-only sign-in across both normal login and `/dev-login`, showing a clear restriction banner on the sign-in screen and backed by new Ring 7 security regression tests.
- **Dynamic Academic Year Defaults**: Added `defaultAcademicYear()` in `utils/yearFormat.js` and removed hardcoded `'2026-2027'` / `'2025-2026'` fallbacks across DB seeding, hostel allocations, regulations, settings, exports, and year management.
- **Popup & Overlay Close Consistency**: Extended shared modal overlay and close-button selectors across portals (`modal.js`, `popup.js`, `timetableMxm.module.js`, `logs.security.js`) so backdrop handling and close controls behave consistently across every dialog.

### `Total 105 Files changed and updated in v3.19`

---

## 🔹 `v3.18` — 01 January 2027 *(Bug Fixes & Improvements)*

Bug fixes and polish across portals, double slots, device registration, exports, and buttons following `v3.17`.

- App Hub Quick Actions & HOD Tab Cleanup
- Double-Slot & Lab Block Sync, Counts, Alerts & Live Cards
- Advisor *Device Reg*, Mobile Key 400 Fix & One-Time Password Flow
- OD & Activities and Management Tools UI Redesign
- Super Admin Timetable 403 & Controller Auto-Translate Fix
- Teacher PDF Export, My Classes Filter & Profile *Home* Fix
- Leave Review Redesign, Advisor 403 Fix & Approvals Skeleton
- Overdue Prompt, Rep Share Highlights, Save Progress & *View* Tabs
- Student Rep Attendance Redesign & Server-Only Headcount Check
- Frozen Spinners, Stuck-Button Watchdogs & Disabled Tooltips
- Mobile Launcher, Period Strip & Low-Data Loading States

### `Total 99 Files changed and updated in v3.18`

---

## 🔹 `v3.17` — 30 December 2026 *(Mobile Layout & Frontend Fixes)*

This release rolls out redesigned Student, Teacher, Sign-in, and App Hub phone layouts (leaving desktop unchanged) with a floating dark-green pill dock, interactive period bars, and a semi-circular attendance arc gauge. It also fixes smart board QR timing, wraps *Subjects Manager* actions on narrow screens, fixes verified styling and live-board message bugs.

### **Mobile Layout Redesign (Student & Teacher)**
- **Shared Mobile Shell & Floating Pill Dock**: Updated the shared phone shell (768px and below) with a floating dark-green pill dock, sliding thumb, expanding active label, drag-scrubbing, upward-expanding white *More* drawer (*Low data* switch, profile, notifications, sign out), frosted backdrop, sliding weekly day pill, edge-to-edge white bands, capped pill buttons, and reduced-motion/low-data support.
- **Student Mobile Portal**: Updated phone views across *Home*, *Attendance*, *Timetable*, *Leave & OD*, *Rep attendance*, and *Profile*; added interactive *Home* hero period-bar selection with active underline marker, replaced the *Attendance* linear meter with a semi-circular arc gauge and minimum marker, removed mobile corner notches and scrollbar strip, and upgraded key buttons to capped pills.
- **Teacher Mobile Portal**: Updated phone views across *Home*, *Schedule*, *Take attendance* (Roll call, Quick Pass, Live Scan, Rep Share), *Approvals*, *My classes*, *Leaves & substitutes*, *Grievance*, *Roster/Registry*, *Workload*, *Class plan*, and *Profile*; added interactive *Home* hero period-bar selection, fitted the greeting, fixed *Attendance* day-strip spacing and *Approvals* clipping, stacked Leave Review metrics 2×2, kept status pills single-line, and isolated the attendance sheet styling.
- **Subjects Manager Phone Wrapping**: Wrapped the *Subjects Manager* header and action buttons with tighter spacing on narrow screens so *All*, *Clone set*, and *New semester set* fit cleanly inside a phone viewport.

### **Frontend Fixes, ESLint & Code Cleanup**
- **Trust Tracks, Attendance Pulse & Board Safety**: Restored missing trust spread and score track colours, fixed a naming clash so the green saving dot keeps pulsing while attendance saves, and safely validated incoming smart board live messages to ignore malformed data.
- **Code Checks & Duplicate Cleanup**: Enabled 22 bug-catching frontend lint rules, fixed reassigned functions, removed five duplicate text-escaping helpers and a duplicate row variable, deleted an empty animation stop, cleaned up stray comments, lowered an access-refresh console log to debug level, and added explicit button types on the attendance and logs pages.

### **Sign-In, App Hub & Smart Board QR**
- **Smart Board QR Window Fix**: Aligned smart board *Scan Live* QR code windows with the session start time so displayed codes are accepted even when a session starts on an odd second, backed by a new automated test.
- **Mobile Sign-In, Password & Device Registration**: Added phone-only sign-in styling with an animated register mark hero, rounded inputs, alert banners, capped pill buttons, bottom-sheet location help, full-screen *New phone* registration (advisor code, expiry bar, completion), and a mint signed-in splash. Updated mobile *Forgot password* (progress pills, 6-box code input, *Show password* toggle) and *First sign-in* (keeping *Current / Temporary Password*, name badge, checks, error box, success view, countdown) with five progress-only rule chips that never disable saving.
- **Mobile App Hub & Green Workspace Palette**: Added a phone-only green hero header, *Quick actions* sheet, inline expandable drawers (*Pages*, *Ask for access*, *Ask to extend*), floating role-and-search dock with waiting dots, and bottom-sheet search, notifications, and account menus; switched workspace colours on phones to the matching green palette across cards, search results, opening transitions, and page loaders (with brighter *Controller* bars on dark green).

### `Total 45 Files changed and updated in v3.17`

---

## 🔹 `v3.16` — 28 December 2026 *(Per-Semester Records & Portal Polish)*

This release introduces isolated per-semester term records so attendance, timetables, and assignments stay separated across semester switches, while strictly separating Sudo Admin from Principal access, routing OD overdue alerts solely to Class Advisors, merging consecutive period tiles on the daily Attendance board, adding an *All* card view in Subjects Manager, and fixing Bulk skeleton loaders. Existing data must be migrated with `scripts/migrateTerms.js` before scheduling the first switch.

### **Per-Semester Records & Attendance Isolation**
- **Unified Semester Parsing**: Standardized semester parsing (numbers, Roman numerals, and labels such as *Sem IV*) in `utils/semester.js`, fixing bugs where *Sem IV* registers were stored as semester 5 and dispute corrections or bonuses always saved as semester 1; existing stored registers are corrected by the migration script.
- **Term Records & Migration**: Added per-batch semester records (`Term`, `ClassTerm`, `TermResult`, `TermRollover`) with server-derived semester assignment from class date (never client-supplied), plus dry-run-by-default `scripts/migrateTerms.js` (`--apply` to commit; stops on missing dates or mismatched counts without guessing) while keeping batches without terms on the legacy flow.
- **Isolated Attendance & 15-Day Correction Window**: Scoped attendance percentages across all portals to the active semester (starting new semesters at *No classes yet* while keeping prior semesters intact), permitted marks, On-Duty credit, leave, disputes, and HOD corrections within a 15-day post-semester window before locking the term read-only for everyone including Sudo Admins, and closed completed terms with frozen final results.
- **Student Cards, Historical Timetables & Exports**: Replaced the four year cards with per-semester cards on desktop and phone, resolved historical dates against the timetable in force on that date instead of the latest one, and fixed semester/year export filters (defaulting to the running semester when no dates are chosen and reading saved results for closed semesters).

### **Manage → Years & Academic Setup**
- **Read-Only Year & Semester Fields**: Removed year and semester editing from every form and import, rejecting direct changes with `409 USE_SEMESTER_SWITCH` and adding a static check that fails if new code writes them.
- **Redesigned Years Page & Effective-Date Academic Years**: Rebuilt *Manage → Years* to show each batch's current status, semester dates with change history, regulations, and academic years (hiding years with semesters or attendance instead of deleting them; removing the star toggle, *Advance to Next Sem*, and auto-fill). Academic years now use an *Effective from* date that activates at 12:05 AM without shifting classes, timetables, or percentages, and saving an academic year preserves each batch's regulation and minimum attendance.
- **Validated Semester Dates & Changes**: Added a semester dates table that rejects Sundays, holidays, exam days, and overlapping semesters with the next available date. Date edits preview their impact and move any scheduled switch, window, and timetables; Sudo Admins can adjust a running semester's start date within its first 15 days (with reason and password), updating only the registers in between.

### **Advance Timetables & Assignments**
- **Next-Semester Timetable Preparation**: Enabled coordinators to draft, submit, and approve next-semester timetables while the active semester remains live and editable, scoping Workspaces, AutoGen, the staff allocator, and clash checks to the selected semester.
- **Preserved Teaching Assignments & Subject Sets**: Retained previous teaching assignments with an end date instead of removing them so teachers can still mark or correct dates they taught, and tied every locked subject set to its semester.

### **Semester Switch & Portal Views**
- **Scheduled Batch Switch**: Added a four-step *Move to Next Semester* flow in *Manage → Years* (batches, dates, maintenance window, review) with live step progress and an idempotent, single-instance overnight pipeline covering checks, backup, results, classes, assignments, timetables, trust resets, and final verification counts.
- **Readiness Gates & Student Resets**: Held back any batch with unlocked subjects or unapproved timetables (notifying HODs 7 and 2 days ahead and blocking attendance from the new start date until moved). Switching resets student trust scores, device locks, class reps, and home halls while keeping class advisors assigned.
- **Sudo Admin Recovery Controls**: Restricted *Force*, *Resume*, and *Undo* to Sudo Admins; *Force* and *Undo* require a reason and password, and *Undo* works until the first register of the new semester is saved.
- **HOD, Advisor & Student Visibility**: Added a *Next semester* card to the HOD overview showing countdown, missing items, halls, and reps; moved advisor rep selection to *My Classes* alongside the old-semester correction deadline; added a 7-day pre-switch banner for all users; and listed every semester's attendance on the student *Attendance* page.

### **Access Control, Notifications & Portal Polish**
- **Sudo Admin & Principal Separation**: Strictly separated Sudo Admin from Principal access across RBAC, middleware, routes, and portal views—even on dual-role accounts. Sudo Admin no longer receives Principal approvals, institution-wide Controller authority, the `/home` Controller card, or access to the Controller Portal and `/api/controller/rights`.
- **Advisor-Only OD Overdue Alerts**: Removed *Evidence Overdue* items and counts from the HOD and Principal Controller inbox and rail, and updated `jobs/odCompletion.js` to dispatch the overdue reminder solely to the Class Advisor (once per OD).
- **Merged Double & Lab Period Tiles**: Rendered consecutive merged periods (doubles, labs, and adjacent matching blocks) as one combined tile and detail card on the *Attendance → Summary* daily board, with full `colspan` keyboard navigation and softer hover styling.
- **Subjects Manager *All* Card View**: Added an *All* toggle button to *Subjects Manager* showing all accessible semester subject sets in a searchable card grid with status pills, counts, and lab/blend subject chips; clicking any card opens that set directly in the editor.
- **Bulk Imports Skeleton Loaders**: Aligned Bulk page skeleton loaders with `.bulk-app` layout spacing and notification-bell clearance, removed duplicate nested loading bars, compacted the sidebar list skeleton, and tightened mobile responsive styling.

### `Total 215 Files changed and updated in v3.16`

---

## 🔹 `v3.15` — 27 December 2026 *(Unified Tracking IDs & Release Fixes)*

This release unifies request, workflow, and audit tracking IDs across Muster into one year-scoped `CODE-YY-NNNNNN` format with legacy compatibility, adds split-period substitution controls and improved leave and class screens for teachers, refines Class Roster holiday views and button feedback, and closes the Trust band enum mismatch and remaining Ring 8 desktop and phone issues.

### **Unified Tracking IDs & Data Integrity**
- **One Atomic ID Format (`CODE-YY-NNNNNN`)**: Standardized generated business, request, and audit IDs across leaves, On-Duty, substitutions, grievances, exports, Smart Boards, room bookings, bulk imports, access requests, AutoGen, `MxM`, maintenance windows, trust/device records, archive vaults, and audit logs (`AUD-YY-NNNNNN`), using atomic yearly counters in India time via `utils/requestIds.js`. Calendar day IDs now follow `CAL-YYYYMMDD`.
- **Legacy ID Compatibility**: Kept existing `TR-*`, `MSTR-*`, and older request prefixes working across portal routes, links, URL validation, draft activation, archive vault lookups, and student request deep-links.
- **Unique Department 2-Letter Code**: Added a partial unique index on `Department.twoLetterCode` so two active departments cannot share the same short code.

### **Teacher Leave, Substitutions & My Classes**
- **Split & Merge Multi-Period Cover**: Allowed teachers to split multi-period lab or double-class blocks into individual periods (and merge them back) directly inside the affected-slots list and *Find a Substitute* popup, so different substitutes can cover separate periods with matching server-side validation.
- **Searchable Substitute Finder & Live Matrix Sync**: Combined the department picker and name search into one searchable control with 24-hour period timings, clearer subject labels, and shorter duration labels. Accepted substitutions now sync automatically into the daily `MxM` matrix from both Teacher Leave and Controller approvals, and submission notifications run concurrently.
- **My Leaves, My Classes & Mobile Clarity**: Aligned *My Leaves & Subs* tab routing and desktop/mobile tables (restoring the refresh button on phones), added class and subject filters with hover helper tips on *My Classes*, and added advisor class-picker hover tips in Class Roster.

### **Class Roster, Registry, Student Timetable & Core UI**
- **Off-Day Roster View & Sticky Registry Footer**: Showed a full-panel *Holiday / Vacation / Leave* screen in Class Roster when an off-day has no attendance marks (and an amber notice banner when recorded marks exist on a calendar off-day), strengthened absent-cell contrast, and kept the *Class Present* footer cell sticky in Class Registry.
- **Button Watchdog & Select Polish**: Added a 30-second safety timeout in `btnState.js` so buttons never stay stuck on hung requests, isolated `onDone` callback errors, improved green/red done and error states, and hid duplicate native dropdown arrows on `select` inputs.
- **Full Period Ranges on Student Timetables**: Displayed multi-period spans (such as `P1–P2`) in student monthly and daily timetable views instead of only the starting period.

### **Trust, Popups, Navigation & Phone Fixes**
- **Trust Band Enum Fix**: Fixed Trust & Devices sending invalid `band=high_risk` (HTTP 400) by switching the client filter and stats queries to the backend `'disabled'` band while keeping the *High risk* label.
- **Early Department Load, Control Drive X & `/home` Notifications**: Restored the `Loading faculty…` message and `—` badge when opening a department before teacher records finish loading, wired Control Drive popup close/cancel buttons on page load so `X` works before opening the Drive tab, and made the `/home` profile menu *Notifications* link open Notifications directly instead of the quick-preview popup.
- **Trust Phone Layout & E2E Alignment**: Added Trust tables (`table.tr-table`) to phone card mode with auto-height rows and stacked Trust band tiles (`.tr-bands`) two per row on phones, and updated Ring 8 assertions for the redesigned Trust queue and Teacher detail menu.

### `Total 78 Files changed and updated in v3.15`

---

## 🔹 `v3.14` — 28 December 2026 *(Bugs Fixes & Stability)*

This release closes the 34 bugs that were still open after `v3.13` across popups and saving, half-day leave and class cover, teacher numbers and workload, logs, Smart Boards, backups, settings, and the college calendar, brings the attendance lists by student and by department back to Admin, and consolidates CI onto Node.js 24 with concurrency fixes for Smart Boards and counts. Each fix was checked in the running page, in development and in production mode.

### **Popups, Keyboard & Saving Attendance**
- **Close Button & Keyboard Focus**: Made the X close every popup on every page, and kept the keyboard inside an open popup when a menu is closed or a password question ends.
- **First Focus on Slow Computers**: Waited until a popup is really on the screen before giving it the keyboard, so a question such as *Delete all logs?* always starts on *Cancel* and never leaves the button behind it active.
- **Hold to Save**: *Save attendance* has to be held for 3 seconds (new in `v3.13`, not mentioned there). The button now says so, a short click explains it, `Enter` or `Space` can be held as well, and screen readers save with one press.
- **Open Roll Call Stays Open**: Stopped the Teacher page from returning to the class list, and dropping the unsaved marks from view, when the rest of the page finished loading after a roll call or live session had been opened.

### **Leave, Class Cover & Approvals**
- **Half-Day Leave**: A forenoon or afternoon leave now asks for cover in its own half only, by the *forenoon periods* setting. The leave form, the substitute search, the HOD inbox, the timetable dashboard, and the class timetable by date follow the same rule, and a student on half-day leave is no longer counted as on leave all day.
- **Doubles & Labs**: Offered only substitutes who are free in every period of a double class or lab, and showed each teacher exactly the periods they take over when only part of a lab is covered.
- **Reasons & Clashes**: Showed why a cover was refused, and asked for a reason when declining cover or rejecting a request.
- **Uncovered Periods**: Told the HOD how many periods are declined, not answered, or without a substitute before approving.
- **Approvals Inbox**: Showed own On-Duty decisions by the stage of the signed-in person, listed waiting group On-Duty teams, took the number on the teacher dashboard from the server, and gave every tab of *My Leaves & Subs* its own address.

### **Teacher Numbers & Workload**
- **Teachers per Department**: Counted teacher records on every page, so departments no longer show 0 teachers and totals agree. The *Subjects* number of a teacher now counts different subjects.
- **Teachers Page**: Showed the subjects and classes of all teachers to a Sudo Admin, and the saved values in the teacher window right after saving.
- **One Workload Figure**: Counted a combined class once in totals, theory and lab hours, cards, lists, and status on all four workload pages. Limits come only from the workload policy or the teacher's own limit; without either the status is *No policy*.

### **Logs, Smart Boards, Backups & Settings**
- **System Logs & Facility Trail**: Filled the counters and cards of *System Logs*, showed room changes in the facility audit trail, and recorded a Sudo Admin as *Sudo Admin* in logs and in the change history of settings.
- **Smart Board Status**: Used one rule everywhere: a board is offline after 5 minutes without a signal, *Never connected* if it never sent one, and not listed while it waits for approval.
- **One Backup Plan**: *Settings* now shows the backup plan of *Control* without a second set of fields, and *Control* warns when no copy is stored in Google Drive.
- **Settings Errors & HOD Tools**: Explained under the field why a value was refused, and counted only timetable changes that wait for the signed-in person.

### **Calendar, Times & Student Pages**
- **College Time**: Started new registration windows, access periods, and share links at the current college time instead of hours in the past.
- **Exams & Holidays**: Stored the real hours of an exam in *College Days*, and named holidays, department days off, exams, and leave for the whole month in the teacher calendar.
- **Student Pages**: Started the weekly timetable with Monday, read the current year from every way it is written, and led the old rep page address to *Student Reports*.
- **Loading State**: Showed dashes in the HOD inbox and in *System Logs* until the server has answered.

### **Attendance Lists & One Percentage**
- **By Student & By Department**: Added the page *Attendance* to Admin with two lists. *By Student* shows register number, name, class, periods held, present, and percentage, with search and filters for department, class, dates, and *Below minimum attendance*. *By Department* shows classes, students, periods held, percentage, and students below the minimum. *Open analytics* on the dashboard leads there. Lists load in pages, while filters and totals cover all students, and a dash means nothing was marked.
- **Excel Export**: Exports either list with the filters in use, for people with the export right.
- **One Percentage Everywhere**: The Admin, HOD, and student pages now use one calculation: the current academic year up to yesterday, plus corrections by the HOD. Before, one student could show a different percentage on each page.
- **What Changes for HODs & Students**: *Shortage* and *Exam eligibility* no longer count earlier years, students see corrections in their own percentage, and reverting removes only corrections of this academic year.
- **One Minimum**: The minimum is *Academic* in Settings, or the value of the regulation that a batch has in *Manage*, which no page used before. The separate threshold for HOD pages now only shows the *Academic* value.
- **Students Without Marks**: The student and HOD pages show a dash instead of 0% or 100%, and no warning or warning letter can be made for them.

### **CI, Testing & Stability**
- **Unified CI Workflow & Node.js 24**: Merged GitHub Actions workflows into a single `ci.yml` covering ESLint, Rings 0–7, sharded Ring 8 Playwright E2E, Ring 9 perf/soak, and HTML/JUnit/SARIF report uploads, updated the Node.js engine requirement to `24.x`, and added live Playwright test reporting.
- **Smart Board Cast & Count Cache Safety**: Stopped auto-displayed Smart Board files from re-opening when attendance is saved or a cast is stopped concurrently, prevented concurrent cold-start count requests from colliding on database seeding, and stopped caching fallback counts during database errors.
- **Mobile Toolbar Wrapping**: Wrapped search and filter controls cleanly and prevented sideways overflow on narrow screens in Admin Accounts, Controller Workload, and phone portal views.

### `Total 141 Files changed and updated in v3.14`

---

## 🔹 `v3.13` — 27 December 2026 *(Bugs Fixes)*

This release resolves all 100 bugs reported in the `v3.12` manual audit across leave and class cover, forms and drafts, the college calendar and working Saturdays, official figures and reports, class reps and live attendance, backups, access, and Smart Boards, while adding in-app Google Drive and Gmail account linking, automatic batch-to-class semester sync, smoother notification bell navigation, and final mobile and popup polish.

### **Layout, Popups & Navigation**
- **Keyboard, Focus & Sticky Columns**: Ignored inbox `Enter` shortcuts when a button, link, menu, or tab is focused, restored focus properly when closing popups, kept hidden popups out of keyboard and screen-reader reach, kept disabled-button tooltip anchors up to date, fixed sticky attendance table columns and the compact header bar, prevented phone-width overflow on Admin and Teacher pages under wider fonts, and stabilized reduced-motion popup styles.
- **Conflict Center Styles & Notifications Bell**: Restored missing *Conflict & Approvals* styles with an automated style check, and updated the top-bar notification bell to turn green while open, show a back arrow on hover, and return straight to the previous page when clicked again.
- **Page Not Found, Logout Safety & Direct Links**: Added a branded page-not-found screen for unknown pages, prevented browsers from showing stale portal pages via the Back button after sign-out, opened class popups directly from class links, and updated the dashboard approvals shortcut label to match what it opens.

### **Forms, Validation & Academic Setup**
- **Unique Records & Safer Inputs**: Enforced unique student register numbers and room hall numbers (with a dry-run audit script for existing records), checked missing departments and duplicates during bulk subject imports, blocked angle brackets while escaping department names, tightened department code lengths and labels, and added clear plain-English messages for network addresses, numeric limits, wrong register digits, and settings field errors.
- **Batch, Year & Semester Sync**: Validated batch, year, and semester combinations and kept the current academic year's batches and active classes (year, semester, and timing set) automatically in sync in both directions.
- **Workflow & Record Fixes**: Allowed group On-Duty invitations to finish cleanly, unified roster class lookups, accepted both date and date-time device trust windows, aligned Saturday mode options, synced self-absent reasons with the date locked to today, handled cancelled exams cleanly, showed dashes when day attendance is missing, paginated trust students with server counts, cloned audit log entries safely before saving, fixed duplicate-subject readiness wording, and required a reason when rejecting items in Controller.

### **Leave, Substitutions & Draft Recovery**
- **Accurate Class Cover & Fair Rules**: Matched teachers reliably across all ID formats so busy staff cannot be picked or double-booked on accept, split multi-period labs into one cover entry per period, tagged double theory classes accurately, unified required-substitute checks between the form and server, excluded Sundays and holidays from leave-day counts, and populated leave balances directly inside the apply popup.
- **Clear Cover Visibility & Notices**: Showed uncovered periods in the HOD inbox before approval, confirmed and notified only accepted substitutes, displayed accepted and confirmed duties per period in schedules, linked leave notices straight to the requested item, notified the HOD when a substitute declines, and refreshed the HOD inbox automatically on live bell updates.
- **Clean Drafts & Live List Refreshes**: Stopped the timetable slot popup from restoring outdated slots, cleared saved form drafts properly on student, teacher, and slot saves, stopped rep headcount fields from saving as drafts, removed approved ODs immediately, listed waiting group OD teams in Teacher *OD Approvals*, refreshed department cards after adding a class, replaced initial zero placeholders with dashes, and showed the *Back online* banner only after a real disconnect.

### **Calendar, Working Saturdays & Official Figures**
- **Calendar, Holidays & Timezone Consistency**: Honored college calendar holidays and working Saturdays across attendance analytics, the timetable dashboard, and the student daily plan, scoped exam calendar entries by department with timings and clean removal, added holiday tooltips to the teacher mini calendar, added end dates and holiday exclusions to exported calendar files, and read teacher period times in India time.
- **Student Schedule & Check-In Clarity**: Kept Quick Pass check-in banners visible with clear status or block reasons, fell back to the weekly timetable when a student's monthly view is unpublished, and fixed the next-period label on merged class blocks.
- **Consistent Reports & Counts**: Expanded every period inside daily class register exports, counted real marked and present students instead of estimating totals, removed invented year-split fallbacks, supported paged responses during sync, loaded assignments, departments, and classes reliably on the *Teachers* tab, aligned teacher totals and distinct missing-register counts across dashboard cards, debounced analytics date filters, added server-backed student search to the dashboard palette, fixed 28-day ranges, one-decimal rounding, and reversed date handling, matched department reports properly, fixed year parsing in student profiles, replaced premature *All at 75% or more* wording, showed dashes before log stats load, updated the *Export History* sidebar badge, noted department overrides on annual leave quotas, and paired each leave policy revision with its own reason.

### **Class Reps & Live Attendance**
- **Rep Share Reliability**: Closed open Rep Share sessions automatically when a class register is saved, preserved rep draft remarks end to end, pointed rep notices and the old rep-attendance address to *Student Reports*, and stopped live polling from overwriting unchanged rows or stealing keyboard focus.
- **Live QR & Topic Consistency**: Anchored QR rotation windows to the session start time for both display and verification, and applied the *topic required* rule consistently across Roll Call, Quick Pass, Live Scan, and Rep Share.

### **Google Account Linking, Backups, Facilities & Go-Live Readiness**
- **In-App Google Drive & Gmail Manager**: Added encrypted in-app Google sign-in and account management inside *Control → Drive & Storage*, supporting one shared account or separate accounts for Drive and Gmail, relinking, disconnecting, falling back to environment settings, and updating the Gmail sender address directly from the dashboard.
- **Backups, Workload & Honest Status Labels**: Excluded failed or missing-file backups from restore lists, reported overdue backups honestly with a development-mode notice, consolidated backup schedule editing under *Control* (with a link from *Settings* and a mail-off warning), unified faculty workload totals and minimum/maximum limits across Teacher, Controller, and Timetable, preserved original on-time status and save timestamps when editing registers, matched unassigned-advisor counts across Bulk Import screens, labelled empty class workspaces *No timetable* instead of *Production*, and matched HOD *Tools* pending timetable counts to the approvals inbox.
- **Security, Facilities & Launch Checks**: Stopped silent Smart Board self-registration on page load, derived expired status on access requests, unified Smart Board online and stale checks, matched facility audit entries reliably, replaced placeholder room addresses with *Not set*, added an empty state when no hostel block is assigned, logged Sudo Admin role accurately on settings edits, added a subtle *Development mode* indicator off localhost, added production-mode verification tests, and documented required launch checks for go-live.

### `Total 163 Files changed and updated in v3.13`

---

## 🔹 `v3.12` — 26 December 2026 *(Frontend Improvement)*

This release delivers cross-portal UI repairs, phone-friendly layouts for staff pages, and one shared popup frame with consistent keyboard and focus behavior following `v3.11`.

### **Modals, Popups & Keyboard Controls**
- **Shared Popup Frame & Motion**: Standardized popups across four sizes (*question*, *form*, *record*, and *side panel*) with one title font, corner radius, and close button; headers and action buttons stay fixed while only the middle scrolls, popups rise and side panels slide in, and both stay still when the device asks for reduced motion.
- **Keyboard & Safe Focus**: `Escape` now closes only the topmost popup, focus stays inside and returns to the button that opened it, delete confirmations start focused on *Cancel*, and destructive buttons name what they do (such as *Delete all logs*).
- **All-Portal Migration**: Moved popups across *Rooms*, *Control*, *Export*, *Manage*, *Student*, *Teacher*, *Controller*, *Admin*, *Timetable*, *Logs*, and *Settings* onto the shared frame.
- **Smart Board Notice & Maintenance Popups**: Fixed *Broadcast Notice* on *Rooms* failing to open (rebuilt with the standard layout, focus handling, and `Esc` to close), and restored the green main button and clock and tick icons in the *Maintenance window ended* popup.
- **Timetable & Substitute Popups**: Made readiness checks, date buttons, and the calendar readable in one column inside the Save/Publish popup, unified the *Assign a Substitute* free-teacher list across *Controller*, *Teacher*, and *Timetable* (best match first with daily class counts), laid out *Faculty Conflict* clashes side by side without wrapping day names, rebuilt *Go Live on a Date* in timetable colors with standard date and time fields, styled *Choose a new start date*, and fixed declined substitute lookups to search the declined period's own date instead of period 1 of today.

### **Phone Layout for Staff Pages**
- **Top Bar & *More* Menu**: Kept only the menu button, page name, search, and bell on phones in *Admin*, *Controller*, *Control*, *Settings*, *Rooms*, *Manage*, *Export*, and *Logs* (and the menu button, page name, and bell in *Timetable*), moving status, clock, department picker, and other actions into a shared *More* menu.
- **Buttons, Tabs & Counters**: Placed the main button first at full width on phones, wrapped tabs, filters, and card headings instead of overflowing off screen, and arranged counters two per row.
- **Card Tables & Progressive Lists**: Displayed table rows as cards on phones with two or three key facts, status, and buttons (extra fields move behind *Details*, while the class attendance board and rights table scroll inside their own box), and loaded 20 rows at a time with *Show 20 more* in Admin *Teachers*, *Trust* students, Timetable *Subjects*, and the *Hostel* roll call.
- **Controller & Teacher Phone Views**: Stacked Controller Inbox queue filters, list, and open request vertically (jumping to the open request when tapped), gave each workload bar its own line, and moved *Today* under the week arrows on Teacher Timetable so the page no longer scrolls sideways.

### **Attendance, Leave & On-Duty**
- **Roster, Registry & Subject Names**: Fixed the class roster and registry failing to load for class advisors when a class track id was mixed into an id-only student search field, and showed real subject names instead of codes in the roster student panel, attendance insights, and student overview.
- **Group On-Duty Search & Invitations**: Fixed team head and member pickers for teachers and students to search from the third letter, and surfaced team head invitations at the top of the student's *On-Duty (OD)* tab inside *Leave & OD* with a tab count, teacher note, and *Add team and send* button.
- **On-Duty Approval Cards**: Showed the event, host college, half-day coverage, and dates on each on-duty request card.

### **Admin, Manage, Rooms & Portals**
- **Manage Access Controls**: Stopped hiding edit buttons on *Manage* for Sudo Admins while access rights were still loading, and hid *Set as current* year for view-only users.
- **Trust, Devices & Admin Dashboard**: Fixed *Forwarded to Admin* requests and device-sharing cases failing to load, described what two students have in common in plain words, listed forwarded requests on the Admin dashboard, and fixed *Device Verification* links to open that tab directly instead of falling back to *Leave Requests*.
- **Smart Board Logs & Exam Hall Shifts**: Replaced placeholder latency, uptime, and log lines in Smart Board Logs with the board's stored status, connection, firmware, last-seen time, and address history, and matched the *Exam Hall Shift* filter to server statuses (*Open*, *Accepted*, *Released*, *Cancelled*, *Expired*) so open requests appear.
- **Shared Timetables, Links & Tooltips**: Fixed the *Shared Timetables* page header sitting beside content instead of above it (including on phones), pointed the old *classes* link at class workspaces, kept the Student portal announcement bar below the top bar, and made tooltips appear on mouse hover only instead of sticking open after focus, clicks, taps, or scrolling.

### `Total 140 Files changed and updated in v3.12`

---

## 🔹 `v3.11` — 25 December 2026 *(Account Security, Weak-Network Mode, Controller Overhaul & More)*

This release delivers **Smart Board Class Materials & Live Cast**, **Account Security & Forgot Password Recovery**, **Page Access & Account Management**, **Mobile Bottom Navigation & Weak-Network Attendance**,  the **Controller Hub & Management Overhaul**, the **Weft AutoGen 5-Step Studio & Rule Book**, **Combined-Class Attendance**, **Class Swaps**, **Early Warnings**, **Export Safety**, **Backup Recovery & Data Health**, and campus-scale deployment improvements following `v3.10`.

### **Smart Board Cast, Class Materials & Offline Playback**
- **Reusable Library, Slot Links & Class Plans**: Added a reusable teacher material library stored directly in the database (uploads up to 250 MB, 2 GB quota per teacher, duplicate file detection, file-type verification, and 10-day recycle-bin recovery), per-class visibility settings (*board only* vs *class students*), automatic opening of one chosen file when class starts, multi-class attachment and copy, and per-class lesson topics with private notes (locked alongside attendance edit rules).
- **Material & Live Cast Controls**: Added 14-day class material feeds, safe embeds for YouTube, Vimeo, and Google Drive/Docs (with QR cards for links that cannot be embedded), smooth video streaming with short-lived signed access, live cast start/control/stop (auto-stopping at class end), a student view for today's shared materials, and 10-minute 6-digit temporary board login codes.
- **Botanical Board Design & Offline Caching**: Restored the **Living Dual-Tone Botanical Edition** Smart Board design on top of the updated modular layout, with a non-blocking *Tap for full screen* prompt, an India-time clock, substitute and next-room alerts, smooth PDF page transitions, late-join video sync, and offline file pre-fetching (automatically opening the prepared file after an 8-second wait if the network is down, while keeping attendance codes out of cached schedules).
- **Teacher *My Schedule* Plans, Library & Board Dock**: Integrated inline *Class Plan*, drag-and-drop uploader, *Library* tab, and *Boards & Codes* into Teacher *My Schedule*, and added a persistent top-bar **Classroom board** live mirror dock (up to 3 views per teacher) with remote playback controls that keep focus in place.
- **Shared-Campus Board Reliability**: Kept paired boards signed in across reloads using secure browser cookies (with fallback for older cookies), raised the per-campus-network board connection limit to 300, added wake-up checks before idle timeouts, disconnected deactivated boards immediately, and replaced reconnect fighting with smooth retry backoff and active-window polling.

### **Account Security, Sign-In Recovery & Portal Admins**
- **Sign-In, Forgot Password & Quick Sign-In Pause**: Removed upfront location fetching on Sign In (now requests location when pressing Sign In, waits up to 60 seconds, and opens a help drawer if blocked), added a 3-step email **Forgot password** flow (6-digit code valid for 10 minutes, single use, 5 tries, 60-second cooldown, 5 per hour, blocks the last 5 passwords, signs out all devices, keeps admin locks intact, and gives identical replies so usernames cannot be guessed) on Sign In and every profile, and added a configurable **Quick sign-in pause** (default: 5 sign-ins in 5 minutes triggers a 15-minute wait).
- **Session Limits, Password Confirmation & Security Hardening**: Added an active session limit toggle (*Off* / *1* / *2*, keeping one mobile and one desktop login at *2*), added password re-confirmation before sensitive actions (roles, advisors, wardens, access requests, portal admins, restore, and undo — 5 tries per 15 minutes), and tightened developer-tools lockouts so only devices belonging to the caller's own active session are blocked.
- **Recent Sign-Ins & *Sign-in security* Tab**: Kept a 1-year sign-in and account-activity log covering sign-ins, failures, blocks, sign-outs, password changes, code requests, and reports. Replaced the old login history table with **Recent sign-ins** (last 5 rows, hiding **Unknown login** on the current session; reporting files an urgent *Sign-in security* grievance, ends all sessions, and requires a password reset). Added a Sudo-only *Sign-in security* tab on `/logs` with 24-hour counters, shared-device and address investigation, logged record views, and per-person filtering.
- **Page Access, Portal Admins & Account Popup**: Upgraded *Portal Admins* to open on a unified **People** directory (5 groups) with **Normal** (all 17 pages) and **Table** views, plus a 5-tab Account popup (*Details*, *Access*, *Sign-in*, *Activity*, *Advanced*). Blocked self-edits, non-Sudo admin edits, pausing or closing the last Sudo Admin, renaming admin usernames, and removing or deleting Sudo Admin accounts across both new and older routes.

### **Controller Hub Overhaul & Management**
- **Navigation, URLs & Layout**: Rebuilt Controller under `/controller` with clean sections (*Overview*, *Management*, *Inbox*, *Live Classes*, *Attendance*, *Students*, *Staff*, *Notices*, *Department*, *Profile*, and *Notifications*), updated Teacher's Controller link from `/hod` to `/controller`, removed embedded **Timetable Approvals** (now linking directly to the Timetable approvals page), and added a collapsible *Portals* menu, top-bar bell counter, and centered class live-view popup with skeleton loading.
- **Overview, Live Classes & Attendance Board**: Streamlined *Overview* and mounted the Muster-green Production Timetable Dashboard on both *Overview* and *Live Classes → Now* (without the shortcut dock on Live Classes), added smooth live refreshes and quiet shimmer loading, Command Palette (`Ctrl+K`), `Alt+S` sidebar toggle, 2-press guarded `Enter` approval, and an interactive **Attendance → Summary** class board covering daily, weekly, monthly, and semester views.
- **Management Console & 17 Controller Rights**: Added a **Management** section with **Classes** (for HODs and Acting HODs) or **Departments** (for the Principal) showing inline missing-advisor and class-rep pickers, a **Tools** launcher grid, **Sign-in help** (kept off until a Sudo Admin turns it on), and **17 Rights** toggles editable only by Sudo Admins and enforced by the server across nudges, substitutes, cancellations, room moves, warnings, meeting requests, exports, broadcasts, and leave policy.
- **Teacher Management, Governance, Room Recovery & Exam Eligibility**: Added manual leave balance overrides alongside workload overrides, delegation overview tiles, an interactive department scorecard, free-room recovery chips, an *Exam Eligibility & Condonation Desk* (with pending OD rescue preview and safe CSV export), scoped bulk alert actions (*acknowledge*, *resolve*, *snooze*), an **Unavailable Slots** approval queue, an embedded read-only Students directory, stricter HOD department scoping, and automatic retries when simultaneous role assignments collide.

### **Timetable, Weft AutoGen 5-Step Studio & Rule Book**
- **Weft 5-Step Studio, History & Sessions**: Replaced the 3-step AutoGen screen with *Select Classes*, *Fix Freezed Classes* (grouped by batch with weekly free room counts), *Subjects & Rules* (adding a teacher-picking step when keeping current staff), *AutoGen* (live weaving progress and two-option matrix), and *Saving* (two-pass checks, autofix, and direct Excel download), alongside redesigned *History* stats and score charts. Added saved wizard sessions, target-workspace permission checks when applying runs, workspace-only draft teacher links, and deferred advisor/home-hall edits promoted only on Production deploy.
- **Rule Book Expansion (138 → 141 Rules)**: Added **`STF-17`** (prefer a teacher's strong subjects — capped at 5 in My Profile, with automatic fallback and keeping **`GEN-12`** first), **`STF-18`** (timing-set week grid for unavailable slots with cross-set clock overlap; HODs auto-approve their own slots; blocks AutoGen and matrix saves when enabled while still allowing hall changes on existing slots; unapproved slots stay as warnings), and **`PER-17`** (balanced morning and afternoon labs). Updated **`PER-2`** (up to 2 double periods a week for hard, important, or combined theory), **`HALL-4`** (+15 seating tolerance for combined rooms), and **`HALL-7`** (back-to-back building check for both teachers and classes), and auto-cleared highlighted rule links after 10 seconds.
- **Subject Sets, Shared Toggles & Workspace Polish**: Added a Weft-styled **Catalog | Subject Sets** toggle inside *Timetable → Subjects* (allowing Acting HOD approval), shared **Development / Production** padlock toggles and hover tooltips across Timetable views, improved clash merging between AutoGen and Workspaces, added change summaries and HOD open-permission checks (**`SHR-6`**) on workspaces and commits, read-only history mode with India-time version labels, department holiday and working Saturday (**`SAT-1`/`SAT-2`**) support, strict Roman year/semester choices (`I–IV` / `I–VIII`), and cleaner *Manage × Matrix* breadcrumbs and labels (*Not published*, *Save without publishing*, *Follows the weekly timetable*).

### **Combined Classes, Attendance, Weak-Network Mode & Teaching Tools**
- **Combined-Class Attendance & Schedules**: Merged combined timetable slots into one Take Attendance block with one shared Quick Pass code, one rotating Scan Live QR, or one Roll Call list (plus *All combined* and separate per-class tabs). Saving still writes each class's own register (finalizing the shared session only once all covered classes are saved), keeps cross-class shared-device checks intact, keeps Rep Share separate per class (notifying co-reps and substitutes), and displays combined classes consistently across *Manage × Matrix*, Teacher *My Schedule*, Smart Boards, and read-only staff/room grids.
- **Weak-Network Attendance & Offline Late Marks**: Rewrote `/attendance` as a lightweight ~16 KB standalone page (no external fonts, paste-blocked grouped code entry, 4-second location wait cap, 15-day phone refresh, automatic retries, and locally drawn pre-fetched rotating QRs). Added **Late Marks** (on by default with a 15-minute window) allowing offline device-signed check-ins and classmate **QR Relay**, encrypted response caching with an offline outbox, upcoming-roster pre-fetching, unsaved roll-call tick recovery, conflict warnings when newer marks were already saved, and a **Low data** mode that polls a third as often.
- **Class Swaps, Insights, Watchdogs & Portal Fixes**: Added one-time **Class Swaps** between staff (togglable in Settings, with atomic accept/decline/withdraw/cancel and automatic timetable override sync), period-scoped **Get a substitute** requests ranked by semester cover fairness, Teacher **Attendance Insights** with server-calculated 90-day summaries, a server-enforced **period-start lock**, an **Early Attendance Warning** job (Mondays at 07:30 IST to students and advisors), a **Before-Bell** watchdog (alerting 10 minutes before teacherless or clashing classes and offline Smart Boards), **Department Holidays**, Live Scan campus-network checks, clean `/student` paths, a sticky desktop Roll Call Save bar, an updated *Grievance Form* (with *Sign-in security* category and response-time targets), lowered uninformed absence trust penalty (**`4` → `2`**), and scoped/right-gated Participation exports.

### **Export Safety, Backups, Ops Health & Deployment**
- **Export Authorization & On-Demand Libraries**: Stopped automatically restricting and signing out users on denied or reused export codes — they now log safely and show a *Go back* link with a 10-second return countdown. Added a clean standalone authorization screen, 3-attempt download retries, self-service Teacher schedule exports, Excel exports for *All Faculty Matrix* and *Room Utilization* directly from Workload and Rooms, and on-demand local loading for Excel and PDF libraries.
- **Backup Recovery, Drive-Only Uploads & Data Health**: Added an optional backup recovery key so encrypted backups can open without their emailed password, required verified Google Drive uploads before marking backups complete (with 4 automatic retries 15 minutes apart and admin alerts on final failure), removed local-disk fallbacks for Drive uploads (returning a clear unavailable notice with upload concurrency limits), added anonymized 30-day **Error Reports** with crash capture, added a Sudo-only **Control → Data health** tab, preserved last-known settings during database outages, and included deleted class materials in undo restore and department holidays in system restore.
- **Campus Scaling, Asset Speed & Deployment**: Added a configurable campus user count (default 5,000) to scale shared-address rate and wrong-password limits, served college logos as cacheable images instead of large embedded blobs, split icon files per portal, added background compression and 1-year caching for versioned assets, tightened live security headers, set the default timezone to India time, added a lightweight live health check (`/livez`), updated to **Node 22**, tightened dependency installs and Railway startup settings, and added an automated HTML integrity check.

### `Total 563 Files changed and updated in v3.11`

---

## 🔹 `v3.10` — 20 December 2026 *(Audit Fixes & Rulebook Hardening)*

This release applies the combined full-app settings and Timetable Rulebook audits following `v3.9`, locking submit and go-live integrity rules, consolidating the rulebook from 149 to 138 rules, fixing settings caching and hostel policy enforcement, and resolving security, XSS, DOM, and timer issues across portals.

### **Settings Engine, Hostel Policy & API Security**
- **Recursive Settings Merge & Array Preservation**: Replaced shallow settings spreads with recursive merging (including prototype-pollution guards) so partial nested saves keep default subkeys while array-valued settings like `college_ips` remain intact without blocking Quick Pass or Live Attendance.
- **Hostel & Orphaned Setting Enforcement**: Enforced `hostel.selfCheckIn`, `hostel.outing` (including `notDuringClassHours` against live timetable slots), `hostel.homeLeave` (`daysPerMonth` and `blackoutDates`), `broadcast.allowTeacherBroadcasts`, and `trust.startScore`, and synced missing schema defaults into `config/defaultSettings.js`.
- **Cache Migrations & Settings API Fixes**: Removed ghost `features`/`timetable` attendance fallbacks, migrated read-only settings lookups across core routes and services to `getSetting()`, derived `CARD_KEYS` dynamically, passed through `403` error messages, and stopped exposing `sudoSessionTimeoutMins` on unauthenticated `/api/settings/public`.
- **Access Control & Legacy Removals**: Scoped `workload-policy` reads strictly by department (closing the missing-`deptId` bypass), restricted institution-wide timetable export history to admin/sudo/principal roles, made AutoGen maintenance checks fail closed with `503`, redirected the legacy `/workpace/:wkspid` typo route with `308`, and removed `advanced.autoSeedDemoData`, `maintenance-admin.html`, and leftover Smart Board login mode code from `index.html`.

### **Timetable Rulebook & AutoGen Safety**
- **Locked Integrity & Go-Live Gates (`PUB-3`, `PUB-10`)**: Locked `STF-4`, `HALL-2`, `ROLE-4`, `HALL-1`, `PER-6`, `PUB-9`, `PUB-2`, `PUB-8`, `PUB-3`, and `PUB-10` on permanently so submit and go-live integrity checks can never be turned off or downgraded to warnings.
- **Catalog Consolidation (149 → 138 Rules)**: Merged 9 duplicate rules, retired `SHR-8` and `SHR-9`, locked 40 no-op switches on (64 locked, 74 toggleable across 15 chapters), folded `TIM-10` into opt-in `TIM-9`, aligned `ENV-10` to Warning and rule descriptions to code, deleted the retired `POST /hotfix` lane, and added exact rule-ID parity checks against `docs/timetable-rulebook.updated.md` (with 24 agreed `FEAT-*` page features).
- **Single Lock List, Load Order & Rule Tags**: Derived AutoGen lock and core lists from the rulebook catalog, fixed script load order in `timetable.html` so browsers read the single source of truth, fixed the undefined `Shared` reference in the Rule Book Reset modal, tagged verified runtime call sites (`ATT-1`, `ATT-3`, `ATT-4`, `GEN-3`, `ENV-9`, `SAT-3`, `HIS-5`), and cleaned up stale `SHR-8`, `TIM-8`, and `TIM-10` references.

### **Portals, XSS, DOM & Reliability Fixes**
- **Smart Board, Selector & Maintenance**: Fixed the Smart Board broadcast banner ID (`boardBroadcastMsg`), reused a single shared `AudioContext` for chimes, hardened `esc` fallback escaping, stripped raw `<re-icon>` markup from Selector toasts with `warn` severity, and fixed Maintenance manual-check error handling (`#ms-subtitle`).
- **Settings, Logs, Attendance, Hostel & Bulk**: Wired the Settings global search bar and fixed the floating save bar (`saveCurrentTab()` plus pending auto-save `beforeunload` warning), switched Logs subfilter chips to delegated clicks without escaping `<re-icon>` tags and loaded `featureLock.shared.js`, fixed Live Attendance submit button targeting and timer cleanup with Student Portal return links, fixed Hostel QR interval cleanup and empty free-room states, and stopped Bulk restore progress polling after 3 consecutive failures.
- **Admin, Teacher, Student, Rooms & Timetable UI**: Escaped remaining dynamic HTML interpolations (`admin.page.js`, `teacher.page.js` with null checks, `student.page.js`, and `timetable.page.js` double-escape fix), added missing `#btn-save-floor` in Rooms and leave-policy hints in Student, wired `timetable.gate.js` to check `pages.pageTimeTable`, updated `selector.css` tokens, and forwarded caught errors across `dbToast` sites in Manage, Controller, and Rooms.

### `Total 74 Files changed and updated in v3.10`

---

## 🔹 `v3.9` — 20 December 2026 *(Improved Export Portal & Testing dir)*

This release overhauls the Export Portal with streamlined report cards, searchable configuration dropdowns, and polished PDF and Excel layouts, introduces the new 10-Ring `tests/` v2 architecture and `muster-test` tool, locks Mail and Google Drive actions strictly to Settings, and applies a comprehensive security and UI hardening pass following `v3.8`.

### **Export Portal & Document Formatting**
- **Export Card Cleanup & Data-Driven Layout**: Streamlined the Export Portal into 22 active report cards driven from one central schema, moved Semester Archive and Weekly Operations Digest into Bulk and Department tabs, merged duplicate Monthly Defaulters and Subject Comparison cards, removed unused dashboard filter dropdowns, and hid the retired Scheduled Reports tab.
- **Searchable Report Modal & Refresh Recovery**: Added searchable dropdowns inside the report configuration popup, preserved the open report across browser refreshes without stale draft banners, kept the modal open until authorization completes, and added History filters and Executive buttons for Department Matrix.
- **Format Locks & Accurate Report Builders**: Locked formal single-format reports (including Complete Student Report, Parent Report, Perfect Attendance, and Monthly Register) to PDF or Excel only, fixed subject code, Lab component, and approved leave lookups, corrected preview counts, and removed Guardian Phone fields across all Export Center reports.
- **Header Banners, White Logo & Table Polish**: Fixed blank multi-page PDF pagination and symbol glitches, added the white Muster logo on compact dark-green headers and Settings college header banners on official documents, centered numeric columns with clean borders across PDF and Excel files, and bundled Cambria font support for timetable PDFs.

### **Testing Directory (`tests/` v2) & CI**
- **10-Ring Audit Suite & `muster-test` Tool**: Rebuilt the testing directory on Node 24's native test runner with an isolated MongoDB replica set, normal-desktop Playwright browser checks across all 19 portals, and a unified `muster-test` CLI plus a local 9-tab testing dashboard while moving legacy scripts into quarantine.
- **Complete Security Battery & CI Fixes**: Added a 7-suite Ring 7 security battery covering sign-in, role scope, input injection, uploads, cryptography, rate limits, and payload fuzzing, updated ESLint globals and GitHub Actions workflows so CI runs cleanly, and fixed bugs surfaced during testing (such as audit log click errors).

### **Security Hardening & Mail / Drive Settings**
- **Settings-Controlled Mail & Drive Sync**: Closed every fallback bypass so emails and Google Drive actions never run when disabled in Settings, and added clear Settings notices in Control Panel Drive and Data Safety.
- **System-Wide Security Hardening**: Hardened session expiry, expired role grants, request size guards, path-traversal and archive safety checks, WebSocket origin checks, department and class scoping across routes, bulk backup password cleanup, and XSS escaping in the audit log viewer and shared escape helpers.


### `Total 246 Files changed and updated in v3.9`

---

## 🔹 `v3.8` — 18 December 2026 *(DB Toast & Minor Improvments)*

This release unifies notifications across every portal with plain-English error explanations and button spinners, upgrades On-Duty details and approval tracking across Teacher, Controller, and Student portals, adds an account Restriction History log with clear restricted sign-in messages, and introduces a pre-run matrix verification gate for Timetable AutoGen following `v3.7`.

### **Notifications & Button Loading States**
- **Unified `dbToast` & Plain-English Errors**: Standardized all portal notifications onto one toast system with clean vertical stacking, duplicate suppression, and hover timers that reset to full duration on leave, while translating technical errors and missing fields into clear everyday messages.
- **Inline Button Spinners**: Replaced transient saving and loading toast messages across portals with inline button spinners that show live progress directly on the clicked button.

### **OD Details, HoD Isolation & Approval History**
- **Complete OD Details & Workflow Tracker**: Added a shared OD detail view across Teacher, Controller, and Student portals displaying full event details, coverage periods, recent Leave and OD history, and a visual Mentor → Class Advisor → HoD approval progress tracker.
- **Teacher HoD Isolation & Leave History**: Removed HoD-stage ODs and HoD escalation buttons from the Teacher portal so they appear only on the Controller page, and added a Leave Approval History tab so every teacher can review both OD and Leave decisions in one place.
- **Controller Approval History**: Added a Pending Queue and History of Approvals switcher in the Controller Inbox with category, outcome, and search filters covering Student OD, Student Leave, Faculty Leave, Attendance Unlocks, and Sub-Admin Access decisions.

### **Account Restrictions, Sign-In Clarity & Control User Grid**
- **Restriction History Log**: Added a dedicated Restriction History tab in Control Panel User Grid tracking account restrictions, unrestrictions, and lockouts with reasons, filters, and one-click Unrestrict actions, while adding Restricted and Suspended controls across User Grid and Teachers management.
- **Clear Restricted Sign-In Messages**: Updated sign-in and session checks so restricted, suspended, locked, or deactivated accounts clearly display that the account is restricted or deactivated instead of showing a misleading "Session expired" message.
- **Session & Password Security Sync**: Ensured forced export-security restrictions cleanly end active sessions, prevented tab refreshes on export authorization links from replaying used codes, and preserved admin restrictions during Control Panel password resets.

### **Timetable AutoGen Pre-Run Verification**
- **Freeze-Then-Fill Verify Class Matrices**: Added a pre-run verification gate before AutoGen starts that defaults existing Production classes to Account, warns when skipping a class with shared faculty or rooms, blocks faculty clashes, room clashes, missing assignments, and over-placed subjects, shows remaining Faculty, Subject, and Class workloads, and verifies consecutive lab and slot feasibility.
- **Weft Verify Modal & Stale-Data Protection**: Redesigned the Verify Class Matrices dialog in the Weft palette with collapsible department groups, live frozen resource counters, and stale-Production checks that write generated drafts strictly to Development.

### `Total 118 Files changed and updated in v3.8`

---

## 🔹 `v3.7` — 16 December 2026 *(Bugs & Fixes)*

This release adds AutoGen pre-run class verification locks and per-staff workload overrides, upgrades exports with portrait PDFs and *All Faculty Matrix*, introduces one-click Auto-Substitution syncing, TTC Auto-Suggest, Campus Pulse, Defaulter Warnings, and Retroactive OD/Medical credit (`TR-RETRO-xxxxxx`), redesigns Teacher Approvals and Subject Coverage modals, and wires Exam Hall Shifts, `.ics` exports, and real Google Drive log archival following `v3.6`.

### **Timetable AutoGen, Rule Book & Matrix**
- **AutoGen Pre-Run Verification & Reference Locks**: Added a pre-run verification popup (`GET /api/autogen/reference-classes`) to mark classes as *Generate*, *Fixed / Reference* (hard-locking rooms, faculty, and weekly loads regardless of `GEN-6`), or *Ignore*.
- **Per-Staff Workload Overrides**: Added a *Staff Workloads* sub-tab under *Department Designation Workload Policy* (`GET/PUT /api/workload-policy/:deptId/staff`) overriding designation defaults across AutoGen, Workload, and slot checks.
- **Subject Coverage Modal & Matrix Polish**: Redesigned `#subject-coverage-slot-modal` with Weft coverage cards and `spanTimeFor` ranges, added green `SearchableDropdown`s to `#slot-modal`, fixed `#room-picker-modal-backdrop` `z-index`, removed `tt-overlay-bar` and green tab fallbacks, and moved Production *Subjects* above *HIS-4* commits.
- **Personal `.ics` Export & `MxmReadOnly` Spacing**: Added Settings-gated `GET /api/timetable/personal-ics` (`modelPersonalIcsExport: false` default) with *Export Calendar (.ics)* buttons in Student/Teacher, and added `mxmReadOnly.shared.js` toolbar spacing.

### **Export Pipeline, Portrait PDFs & `All Faculty Matrix`**
- **Export Spacing, Portrait PDFs & Track-ID Fix**: Fixed `TR-EXP-AUTHZ` collisions (`POST /api/export/cache/:trackId`), forced A4 portrait PDFs with clean row spacing, unbolded 12 pt hall labels (`· LH-36`), hoisted `sharedMeta` (`50,000`-key `inputGuard` limit) to fix `INPUT_REJECTED`, and fixed `.page-hd` dropdown clipping.
- **`All Faculty Matrix` & Real Legacy Downloads**: Added Card 6 (**All Faculty Matrix**) across Export and Timetable Export Centers (`GET /api/export/all-faculty-matrix`), and upgraded `GET /api/export/download/:trackId` to real ExcelJS `.xlsx` and PDFKit portrait `.pdf` files using `SystemSettings` institution names.

### **Controller, Substitutions & Retroactive OD Credit**
- **Auto-Substitution Drawer & Matrix Sync**: Added `#m-auto-sub-drawer` on Controller (`GET /api/substitution/leave-plan/:leaveId`, `POST /api/substitution/leave-request-batch`), auto-syncing accepted substitutions across `MxmDay`, `ClassSession`, and effective caches.
- **TTC Auto-Suggest & Smart-Board Banners**: Added `GET /api/substitution/auto-suggest` and *Auto-Suggest Best* in MxM (excluding HODs/Principal/Sudo/busy staff and ranking by junior role and lower load), plus live `board_live_banner` Smart-Board pushes on substitutions and hall shifts.
- **Campus Pulse, Defaulter Warnings & `stx-drawer`**: Added `#campus-pulse-card` (`GET /api/controller/campus-pulse`), *Send Warning Batch* (`POST /api/controller/defaulters/warn-batch`), and replaced Controller's student record modal with Admin's `stx-drawer` profile drawer.
- **Retroactive OD / Medical Claims (`TR-RETRO-xxxxxx`)**: Added `OdRetroClaim`, `odRetroCreditService.js`, and `/api/od/retro-claims` for Student self-service and Controller bulk/queue claims with dry-run previews, atomic `AB` → `P` conversion, and `computeStudentAttendance()` sync on standard ODs.

### **Teacher, Rooms, Student & Reliability Fixes**
- **Teacher Approvals Redesign & Take Attendance Fix**: Redesigned `#pg-approvals` into a Muster-green master-detail workspace with `J/K/A/R/X` keyboard triage and sticky inspector, and reset `#pg-att .mt` in `teacher.attendance.css` to fix the `mxm.css` layout collision.
- **Exam Hall Shifts, Attendance Buffers & Dept Filters**: Wired Facilities Hub *Exam Hall Shifts* (`/api/hall-shifts`), surfaced `canMiss` / `need` buffers in Student Dashboard/Attendance, and filtered supportive departments out of Admin Students dropdowns.
- **Drive Archival, Backup, Router & Quiet-Hours Fixes**: Replaced `driveSync.js` with real Google Drive API v3 uploads (aborting `actionLogArchive.js` on failure), fixed `backupRestoreService.js` local download fallbacks, fixed async `window.confirm` in `router.shared.js`, wired institution timezone quiet hours, and removed raw `alert()` fallbacks.

### `Total 81 Files changed and updated in v3.7`

---

## 🔹 `v3.6` — 16 December 2026 *(MxM & Export Portal)*

This release expands Manage × Matrix (`MxM`) with Faculty and Room calendars and Production-only locking, introduces an 8-character one-time code Export Authorization pipeline with email attachment delivery and Export Center botanical redesign, rolls out universal `MusterSkeleton` shimmer loaders across all portals, and connects Teacher *My Schedule* directly to published `MxM` faculty feeds following `v3.5`.

### **Manage × Matrix (`MxM`)**
- **Two-Level Domain & Sub-View Navigation**: Added `Classes | Faculty | Rooms` domain pills with contextual capsule sub-toggles (`Class Cards | Month Board`, `Faculty Cards | Sub & Leave Radar`, `Room Utilization Cards`), deep-link URLs for faculty and room calendars, and `tt-hub-pill-glider` transitions on `Month | Week | Day` views.
- **Faculty & Room Calendars, Radar & Leave Markers**: Added faculty and room monthly/weekly/daily schedules, a department-wide *Sub & Leave Radar*, `All | Halls | Labs` room utilization heatmaps, and live approved-leave and substitution markers (`ON LEAVE`, `sub`, `cancel`) across `mxmService.js` and `timetableMxm.module.js`.
- **Production Lock, Inline Button States & Layout Polish**: Locked `MxM` strictly to Production mode, replaced async `dbToast` alerts with inline `runBtnWork()` button-text states (*Auto Filling… → Ready*, *Saving… → Saved*, *Published*), tightened `.mt-week-grid` tag wrapping, and aligned skeletons and supportive-department notes.

### **Export Authorization, Mailer & Export Center**
- **One-Time Code Export Handshake (`TR-EXP-XXXXXX`)**: Routed all portal exports through `POST /api/export/request` and `/export/authorize` (`MusterExport`), generating unified `TR-EXP-XXXXXX` track IDs (mirrored to `TimetableExport`) and SHA-256 single-use 8-character codes with `15 MB` payload support on `/api/export/request`.
- **Strict Role Enforcement & Restriction Lockout**: Blocked students (`403 NO_STUDENT_EXPORT`), scoped Super Admin, TTC, Controller/Principal, Class Advisor, and Teacher download rights via `exportAuthorizationService.js`, and automatically restricted accounts (`status: 'restricted'`, session revocation, `EXPORT_ACCESS_DENIED_RESTRICTED` audit log, and forced sign-out) on unauthorized or tampered attempts.
- **5-Second Authorize Flow & Email Attachment Delivery**: Added inline button phase spinners (`Preparing…` → `Creating…` → `Redirecting…`), a 4-step `/export/authorize` verification screen with `tmp/exports/` caching, and `sendGenericMail` attachment support (`multipart/mixed` Gmail API and SMTP fallback).
- **Export Center v4 Redesign & Filter Fixes**: Applied the botanical green `export.css` redesign, wired `SearchableDropdown` across Timetable Export Center and Export filter/config selectors, expanded `ExportHistory` section/batch field limits for bulk exports, and fixed `/api/export/{dashboard,history,preview}` metrics and `'all'` filters.

### **Universal Skeletons, Teacher & Timetable Cleanup**
- **Global `.ui-skeleton` & `MusterSkeleton` Rollout**: Added shimmer CSS primitives in `base.css` and `window.MusterSkeleton` builders in `toast.js`, replacing static loading text across Admin, Control, Controller, Bulk, Export, Logs, Rooms, Settings, Student, Notifications, Guard, and Timetable modals/pages.
- **Teacher `My Schedule` MxM Sync & Free-Slot Finder**: Connected Teacher `Week` and `Day` *My Schedule* and substitute duties to `/api/mxm/published/faculty/{week,day}` with live attendance links, tightened leave date validation and 14-day previews, and redesigned the *Faculty Free-Slot Finder* modal with department/search filters and skeletons.
- **Timetable Cleanup & Workload Chip Polish**: Removed the retired *Attendance Insights* (`/timetable/attendance`) tab and route while preserving Matrix live attendance overlays, displayed `displayName` in single-faculty Workload headings, and improved `.wl-hover-chip` subject/room matching.

### `Total 79 Files changed and updated in v3.6`

---

## 🔹 `v3.5` — 15 December 2026 *(Weft Timetable & Portal Improvements)*

This release introduces the dual-tone Weft Timetable redesign, the Manage × Matrix (`MxM`) daily override workspace, a top-level 149-rule Timetable Rule Book with editable Bell Timing Sets, any-user Shared Timetables (`/timetable/share`), the 5-card Timetable Export Center with `TEMPLATE.xlsx`-matched Class/Faculty/Room/Batch/Department Excel and 1-entity-per-page PDF exports (`TR-EPTT-XXXX`), the Conflict & Verification Center, Post-AutoGen audit and clash repair, the Controller v4 light-only Muster redesign with role-adaptive capabilities and universal skeletons, a Muster-green Admin Dashboard and Smart Board kiosk redesign with 6-digit login and live attendance feeds, Teacher `displayName` and college header logo upload, Student and Teacher portal/profile upgrades, and hardened maintenance and modal controls following `v3.4`.

### **Controller v4 (HOD, Acting HOD & Principal Hub)**
- **Server Capabilities & Security Hardening**: Added `middleware/controllerCapabilities.js` (`buildControllerCapabilities`, `requireCan`) returned by `/api/controller/init` and enforced on unlock approve/reject (HOD-only), fixed Acting HOD department resolution in `middleware/hodAuth.js`, removed the dead `?as=hod&dept=X` branch in `middleware/scope.js`, added `controllerNoticeLimiter` to `/broadcast`, `/defaulters/meet`, `/sessions/:id/nudge`, and `/sessions/generate`, added `logAction` audit trails to session generation, session notes, and CSV exports, guarded `POST /leaves/approve` and `POST /leaves/reject` against duplicate decisions, and capped unbounded export/alert queries.
- **Role-Adaptive Access & Light-Only Muster Theme**: Added `public/js/pages/controller.access.js` (`CtrlAccess` with fail-closed gating, `data-can`/`data-role-only`, role chip, and `#main-content`-mounted Acting HOD banner), migrated `controller.css` and `controller.theme.css` to a light-only Muster token palette with smooth animations, responsive tables, and print styles, and added `public/js/pages/controller.enhancements.js` (`CtrlHttp` with `AbortController` and GET deduplication, `CtrlSSEGuard`, `CtrlSavedViews`, and Entity 360 helpers with `openClassDrawer` fallback).
- **Tab Routing, Skeletons & UI Fixes**: Replaced heuristic tab matching with an explicit 22-entry `CTRL_TAB_MAP` fixing blank sub-tabs and nested pill states, split `#pg-broadcast` into *Compose* and *History* panels, fixed `#tab-dash-alerts` refresh (`loadLiveAlerts`), synced Attendance Reports default tab state, wired XSS-safe DOM-only `CtrlSkeleton` sage shimmers across all Controller tabs, fixed dialog accessibility (`bindDialog`), `type="button"` on 148 buttons, IST topbar date, escaped department options, Principal read-only unlock state, `MusterNotifications` (`pg-notifications` + bell badge), HOD *My Leave* shortcut (`/teacher#leaves`), and `>` command palette actions.

### **Timetable Weft Redesign, Matrix & MxM**
- **Weft Dual-Tone Theme & Splash Loader**: Redesigned Timetable stylesheets around the dual-tone Weft Navy and Coral-Orange palette (`timetable.weft.css`) with an animated `#wm-loader` weave transition (`ttLoader.shared.js`) and scoped layout spacing so Workload, Rooms, and Export views retain clean sidebar alignment.
- **Manage × Matrix (`MxM`) Daily Overrides**: Added `/timetable/manage-matrix` (alias `/timetable/mxm`) below Timetable Matrix for month, week, and day schedule adjustments, layering Exams, College Days/half-days, Saturday Mode 1/Mode 2 day orders, substitution assignments (with `mxm_substitution` alerts to original and substitute staff), Month Weaving guards, 14-color Week view styling, `SearchableDropdown` modals, Day view shift controls, CSS hover tooltips, `Active Schedule` / `Upcoming Schedule` notice labels, and *Auto-Fill / Save Draft / Save & Publish* workflows.
- **Timetable Matrix (`TT new`), Track-ID URLs & Overview Removal**: Rebuilt the Matrix grid and tab strip with track-ID deep links (`/timetable/grid/TR-WKSP-XXXX/TR-DDTT-XXXX?env=dev`), non-draggable locked *Workspaces Hub* tab, Chrome-style tab right-click *Split View* and *Close* actions, `14`-tone one-subject-one-color highlighting across grid and tray, tray drag-and-drop fixes, adjacent single-to-double merge prompts, Default Workspace draft preservation on Production deploy, and full removal of the legacy *Department Overview* tab.
- **30-Minute Version History & 20-Day TTL**: Switched Matrix version snapshots to 30-minute buckets with automatic 20-day expiration (`expiresAt`) unless permanently saved, per-owner version delete permissions, expanded action tracking (slot moves, swaps, pins, comments, AutoGen events), and consolidated version history into the slide-over *Workspace Details* drawer (`Details | History | Versions`).

### **Timetable Rule Book, Timing Sets & AutoGen**
- **Top-Level Timetable Rule Book (`/timetable/rulebook`)**: Promoted the Rule Book to a dedicated portal page covering 15 chapters and 149 rules (15 locked invariants, 134 toggleables, and 13 symmetrically coupled rule groups) restricted to TTC, Department HOD, and Sudo Admin, with Undo/Save/History controls, cross-tab `BroadcastChannel` sync, clickable canonical Rule ID links across Timetable pages/modals/toasts with orange focus flash highlights, and backend rule enforcement across Matrix, Submit, Workload, Attendance, Archive, Reminders, and AutoGen.
- **Editable Bell Timing Sets & Migrated Workload Policy**: Added database-backed institutional Bell Timing Sets (`PUT /api/timetable/rulebook/timing-sets`) that dynamically recalculate allowed labs, doubles, lunch windows, and year mappings system-wide, and migrated *Designation Workload Policy* (with seniority `rank` support) into the Rule Book page.
- **Post-AutoGen Audit & Clash Verification Flow**: Added `postAutogenAudit.js` to detect and repair adjacent/gap-1 same-subject singles and repeated Period 1 assignments, enforced strict home-hall theory locks (`HALL-6`) and valid ObjectId `combinedGroupId` generation, unified live `WorkspaceClassDraft` conflict parity (`L0`/`L1`/`L2`), and rebuilt AutoGen Step 3 *Choose* with `200`-dot fill progress, *Clash Fix Tester*, *Proceed / Proceed All*, and *Edit In Matrix*.

### **Timetable Dashboard, Approvals, Sharing & Exports**
- **Timetable Operations Dashboard (`/timetable/dashboard`)**: Rebuilt Production (*Today on the loom* swimlanes, draggable time thread scrubber, *Needs you*, *Rooms right now*, *Away today*, interactive *Calendar*) and Development (*Class weave*, *Clashes to resolve*, *Faculty load*, *Auto Gen*, *Approvals & history*) views with outer topbar status (`Draft, unpublished` / `Live timetable`) and department/search filters, `Ctrl+K` command palette, direct tab navigation (routing *Classes* to `grid` without drawer popups), and combined-class clash exemptions.
- **Conflict & Verification Center & Publish Modal**: Added the redesigned `/timetable/approvals` center (*Pushes*, *Clashes*, *History*, 13 inspection/action modals, and interactive clash inspect/apply fixes via `workspaceClashUi.js`), rebuilt the 2-column *Push Drafts to Production* modal (`N of 9 passed` readiness checks and *Suggest clash fixes*), enforced owning-department-only HOD approvals, and fixed `keepAliveTimeout` POST drops.
- **Any-User Timetable Sharing (`/timetable/share`)**: Added dedicated `/timetable/share` pages and App Hub *Shared Timetables* access using per-user `shareCode` links and Copy Link controls, live WebSocket-synced slot comments, and strict `share:edit` route scoping limiting external editors to Matrix and Profile views only.
- **5-Card Export Center, Dual-Set Faculty/Room & Executive Exports (`TR-EPTT-XXXX`)**: Rebuilt `/timetable` and `/export/timetable` around 5 cards (*Class Timetable Exporter*, *Faculty Work Matrix*, *Room Utilization*, *Batch Timetable Exporter*, *Department Matrix*) with Production/Development switching, styled `TR-EPTT-XXXX` history tables, local `/vendor/` Excel/PDF bundles, `100,000`-slot bulk limits, and 1-entity-per-page A4 PDFs; added 9-period Dual-Set (`Set 1` Years I & IV / `Set 2` Years II & III) Faculty and Room Utilization sheets with live load/utilization Excel formulas plus multi-tab/stacked Block, Batch, and Department (*Faculty Workload Overview* + *All Faculty Matrix*) workbooks; and matched `TEMPLATE.xlsx` parity with abbreviated faculty designations (`AP`, `ASP`, `Prof.`), `13.5 pt` bold subjects / `12 pt` faculty text, unclipped footers, intact borders, college header logos, `principalName` signatures, blended Theory+Lab cell merges (fixing standalone Theory false positives), and section-accurate slot fetching without span-continuation duplicates.
- **Weft Faculty Workload & Room Matrices**: Updated Faculty Workload with a 2-row Weft toolbar, segmented *Theory / Lab* tick bars with shortfall markers and hover tooltips, and a 14-color Faculty Weekly Schedule matrix featuring clickable/hoverable *Subjects* and *Sections & Rooms* chips scoped to the caller's department; and added a *Utilization View | Room Matrices* toggle in Room Allocations.

### **Admin Dashboard, Teacher & Student Portals**
- **Admin Dashboard Redesign (`/admin/dashboard`)**: Rebuilt the Admin Dashboard with a Muster-green roll-call hero, 6-tile quick dock, 4 KPI cards, Attendance chart/table, *Needs attention* inbox, `<75%` Defaulters breakdown, *Notify Teachers* action, `Ctrl+K` palette, and `/api/dashboard/muster` aggregation excluding non-programme service departments.
- **Teacher Display Name & College Header Logo**: Added editable `displayName` (`Mr./Mrs./Ms. Name AP CSE`, auto-filled from name, abbreviated designation, and department with adjustable salutation) in Admin Add/Edit Teacher records, and added a College Header Logo Banner uploader in `/settings/institution` (persisted up to 900 KB via `/api/settings/public`) for Executive export headers.
- **Admin Classes, Roster & Skeleton Loaders**: Fixed the `"8 Total Classes"` empty-list race condition, `roster=1` query coercion on student fetches, and live `/assignments` refresh in the Class modal (synced with Stage 2 deploy assignments), and added unified `.ui-skeleton` shimmer loaders across Admin and Teacher portal tabs.
- **Profile Redesign, Landing Preferences & 4-Year Eligibility**: Fixed the `pageRights.filter` profile crash, redesigned Teacher and Student Profile pages with login history stats and shimmer skeletons, added staff `defaultLandingPage` and sidebar `profileShortcut` preferences, and added `Year I–IV` attendance eligibility breakdowns in `/api/student/me`.
- **Teacher Upcoming Period Hero & Student/Advisor Timetables (`MxmReadOnly`)**: Restricted Teacher's Muster-green upcoming period banner to within 15 minutes before class starts; set Student *Weekly Matrix* as default view (hiding day pills, widening Month layout, and adding `MxmReadOnly` fallback); embedded read-only published *Month | Week | Day* views (`MxmReadOnly`) in Student `/student/timetable` and Teacher Class Advisor *Class Timetable* (`/teacher/class-timetable`, with institutional admin access); and fixed `todayPlan.js` timing set/lab-span handling, IST self-absent dates, and `TR-LEV-XXXXXX` leave track IDs.

### **Smart Boards, Maintenance & Core UI**
- **Smart Board Kiosk Redesign, 6-Digit Login & Resolver Fixes**: Redesigned the Smart Board kiosk (`board.html`, `board.css`, `board.page.js`) with a dual-tone Muster green layout, all-day ambient motion, bundled `muster-logo.png` and `weft-logo.png` assets, `Awaiting` self-registration (`TR-BOD-XXX`), 6-digit numeric login codes (replacing 64-character API keys, plus 10-minute temporary codes), dark-mode `.btn-out` contrast, poll rate-limiter tuning, weekday `dayFull` slicing, `MxmDay` production override priority in `timetableResolver.js`, and server/WS startup fixes (`requireRole` and `authenticatedBoard.roomId`).
- **Smart Board Live Attendance, Countdown & Offline Standby**: Added `X / Y Marked` live progress bars and a 60-entry check-in feed, period countdowns with 5-minute *Next Up Soon* previews and optional audio chimes, inline substitution and room-change banners, shared-room multi-class resolution, scheduled low-power standby (tap-to-wake for 15 min) with anti-burn-in pixel shift, offline `localStorage` caching (`Offline · Cached`), and `Ends in MM:SS` broadcast countdowns.
- **Teacher QR-to-Board, Rooms Live Wall & Kiosk Settings**: Added QR start *Push to Board* vs *Phone Only* prompts, mid-session *Push to Board* / *On Board ✓* toggles, *Wake Up Board*, 6-digit `pair-by-code`, and one-tap *Board Notice* alerts in Teacher; added *Live Wall / Table View* with 5-minute offline alerts, *Awaiting Approval* / *Disconnect*, bulk *Resync All* / *Reload All*, and building/room-scoped *Broadcast Notice* in Rooms; and added the *Smart Board Kiosk Policy* card in Settings.
- **Maintenance Pre-Check, Auto-Expiry & Stop/Cancel Controls**: Added fast `POST /api/auth/maintenance-check` pre-auth gating on Sign In for instant `/maintenance` redirects, fixed timetable maintenance windows sticking on `"Extending…"` past `endTime` / `08:15` cutoff, granted window Timetable Coordinators and Super Admins access, and added *Stop Maintenance* and *Cancel Window* controls in Timetable and Control.
- **Stacked `dbToast` Queue & Modal Close Highlight**: Rewrote `toast.js` as a stacked queue (up to 4 visible cards with hover pause/resume and legacy alias cleanup), and replaced modal backdrop-click shaking with a 1-second green-to-red `.modal-close` pulse highlight across protected modals and popups.

### `Total 219 Files changed and updated in v3.5`

---

## 🔹 `v3.4` — 09 December 2026 *(AutoGen Engine & Portal Polish)*

This update upgrades Timetable AutoGen with primary classrooms, strict department staff locks, a multi-tier clash resolver, a redesigned Rule Book, 5-minute search, and `TR-TTAG` track IDs, redesigns Timetable Dashboard (`Desk`/`Brief`/`Floor`) and Faculty Workload with a unified Slot Hover Inspector, makes Room Allocations read-only, adds Workspace *Clear All* and pre-HOD *Subjects Manager* edits, completes button/toast standardization, and hardens MongoDB/Mongoose stability following `v3.3`.

### **Timetable AutoGen Engine & Studio**
- **Primary Classrooms & Department Staff Locks**: Added 1-to-1 primary classroom setup (`POST /api/autogen/primary-rooms`) with room-isolation locks in `solver.js` and restricted teacher selection strictly to the subject's department.
- **Batch Solver & Preflight Warnings**: Fixed Year/Semester normalization (`"II Year"` to `"II"`) in `snapshot.js`, hoisted batch-wide teacher load tracking, exempted isolated 3-period labs under `maxInRow: 2`, implemented cross-class `combinedGroups`, and added upfront classroom capacity checks in `certify.js`.
- **5-Minute Search, `TIM-10` Rule & Short Names**: Scaled `runner.js` up to 5-minute (`200` restart) runs with top-32 candidate retention and live unplaced telemetry, added rule `TIM-10` (`slotsMax`-bounded fill), and displayed subject `shortName`/`shortForm` inside generated slot cards.
- **Read-Only Matrix, *Best* Option & Track IDs**: Added 9-period `Day / Time` option matrices with automatic *Best* badges, horizontal class selector bar, sequential `?runId=TR-TTAG-XXXX` and `TR-AGOP-XXXXX` URLs across page refreshes, and `Mode 2` Saturday 6-day support.
- **Multi-Tier Clash Resolver & Direct Workspace Save**: Added `POST /api/autogen/runs/:runId/resolve-clashes` (`move`, `swap`, free `room`, and same-dept `restaff`) with *Test run to fix clashes* preview/apply, blocked same-day/adjacent Theory `single` + `double` clashes in `clashResolver.js` and `solver.js`, and added `confirmStale` saving directly into the run's selected workspace draft alongside scrollable unplaced error recovery.
- **AutoGen Rule Book Workbench Redesign**: Redesigned the *Rule book* into a wider two-column workbench with horizontal category filter pills, scroll preservation, a forest-green inspector header, *Prev / Next* navigation, and inline optional-rule switches.

### **Timetable Dashboard, Workload, Rooms & Workspaces**
- **Timetable Dashboard Redesign (`Desk`, `Brief`, `Floor`)**: Rebuilt the Dashboard tabs with live coral `now` class timelines in *Desk*, dark period hero stats in *Brief*, and interactive hall tiles plus a draggable `Time` thread scrubber in *Floor*.
- **Workspaces Hub & Workspace *Clear All***: Embedded Workspaces Hub inside `Timetable Matrix → Select Class` (with *Live Production Timetables* in Production mode), added `POST /workspaces/:id/clear-all` (`Clear All`), and fixed `409` *Clear Draft* conflicts, tab-state length validation, coordinator dept resolution, drag mode sync, and combined double preservation.
- **Distinct Matrix Palettes & Unified Slot Hover Card**: Expanded main Matrix (`12` tones) and AutoGen (`10` colors) subject palettes to prevent color collisions, and added the floating `TTSlotHover` inspector card (`base.css`, `teacherTimetable.module.js`) displaying full subject, faculty, venue, class, and alert details across all timetable grids.
- **Faculty Workload & Schedule Redesign**: Rebuilt *Workload distribution* and *Weekly schedule* (`timetableWorkload.module.js`) with a sliding tab glider, 3-tier *Total / Theory / Lab* range bars, inline course breakdowns, top-bar faculty filter, hover-to-highlight matrix slots, highlighted class badges (`.faculty-slot-cls`), removed `#tt-workspace-draft-banner`, TTC/HoD *Settings* tab (`PUT /api/workload-policy/:deptId`), and removed *Subjects and ratio*.
- **Read-Only Room Allocations & Free Slots Removal**: Switched *Room Allocations* (`TeacherTimetable.renderRoomMatrixHtml`) to a strictly read-only matrix with deepened green headers and a top-bar selector, and removed *Free Slots Finder* completely (`timetable.html`, `route.shared.js`, `ttViews.css`, `sidebar-baseline.json`).

### **Manage, Admin, Rooms & Core Stability**
- **Pre-HOD Edits in Subjects Manager**: Enabled `PUT /api/semester-sets/:id` edits during *Draft* and *Submitted* stages before HOD approval alongside per-row *Edit* modals, combined-class chips, and *Edit set* regulation controls (`?v=3.3.0-sm4`).
- **Rooms Block Creation & API JSON Headers**: Auto-set `Content-Type: application/json` for stringified JSON payloads in `api()`, switched `rooms.page.js` calls to `throwOnError: true`, and removed the unsupported `Archived` block status option.
- **Teacher Duplicate Email & Modal Dropdown Fixes**: Added duplicate email checks in `POST /api/teachers` with real server toast feedback in Admin, and switched in-modal `SearchableDropdown` menus to bounded fixed overlays so options never clip.
- **Button States, Toast Cleanup & DB Hardening**: Made `withBtn` inline errors opt-in, added global `.is-done`/`.is-error` styles in `base.css`, finished portal-wide busy/done and `dbToast` standardization, added idle TLS socket recycling (`maxIdleTimeMS: 60000`) and transient `ECONNRESET` `503` handling, and replaced all remaining `{ new: true }` Mongoose options with `{ returnDocument: 'after' }`.

### `Total 94 Files changed and updated in v3.4`

---

## 🔹 `v3.3` — 08 December 2026 *(Portal Upgrades)*

This update introduces redesigned Control Data & Safety and Overview workspaces, an in-app Google Drive Manager, Timetable Workspaces Hub and AutoGen studio upgrades, Manage Years and Subjects Manager redesigns, unified button progress states across portals, and routing/runtime fixes following `v3.2`.

### **Control Portal Redesign & Google Drive Manager**
- **Control System Overview Redesign**: Rebuilt `#pg-overview` with an online status hero banner, five stat tiles, side-by-side recent error and storage cards, collections grid, and dark terminal log viewer.
- **Control Data & Safety Hub**: Consolidated separate *Backup*, *Recycle Bin*, and *Data Management* pages into a 5-tab *Data & Safety* hub (*Overview*, *Backups*, *Recover*, *Export*, *Clean up*) with sub-tab URL sync.
- **Automated Backups, Restore Verification & Job**: Added live 5-step backup progress polling, temporary-DB restore testing, a daily scheduled backup job (`systemBackup.js`), and `'Data & Safety'`/`'Grievances'` settings validation enums.
- **Risk Ladder Clean Up & Safety Confirmations**: Redesigned *Clean up* with Level 1–3 risk cards, cache breakdown, *In the Recycle Bin* quick-jump counter, safety-backup + typed-phrase delete modal, and `CLASS` / `Restore class` labels in *Recover*.
- **Broadcast Composer, Live Preview & Audience Reach**: Redesigned Control *Broadcasts* with an On-Air retract banner, 3×2 kind cards, live MongoDB role-reach pills (`/api/system/broadcast/audience`), 4-surface preview, Fine-tune drawer, and searchable History table.
- **In-App Google Drive & Storage Manager**: Added a Sudo-only *Drive & Storage* tab (`driveManager.js`, `/api/drive`, `control.drive.js`) with quota meters, explorer breadcrumbs, file/folder CRUD, and DB-backed runtime folder assignments with `.env` fallback.
- **Maintenance Schedule Toggle & Active Logo Sync**: Copied the animated Grid/List pill switcher onto *Schedule slots* (`Week | List`) and dynamically switched browser favicons, sidebar marks, Sign In logos, and `/maintenance` branding to `MusterMaintenance.png` while maintenance is active.
- **Mongoose Deprecation Cleanup**: Replaced `{ new: true }` with `{ returnDocument: 'after' }` in `driveManager.js` `findOneAndUpdate` calls to eliminate Mongoose warnings.

### **Timetable Workspaces, AutoGen & Subjects**
- **Default Workspace Card in Workspaces Hub**: Replaced the separate *Development · main drafts* card with a unified **Default Workspace** card (`TR-WKSP-XXXX`) featuring class/edited counters, version history, and `"default workspace"`/`"main drafts"` search support.
- **Workspace Hub Redesign, Filters & `DELETE` Cascade**: Added *Academic Year* auto-fetch (`/year/current`) on *New workspace*, batch class-picker cards, animated pill filter glider, vertical 3-dot card menus (`more-vertical`), shimmer skeletons, `Dev`-only mode gating, and cascading `DELETE /workspaces/:id`.
- **Workspaces Hub Inside Timetable Matrix**: Embedded **Workspaces Hub** directly inside `Timetable Matrix → Select Class` (with a batch-grouped **Live Production Timetables** view in Production mode) and removed *Workspaces Hub* from the sidebar.
- **AutoGen Studio & Matrix Toolbar Redesign**: Rebuilt AutoGen into a `Studio | Runs` workspace (`1 Set up` → `2 Generate` → `3 Choose` stepper, live fill grid, option diff view, and 12 inline edge states) and redesigned the Matrix editor toolbar with grouped `.tt-tb-seg` pills.
- **Timetable Subjects Grid View & Modal Parity**: Added Admin-style Grid/List view switching and replaced the Timetable *Add/Edit Subject* modal with Admin's 2-column live preview layout (`#tt-subject-modal`).
- **Timetable Notifications & Legacy Bell Removal**: Integrated shared `MusterNotifications`, the topbar bell badge, and the sidebar profile-menu *Notifications* entry onto `/timetable`, and removed the legacy `timetableNotif` popover and CSS.
- **Boot Latency & Sidebar GPU Polish**: Eliminated startup API waterfalls, deduplicated `master-data`/`resolveCallerContext`/`devDrafts` queries, matched Admin's `#page-loader`, GPU-composited sidebar transitions, fixed strip scroll stutter, and deferred scratchpad fetches.
- **Slot Modal Close & Sticky Dropdown Gap Fixes**: Fixed `#slot-modal` `×`/`Cancel` close handlers receiving click events instead of IDs, and eliminated the top peek-through gap above sticky `.tt-searchable-group-header` headers.

### **Manage Portal (Years, Regulations & Subjects Manager)**
- **Years Tab & Curriculum Regulations Redesign**: Redesigned *Manage → Years* with a current-year hero card, 4-column `Year I–IV` progress-segment batch cards, uppercase Regulations and Academic Years tables, and redesigned Year and Regulation stepper modals.
- **Subjects Manager Layout Redesign**: Ported *Subjects Manager* (`#pg-subjects`) with custom filter-ribbon pills, empty/active set cards, 4-step workflow bar, 8-column subject tables, redesigned modals, and shimmer skeletons.
- **Dropdown Year–Semester Sync & `Year I–IV` Badges**: Synchronized *Year → Semester* dropdowns across the filter ribbon, *New set*, and *Clone set* modals (`I–II` through `VII–VIII`), and tagged batch options with green `Year I–IV` pills.
- **Catalog Subject Picker, Bulk Add All & `TR-SUBS` IDs**: Upgraded *Add Subject to Set* with searchable course-code pills and a bulk *Add All* card-selection tab, and standardized semester-set track IDs to `TR-SUBS-XXXX`.
- **Native Select Overlap Fix**: Hid underlying `<select>` elements (`visibility: hidden`, zeroed min dimensions) inside `SearchableDropdown` and *Subjects Manager* so clicking batch labels never opens native menus over custom dropdowns.
- **2025 Regulation CSE & Math Subject Seeders**: Added new 2025 Regulation Computer Science and Mathematics subjects to `scripts/start.js` seeding and added `scripts/add-cse-math-subjects.js`.

### **Core UI, Feedback States, Routing & Security**
- **Unified Button Spinner States & Error Toasts**: Upgraded `btnState.js` (`withBtn`, `.db-spin`, delayed `onDone`), loaded `btnState.js` and `toast.js` across all 17 HTML portals, and standardized inline busy/done buttons and red `dbToast` error alerts across portals and modules.
- **Readable Role Labels in Notifications**: Mapped internal role keys (`secondaryHod`, `ttCoordinator`, etc.) to human-readable role titles in `roleAssign.js` and `notifications.page.js`.
- **Forced Password Change Button Sync**: Updated `forceChangePw.js` to show inline `.db-spin` busy (`Updating Password…`) and `Updated Password` done states cleanly before sign-out redirect.
- **Clean URL `/class` Navigation Fix**: Fixed `/admin/class/<dept>` deep links leaving the Dashboard active while async department-code resolution ran in `admin.routes.js`.
- **WebSocket `DEP0169` Deprecation Fix**: Replaced deprecated `url.parse()` calls with standard `new URL(...)` parsing in `board.socket.js` and `timetable.socket.js`.

### `Total 119 Files changed and updated in v3.3`

---

## 🔹 `v3.2` — 06 December 2026 *(Control Portal Updates)*

### **Maintenance Mode Redesign**
- **5-Phase Maintenance Engine**: Rebuilt Maintenance Mode around *Heads-up*, *Freeze*, *Sign-out*, *Maintenance*, and *Running late* phases with automatic *Back online* recovery.
- **Special Access Exemptions**: Added *Special Access* exemptions allowing up to five selected staff members alongside Sudo Admins during maintenance.
- **Sudo-Only Maintenance Control**: Tightened access resolution (`resolveAccess.js`) so only Sudo Admins can start, schedule, or manage maintenance windows.
- **Dynamic 503 Retry Headers**: Returned HTTP `503` responses with dynamic `Retry-After` headers for requests blocked during maintenance.
- **Freeze-Window Session Guard**: Enforced `MAINT_FREEZE` rules so active attendance sessions can finish while new session starts are blocked.
- **Sign-Out Session Auto-Close**: Automated saving and closing of remaining open Quick Pass, Scan Live, and Rep Share sessions at maintenance sign-out.
- **3-State Public Splash Page**: Redesigned `/maintenance` into a split-screen splash (*Closing*, *Scheduled*, *Running late*) with live countdowns and auto-redirect.
- **Portal Banners & Sign-In Sync**: Added sticky heads-up, freeze, and *Special Access* portal banners with a *Who else?* viewer and synced active notices on Sign In.
- **Non-Dismissible Modal Close Lock**: Updated `popup.js` to hide the `×` close button on non-dismissible blocking modals such as emergency and maintenance lockouts.

### **Unified Broadcast System**
- **5 Canonical Broadcast Types**: Rebuilt broadcasts around five canonical types (`alert` with optional `emergency`, `circular`, `announcement`, `reminder`, and `update`).
- **Priority Tiers & Length Limit**: Standardized `IMP`, `NORMAL`, and `NEW` priority tiers and enforced a consistent 2,000-character limit across schemas and models.
- **Permanent Circulars Archive**: Added a permanent *Circulars* archive tab in Notifications excluded from the 90-day inbox cleanup job.
- **Unified `base.css` Styling**: Consolidated all broadcast banner, timed-popup, card, chip, and Smart Board bar styles into shared `base.css`.
- **Header-Safe Banner Placement**: Moved portal top banners inside the main vertical column below the top bar so they never overlap the open or collapsed sidebar.
- **Sign-In Filter & Alert Acknowledgment**: Filtered staff-only and internal notices off public Sign In banners and required explicit acknowledgment on urgent alerts.
- **Controller Broadcast Delivery**: Wired the Controller broadcast drawer to send real scoped inbox notifications and live WebSocket alerts.
- **Role-Scoped Broadcast Limits**: Restricted `emergency` broadcasts to Principals and Sudo Admins, and scoped HOD broadcasts to their own department and Smart Boards.
- **Smart Board Broadcast Ticker**: Added a live `.kiosk-broadcast-bar` notice ticker to Smart Board screens with socket push updates.
- **Automated Broadcast Triggers**: Added automatic broadcast announcements for timetable updates, 30-minute maintenance warnings, and timetable go-live dates.

### **Real-Time Settings & Configure**
- **Instant Multi-Tab Sync**: Added live `settingsVersion` tracking, socket pushes, cross-tab sync, and `Guard.refreshSettings()` so updates apply without reload.
- **Version Poll Rate Limiter**: Added `settingsVersionLimiter` (600 req/min) to handle live campus client settings-version polling.
- **Settings Renamed to Configure**: Renamed *Settings* to *Configure* with reorganized *General*, *Rules*, *Integrations*, and *Security* sections.
- **Pages & Portals Moved to Control**: Moved all *Pages & Portals* tri-state toggles and bulk chat mode into *Control → Access & Availability* and updated home portal highlights.
- **Shared Key-Label Hover Popovers**: Extracted key-explanation popovers into shared `keyLabels.shared.js` for both *Configure* and *Control*.
- **Leave Guard Override Split**: Fixed the `modelLeave` master override bug and separated student and staff leave feature guards across backend and UI.
- **Visible `LOCKED` Feature Tabs**: Kept disabled Student, Teacher, Control, Hostel, and Smart Boards tabs visible with `LOCKED` pills and banners instead of hiding them.
- **Attendance Remark Policy Wiring**: Updated *Take Attendance* period remarks to follow the configured `requirePeriodRemark` setting instead of hardcoding required.
- **Missing Configure Domain Controls**: Added *Configure* UI controls and schema validation across leave, hostel, grievance, IP, timezone, logo, calendar, Saturday, and timetable domains.
- **Live Core Service Wiring**: Connected mailer, Google Drive backups, alert rules, approval reminders, log archiving, participation scoring, and device trust to cached settings.
- **Live Feature & Utility Wiring**: Wired Quick Pass, Undo, Export, Bulk mail credentials, Saturday mode lookup, grievance upload rules, and institution timezone to cached settings.
- **Module & Delete Auth Guards**: Enforced `modelExams`, `modelAddStudent`, `timetable.workspaceV2`, `timetable.sharingLinks`, and `requireSettingForAdminPass` checks on backend routes.
- **Sudo Security & Secret Masking**: Wired Sudo maximum session lifetime and login notification alerts to live security settings and preserved masked SMTP secrets on save.

### **Control Panel, Admin & Portals**
- **Control Toggle Thumb Fix**: Fixed checked toggle-thumb overflow clipping inside Control *Pages & Portals* switches.
- **User Grid ID Sorting**: Added `employeeNo` and `registerNo` sorting support on user listings to fix *Emp ID* and *Reg. Number* header sort errors.
- **3-Dot Row Action Menus**: Converted Control user row actions to a floating 3-dot icon menu matching Admin *Students* and added `<re-icon>` icons to Admin's menu.
- **Dark Bulk Bar & Loading Reset**: Styled Control's multi-select `.ug-bulk-bar` to match the dark floating bar and cleared stale counts and rows while loading.
- **Executive Portal Admins Tab**: Replaced *Share Notices* in Admin *Executive Access* with a *Portal Admins* tab supporting department filters and add/edit/revoke dialogs.
- **Manage Portal Admin Cleanup**: Removed duplicate *Manage Portal Admins* controls from *Manage* and reordered its sidebar (*Overview*, *College Days*, *Exam*, *Subjects Manager*, *Years*).
- **Collapsed Rail `LOCKED` Pills**: Contained long `LOCKED` pills inside the collapsed 70px sidebar rail while keeping the locked status in rail tooltips.
- **Bulk Guard & Teacher Track IDs**: Added `checkBulkPortalGuard` on bulk endpoints and fixed doubled teacher track IDs into clean `TR-EMP-XXX` identifiers.

### **Backend, Leave & Stylesheet Hardening**
- **Shared Stylesheet Consolidation**: Consolidated over 1,300 duplicate CSS lines across 11 stylesheets into shared `base.css`.
- **Admin CSS & Core Helper Sync**: Repaired broken selector fragments in Admin styles and synchronized `MusterCoreModal`, log escaping, and `sidebar-baseline.json`.
- **Substitute Lookup Crash & Guard**: Fixed an object-map crash on `GET /api/leave/substitutes/available` and added a `403` guard blocking student access.
- **Leave Review Hardening**: Validated review IDs, normalized action casing, and enforced department admin scope isolation on leave approvals.
- **Half-Day Student Leave Billing**: Fixed half-day (`FN`/`AN`) period counting and date overlap validation on student leave requests.
- **Period-Note Backdate Timezone**: Switched period-note backdate comparisons (`doc.date` / `minDate`) to `todayIST()` on attendance routes.
- **Group OD Range & Rollback**: Added safe date-range bounds and rollback cleanup on failed group OD creation in `od.routes.js`.
- **CSV Log Export Sanitization**: Added `utils/csv.js` formula-injection sanitization on exported activity logs.

### `Total 143 Files changed and updated in v3.2`

---

## 🔹 `v3.1` — 05 December 2026 *(Bug Fixes & Improvements)*

This update covers bug fixes, UI/UX refinements, modal & popup hardening, count synchronization, and security fixes following `v3.0.0`.

### **Modals, Popups & Core Frontend**
- **Smart Backdrop Guard & Form Drafts**: Prevented accidental outside backdrop closes on form modals and confirm/prompt dialogs with a shake feedback cue (keeping read-only viewers dismissible), unified `Escape` closing across overlays, and added scoped `sessionStorage` form draft persistence with a *Discard draft* bar.
- **Modal Reopening & Close Controls**: Fixed reopen/hide display state syncing, `Escape`/backdrop dismissal, and missing `×`/`Cancel` buttons across Rooms, Smart Board, System Logs, Controller, Selector (*Request Access*), Teacher (*Change Password*, *File Leave*), Student (*Change Password*, *Rep Headcount*), Control (*User Edit/Delete/Recycle*), Settings (*Reset Defaults*), and Device Dispute modals (plus submit double-click locks).
- **Async Confirm & Prompt Popups**: Awaited `showConfirm()` and `showPrompt()` across Manage, Student, Teacher, Control, and Timetable (History, Share, Approvals, Scratchpad) so actions wait for confirmation before running.
- **Cross-Script Core Helpers & Globals**: Removed duplicate shadowing of `api()`, `apiCall()`, `openModal()`, `showToast()`, and `doLogout()` in Admin, Rooms, and Logs, exposed shared Teacher/Timetable globals on `window`, added missing `<re-icon>` SVG icons (`git-merge`, `tool`, `check-square`, `link`), and guarded `JSON.parse` / `window.archiveInit` calls.
- **Viewport, Toast & Brand CSS**: Added `max-height` scroll limits on `.modal-box` in Control, Controller, and Selector for `1366×720` screens, removed legacy duplicate `.toast` CSS overrides in Teacher, Student, Settings, and Timetable, and switched remaining indigo/blue UI buttons to Muster green.
- **Clean URLs & Dead Code Removal**: Added clean `/signin`, `/board`, and `/maintenance` routes, removed the unused Responsibilities page/API/schema, and deleted 4 unused legacy files under `public/js/pages/timetable/`.

### **Bulk Page**
- **Spreadsheet Upload Parsing**: Added `ExcelJS` fallback for unresolved shared-string `.xlsx` headers, made student `Residency` and `AdmissionType` optional (`dayscholar` / `Regular`), and stopped `Section` aliases from overwriting `Class`.
- **Composer Drag & Drop**: Enabled dropping `.xlsx`/`.csv` files directly onto the message composer area and disabled browser autofill across bulk inputs.
- **Rows Popup & Smooth Rendering**: Converted the right-side rows pane into a centered Edit Student–style popup with a blurred backdrop, and switched DOM updates to `morphdom` with row-scoped keys to stop page blinking and stale values on *Approve & next*.
- **Background Email Dispatch**: Moved credential email sending out of *Approve all remaining* into background dispatch with mail timeouts, fixing `Failed to fetch` errors on large uploads.
- **Sudo & Staff Notifications**: Stopped Sudo self-notifications on direct imports/reviews, restricted Sudo notices to active Sudo Admins only, and batched multi-recipient teacher notices into one event.
- **Collection Count Sync**: Fixed checkpoint double-counting and missing active teacher updates during bulk commits, and added atomic count-sync guards across delete, restore, archive, and wipe operations.

### **Admin Page & Executive Roles**
- **Students Tab Filters & Toolbar**: Fixed Department and Class filters not loading, replaced native selects with custom pill dropdowns, fixed search/dropdown click styling, and centered the green *Load 25 more* button.
- **Add Teacher Validation & Display**: Fixed the `firstLogin` validation error when adding a teacher, made Email required, pre-selected a default department, and hid `"— Select —"` placeholders when department is empty.
- **Legacy Role Modals & Structure Animation**: Fixed 3 unclosed legacy role modals trapping the initial Bootstrap wizard, removed dead legacy Admin/Control profile functions, and stopped staggered row animations from replaying on Department Structure search/filter updates.
- **Manage Privileges Role Picker**: Redesigned role-selection popups (*HOD*, *Secondary HOD*, *TTC*, *Secondary TTC*, *Super Admin*) with a live preview banner and clear two-line `dbToast` feedback.
- **HOD Picker Experience Sorting**: Sorted *HOD* and *Secondary HOD* pickers to show higher-experience staff first and Super/Sudo Admins last.
- **Manage Advisors Popup**: Converted *Manage Advisors* from a right-sided drawer into a centered batch-grouped popup matching *Manage Privileges*, with a shimmer loading skeleton.
- **Department Role History**: Added `RoleHistory` tracking with assignment and audit-log backfill so *Recent Department History* updates immediately on role changes, grants, and bulk toggles.

### **Portals & Timetable**
- **Control Page Cleanup**: Completely removed *Attendance Roster* and *Attendance Registry* from the Control page (sidebar, views, forensic drawer, and routes) while keeping them in the Teacher portal.
- **Teacher Roster & Registry Dropdowns**: Fixed empty Department and Class dropdowns for admins and advisors in Teacher Roster/Registry and upgraded dropdown and control-bar CSS.
- **Teacher Substitution Inbox**: Wired *Substitution Requests* inbox loading and Accept/Reject actions in Teacher *My Leaves & Substitutions*.
- **Student Group OD Modal**: Restored the missing Group OD Team Head invite banner and team-member picker modal in the Student portal.
- **Timetable Overlays & Approvals**: Fixed unstyled Timetable Deploy, Compare, Attendance Inspector, and Scheduled Deploy modals, and fixed hanging Promises and raw `alert()` calls across 10 Approval and Share dialogs.
- **Manage Edit Day & Year Copies**: Reworked the *Edit Day* modal (`Working`, `Leave`, `Exam`, `Half Day`, per-year `Applies To`, period timelines) and updated calendar saving so each year (`I`–`IV`) keeps its own independent copy.
- **Manage, Export & Live Attendance Fixes**: Escaped HTML and removed stray icon characters in Manage Exam Hall Summary, fixed Export Center error toasts and un-awaited template saves, and fixed Live Attendance student name fallback (`fullName`) and pending countdown close hint.
- **Page Skeletons & Pill Toggles**: Added Muster-themed shimmer skeletons across all 6 Manage tabs and *Take Attendance*, and applied the `.exec-sw` sliding pill switcher to Grievances, Approvals Inbox, My Leaves & Substitutions, Control User Grid, and Manage Exam tabs.

### **Security & Sign-In**
- **Forced Password Change Flow**: Replaced page-specific popups with a shared Bootstrap-style modal, enforced `mustChangePassword` pre-login with single-use `pwChangeToken` and confirmation emails, redirected guarded portals to `/index.html?action=change-password`, and fixed concurrent `401` redirect races.
- **Production Browser & DevTools Lock**: Blocked native right-click and DevTools shortcuts in production only, added a 2-hour API/WebSocket lockout with a blocked screen on Sign In when DevTools is opened, and restricted pages when third-party extensions are detected.
- **Complete `Hidden` Portal Mode**: Hardened `Hidden` portal visibility across UI, navigation, redirects, and backend guards (`403`) so hidden portals stay completely hidden for every role including Sudo Admin.

### **Settings, Sidebar & Notifications**
- **Settings Validation, Mailer & Drive Sync**: Fixed `400` validation errors on *Mailer*, *Drive Sync*, and *Timetable Match Policy* (`allow`/`warn`/`block`), fixed the blank *Mail Delivery Provider* dropdown, removed invalid `'All'` semester type, unified `.form-select` styling, restored missing *Undo* fields, fixed `0`/`NaN` coercion and Security `min`/`max` bounds, and added missing History filter domains.
- **Controller Needs Attention Banner**: Removed the duplicate `#ctrl-needs-attention-strip` placeholder so the Controller dashboard alert strip renders properly.
- **Sidebar Tooltip & Avatar Centering**: Added a full-name hover tooltip on the open sidebar account row without changing the one-line layout, and centered the collapsed sidebar avatar icon.
- **Notifications Animation & Read Sync**: Stopped entry-animation replay on redraws, kept rows visible across tab/category switches, and fixed click-to-read and *Mark all read* state sync so clicked notices stay read and update the sidebar badge.

### `Total 154 Files changed and updated in v3.1`

---
## 🔹 `v3.0.0` — 02 December 2026 *(Portal Redesign & Timetable Rework)*

This major update includes portal new frontend redesign concepts, A big upgrade to Timetable portal, improved its features. Bugs and fixes as always, more newer feature concepts to the application. Archive and Vault new feature implementations.

### **Sidebar**
Introduced new sidebar closing view and redesigned sidebar completely. With smooth animations and hover effects
- Sidebar now has closed and opened view. A new fresh look with cool animations. All pages include this redesign.
- Single New profile bar at left bottom corner, with Home, Notification and full profile buttons. Removed profile icon over all files at right top, brought one unique button at left bottom.
- Closed view shows only icons, with tooltips on hover and a dot for pending counts. Closed/opened state is remembered after refresh.
- Added to Admin, Teacher, HoD, Student, Timetable, Control, Settings, Manage, Export, Logs and Rooms pages. Bulk page has its own chat sidebar with the same profile bar. Home page has no sidebar, so its account menu stays at right top.

### **Page Addresses (URL Routing)**
Every portal page, tab, sub-tab and popup now has its own short and readable address. No more `.html?tab=` in the address bar.
- **New Addresses**: `/admin/department`, `/teacher/schedule/week`, `/hod/attendance/daily`, `/student/requests/od`, `/timetable/grid`. All are maintained in one place, `route.shared.js`.
- **Popup Links**: Opening or sharing a link opens the same tab, same record and same popup. Browser Back closes the popup first and then goes to the previous tab.
- **Record Codes**: Records are named by a random 7 character code (`LinkCode`). Database ids are never shown in the address. Old XOR-obfuscated class ids in URL are replaced.
- **Return after Sign-In**: If a link is opened without sign-in, user is sent back to the same link after signing in.
- Old `.html` links still work and are rewritten to the new form. Sign-in, QR attendance and smart board addresses are not changed.

### **Student Portal**
Complete redesign of Dashboard, Attendance and Leave & OD.
- **Dashboard**: Shows next class, today's classes with live status (Present, Absent, In progress, Upcoming), attendance tile and requests in progress. Continuous periods of the same subject are merged into one block. All status are decided by server time, not by device clock.
- **Mark Self-Absent**: Student can mark absent for today's periods before the period starts, and can undo it before the period starts. Subject staff get notified.
- **Attendance**: New attendance graph of the whole academic year, with safe-to-miss and classes-needed counts, streaks and month by month cards. Tiles, graph and months come from a single response, so the numbers always match.
- **Leave & OD**: Both moved to one page with two tabs. OD shows a vertical timeline (Apply → Mentor → Advisor → HoD → Outcome) with who acted, when and remarks.
- **OD Edit & Withdraw**: Student can edit or withdraw an OD only until the mentor responds. Certificate upload (PDF/image, max 5 MB) opens only after the event is over.

### **Teacher - Take Attendance**
Complete new Take Attendance tab. Old four popups are replaced with full views.
- **Start Screen**: Weekly schedule with class blocks and status (Saved, Locked, Not marked, Now, Opens at), pick another class, topic and notes, and method cards.
- **Roll Call**: List and grid view, search, filters, undo, and tags for leave, OD and self-absent students.
- **Quick Pass**: Code is generated only when teacher presses start, with live check-ins and low trust rows in red.
- **Scan Live**: Live QR with window countdown, recent scans and a review & finalize step.
- **Rep Share**: Request goes to both class reps and both mark one single shared draft. Teacher can remind, send back, or approve and save. Headcount check is kept.
- **Extra Pass**: One extra pass (20, 30 or 45 seconds) for latecomers, only once per session and only after the last rotation.
- **Substitute Class Rep**: A class rep applying leave or OD can name a classmate to mark Rep Share attendance for those dates only.

### **Admin Page**
- **Students Tab**: A completely new interface with redesigned tab with easy multi-operations.
- **Classes & Subjects**: New class cards grouped by batch, new subject cards grouped by regulation, shared course code tag, new list view and sliding grid/list switch.
- **Share Notices**: New tab in Executive Access, shows timetable shares given to staff who have no timetable access. Visible to Sudo Admin and that department's Super Admin.
- **Class Advisor Bulk Access**: New switch for each department in Manage Privileges, allows its class advisors to use Bulk imports. Off by default.

### **Archive & Vault**
New Sudo Admin–only long-term archival and encrypted vault system in **Control Panel → Archive** (enabled via `modelArchive` in Settings; non-Sudo Admins receive `404`).
- **Batch Archive Workflow**: Prepare graduate and arrear outcomes (including register-number arrear imports), run a dry-run review, and execute a resumable 9-step archive pipeline (`MSTR-ARC-xxxx`).
- **Two-Layer Confirmation & Class Lock**: Archiving, undoing, vault unlock, and student restore require step-up verification (password + email code), exact batch-name confirmation, and clearance attestation. Classes are write-locked (`409 CLASS_ARCHIVING`) while archiving runs.
- **`.mvault` Encryption & Verification**: Exports attendance, leave, on-duty, trust, devices, hostel, and timetables into chunked `.mvault` files sealed with `AES-256-GCM` (per-file random keys wrapped with `ARCHIVE_MASTER_KEY` and HMAC-verified headers via `ARCHIVE_INDEX_KEY`) and uploads them to a private Google Drive vault folder (`GDRIVE_ARCHIVE_FOLDER_ID`). Live records are removed only after re-downloading and verifying checksums, decryption, and record counts.
- **7-Day Safety Snapshot & Undo**: Saves a 7-day safety snapshot before removal, supports full archive undo within 7 days, generates a downloadable PDF receipt, and cleans up expired snapshots hourly.
- **Automated Grievance & Action-Log Archival**: Daily job archives closed grievances into the vault, and yearly action-log archival moves old audit logs to Drive without touching timetable history.
- **Encrypted Vault**: Unlocks for **15 minutes** for that sign-in session only (`no-store` responses, manual lock anytime). Reads only the needed `.mvault` header and byte-range chunks from Drive without writing decrypted files.
- **Search, Export & Single-Student Restore**: Search archived students, classes, and grievances using keyed search tokens, export individual student record PDFs, or restore a single student back into Muster.
- **Audit & Nightly Integrity Check**: Logs every vault unlock, search, view, export, and restore. A nightly job verifies Drive file size, checksum, and sharing privacy, rotates a full download-and-decrypt check, alerts Sudo Admins on issues, and sends a Monday vault-access digest.
- **New Env Keys**: `ARCHIVE_MASTER_KEY`, `ARCHIVE_INDEX_KEY`, `GDRIVE_ARCHIVE_FOLDER_ID` (optional `ARCHIVE_KEY_ID`).

## Timetable Rework
Complete rework of timetable based on the new Timetable Rulebook. Development and Production are now fully separated.

### **Development & Production**
- **Production is View Only**: Production changes only by an approved push from Development. Direct save, HoD hotfix lane, publish shortcuts and Excel timetable import are removed.
- **Main Drafts**: Each class has one main Development draft with its own id (`TR-DDTT-xxxx`). Once it goes live, the class gets its Production id (`TR-PTT-xxxx`).
- **Single Source**: Teacher, student, HoD, leave, substitution and attendance pages read Production timetable, based on date.
- **Read Only for Admin & Principal**: Admin, Sudo Admin and Principal can only view the timetable.

### **Workspaces Hub**
- Hub is rebuilt. Each workspace keeps its own empty drafts, and they never mix with the main drafts.
- **Publish**: Copies workspace drafts into main drafts. If the main draft is not empty, asks to replace it or keep it aside and start a new one.
- **Workspace Tabs**: A workspace draft and the main draft of the same class can be opened in separate tabs.

### **Timetable Matrix**
- **Action Log**: Every edit is saved as a logged action. Undo and Redo work from the server log, so they survive refresh.
- **Version History**: One version for every 15 minutes of work, named version on Force Save, compare any two versions and restore into the draft.
- **Slot Types**: Single, Double, Lab, Combined and Fixed Activity. Doubles and labs move as one block.
- **Subject Tray**: Shows placed against target periods. Subject can be dragged from the tray into the grid.
- **Combined Classes**: Editing a combined slot in one section updates all other sections, with a strip showing them side by side.
- **Pin**: Pin a slot, a whole day or a whole subject. Only department coordinator can pin or unpin.
- **Blend Subjects**: Theory and lab parts can have different teachers, both names are shown.
- **Free Editing**: Matrix is now a free editor, only grid limits and pins are checked. All scheduling rules are moved to AutoGen and Submit.

### **Rule Engine**
- One shared rule engine (`ttRules.shared.js`) with 48 rules for periods, staffing, halls and Saturdays. Same file runs in browser and server.
- Teacher and hall clashes are judged by clock time and not by period number, as Set 1 and Set 2 do not line up.
- **Timing Sets**: Years I & IV follow Set 1, Years II & III follow Set 2. Periods per day changed from 7 to 9 in default settings.
- **Workload**: Workload, prep load and total load are calculated in one place, with responsibility cuts and seniority from designation rank.
- **Half Days & Saturdays**: Half day runs till the lunch of that class. Added Saturday modes (Mode 1 follows a weekday, Mode 2 has its own schedule).

### **AutoGen Studio**
Old AutoGen is removed and rebuilt from scratch.
- **5 Steps**: Scope → Strategy → Test Rules → AutoGen Run → Pick & Save.
- **Two Options**: Builds 2 different timetables for each class. Both are view only, one is saved as the workspace draft and the other one stays and can replace it.
- **Rule Selection**: 5 core rules are always locked on, other 26 rules can be selected by the coordinator.
- **Own Workspace**: Each run works in its own workspace, main drafts and Production are not touched.
- **Background Run**: Runs in a separate worker, so the server is not slowed. Has live progress, stop button, queue, and recovers if the server restarts.
- Never adds placeholder teachers or halls. Whatever cannot be placed is listed with the reason.
- In-app notification and mail on completion.

### **Sharing & Access**
- Share a workspace or selected classes as View, Comment, Edit or Fill-in, with an end date (max 90 days). Mail is sent when someone is added.
- Supporting department coordinator gets the share automatically, only for their own subject slots.
- Slot comments, slot holds and live presence of who is in which class.

### **Submit, Approval & Go-Live**
- **Submit Checks**: 9 checks before submit. Teacher clash, hall clash, missing teacher or hall, combined class mismatch and wrong date are blocked, others are shown as warnings.
- **Effective Date**: At least 7 days ahead, must be a working day and not an exam day. Other dates are greyed out in the date picker.
- **HoD Approval**: HoD of the class and HoD of each other department teacher must approve. Coordinator cannot approve own push. Daily reminder at 9 AM for pending approvals.
- **Draft Lock**: Submitted draft is locked for edits until it is approved, rejected or withdrawn.
- **Commit & Maintenance Window**: After approval, coordinator commits and books a maintenance window (max 60 minutes, starting between 6 PM of previous day and 7:15 AM). Windows never overlap and Sudo Admin can reschedule.
- **Go-Live**: Checks run again at go-live. Only changed slots are written, and staff, students, advisor and HoD are notified.
- **Force Edit**: If go-live checks fail, coordinator can directly correct Production till the end of that day. Every force edit is logged.
- **Advance Notice**: "New timetable from date" notice is shown from 7 days before. Teachers get a *What changed for me* card with their old and new week.
- **Substitutions**: Substitutions on changed slots are cancelled automatically, and both teachers are told.

### **Views**
- **Hall Occupancy Map**: Halls against clock time for both timing sets.
- **Free Teacher Finder**: Lists teachers free at that clock time with their weekly load.
- **Substitution Overlay**: Shows this week's substitutions over the grid.
- Development views read drafts and Production views read live timetable. They are never mixed.

### **Workspace Scratchpad**
- Notes, saved slots and clipboard are now encrypted in database (AES-256-GCM) and merged item by item, so two devices never overwrite each other.
- Closing a note no longer deletes it, it moves to Saved Notes. Pasting on a filled cell asks first.
- **Share Scratchpad**: Share whole tabs or a single note with staff as view or edit.

### Bulk Imports
Complete rework of Bulk page, the pending restructure from `v2.5.0`. Works for class advisors, shared staff and Sudo Admin.
- **Import Window**: Sudo Admin opens student import for a period. Class advisors import only for the classes they advise, department and class are locked.
- **File Safety**: 7 safety checks before reading any file (macros, external links, formulas, hidden sheets/rows/columns, size and scope).
- **Fix Suggestions**: Skipped rows show a suggested fix with Use or Skip, and Stop and Replace file options.
- **Sharing & Chat**: Share an import with staff of the same department as *Can chat* or *Can verify*, split rows between them, and a catch-up card for what was missed.
- **Rows Panel**: New right side panel replaces old verify popup and drawer. Enter approves and goes to the next row.
- **Final Review**: Sudo Admin can reject single rows or edits with a reason, or send the import back. Advisor can withdraw.
- **Login Emails Waiting**: When mail is off, login mails are queued (encrypted) and can be sent now, on a picked day or on finalize.
- **Updated Fields**: Added all fields of schema to bulk imports, Organised required fields.

### Backup & Restore
- Backup now covers every collection except sessions and short-lived codes, with SHA-256 check for each collection.
- **4 Step Restore**: Choose a backup → Compare → Plan (dry run, nothing is written) → Done.
- For each collection, use the backup, keep today's, or wipe & restore. Wipe asks to type `RESTORE`.
- A safety snapshot is taken first, and the restore can be undone within 24 hours.
- Sign-ins and edits can be paused while restoring.

### Security & Input Validation
- **Schema Validation**: Added `zod`. Request body, query and params are validated before reaching the handler, around 800 checks in 54 schema files (`validation/`).
- **Global Input Guard**: Rejects Mongo operators (`$`), `__proto__`, too deep nesting and too large arrays on all requests.
- **URL Parameter & Header Checks**: All ids in URLs and custom headers are format checked.
- **Model Limits**: Length limits added to string and array fields across models, and update validators are turned on everywhere.
- **No Raw Errors**: Around 500 places which returned raw `err.message` now go through the central error handler. ESLint blocks it from coming back.
- **Upload Policy**: One single policy for all uploads. Real file type is checked by its content, with zip-bomb and row limits. `multer` upgraded to v2.
- **Settings Validation**: Every setting has its own schema, unknown settings are rejected.
- **WebSockets**: Timetable socket no longer accepts token in the URL. Session is verified on connect and on every action, and access is closed at once when a share is removed. All timetable and smart board messages are validated.
- **Client IP**: IP is resolved only through trusted proxy, forwarded IP headers can no longer be faked in logs.
- **HoD Scope**: Attendance unlock requests can be approved only by the HoD of that department.

### Backend & Performance
- **`app.js`**: Express app is separated from `server.js`, so it can be tested without starting the server.
- **Faster Startup**: Seeding and settings load run in parallel. Background jobs and index build are deferred in development.
- **New Jobs**: Approval reminders, timetable view run, workspace share expiry, import window and bulk mail queue. Go-live job is reworked for maintenance windows.
- **API Calls**: Failed or cancelled calls no longer return old cached data. Only real network failure uses cache, for max 10 minutes.
- **Attendance Version**: Every attendance record now stores the Production version id it was taken under.
- **New Models**: `MaintenanceWindow`, `LinkCode`, `ImportWindow`, `RestoreRun`, `BackupRecord`, `WorkspaceDraftCopy`, `ScratchpadShare`.
- **New Env Keys**: `SCRATCHPAD_KEY` is mandatory, server will not start without it. `BULK_SECRET_KEY` is needed to queue login mails.
- **Migration Scripts**: `migrateLegacyDrafts.js`, `migrateClassTimingSets.js`, `migrateSlotIds.js`, `migrateAutoGenRuns.js`, `backfillShareExpiry.js`. All are dry run by default, `--apply` to write.

### Bug Fixes
- Fixed Set 2 classes showing Set 1 timings in matrix headers ("II Year" was not matched).
- Fixed database ids showing in the place of subject names in timetable views.
- Fixed wrong teacher being picked for users with empty email in timetable.
- Fixed maintenance page checking an API which needs sign-in. It now uses public settings and also shows timetable maintenance.
- Fixed Approvals inbox showing one tab's data in another tab on slow network.
- Fixed teacher page crash when My Classes is opened directly.

### **Security Hardening**
- **Role Delegation & Admin Tier Protection**: Blocked self-grants and privilege escalation in role grants (capping delegable pages to `admin`, `manage`, `export`, and `timetable`, and actions/tabs to what the caller holds). Separated Sub-Admins from department Super Admins, blocked lower-tier accounts from editing, resetting, or deleting admin-tier and Principal accounts, and fixed the last Sudo Admin guard.
- **Leave & On-Duty Authorization**: Locked advisor student-leave filing to authorized class advisors, same-department HoD, or Sudo Admin. Removed ownership bypasses on leave details, enforced non-self same-department HoD checks on leave approvals, and tightened OD verification and reject-approved date/period bounds.
- **Attendance & Trust Session Guards**: Unified `PUT /api/attendance/:id` with `POST /update` lock, policy, author, and counter checks, and added department scope and audit logging to `DELETE /api/attendance/:id`. Locked trust verification to the owning login session.
- **Hostel & Device Security**: Scoped hostel allocations, rollcalls, leaves, and warden actions by block and gender (unassigned wardens see no records). Required trusted device IDs, geofence GPS, and server time for hostel check-ins and movement, and tightened device-registration ticket issue, cancel, verify, and delete permissions.
- **Passwords & Session Revocation**: Centralized password changes and resets so role accounts and credential records stay in sync and all active login sessions are revoked immediately. Enforced cached user-status checks on auth and token refresh, and stopped auto-unlocking manually locked accounts.
- **Destructive Actions & Backups**: Required institution scope and fresh password/token re-authentication before destructive system actions, encrypted system exports, created pre-delete backups (excluding Sudo Admins), and scoped undo logs by department.

### More
- **Remove Board**: Smart board can be removed from a room or deleted permanently, with a reason. Board goes back to pairing mode by itself.
- Smart board shows a maintenance screen during timetable go-live and resumes automatically.
- **One Profile Page**: Teacher, Admin and HoD pages now share one single My Profile view. Old password-only popup in admin page is removed.
- **New Brand Mark**: New Muster mark (`muster-mark.svg`) added to the sidebar and as favicon in all 19 HTML pages. Left over EAMS names in pages, exports and download file names are changed to Muster.
- Students opening a staff page are redirected to `/student`.
- **New Request IDs**: `TR-LEAVE27-000001` and `TR-OD27-000001`, counted separately for each academic year.
- TT Coordinator is now counted in department role coverage.
- **HoD Page**: Timetable verification is moved to the Approvals tab in the timetable page. Teacher and HoD pages now have only a link and a pending count.
- Attendance unlock approve/reject and Sub-Admin approve/deny buttons are brought back, which were lost in `v2.5.2`.
- Only one active timetable coordinator for each department.
- **Notification Bell**: New notification bell in timetable page.
- **Bulk Overview**: New Sudo Admin overview in bulk page with department wise progress.
- **Notifications**: Private notifications are visible only to the addressed person.
- **Inline Scripts**: Inline handlers removed from student page, hostel and timetable gate scripts moved to separate files to follow CSP.
- **Scratchpad Cleanup**: Scratchpad data is cleared from the browser on logout.
- **Page Limit**: Users and attendance lists are limited to 200 records per page.
- **Dev Runner**: `npm run dev` now waits 30 seconds after the last change and restarts only once.
- **Setup CLI**: Demo data updated with timing sets, rooms, supporting departments and blend subjects.
- **Checks**: Added `npm run check:sidebar`, `npm run check:routes` and GitHub Actions CI workflow.
- Removed offline service worker registration in timetable page, which was blocked by CSP and never worked.

### `Total 573 Files changed and updated in v3.0.0`

---
## 🔹 `v2.6.0` — 21 November 2026 *(Muster Rebranding & Security Hardening)*

###  `Improved Secuirty of the application and renamed ('Named') it to **Muster**`

### 🏷️ Application Rebranding — Muster
- **Muster Identity Refresh** — Renamed application from EAMS to Muster across all layers. A brand new Application name `Muster`.
- **Logo & Favicon Integration** — Integrated new `public/assets/logo.png` and linked `<link rel="icon">` across all public HTML headers.

### 🏷️ Application Rebranding — Muster
- **Platform-Wide Rebranding** — Renamed the system from EAMS to **Muster** across the entire application. Updated page titles, brand headers, sidebar navigation, loading screens, and metadata across all 19 HTML pages.
- **Brand Identity & Favicon** — Integrated the new `public/assets/logo.png` asset and linked `<link rel="icon">` across all HTML headers.
- **Dual Session Token Support** — Added backward-compatible token handling for both `muster_token` and `eams_token` so active user sessions are not dropped.
- **Export & Backup Compatibility** — Rebranded all generated Excel and PDF report headers. Backup archives now create `manifest.muster` and `data.muster` while preserving support to restore older `.eams` archives.
- **Popup Subsystem** — Exported `global.MusterPopup` alongside `global.EAMSPopup` in `public/js/core/popup.js`.

### 🛡️ Access Control & Authorization
- **Leave & On-Duty Approval Gates** — Closed self-approval vulnerabilities. Student leave and on-duty (OD) approval endpoints now strictly verify that the caller is the assigned class advisor, department HoD, or an in-scope admin using `canReviewOd`.
- **Fail-Closed Department Scoping** — Updated `middleware/pageAccess.js` (`assertInScope`, `scopeFilter`) to fail closed whenever department scope is missing, preventing accidental cross-department data exposure.
- **Role Hierarchy Protection** — Department admins are blocked from modifying or resetting credentials of higher-privilege accounts (Sudo Admin, Principal, or HoD).
- **Data Privacy & Directory Boundaries** — Restricted full student and teacher profiles to authorized administrators. General student directories and hostel night reports are protected, with female hostel data restricted to female wardens.
- **Evidence Access Security** — Uploaded medical proof and leave evidence files in `routes/files.routes.js` are now strictly locked to the designated request approvers.
- **Timetable View vs. Edit Separation** — Decoupled view rights from editing permissions. Faculty with view-only rights can no longer modify slots, manage smart-board keys, or resolve conflict cards.

### 🔒 Security, Injection Defense & Hardening
- **NoSQL Query Injection Prevention** — Sanitized incoming `req.query` parameters across 48 query sites using `sanitizeToString`, blocking MongoDB operator injection (`$ne`, `$gt`).
- **Safe Regex Handling** — Escaped dynamic user text before compiling into `new RegExp()` across search endpoints to prevent denial-of-service crashes.
- **Upload Memory Protection** — Enforced Sudo Admin permission checks before buffering 100 MB restore files in memory, streaming authorized uploads directly to disk.
- **Student Profile Lock** — Blocked student self-modification of registered institutional names and email addresses in `PUT /api/users/:id`.
- **Rate Limiting & Password Hardening** — Implemented per-user rate limiters across write endpoints. Passwords now reject common defaults and username fragments, with a 72-byte ceiling for bcrypt compatibility, and default passwords have been removed from configurations and UI placeholders.

### 📱 Classroom Attendance & Session Integrity
- **Atomic Attendance Marking** — Converted attendance writes to atomic MongoDB update operations (`updateOne` with `$ne` and `$push`) to eliminate race conditions and prevent double-marking under slow connections.
- **Network Retry Idempotency** — Added idempotency key verification across attendance, leave, and on-duty submission endpoints so repeated submissions on unstable networks do not create duplicates.
- **Passcode Attendance Verification** — Verified student class membership against active session data and enforced server-side location checks in `routes/liveSession.routes.js`.
- **Decoupled Cryptographic Secrets** — Assigned dedicated, independent secret keys for rotating QR codes (`TT_LINK_SECRET`, AES-256-GCM), eliminating hardcoded fallbacks and legacy unauthenticated decryption.
- **Cryptographic Random Generation** — Replaced pseudo-random number generators with `crypto.randomInt` for session codes, OTPs, and hardware pairing PINs.
- **Session Revocation on Password Change** — Automatically revokes all existing `LoginSession` documents when an account password is changed.

### ⚡ Timetable Workspace & Web Performance
- **Service Worker Scope Resolution** — Corrected service worker registration to `/tt-sw.js` to match the Express route delivering the `Service-Worker-Allowed: /` header.
- **Non-Blocking Page Scripts** — Added `defer` attributes across 25 render-blocking scripts in `public/timetable.html`, allowing assets to download in parallel and speeding up timetable load times.
- **WebSocket Ticket Authentication** — Enforced ticket validation on `/ws/timetable` connections to prevent unauthorized room joins.

### 🐛 Bug Fixes & System Stability
- **Centralized Async Error Handling** — Wrapped asynchronous routes in `asyncHandler` with centralized Express error middleware, preventing unhandled promise rejection process crashes and suppressing internal error leaks.
- **Emergency Leave Infinite Loop Fix** — Fixed a recursive redispatch loop in `POST /api/leave/faculty/emergency` that caused the server to hang.
- **Undefined Variable Crash Fixes** — Resolved multiple runtime crashes across modules:
  - Fixed undefined `sec` in `routes/settings.routes.js` when loading student portal security settings.
  - Added missing `mongoose` import in `routes/profile.routes.js` for teacher profiles.
  - Added missing `countService` in bulk commit routes and `sendWelcomeCredentialsMail` in bulk review.
  - Fixed undefined `targetDate` in timetable substitution handlers and resolved undefined variables in tab-closing handlers.
- **Attendance Calculation Bounds** — Fixed edge-case calculations in `attendanceMath` (0/0 attendance no longer returns 100%, percentages are clamped between 0–100%, and removed `Infinity` calculations).
- **IPv6 Campus Subnet Matching** — Upgraded `utils/ipCheck.js` using Node.js `net.BlockList` for accurate IPv6 campus network range evaluation.
- **Code Cleanup** — Removed the unmounted 1,520-line `routes/bulkImport.routes.js` file, pruned duplicate helper functions, and deleted stale backup files.

### 🧪 Test Suite & Server Operations
- **Master Test Runner** — Restored the native test suite runner (`node tests/index.js`), achieving 100% pass rates across all test suites.
- **ESLint CI Standards** — Configured `eslint.config.js` enforcing zero `no-undef`, `no-dupe-keys`, and `no-unreachable` code errors.
- **Process Lifecycle & Health Checks** — Implemented graceful shutdown on `SIGTERM` and `SIGINT` to allow in-flight requests to complete cleanly, and added public `/health` endpoints for monitoring.

### `Total 145 Files changed and updated in v2.5.4`

---
## 🔹 `v2.5.3` — 15 November 2026 *(Code Fixes)*

Bugs and code fixes.

---

## 🔹 `v2.5.2` — 11 November 2026 *(Admin Redesign & Feature Hardening)*

### 🎨 Admin Portal — UI Redesign
- **Executive Roles & Access** — Full redesign with floating tab switcher, department cards (gradient bars, icon boxes, metadata pills, fill-bar coverage, quick-assign buttons), and 2-lane Programme/Supporting layout.
- **Teacher Cards** — Redesigned with gradient stripes, squircle avatars, role color themes (HoD/SuperAdmin/SudoAdmin), 2-col stats. Density calibrated for 100% zoom.
- **Department Cards** — Upgraded to match `Departments.dc.html` styling with hero stats, serving-tags, and HoD footer. "Assign HoD" links directly to Executive Roles popup with bidirectional sync.

### ⚙️ Settings & Access Control
- **Page-Level Portal Guards** — Tri-state access keys (`pageHostel`, `pageTrust`, `pageExport`, `pageControl`, `pageLogs`) added to Pages & Portal Access Control. Restricted pages are fully hidden and route-blocked.
- **Trust & Devices Policy** — New settings subtab for device trust enforcement, session device limits, trusted-device expiry, and unrecognized-device blocking.
- **Google Drive Sync** — `driveSync` settings group: backup schedule (cron), Drive folder ID, service account path for automated institutional backups.
- **Mail Notifications** — `mailer` settings group: SMTP configuration, absence alerts, leave notifications, and system alert recipients.
- **Split Leave Module** — Independent `modelStudentLeave` / `modelStaffLeave` toggles. Dependent routes and UI suppressed when disabled.
- **Location-Based Attendance Geofence** — `enforceAttendanceGeofence` toggle with configurable radius and GPS accuracy thresholds.
- **Sudo Admin Security** — MFA requirement, IP whitelist, session timeout, and audit logging for super-privileged admin access.

### 👨‍🎓 Student Management
- **Server-Side Student Search** — `GET /api/students?q=` regex across `fullName`, `registerNo`, `rollNo`, `email`, `username`, `trackId`. Debounced at 260ms with client-side fallback.
- **Student Details — Tabbed Redesign** — Expanded attendance graph with full semester timeline from backend. New "Student Actions" tab consolidating Edit, Portal Access, Demographics, and Delete.
- **Add/Edit Modal — Animated Switchers** — Spring-physics segmented switchers for Gender, Admission Type, Residency with fluid water-flow selection animation.
- **Optional Roll Number** — `rollNo` field added to schema, routes, and Add/Edit modals.

### 🏫 Class Management
- **Class Representatives** — Full feature: max 2 reps per class (1 required). `PUT /api/classes/:id/representatives` with bidirectional `M.Student.isRep` sync. Searchable dropdowns with live search, register number badges, and mutual-exclusion enforcement.
- **Rep TrackId Persistence** — `rep1TrackId`, `rep2TrackId` stored in `ClassSchema`. `enrichClassRepresentatives()` populates live student details on `GET /api/classes`. Overview card refreshes immediately on save.

### More...
- **Attendance URL TrackId Sync** — Class ObjectIds replaced with `trackId` in URLs and dropdowns. `toClassTrackId()` helper and `updateAttendanceUrlParams()` fix cross-tab query pollution.
- **Attendance Registry DD-MM Headers** — Column headers formatted as `dd-mm · Day`. Sundays excluded; working days from `M.CalendarDay`.
- **Removed "Today's Scheduled Slots"** — Hero card and chips block removed from Take Attendance page.

- **Verification Access Restricted** — Limited to TT Coordinators and HoDs only; pure Admins get `403` and hidden UI. Requester-only edit/withdraw/reopen enforced with `requestedByTeacherTrackId` and `requestedByRole` tracking.

- **Blend/Lab Component Mapping** — Schema extended with `component`, `labComponentId`, `theoryComponentId`. Reciprocal theory-lab linking. Slot config and blend DB persistence fixed.
- **Department Scoping Fix** — `getSubjectDeptId()` helper safely handles both populated object and string ID formats.

- **Dashboard Count Optimizations** — Removed unbounded log scans from `GET /api/dashboard/counts`. `AggregatedCount` seeding on boot, 15s sync throttle, date-bounded unmarked-teachers query.

- **Logs Admin-Only Enforcement** — `logsAdminOnly` middleware enforced on all activity log routes.
- **QR DoS Prevention** — Generator clamped: size `100–1000px`, data cap `2048 chars`.

### `Total 250 Files changed and updated in v2.5.2`
### `Last Version: v2.5.1`

---


## 🔹 `v2.5.1` — 26 October 2026 *(Attendance Roster & Attendance Registry)*

### **Attendance Roster (`control.html?tab=roster`)**
- **Day Matrix View**: Complete read-only day view across Dept → Class → Date cascade with working/holiday status badges from `CalendarDay`.
- **Forensic Period Details**: Period strip displaying individual sessions, method badges, and teacher info. Clicking any period switches to forensic inspection joined with `LoginHistory`.
- **Student Forensic Dossier Drawer**: Slide-out forensic drawer displaying all period marks, device info, IP, location, and full signal-by-signal point breakdowns.
- **Audit Logging**: Forensic views automatically write encrypted `logAction` audit logs (`category: attendance`, `subType: roster-forensic-view`).

### **Attendance Registry (`control.html?tab=registry`)**
- **Spreadsheet-Style Grid Register**: 2-level header featuring merged date bands over periods (`1st Sept 26 · Tue`), frozen identity columns, and right-pinned totals.
- **Status Overlay & Legend**: Single-letter cell statuses (`P` Present, `A` Absent highlighted in Yellow `FFFF00`, `L` Approved Leave, `OD` On Duty, `H` Holiday, `–` Not marked) strictly aligned with institutional leave overlays.
- **Shortage Alerts & Filtering**: Real-time client-side student search and shortage filter checkbox (`< 75%` min attendance).
- **View Toggles & Deep Links**: Toggle between classic Period Grid (1..N) and Day Summary views; click any cell to seamlessly navigate into Roster period forensics.
- **Server-Side Excel (.xlsx) Export**: Live `=COUNTIF(...)` formulas, merged bands, freeze panes, conditional formatting, and second "Legend & Summary" sheet via `exceljs`.
- **Server-Side PDF (.pdf) Export**: Clean landscape A4 multi-page document divided into 6-day week blocks with repeating student headers and signature strips via `pdfkit`.
- **Direct Print Layout**: Clean print stylesheet for direct paper printing without clipped columns or clipped borders.

### **Hardware Device Trust & Anti-Proxy Security**
- **Explainable Device Trust Engine**: Heuristic 0–100 score (`utils/deviceTrust.js`) across 7 signals (exclusive in session, known device history, login session link & time window, UA match, IP match, geolocation, QR window) with hard caps and alert flags (`SHARED_DEVICE`, `NO_DEVICE_ID`, `GRACE_WINDOW`, `UA_MISMATCH`).
- **Anti-Fraud Hard Caps & Alert Flags**: Automatic point penalties and explicit trust flags to expose proxy attendance and device-swapping attempts.

### **Backend Foundations & Architectural Parity**
- **Additive Schema Updates**: Added `periods[].source` (`method`, `sessionTrackId`, `sessionModel`, `via`) and `periodNumber` to `ClassAttendanceSchema`; added `deviceSessionId` to `QuickPassSessionSchema.records`.
- **Hoisted & Validated Method Links**: Verified capture methods & session links (`QuickPassSession`, `ScanLiveSession`, `RepShareSession`) against `classId` and teacher identity prior to saving attendance records. Stamped `source` (`Admin Edit` / `Manual`) in the `/update/:id?` route.
- **API Endpoints**: Mounted `/api/attendance-records` with cascading options, roster matrix, student drawer, registry matrix, and streaming exports.
- **Zero LocalStorage Invariant**: Zero usage of localStorage in new pages; all filter and selection states reside strictly in memory and URL search parameters.
- **Export Traffic Safeguards**: Added `registryExportLimiter` rate limiter (30 requests / 5 min) and streamed downloads without writing insecure temporary files.
- **Historical Data Normalization**: Added `scripts/backfillAttendanceMethod.js` to audit and backfill historical attendance capture methods from audit logs and session documents.

### **More..**
- **Editable Teacher Username**: Made teacher username input editable in the Add Teacher modal (`admin.html`), allowing custom usernames while maintaining automatic generation from email prefix.
- **FN/AN Division Setting**: Configured `academic.fnPeriods: 4` in `config/defaultSettings.js` for accurate half-day morning/afternoon period attendance division.
- **Settings Cache & DOM Fixes**: Added `getCachedSettings` export to `utils/settingsCache.js` for null-safety and resolved indefinite loading spinner in Registry caused by DOM container overwrite.

### *Multiple Bugs and its Fixes, UI/UX improvement, testing of inline linked features, security strengthening, lesser loading/fetching time interval*

### `Total 24 Files changed and updated in v2.5.1`
### `Last Version: v2.5.0`

---


## 🔹 `v2.5.0` — 24 October 2026 *(Long due features)*

### **UI/UX Modernization & Reicon SVG Design System**
- **`<re-icon>` Custom Web Component**: Introduced 105 curated SVG icons in `public/js/core/icons.js` with outline/filled states, deprecating all platform-specific emojis. Replaced all emojis occurance with new unique SVG icons
- **Dropdowns**: A new unique UI/UX for dropdowns with search filter, upporting multi-token keyboard search, green department badges, and elevated overlay positioning.

### **Unified Sign-In Pipeline & Latency Optimization**
- **Reduced Latency & Enhanced Security**: Optimized code logic to reduce sign-in latency from approximately 2,500ms to 100–170ms, while maintaining strong security measures.
- **Streamlined authentication workflow**: Slashed authentication latency from ~2,500ms to 100–170ms via parallel `.lean()` pipelines, an in-memory credential cache, and single-entry server-driven routing.
- **Removed Tabs**: Three tabs (Student, Teacher, and Admin) with additional (SmartBoard) sub mode tabs are removed. Now there is only one sign-in form. Code auto finds the user and redirects to the respective page. Complete new Page redirects based on respective roles

### **Hardware Device Trust & Board Security**
- **Device Binding**: Enforced 1:1 hardware device binding for student attendance with 15-day session continuity.
- **Immutable Ledger**: Introduced an immutable append-only `models/trustEvent.model.js` ledger with automated daily scoring.
- **Ephemeral Tickets**: Replaced hardcoded Smart Board keys with ephemeral 1-minute WebSocket handshake tickets.

### **Scope-Aware 3-Tier Administration Architecture (RBAC)**
- **Sudo Admin** (`scope: institution`, rights: `*`): Overall controller of the web app. Usually one sudo admin in the institution. Has unrestricted authority, system configurations, and master seeds. Appoints Super Admin, Sub-Admin, Hods, Principal roles
- **Super Admin** (`scope: department`, rights: scoped): Whole deparatment managing, assgining department level roles. Usually one main Super Admin for each department. Institutional department head managing departmental faculty, student rosters, subject allocations, and sub-admin delegations.
- **Sub-Admin** (`scope: department`, delegated rights): Granular, temporary page-level delegations with expiration timestamps.

### **Department Classification**
Split departments into Programme Departments vs. Supportive Departments
- **Programme Departments**: Departments that manage degree programmes, student batches, and classes leading to a degree.
- **Supportive Departments**: Departments that provide cross-curricular support, training, or services to all programmes. 

### **Admin Page**
- **Executive Roles & Access Page**: Complete restructuing, role based display and rights. Added unique Departments tab consisting of all departments rights action - HoD management, Class Advsiors, Timetable coordinators, Sub-Admin actions. Hostel Wardern Management - *(beta)*
- **Grievances tab**: A new Faculty Grievances is added to admin page, used to manage the grievances of faculty and staff. 
- **Improved Cards**: Improved department cards and teacher displaying cards in admin page.

### **Bulk Page** 
- **Verification**: Implemented each upload record verfication. Student and teacher importer must be verified, once after each verification a mail will auto dispatched to the respective student/teacher with login credentials.
- **Requesting Approval**: Each uploads requires Sudo admin requesting approval. Only 500 global verification per day.
- **Auto Cloud Backup**: Uploaded spreadsheets are automatically backed up to dedicated batch folders in Google Drive before data validation begins.
- **Restore from Backup**: Backup that are done in control page, uploading zip fills the app with those datas *(beta)*.
- **Active Session Resumer**: Easy resuming the task on recent uploaded and ongoing verifications.
- **Live Database Rescan**: Live DB rescan button validates records against the database in real-time to fix missing dependencies without re-uploading spreadsheets.

*Bulk page restructing is still pending, a newer ui/ux is been planned and implemented in next update.*

### **Timetable Page**
- **Draft vs. Live Workspace Toggle**: Coordinators can freely draft, auto-generate, and modify schedules in an isolated draft environment with automatic 5-second auto-save and undo safety before publishing live.
- **Faculty Workload & Syllabus Tracking**: Dedicated summary cards beneath the timetable grid display weekly teaching hour quotas, subject syllabus coverage percentages, and teacher allocations.
- **Teacher timetable matrix**: Introduced/Fixed the individual teacher timetable matrix. Adapting matrix to both SET_1 and SET_2. (Both in timetable page and Teacher page (My Schedule)) 

### **Attendance**
- Every student self-marks attendance **only from the phone registered to them**, registered in front of their Class Advisor.
- On that phone the student stays signed in for **15 days** (then signs in again).
- Every self-mark carries a **Trust Score**, a **Device Score** and a risk level, frozen at the moment of marking.
- Low trust or a suspicious mark goes to the **teacher**, who confirms the student is in the room — or reports they aren't.
- Penalties are **events in a ledger**, never silent edits; every penalty can be disputed and reversed exactly.
- **Security to Att**: Added more layers of attendance marking, multiple security checks and restrictions.

### **More..**
- **One-Click Restoration (Recycle Bin)**: Accidental deletions can be restored with a single click while automatically verifying reference integrity.
- **Interactive On-Duty (OD) Requests**: Dedicated submission form with categorized event types, reason fields, and document proof uploads for official college duties.
- **15-Day Trusted Sign-In**: Registered personal mobile devices remain signed in for 15 days, eliminating repeated daily login prompts for classroom check-ins.
- **Google APIs**: Integrated Google Mail and Google Drive APIs. Used for login credentails sharing and backuping data purposes. *(beta)*
- **Schema Changes**: AdminSchema is completed removed, added to TeacherSchema, All pages actions, role rights are added to TeacherSchema. 
- **Regulations**: Added College Regulations, managed by manage page, and added subjects page filter based on these regulations.

### *Multiple Bugs and its Fixes, UI/UX improvement, testing of inline linked features, security strengthing, lesser loading/fetching time interval*

### `Total 308 Files changed and updated in v2.5.0` 
### `Last Version: v2.4.0`

---- 

## 🔹 `v2.4.0` — 30 September 2026 *(Timetable Workspace 2.0)*

### *Timetable Workspace 2.0*
- **Desktop-Grade Single Page Architecture**: Transformed the Timetable module into an institutional desktop-grade workspace with zero frontend framework dependencies, native CSS variables, and persistent retained-DOM rendering.
- **Dual Environment Toggle (Development Drafts vs Live Production)**: Complete workspace isolation allowing coordinators to safely draft, test, and auto-generate schedules (`save-draft`) without disrupting live production timetables (`SectionTimetable`).
- **Retained-DOM Viewport & Instant 0ms Switching**: Active class tabs and analytical views switch instantaneously with zero paint lag, zero screen flicker, and no redundant API re-fetching.
- **Unified Workspace Views**: Instant switching across Timetable Matrix (Grid), Workload Analytics, Faculty Schedule Explorer, Room-wise Free Slots Finder, Room Allocations, Department Overview, Subjects Curriculum Manager, Conflict & HOD Approvals, Version History, Attendance Insights, and Export Center.
- **Live Sync & Concurrency Indicator**: Real-time server sync state badge (`Draft — unpublished`, `Saving..`, `All changes saved`) in the topbar providing continuous persistence feedback without intrusive alert toasts.

### *Multi-Tab Desktop Experience & Split Screen Engine*
- **Tabstrip Workspace Engine**: High-performance tab lifecycle management supporting opening, closing, reordering, and pinning class section timetables.
- **Split Screen Comparison Mode**: Side-by-side or stacked vertical/horizontal split comparison (`Alt+S`) with a draggable divider for direct comparison between sections, years, or dev vs prod drafts.
- **Width-Aware Responsive Auto-Collapse**: Smart floating sidebar toggle button (`#sb-float-toggle`) that automatically collapses the sidebar when entering split mode below 1600px display width.
- **Desktop Keyboard Shortcuts**: Power-user keyboard shortcuts (`Alt+T` new tab, `Alt+W` close active tab, `Alt+S` split view).
- **Dirty Draft Guard Rails & Session Restoration**: Warns coordinators before closing tabs with unsaved edits; automatically restores previously opened tabs and active section upon browser refresh.

### *Interactive Visual Grid, Drag & Drop, Keyboard Navigation & Context Menus*
- **Visual Drag-and-Drop Rescheduling**: Move and swap timetable slots smoothly across days and periods with live drag previews, highlight indicators, and pre-drop conflict confirmation dialogs.
- **Desktop Keyboard Traversal**: Navigate the matrix grid with arrow keys (`ArrowUp/Down/Left/Right`), press `Enter` to edit slot, `Delete` to remove with confirmation dialog, `Ctrl+C` / `Ctrl+V` to copy/paste slots with conflict validation, and `Esc` to deselect.
- **Right-Click Context Menu**: Instant contextual menu on any grid cell: Edit Entry, Copy Slot, Paste Slot, Swap Slots, Add Slot Remark/Comment, Delete Slot, and "Find Substitute Faculty".
- **Substitution Finder Modal**: Instant modal searching and listing all free faculty members for that specific day and period, verifying conflict availability in real time.
- **Native Modal Replacements**: Replaced browser `alert()` and `confirm()` dialogs with custom EAMS modal dialogs for delete confirmations, slot comments, and substitute assignments.

### *Bulk Excel Importer & Intelligent Fuzzy Matching*
- **High-Throughput Excel Parser**: Ingests institution-wide timetable spreadsheets supporting both standard matrix grids and unformatted custom Excel sheets.
- **Fuzzy Matching Engine**: Levenshtein distance and Jaro-Winkler string similarity algorithms automatically match faculty names, subject shortcodes, department IDs, and room codes against database records.
- **Interactive Preview & Diff Matrix**: Color-coded confidence preview table showing matched records, ambiguities, and errors prior to commit, preventing corrupt schedule imports.

### *Conflict Detection Engine, Workload Analytics & HOD Verification Workflow*
- **Real-Time Conflict Detection Engine**: Instant live checks for faculty double-booking (`❌ Faculty double-booked` toast), room collisions, subject weekly period caps, and lab consecutive slot constraints.
- **Automated Timetable Generation Engine**: Algorithmic slot generation supporting faculty teaching load limits, lab room requirements, and department distribution rules.
- **HOD Verification & Approval Pipeline**: Dedicated approval view where HODs and Principals review side-by-side visual diffs of pending timetable changes before atomic promotion to live production.
- **Version History & Snapshot Rollback**: Automatic snapshot creation on every publish, visual version comparison, and 1-click historical rollback.

### *Multi-Timing Sets, Break Intervals & Special Activities*
- **Multi-Timing Sets (`SET_1` vs `SET_2`)**: Native support for differing bell timings across departments and degree levels (e.g. Engineering vs Management).
- **Configurable Break Intervals**: First break (Morning Tea), Lunch Break, and Afternoon Break columns with customizable duration and spanning lab slots.
- **Special Activities Integration**: Added `models/specialActivity.model.js` supporting institutional activities (Assembly, Mentoring, Remedial Classes, Sports, Club Activities, Guest Lectures) directly on the grid.

### *Production Schedule Resolver & Teacher Portal Integration*
- **Production Teacher Schedule Resolver**: Real-time schedule aggregation across all active `SectionTimetable` records with 60-second in-memory caching, institutional timing set resolution, and teacher identity normalization (`refMatches`).
- **Multi-Day Dynamic Overlays**: Real-time dynamic resolution of academic calendar holidays, approved teacher leaves, cancelled periods, room relocations, substitutions, and attendance completion status.
- **New Schedule Endpoints**: `GET /api/timetable/my-timetable` (canonical weekly template) and `GET /api/timetable/my-schedule` (multi-day resolved schedule) with role-based authorization.
- **Teacher Portal My Schedule Restructure**: Replaced legacy storage with production-linked `syncMySchedule()`. Week, Day, and dynamic Weekly Grid views with holiday banners, leave alerts, substitution indicators, and dashboard calendar dot indicators.
- **Read-Only Portal Security**: Removed self-editing slot controls from general faculty; added "Edit in Timetable Workspace" button gated strictly for Timetable Coordinators.

### *Today's Schedule Card, LiveSlotWatcher & 30s Auto-Attendance Prompt*
- **Real-Time Slot State Machine**: Dynamically evaluates slot states: `live` with pulsating green indicator, `upcoming` with minutes countdown, `pending` when class has ended but remains unmarked, `done` when attendance is submitted, and badges for `cancelled`, `substituted`, `holiday`, `leave`.
- **Header Intelligence**: Dynamic `#todaylbl` displays the active live class in session or the next class countdown.
- **LiveSlotWatcher Background Engine**: Lightweight 30-second background ticker automatically detects active class start times and presents the non-intrusive `LiveSlotPrompt` modal within configurable lead time.
- **Intelligent Prompt Suppression**: Auto-suppresses prompt if the teacher is already marking attendance, has an open roster sheet, or is viewing a modal.
- **5-Minute Snooze & Session Tracking**: Supports 5-minute snooze or dismissal tracked in `sessionStorage`.
- **1-Click "Today's Classes" Quick Chips**: Quick action chip strip (`#today-classes-chips`) automatically prefills Class, Subject, Period, and Date with a single click.
- **Teacher Customization Preferences**: Added `autoAttendancePrompt` and `promptLeadMinutes` (0, 5, 10 min) to `TeacherSchema.preferences`, whitelisted in `PUT /api/profile/me` with settings controls in My Profile.

### *Substitute Attendance Authorization Suite*
- **Full Substitute Authorization Pipeline**: Enhanced `verifyTeacherAssignment` to accept `{ date, periodNumber }` and authorize non-assigned teachers when an active `Override` exists with `type: 'substitute'` matching the class, UTC date, period, and teacher identity.
- **Multi-Mode Attendance Coverage**: Fully wired into Manual Attendance marking, Individual Student Edit, Quick Pass Passcode Attendance, Dynamic Rotating QR Attendance, and Class Representative (Rep Share) Attendance.
- **Encrypted Audit Logging**: Substitute check-ins recorded with encrypted AES-256-GCM audit logs tagged with `subType: 'substitute-mark'`.
- **Configurable Timetable Match Policy**: Introduced `attendance.timetableMatch: 'warn'` setting to alert teachers when marking unscheduled periods.

### *Leave Management & Substitution Duties Linked to Timetable*
- **Production-Linked Affected Slots**: Rebuilt `GET /api/leave/affected-slots` using `resolveTeacherRange()`. Retains only `role: 'owner'` and `status: 'scheduled'` slots, automatically excluding holidays, prior leaves, and cancelled periods. Supports FN/AN half-day filtering via `sessionOfPeriod`.
- **Server-Side Substitution Re-Validation**: `POST /api/leave/teacher/apply` re-validates each substitution against the applicant's resolved scheduled slots, rejecting unowned or invalid slots with HTTP 400.
- **Multi-Field HOD Lookup (T11)**: Expanded HOD lookup across `deptId`, `deptCode`, and case-insensitive department name matching `'specials.option': { $in: ['isHod', 'isHOD'] }`.
- **Dual-Shape UTC Midnight Overrides (`PUT /teacher/:id/hod-approve`)**: Standardized override generation via `buildOverrideSlot()` with dual-spelled properties and normalized UTC midnight timestamps.
- **My Substitution Duties Tab (`renderTeacherSubstituteDuties`):** Displays 14-day rolling window of assigned substitute duties, daily first-load duty alert prompt, notification deep-links to `my-leaves`, and direct "Take Att." deep links for today's duties.

### *GridSlot ID Persistence & Backfill Engine*
- **Additive GridSlot Schema**: Added `teacherId` (`ObjectId`), `teacherTrackId` (`String`), and `subjectId` (`ObjectId`) to `GridSlotSchema` in `models/timetable.model.js`.
- **Client-Side Auto-Resolution**: Updated `readModal()`, `entriesToGrid()`, `flattenSlots()`, and `flattenGrid()` in `timetable.page.js` to automatically resolve and preserve IDs on slot creation and edits.
- **Server Normalizer Integrity**: `normalizeGridSlots()` in `routes/timetable.routes.js` preserves teacher and subject IDs across `save-production`, `PUT /section/:classId`, and `PUT /section/:classId/slot`.
- **Production Backfill CLI**: Created `scripts/backfillSlotTeacherIds.js` with exact `normName` matching, ambiguity safeguards, dry-run default, `--apply` flag, and automatic cache invalidation.

### *SmartBoard Classroom Kiosk*
- **Hardware Kiosk Mode**: Dedicated, responsive full-screen kiosk web application designed specifically for wall-mounted Smart Boards and IFPs.
- **Live Schedule Broadcasting**: Connects via real-time WebSockets (`services/board.socket.js`) to display current live class, faculty name, room allocation, and next upcoming subject.
- **Integrated On-Screen Dynamic QR**: Renders rotating dynamic attendance QR code directly on the Smart Board for instant student scanning.
- **Campus Emergency & Broadcast Banner**: Real-time broadcast banner for institutional alerts, urgent announcements, and period time updates.
- **Device Pairing & Remote Control**: Hardware pairing code handshake with cryptographic device tokens, heartbeat telemetry, and remote refresh/lock.

### *Campus Facilities & Room Management Hub*
- **Centralized Infrastructure Hub**: Comprehensive management of campus buildings, blocks, wings, floors, and rooms.
- **Interactive Leaflet Geofence Map**: Interactive map coordinate picker with adjustable radius (in meters) to enforce physical attendance boundaries.
- **Granular Facility Attributes**: Tracking of IFP / Smart Boards, projectors, AC units, audio PA systems, workstation counts, and Wi-Fi access points.
- **Room Occupancy & Free Slots Calendar**: Live visual occupancy heatmap showing current bookings and free periods per room.
- **Data Migration CLI (`scripts/migrate-facilities.js`)**: Automated script to migrate legacy room strings into structured `Facility` documents.

### *System Controller Dashboard & Process Monitor*
- **Real-Time Process Telemetry**: Live gauges for Node.js process memory (heap used/total), CPU utilization, event loop latency, and server uptime.
- **Maintenance Mode Window Scheduler**: Schedule planned maintenance windows with custom countdown banners and automated non-admin lockouts.
- **IP Whitelist Bypass Engine (`utils/ipCheck.js`)**: Configurable IP address and CIDR subnet whitelist allowing administrators and on-campus testers to bypass maintenance lockouts.
- **Live Session & Socket Monitor (`utils/sessionMonitor.js`)**: Real-time tracking of active user logins, socket connections, and idle session termination.
- **Emergency Controls & Audit Logs**: 1-click system freeze, database backup triggers, and encrypted AES-256-GCM audit log viewer.

### *Security, Authorization & Backend Hardening*
- **Tiered Rate Limiters (`utils/rateLimiters.js`)**: Custom rate limiters safeguarding login, live attendance submission, report generation, and backup endpoints.
- **Model Barrel Standardization**: Enforced `const M = require('../models')` across all routes and services for consistent model registration.
- **DOM Nesting & Structural Audit**: Resolved unclosed tabs and modals across all 11 EAMS pages, ensuring zero DOM leakage.
- **Input Sanitization & HTML Escaping**: Global `escapeHtml` protection across all dynamic table renders, modals, notifications, and tooltips.

### `Total 84 Files changed and updated in v2.4.0` 
### `Last Version: v2.3.3`

----

## 🔹 `v2.3.3` — 21 September 2026 *(Security Hardening & Authorization Overhaul)*

### *Encryption & Security*
- **Stronger Encryption (`utils/qrCrypto.js`)**: Upgraded encryption from AES-256-CBC to AES-256-GCM, which also verifies data hasn't been tampered with. Old encrypted data is still readable through automatic backward compatibility.
- **No More Default Keys**: Removed all hardcoded fallback encryption keys. `LOG_ENCRYPTION_KEY`, `SID_ENCRYPTION_KEY`, and `QRID_ENCRYPTION_KEY` must now be set in environment variables — the server won't start without them.
- **No Hardcoded QR Secret**: Removed the static `'eams_default_qr_secret'` fallback. All QR code generation now strictly requires an active, random session secret.
- **Secure ID Generation**: Session track IDs now use proper cryptographic random generation instead of `Math.random()`, making them unpredictable.

### *Authorization & Access Control*
- **Role Checks on Attendance APIs**: Attendance marking and updating endpoints now only allow teachers and admins — students can no longer directly call these APIs.
- **Teacher-Subject Verification**: Before marking or editing attendance, the system now checks that the teacher is actually assigned to that class and subject (admins are exempt).
- **Token Query String Blocked (`middleware/auth.js`)**: Tokens must now only be passed in `Authorization: Bearer` headers; query parameters (`?token=`) are rejected to prevent sensitive tokens from leaking into browser history or logs.
- **Location-Denied Protection (`routes/auth.routes.js`)**: The `/api/auth/location-denied` endpoint now requires a verified pre-authentication token or valid password before locking an account, closing the denial-of-service lockout vulnerability.
- **Attendance Edit Lock**: Institutions can now set a time window (e.g., 6 hours) after which attendance records automatically lock and can't be edited by teachers.
- **Period Author Verification**: Only the teacher who originally marked a period can edit it, unless the other teacher is also assigned to that class.
- **Privilege Escalation Protection (`routes/users.routes.js`)**: Teacher-admins can no longer grant themselves more admin rights or special designations — only full admins can change these fields.
- **New `requireRole` Middleware (`middleware/auth.js`)**: A reusable middleware to check user roles at the route level.
- **Timetable Edit Protection (`routes/timetable.routes.js`)**: Only coordinators and admins can create, edit, or delete timetable slots.

### *Live Session & QR Attendance Security*
- **Device ID Required**: Both passcode and QR attendance now require a device identifier — without it, the request is rejected. This prevents one student marking attendance for another.
- **Input Bounds & Coordinate Validation**: Added string length caps and latitude/longitude range limits (-90 to 90, -180 to 180) across all live attendance submission endpoints.
- **Location Radius Check (`routes/qrAttendance.routes.js`)**: QR attendance now checks if the student's GPS location is within 200 meters (configurable) of the classroom. If too far, attendance is rejected.
- **Location is Now Mandatory**: Previously, missing location data was silently allowed. Now it fails the verification.
- **Mode Mismatch Blocked**: If a session is set to passcode mode, QR submissions are rejected and vice versa.
- **Session Ownership Checks (IDOR Fixes)**:
  - Teachers can only view status, end, or see participation for their own live sessions.
  - Quick Pass end and save-draft now verify the teacher owns that session.
  - Rep Share view, submit, draft review, and cancel all check that the user is the assigned teacher or rep.
- **QR Image Generation Now Protected**: The QR code image endpoint now requires login and rate limiting — it was previously open to anyone.
- **Live Session Model Updates (`models/system.model.js`)**: Added location fields (`latitude`, `longitude`, `maxRadiusMeters`) for classroom geofencing. Each marked student now tracks `deviceId` and `source` (whether they used code, QR, or passcode).

### *XSS Prevention & Server Headers*
- **HTML Escaping (`public/js/core/session.js`)**: Added a global `escapeHtml()` function that sanitizes special characters before inserting user content into the page, preventing script injection attacks. Added to all portal pages.
- **Grievance Content Sanitized (`teacher.page.js`)**: Grievance subject, status, category, and detail text are now properly escaped before display.
- **Hardened Server Security Headers (`server.js`)**: Removed `'unsafe-eval'` from CSP script sources, restricted resource sharing to `same-origin`, and made reverse proxy trust conditional (`TRUST_PROXY` or production environment).

### *Rate Limiting & Defensive Controls*
- **Attendance Marking**: Limited to 60 requests per 5 minutes per IP address.
- **Attendance Updates**: Limited to 60 requests per 5 minutes per IP address.
- **Login & Location Rate Limiting**: Added `loginLimiter` protection to `/location-denied` and established a reasonable 100-request development floor.
- **Database Backup Protection**: Applied critical rate limiting to system database backups.

### *Data Model & Performance*
- **Attendance Model (`models/attendance.model.js`)**: Added `overallPercentage` field and faster database indexes on class and date combinations.
- **Batch Support in Student Routes (`routes/students.routes.js`)**: Creating and editing students now supports the `batch` field alongside `batchTrackId`. If batch isn't provided, it's automatically pulled from the class. Filtering students by batch now searches across multiple related fields.
- **Student Period Notes (`routes/attendance.routes.js`)**: Students can now view period notes, but only for their own class — they can't see other classes' data.
- **Location Cache (`utils/reverseGeocode.js`)**: Added an in-memory cache (up to 500 entries) for location lookups, so the same area doesn't trigger repeated external API calls.
- **Settings Query Sanitization (`routes/settings.routes.js`)**: Bounded pagination (`page`, `limit` capped at 100) and escaped search query characters.
- **Safe Database Seeding (`config/db.js`)**: Added safety guards to prevent crashes or insecure accounts if default passwords are not configured in `.env`.

### `Total 43 Files changed and updated in v2.3.3`


## 🔹 `v2.3.2` — 16 September 2026 *(Complete Attendance Implementation)*

### *Multi-Modal Live Attendance Suite (QR, Quick Pass & Rep Share)*
- **Dynamic Rotating QR Attendance (`attendance.html`, `routes/qrAttendance.routes.js`, `utils/qrCrypto.js`)**:
  - Implemented real-time dynamic QR code generation powered by backend buffer encoding (`/api/qr-attendance/generate-qr`).
  - Cryptographically secured rotating QR tokens generated via HMAC-SHA256 with configurable rotation intervals (default 20s) and a 2-second grace period (`DEFAULT_GRACE_PERIOD_SEC`).
  - Interactive Teacher Live Session dashboard with animated rotation countdown ring, rotation indicators, and live participant roster with instant "Apply & Save" integration.
  - Multi-factor verification pipeline for student check-ins (`/api/qr-attendance/submit`): active session validation, token expiration with grace period fallback, strict physical device fingerprinting (`deviceId`) to block proxy attendance on shared phones, and geolocation verification.
- **12-Character Alphanumeric Quick Pass (`routes/quickPass.routes.js`)**:
  - Introduced Quick Pass passcode attendance mode generating 12-character uppercase alphanumeric codes (`generate12CharCode`).
  - Automatic time-based code rotation across customizable rotation windows with live countdown timers.
  - Campus Wi-Fi & IP restriction enforcement (`college_ips` setting) preventing off-campus check-ins.
  - Live student attendance counter and classroom headcount synchronization.
- **Class Representative Attendance Delegation (Rep Share) (`routes/repShare.routes.js`)**:
  - Teacher can delegate period attendance marking to designated Class Representatives (`isRep: true`).
  - Automated high-priority notification sent to the student representative with a dedicated Rep Attendance interface in `student.html`.
  - Anti-fraud verification check: requires the representative to enter a verified physical classroom headcount that must strictly match the count of marked present students before submission.
  - Complete review & finalize lifecycle: Representative submits draft → Teacher reviews draft roster, adjusts remarks, and finalizes with automatic notification dispatch.
- **Unified Live Attendance Check-in Portal (`public/attendance.html`)**:
  - Dedicated, responsive check-in page featuring a clean mode switcher between Quick Pass and QR Scanner.
  - 12-box auto-advancing OTP input with copy-paste restriction, active session verification banners, and immediate status feedback.

### *Next-Generation Timetable Studio*
*Current timetable version is not a complete/finished. It is filled with css brakes, broken page, bug filled. The `v2.3.3` will stage the complete version of time table. Currently this is forced commit fot time table.*

### *Institutional Export & Report Center (`public/export.html`, `routes/export.routes.js`, `models/export.model.js`)*
- **Dedicated Centralized Export Hub**:
  - Complete standalone reporting and export portal accessible across Admin, Teacher, and Controller portals.
- **Modular Report Generation**:
  - **Student Reports**: Student complete dossier, term-wise attendance history, leave & permission logs, and low-attendance defaulters warning letters.
  - **Class Reports**: Monthly & semester attendance registers, daily period attendance sheets, and consolidated class summaries.
  - **Subject & Faculty Reports**: Subject attendance registers, period-wise syllabus coverage & teaching notes logs, and faculty workload compliance reports.
  - **Department Reports**: Department overview, year-wise comparative performance, and institution-wide attendance analytics.
- **Automation, History & Saved Templates**:
  - Save custom filter configurations as reusable templates (`ExportTemplate`).
  - Pre-generation preview calculating estimated record counts and file sizes.
  - Background export tracking (`ExportHistory`) with unique `TR-EXP-XXXXXX` tracking IDs and direct download endpoints.

### *Performance Optimization & Infrastructure Hardening*
- **In-Memory Settings Caching (`utils/settingsCache.js`)**:
  - Introduced an in-memory cache with 60-second TTL for system settings (`pages`, `security`, `attendance`, `maintenance`), reducing database queries by up to 90% across authentication and middleware guards.
- **Write-Throttled Session Activity Monitoring (`middleware/auth.js`)**:
  - Throttled database writes to MongoDB `LoginHistory` (at most once every 60 seconds per session), eliminating severe database write pressure and connection lockups.
- **Transient Connection Resilience**:
  - Added robust connection error handling in authentication middleware (`MongoServerSelectionError`, `MongoNetworkError`, `ECONNRESET`), responding with clean 503 status codes instead of unhandled crashes.
- **Database Migration Clean-Up**:
  - Deprecated legacy string-date migration script in `utils/dbMigrator.js` in favor of standard BSON Date objects across all collections.
- **Security & CSP Updates (`server.js`)**:
  - Updated Content Security Policy (CSP) headers in Helmet to permit localhost/127.0.0.1 image sources for local development and offline QR rendering.

### *Portal Refinements & User Experience Enhancements*
- **Teacher Portal (`public/teacher.html`, `public/js/pages/teacher.page.js`)**:
  - Added "Attendance Insights" view, "My Leaves & Subs" management, and Export Center shortcut.
  - Interactive Weekly Timetable Card with visual badges for Theory, Lab, Combined, and Substitute assignments, plus PDF export.
  - Integrated live multi-method attendance launcher (Manual Roster, Rotating QR, Quick Pass, Rep Share).
- **Student Portal (`public/student.html`, `public/js/pages/student.page.js`)**:
  - Added "Mark Attendance" quick action linking to the live attendance portal.
  - Live Ongoing Session Banner alerting students in real-time when Quick Pass or QR Attendance is active for their class.
  - Dedicated Class Representative Attendance view for delegated period marking.
- **Admin Console & Controller Hub (`public/admin.html`, `public/controller.html`)**:
  - Added direct shortcuts to the Export Center in sidebar navigation.
  - Added Period Records & Teaching Notes search filtering by topic, syllabus notes, and faculty.
  - Refined Executive Principal and HOD role management modals.
- **Manage Page (`public/manage.html`)**:
  - Added Semester Dates Configuration within the Academic Year modal (defining semester start and end dates for timetable calculations and reporting).
- **Workspace Hub (`public/selector.html`, `public/js/pages/selector.page.js`)**:
  - Added Export & Report Center portal card with role-based access checks.
  - Dynamic institutional branding across headers, page titles, and footers.

### `Total 107 Files changed and updated in v2.3.2`

----------------------------------

## 🔹 `v2.3.1` — 24 August 2026 *(Features Implementation)*

### *General Changes & Updates*
- Implementation of **Selector HTML** file for teacher login. Sub-Admin features and whole admin feature access updated and linked with teacher portal. Teacher with `adminRights` can have access to admin featured pages via `selector.html`.
- Added personal `defaultAttendanceStatus` (`Present`/`Absent`/`Unmarked`) in teacher profile to pre-fill roster sheets during attendance marking.
- Each class menu now contains Add Class Advisor option.
- Logout animations, when logout button is clicked it disable all other buttons clicks and opens a Green layer to prevent further clicks.
- Added teacher notes/topic for each class.

### *Security Improvement*
- Centralized rate limiters for sensitive endpoints.
- Created validatePassword checking minimum 8 characters, uppercase, lowercase, digit, and special character.
- Added `passwordHistory` field to AdminSchema, TeacherSchema, and StudentSchema. Users are prevented from reusing their last 5 passwords. 
- Optimised Session monitor. Inactivity session timeout and automatic concurrent session termination.
- **New Settings Hub (`settings.html`)**: Centralized 9-tab configuration center covering Institution branding, Pages & Portals, Attendance policies, Feature models, Academic config, Security/Auth rules, Broadcast defaults, Change History, and System Utilities with factory reset.
- **Tri-State Portal Access**: Universal 3-state control (`Enabled`, `Disabled`, `Hidden`) for all portals. Disabled portals display a `🔒 Disabled` badge and reject access with `403 Forbidden`; hidden portals are completely removed from UI and navigation.
- **Change History & Audit Trail**: Real-time immutable logging tracking every setting modification with before/after diffs, author identity, IP, and timestamps.
- **Mandatory Location on Sign-In**: Sign is only allowed when geolocation is accepted, id denied immediate blocking. By enabling this users location is identified for security reasons and attendance marking.

### *Leave & Permission Management*

- Implemented the full end-to-end Student Leave & Permission Management workflow across the Admin, Student, and Teacher portals. Students can choose between Full Day Leave and Half Day Permission (FN - Forenoon / Morning, AN - Afternoon, or custom period range). Period attendance auto-marking will smartly flag students.

### *User Grid Management*
- **Full CRUD & Role-Specific Modal Editing**: Refactored edit modal to align with Admin design standards (`.form-grid`, `.fc2`, `.fl`, `.fg`, `.auto-txt`, `.auto-block`). Full field support across Students (Register No, Department auto-dropdown, Class auto-dropdown, Section, Course Level, Branch, Admission Year, Batch Track ID, Representative flag), Faculty (Employee ID, Department, Designation, Default Attendance Status, Sub-Admin toggle, granular 9-point privilege matrix), and Admins with automatic first/last name splitting.
- **Enhanced Actions Bar with Labeled Buttons**: Expanded action column to 330px with clear, styled text buttons (`✏️ Edit`, `🔑 Password`, `⚡ Deactivate` / `🟢 Activate`, `🔓 Unlock`, `🗑️ Delete`) styled to match Admin action layouts.
- **Status Toggling & Safe Soft-Delete**: Instant inline active/inactive status toggle and custom EAMS small confirmation dialog for deletion capturing pre-deletion snapshots in `M.UndoLog` (Recycle Bin) for 10-day recovery.
- **Attendance Record Audit & Edit**: Complete attendance grid enabling filtering by date range, department, class, and status; in-place attendance status modification (`Present`, `Absent`, `OD`, `Leave`) and period remarks with automatic student attendance counter re-synchronization.

### *Improved Activity Logs Management*
- **Logs Page**: Removed activity logs navigation and implemeneted a new `logs.html` file.
- All logs contains a unique `trackId` for tracking and built with AES-256-GCM Encryption.
- Each log audit is now clickable to open a Detail log information with multiple features.
- `LoginHistorySchema` updated with `location` and `logoutMethod`. 
- Extend LogSchema with logTrackId, encryptedPayload, sessionData, changes, attendanceSummary, actingWithAdminRights, module, subType.
- Login and logout are recorded as one single log entry. When a user logs in, the entry is created. When the user logs out (manual, timeout, or forced), the same log entry is updated with `logoutTime`, `logoutMethod: 'manual'`. 
- One log per student per day. As subsequent periods are marked throughout the day, the existing daily log is updated (updatedAt: new Date()) with the new period statuses.

### *HOD and Principal Logins v1* 
- Implemented HoD and Principal login methods to EAMS. Special features with respective to their role have been added. 

- **HOD**: Teacher role based user with isHod field true. Department-scoped oversight & approvals. Department wise stats and operation are controlled and managed. Access to `controller.html` page and `teacher.html`

- **Principal**: Admin role user with adminFlag: 'principal' → College-wide oversight & institutional governance. Access to `controller.html` page. Overall collage level management. 

- `controller.html` - Dashboard, Attendance Overview, Leave Approvals,  Faculty Overview, Student Directory, Period Records & Teaching Notes, Defaulters Report, Attendance Reports & Analytics, Broadcast Hub, Academic Calendar, Timetable View.

### `Total 90 Files changed and updated in v2.3.1`

----------------------------------

## 🔹 `v2.3` — 14 August 2026 *(Frontend Restructure)*

### *Changes of Frontend Restructure*
A complete rotation of code and file restructure. This adds an additional important security.

- All HTML files moved to `public/` folder, and each file's css and js are separated from main html file.
- Updated backend for frontend changes.
- Moved `CHANGELOG.MD` again to main directory.
- Modified entire `/models` dir, a complete restructure.
- Moved `start.js` to `scripts/` and its now available publicly.

### *General Changes & Fixes*
- Improved Session Monitor and Logins
- Improved Loading time and restructured API Calls in admin page.
- Replaced the 11 parallel full-collection fetches at startup in admin.page.js with fetching only counts
- `JWT_SECRET` default fallback removed (security)
- New auth endpoints: `/report-unknown`, `/verify-password`, full `/login-history`
- Admin page loading toasts + dashboard `/counts`

### `Total 63 Files changed and updated in v2.3`

----------------------------------

## 🔹 `v2.2.9` — 18 July 2026 *(Performance Improvement Update)*

### *V1 Changes of Performance Improvement*

- **Frontend (`admin.html`, `teacher.html`)**
    - Dashboard: split init into fast path + deferred widgets (attendance-overview, defaulters, unmarked-teachers) with `AbortController` 8s timeout & per-widget retry.
    - Students: cascade filter (year → batch → dept → class → section), Show List always enabled, default sort by `regNo`, limit=65, client-side live search, column sort triggers server re-fetch.
    - Teachers: dept dropdown uses `_id`, GET filtered by `?deptId=` param.
    - Reports/Analytics: date range gate on all three report generators.
    - Activity Logs: cursor-based pagination (initial 50, Load More via `?before=`), switched to `_logData` array instead of `DB.get('logs')`.
    - Classes/Subjects: `openCD` uses roster mode (`?classId=X&roster=1`), `studentCount` shown from server-side aggregation.
    - ETA: dropped localStorage history persistence; now computed live from current-session task durations.

- **Backend (`routes/*.js`)**
    - `students.routes.js`: response shape changed to `{data, total, page, hasMore}`, academic year format auto-conversion (`2025-2026` → `2025-26`).
    - `logs.routes.js`: sort/filter/cursor uses `createdAt` instead of `time`.
    - `teachers.routes.js`: GET supports `?deptId` (ObjectId) and `?dept` (code).
    - `attendance.routes.js`: filter-required guard + selective student query (only referenced `studentTrackId`s).
    - `dashboard.routes.js`: `/summary` wrapped in try/catch.

- **Database Models (`models/*.js`)**
    - Added 14 indexes across Student, Teacher, Class, Subject, Assignment, Log schemas.
    - TeacherSchema: added `deptId` and `deptCode` fields.
    - LogSchema: added `{createdAt: -1}` index.

- **Migration (`scripts/backfillTeacherDeptId.js`)**
    - One-shot migration that matches `Teacher.department` (case-insensitive) against `Department.name/code/threeLetterCode` and sets `deptId`+`deptCode`.

- **Utilities (`utils/logAction.js`, `start.js`)**
    - `logAction` fixes for new field names.
    - `start.js`: `addTeacher`/`addAdmin`/`addStudent` now create `User` entries; `_demoTeachers` sets `deptId`/`deptCode`; removed `password` from User.create params.

*Still multiple bugs and fixes to be made. Cureently version 1 of improvement is done*

### `Total 19 Files changed and updated in v2.2.9`

----------------------------------

## 🔹 `v2.2.8` — 12 July 2026 *(Security & Enhancement Update)*

### *General Changes & Fixes*

- `routes/auth.routes.js` & `middleware/auth.js`
    - Added express-rate-limit middleware to `/login` endpoint (10 attempts per IP per 15 minutes).
    - Implemented automatic account lockout after 3 failed attempts (15-minute timeout).
    - Fixed `authMiddleware` to use freshly-queried user document instead of stale JWT payload for real-time permission checks.
    - Improved Bearer token validation with proper scheme checking.
    - Added current-password verification to password change endpoint.
    - Enhanced error handling with generic "Invalid credentials" message (prevents username enumeration).
    - Added `mustChangePassword` field to login response for forced password change flow.

- `models/users.models.js` & `models/features.models.js`
    - Added `select: false` to password fields on Admin/Teacher/Student schemas.
    - Enhanced LoginHistory schema for lockout attempt tracking and timestamps.
    - Token hashes (SHA-256) stored instead of plain JWT strings.

- `config/index.js`
    - Removed hardcoded default password fallbacks. Now requires explicit environment variable configuration.

- `routes/students.routes.js`, `routes/users.routes.js`, `routes/profile.routes.js`
    - Fixed password hash exposure in `GET /api/students` endpoint.
    - Added NoSQL injection prevention with query parameter sanitization.
    - Fixed `new RegExp()` crashes with input escaping and try/catch protection (6 locations).
    - Corrected broken `'Manage User'` authorization checks (3 locations).
    - Fixed `isTimeTableCoordinator` permission detection.

- `server.js`
    - Hardened CORS configuration: changed from `origin: true` to explicit allow-list in production.
    - Improved error handling across all async route handlers.

- Session & Security Enhancements
    - Implemented single-session enforcement (all previous sessions killed on new login).
    - Added security headers support (helmet-compatible structure).
    - Improved logout endpoint with proper HTTP status codes.
    - Fixed raw JWT token exposure in API responses.

### *Dependencies*
- Added `express-rate-limit` package for login protection.
- Added `nodemon` to devDependencies (fixes `npm run dev` on fresh clones).
- Reviewed `xlsx` package: HIGH-severity CVEs noted (GHSA-4r6h-8v6p-xvw6, GHSA-5pgg-2g8v-p4x9).

### Started
- Tried to improve real time page loading in admin.html. Next update includes final look of Page Loading.

### `Total 24 Files changed and updated in v2.2.8`

----------------------------------

## 🔹 `v2.2.7` — 06 July 2026 *(Minor & Forced Update)*

### *General Changes & Fixes*
- `admin.html`
    - Improved Add Teacher modal. Added Page option( UI only ) [PENDING!]
    - Added Acadamic Year & Semester selection automatically from manage page and API.
    - Fixed some assignments backend bugs.

- `manage.html` (Major Changes!)
    - Added Page loaders.
    - Introduction to new `Years` Menu. acadamic & semester years are managed from here.
    - Reworked manage UI completely. A fresh rework for better user experience.
    - Saving dates in DB with draft and finalize logic. [PENDING!]

- `doLogout()` function updated in all files.

Added & Improved to above changes and bugs in backed routes, middlewares and models.

### `Total 21 Files changed and updated in v2.2.7`

----------------------------------

## 🔹 `v2.2.5` — 27 June 2026 *(Minor & Forced Update)*

### *General Changes & Fixes*
- `admin.html`
    - Fixed Teacher page API bug. Teacher details display fixed.

- `teacher.html`
    - My Profile fields + Assigned Classes empty.
    - Updated UI for new Attendance Method. Added PeriodNumber column **(bug exist)**
    - Tried to removed localStorage method completely. **(paritially)**

- `control.html`
    - Added new Collections in Db, reflecting it in control panel

- `attendance.routes.js` & other routes
    - Updated backend for new Attendance Method. `ClassAttendance`, `StudentAttendance` method. 

### *File Structure v2.0*
Each file has huge lines of code. Introduction of file structures will make it easy to understand the code and easy for file accessing. Version v2.0 brings `model.js` file separation.

#### Backend:
- `models/`
    - `attendance.models.js` - Reworked Attendance model, `AttendanceSchema` is now splited into `ClassAttendanceSchema` `StudentAttendanceSchema`.
    - `adders.models.js`, `admin.models.js`, `attendance.models.js`, `departments.models.js`, `exams.models.js`, `manage.models.js`, `timetable.models.js`, `users.models.js`

### `Total 19 Files changed and updated in v2.2.5`

----------------------------------

## 🔹 `v2.2.4` — 26 June 2026 (Complete Update)

### General Changes & Fixes
- `admin.html`
    - Tried to removed localStorage method completely. (paritially)
    - Reworked Add Teacher model.
    - Reworked trackId generation & last name spilter modal.
    - Edit Teacher modal in the Admin panel updated. (Still a bug exist)

- `student.html`
    - Updated Force Password Change menu.

- `model.js`
    - - Merged `SessionSchema` fields into `LoginHistorySchema`
    - Added `lastActivity` tracking field to session history in `LoginHistorySchema`.
    - Updated `TeacherSchema` specials options.
    - `UserSchema` updated and related apis.

- Added `/ping` POST endpoint in auth routes to report user activity and extend active sessions.
- Created `utils/sessionMonitor.js` to monitor active user sessions and handle auto-logout/extensions in the background.
- Updated authentication routes, middleware, and user/student/teacher routes to transition from the deprecated `active` boolean field to the new `status` enum field on `User`.
- Rewrote the client-side session checker in `services/logout.services.js` to perform backend-driven active session checks and pinging.
- Removed `start.js` from public directory.

### Introduction to File Structure v1.0 (new)
Each file has huge lines of code. Introduction of file structures will make it easy to understand the code and easy for file accessing. Version v1.0 brings `server.js` file separation.

#### Backend:
- Changes made:
    - `/config` - new dir contains - `index.js`, `db.js`.
    - `/middleware` - new dir contains - `auth.js`, `maintenance.js`.
    - `/routes` - new dir contains - `assignments.routes.js`, `attendance.routes.js`, `auth.routes.js`, `calendar.routes.js`, `classes.routes.js`, `dashboard.routes.js`, `departments.routes.js`, `examAttendance.routes.js`, `exams.routes.js`, `grievances.routes.js`, `index.js`, `liveSession.routes.js`, `logs.routes.js`, `manageAdmins.routes.js`, `notifications.routes.js`, `profile.routes.js`, `settings.routes.js`, `studentPortal.routes.js`, `students.routes.js`, `subjects.routes.js`, `system.routes.js`, `teachers.routes.js`, `timetable.routes.js`, `undo.routes.js`, `users.routes.js`.
    - `/utils` - new dir contains - `dateUtils.js`, `examUtils.js`, `logAction.js`, `serverState.js`.

    - `files/` - collections of files for readability. Project program files are now much easier to access and understand. Moved `CHANGELOG.MD` to `files/` directory.

### Security Improvements v1.0 
Made first step to improve logins and logouts. Introduction of `checkSessionExpiry()` function in all html files brings auto logout of user login after *45* minutes. This improvements needs more changes currently its at version 1, futher changes will include more improvements.

#### Login
- `checkSessionExpiry()` - auto logout of user login after *45* minutes.
- Improved backend api.

#### Logout
- `doLogut()` - completely reworked.
- Improved backend api.

### `Total 54 Files changed and updated in v2.2.4`

----------------------------------

## 🔹 `v2.2.0` — 14 June 2026 (Major Update)

### General Changes & Fixes
- `admin.html`
    - Deleted `pg-maintenance` an unused page.
    - `Add Subject` model bug fixed and improved user experience.
    - Fixed `No Student Found` and `No Teacher Found` messages bug  in Students and Teachers page - `initDB()` function fixed.
    - `Activity Log` page and `Analytics/Reports` No Data Found message bug fixed.
    - Add Class & Add Subject modal auto-select dept bug
    - `initAdminReports`, `tab('dept')`, `genDeptRpt()`, `genOverallRpt()`, `genStuRpt()`, `expAdminRpt('current','xlsx')`functions fixed.

- `models.js`
    - Removed `PasswordSchema`, `ManageSchema`, `StudentUserSchema` 
    - Added `LoginHistorySchema` for tracking login history.
    - Updated UserSchema, AdminSchema, TeacherSchema, StudentSchema, SettingsSchema and small changes made in models.
    - Default passwords are now refered from `.env` -> `config.js` file for more security.

- `server.js`
    - Seed Defaults(admin) to both UserSchema and AdminSchema, Moved M.Manage into settings menu. Changed all `M.User` to `M.user`. Fixed `StudentUser` and `Student`.
    - Delete password is redefined. 
    - Fixed Login (`api/auth/login`, `api/auth/change-password`) shifted `User` to respective user Schema.
    - `GET /api/students` and `GET /api/users` endpoints fixed and UserSchema changes.

- `control.html`
    - Updated with many settings in `control.html`. Each page, model and function has settings.
    - Added key label for more information.

### Manage Page (new)
A new Manage page is added to admin.html. This page defines College working days and exam dates. To Mark working days, leaves, holidays, and daily working timings and scheduling exams and track hall-wise attendance.

- Changes made:
    - `server.js` - `api/manage` endpoints for manage page.
    - `models.js` - `ManageSchema` added in models
    - `admin.html` - Reference added for `manage.html`.

----------------------------------

## 🔹 v2.1.1 — 06 June 2026 (Forced Update)

- `server.js`
    - Waste update, forgetten log of update :(.
    - Fixed Data management apis

- `control.html`
    - Fixed Data Management Page, Improved security in Data Management Page.
    - When logout, auto clears all browser caches.

- `index.html`
    - Removed default seeders (Teacher, Student) from db.

- `admin.html`
    - Reworked pages navigators
    - Fixing Empty data message(No data found.)

### ⚠️ Yet to Finish
- Add subject model bug.
- No student found, teacher found messages not display correctly.
- Activity log page bug.

----------------------------------

## 🔹 v2.1.0 — 05 May 2026 (Complete Update)

- `admin.html`
    - CSS converted to compact format.
    - Updated toast functions (`showToast`, `dbToast`)
    - Removed Old bulk Menu . 
- `bulk.html`
    - Remove 'Add Admin' Menu, Because No special admin id for any one.
    
### ✨ Added
- Add Clear button in Add Department Menu, Add Student Menu, Add Teacher Menu.

### 🔧 Updated
- Restructure with 2-digit code field in Add Department Menu
- Teacher trackId definition
- Changed showToast to dbToast for database actions.
- First step towards Setup wizard update.

### 🐛 Fixed
- Track Id generation bugs.

### ⚠️ Yet to Finish
- Bug in class & section page, clicking on department is not functioning

----------------------------------
## 🔹 v2.0.0 — 27 Apr 2026 (Complete Update)

### ✨ Added
- Introduction of Track ID generation
- Track ID column in teachers & students table
- In department menu, Hod trackId, CourseType, branch values added.
- Added Page loaders in `control.html` and `admin.html` files.
- Added Auto values updating in Add Student menu and Add department menu.

### 🔧 Updated
- Admin Track ID generation logic to allow department numbers
- Add department Menu updated.
- Shifted Bulk Menu to `bulk.html`.
- Complete changes in Add Student menu.

### 🐛 Fixed
- Fixed User Grid Page.
- Track ID generation error when department number used
- Missing trackId field in add teacher form
- Display issue with trackId values

### ⚠️ Yet to Finish
- Track Id generation bugs
- Add Clear button in Add Department Menu, Add Student Menu, Add Teacher Menu.
- Restructure with 2-digit code field in Add Department Menu


### 📁 Files Changed
- `admin.html` ------- `Complete changes`
- `server.js` -------- `Minor changes`
- `models.js` -------- `Minor changes`
- `bulk.html` -------- `Minor fixes`
- `control.html` ---- `Major fixes`  
<br><br>
----------------------
## 🔹 v1.1.0 — 27 Apr 2026 (Complete Update)

### ✨ Added
- Introduced ChangeLog.md file
- All updates, changes, new features, bug fixes and other information will be logged in this file

### 📁 Files Changed
- `CHANGELOG.md` - New File Added

---------------------