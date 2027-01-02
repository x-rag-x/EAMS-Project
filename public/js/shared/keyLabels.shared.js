/**
 * public/js/shared/keyLabels.shared.js
 * Shared interactive hover detail card system for `.key-label` badges
 * across Settings & Security Hub (settings.html) and Control Center (control.html).
 */
(function (global) {
  'use strict';

  function escHtml(str) {
    if (!str && str !== 0) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var KEY_EXPLANATIONS = {
    "institutionName": {
      "type": "string",
      "name": "Full Institution Name",
      "desc": "The official accredited name of the college or university, displayed across report headers, hall tickets, transcripts, and formal document exports.",
      "neutral": "Defines the institutional headline in PDF exports, login cards, and official administrative announcements."
    },
    "institutionShort": {
      "type": "string",
      "name": "Short Name / Acronym",
      "desc": "Official abbreviated name or acronym (e.g. VCET, MIT) used in compact navigation bars, mobile headers, and student register number prefixes.",
      "neutral": "Sets the identity tag shown in badges, breadcrumbs, compact headers, and system audit logs."
    },
    "institutionTagline": {
      "type": "string",
      "name": "Accreditation Tagline",
      "desc": "Accreditation status and institutional affiliations (e.g. 'Autonomous | Approved by AICTE | Affiliated to Anna University').",
      "neutral": "Rendered as an official accreditation subtitle on printed PDF reports, grade sheets, and letterhead headers."
    },
    "institutionAddress": {
      "type": "string",
      "name": "Campus Address",
      "desc": "Complete physical postal address of the institution for official correspondence and regulatory compliance.",
      "neutral": "Populates official institutional footer and contact blocks across generated attendance summaries and reports."
    },
    "institutionEmail": {
      "type": "string",
      "name": "Official Contact Email",
      "desc": "Primary institutional email address used as the sender contact for automated notifications, alerts, and system dispatches.",
      "neutral": "Displays as the official reply-to and inquiry contact address across student and faculty portals."
    },
    "institutionPhone": {
      "type": "string",
      "name": "Contact Phone",
      "desc": "Primary administrative phone number or PBX switchboard line for institutional contact and emergency inquiries.",
      "neutral": "Shown in system contact footers, error dialogues, and automated message dispatches."
    },
    "institutionWebsite": {
      "type": "string",
      "name": "Website URL",
      "desc": "Canonical domain URL of the college or university portal.",
      "neutral": "Hyperlinked in official notifications, communication dispatches, and footer copyright statements."
    },
    "pageStudents": {
      "type": "tristate",
      "name": "Students Portal (student.html)",
      "enabledLabel": "Accessible",
      "desc": "Master Tri-State access and visibility controller for student self-service portal (student.html) and mobile views.",
      "effects": {
        "enabled": "Accessible: Students can log in, view live attendance rosters, check OD/leave status, timetable schedules, and scan attendance QR codes.",
        "disabled": "Disabled: Portal card displays a 'Locked / Paused' badge in selectors. Student login is paused with a maintenance notice; API returns 403 STUDENTS_LOGIN_PAUSED.",
        "hidden": "Hidden: Completely hides the student portal link from navigation, role selectors, and public UI. Direct URL access is blocked."
      }
    },
    "pageTeachers": {
      "type": "tristate",
      "name": "Teachers Portal (teacher.html)",
      "enabledLabel": "Accessible",
      "desc": "Master Tri-State access and visibility controller for faculty portal (teacher.html) and classroom attendance management.",
      "effects": {
        "enabled": "Accessible: Faculty can log in, record attendance (Quick Pass, Live QR, CR delegation), manage student rosters, and submit leave requests.",
        "disabled": "Disabled: Faculty portal card displays as 'Locked'. Teacher login is suspended with a temporary pause banner; marking endpoints reject writes.",
        "hidden": "Hidden: Completely removes the teacher portal option from the role selector and workspace navigation. Direct URL navigation is blocked."
      }
    },
    "pageController": {
      "type": "tristate",
      "name": "Controller Hub (controller.html)",
      "enabledLabel": "Enabled",
      "desc": "Master Tri-State access controller for Controller Hub (controller.html) executive command centre and real-time radar.",
      "effects": {
        "enabled": "Enabled / Accessible: Authorized Principals, HODs, and Controllers can access campus radar, defaulter threshold bands, and live attendance tracking.",
        "disabled": "Disabled: Controller Hub card appears in the selector with a 'Locked / Maintenance' badge. Dashboard metrics and approval actions are frozen.",
        "hidden": "Hidden: Completely removes the Controller Hub card from the workspace launcher. Direct access to controller.html is blocked."
      }
    },
    "pageRooms": {
      "type": "tristate",
      "name": "Room & Board Facilities (rooms.html)",
      "enabledLabel": "Enabled",
      "desc": "Master Tri-State access controller for Room & Board Facilities management (rooms.html) and hostel roll-call modules.",
      "effects": {
        "enabled": "Enabled / Accessible: Wardens and facility coordinators can manage room allocations, resident check-ins, boarder roll calls, and smart boards.",
        "disabled": "Disabled: Facility management card appears locked in launcher. Allocation modifications and roll-call submissions are paused.",
        "hidden": "Hidden: Completely hides Room & Board Facilities from workspace selector and navigation menus."
      }
    },
    "pageManage": {
      "type": "tristate",
      "name": "Data & Calendar Manager (manage.html)",
      "enabledLabel": "Enabled",
      "desc": "Master Tri-State access controller for academic calendar, term dates, and exam scheduling tools (manage.html).",
      "effects": {
        "enabled": "Enabled / Accessible: Administrators can configure batch schedules, term calendars, working day patterns, and examination sessions.",
        "disabled": "Disabled: Displays with a 'Locked' badge in the workspace selector. Scheduling forms are read-only to prevent concurrent edits.",
        "hidden": "Hidden: Completely removes Data & Calendar Manager from the workspace selector and navigation."
      }
    },
    "pageBulk": {
      "type": "tristate",
      "name": "Bulk Upload Portal (bulk.html)",
      "enabledLabel": "Enabled",
      "desc": "Master Tri-State access controller for mass CSV and Excel spreadsheet ingestion pipelines (bulk.html).",
      "effects": {
        "enabled": "Enabled / Accessible: Administrators can execute mass data ingestion for student rosters, faculty accounts, and timetable mappings.",
        "disabled": "Disabled: Bulk portal appears locked. File upload endpoints reject file parsing and database writes to prevent unverified batch changes.",
        "hidden": "Hidden: Completely hides the Bulk Upload portal from the workspace selector and admin navigation."
      }
    },
    "pageTimeTable": {
      "type": "tristate",
      "name": "Timetable Hub (timetable.html)",
      "enabledLabel": "Enabled",
      "desc": "Master Tri-State access controller for master weekly period schedule and hall allocator (timetable.html).",
      "effects": {
        "enabled": "Enabled / Accessible: Department coordinators can build, edit, and publish weekly period timetables and lecture hall assignments.",
        "disabled": "Disabled: Timetable Hub card displays locked. Schedule builders are frozen; existing schedules remain in read-only mode.",
        "hidden": "Hidden: Completely hides Timetable Hub from workspace selector and navigation."
      }
    },
    "pageSelector": {
      "type": "tristate",
      "name": "Workspace Selector Hub (selector.html)",
      "enabledLabel": "Enabled",
      "desc": "Controls the post-authentication role launcher hub (selector.html) for multi-role institutional users.",
      "effects": {
        "enabled": "Enabled / Accessible: Users with multiple roles (e.g. HOD who also teaches) see the interactive workspace launcher card hub upon login.",
        "disabled": "Disabled: Bypasses the launcher hub with a locked notice; directly routes authenticated faculty to their primary default dashboard (teacher.html).",
        "hidden": "Hidden: Completely suppresses selector.html; automatically redirects users straight to their primary role page upon login."
      }
    },
    "pageHostel": {
      "type": "tristate",
      "name": "Hostel Management Portal (hostel.html)",
      "enabledLabel": "Enabled",
      "desc": "Master Tri-State access controller for hostel resident management, block allocations, and nightly roll-call verification.",
      "effects": {
        "enabled": "Enabled / Accessible: Wardens and residential staff have full access to nightly roll-calls, student passes, and block allocations.",
        "disabled": "Disabled: Displays lockout notification. Hides the Wardens tab in Executive Roles & Access, and pauses roll-call submissions.",
        "hidden": "Hidden: Completely restricts and hides the Hostel Portal from workspace selector, and removes the Wardens tab from Executive Roles."
      }
    },
    "pageTrust": {
      "type": "tristate",
      "name": "Trust & Devices Management",
      "enabledLabel": "Enabled",
      "desc": "Master Tri-State access controller for the student cryptographic device registry and trust score audit console.",
      "effects": {
        "enabled": "Enabled / Accessible: Administrators have complete access to the Trust & Devices console, ledger audits, and ticket issuance.",
        "disabled": "Disabled: Locks the Trust & Devices tab in admin console with an administrative maintenance notice.",
        "hidden": "Hidden: Completely hides Trust & Devices Management from the admin navigation sidebar and restricts direct navigation."
      }
    },
    "pageEvents": {
      "type": "tristate",
      "name": "Campus Events & OD",
      "enabledLabel": "Enabled",
      "desc": "Master Tri-State access controller for the Events module across teacher, student, manage, and controller portals.",
      "effects": {
        "enabled": "Enabled / Accessible: Staff and students can browse, create, register for, check in to, and approve campus events.",
        "disabled": "Disabled: Shows a maintenance lock notice on Events tabs and pauses all Events API requests.",
        "hidden": "Hidden: Completely hides Events navigation items across portals and blocks direct Events API access."
      }
    },
    "pageExport": {
      "type": "tristate",
      "name": "Export & Report Center (export.html)",
      "enabledLabel": "Enabled",
      "desc": "Controls access to institutional attendance registers, batch PDF generation, and workload reports.",
      "effects": {
        "enabled": "Enabled / Accessible: Staff can generate and export institutional attendance registers and PDF reports.",
        "disabled": "Disabled: Export Center card appears locked with an administrative maintenance notice.",
        "hidden": "Hidden: Hides the Export Center card from the workspace launcher."
      }
    },
    "pageControl": {
      "type": "tristate",
      "name": "Control Dashboard (control.html)",
      "enabledLabel": "Enabled",
      "desc": "Controls access to system health, server diagnostics, and operational administration.",
      "effects": {
        "enabled": "Enabled / Accessible: Authorized administrators can monitor server health, system metrics, and audit feeds.",
        "disabled": "Disabled: Locks the Control Dashboard card in the workspace launcher.",
        "hidden": "Hidden: Hides Control Dashboard from launcher menus."
      }
    },
    "pageLogs": {
      "type": "tristate",
      "name": "Activity Logs (logs.html)",
      "enabledLabel": "Enabled",
      "desc": "Controls access to cryptographic tamper-evident audit logs and security event records.",
      "effects": {
        "enabled": "Enabled / Accessible: Administrators can review tamper-evident system logs and security transactions.",
        "disabled": "Disabled: Locks access to the audit logs hub.",
        "hidden": "Hidden: Hides Activity Logs from the workspace launcher."
      }
    },
    "bulkChatUi": {
      "type": "boolean",
      "name": "Bulk Batch Chat UI",
      "desc": "Controls visibility of the live collaboration chat drawer inside bulk import review batches (bulk.html).",
      "trueEffect": "Enables the batch collaboration chat thread so advisors and reviewers can exchange notes on import batches.",
      "falseEffect": "Hides the batch collaboration chat UI across bulk import workflows."
    },
    "requireHodApproval": {
      "type": "boolean",
      "name": "Require HOD Approval for Leaves",
      "desc": "Mandates department head sign-off on faculty leave requests prior to principal review.",
      "trueEffect": "Faculty leave requests must be approved by the Department Head before reaching the Principal.",
      "falseEffect": "Faculty leave requests can bypass HOD review and escalate directly to Principal."
    },
    "teacherInactivityMins": {
      "type": "number",
      "name": "Faculty Inactivity Timeout (Minutes)",
      "desc": "Maximum idle time permitted for faculty sessions before automatic token expiration.",
      "neutral": "Defaults to 10 minutes. Higher values allow longer idle periods between period marks."
    },
    "maxSessionLifetimeHours": {
      "type": "number",
      "name": "Maximum Session Lifetime (Hours)",
      "desc": "Absolute upper bound on session lifetime regardless of user activity.",
      "neutral": "Defaults to 24 hours. After this duration, users must authenticate afresh."
    },
    "studentDeviceSessionLifetimeDays": {
      "type": "number",
      "name": "Student Device Session Lifetime (Days)",
      "desc": "Cryptographic authentication token lifetime for registered student devices.",
      "neutral": "Defaults to 15 days, aligning with the 15-day bi-weekly re-authentication policy."
    },
    "markAttendance": {
      "type": "boolean",
      "name": "Mark Attendance (Master Switch)",
      "desc": "Global kill-switch controlling all real-time attendance marking operations across the institution.",
      "trueEffect": "Attendance marking is active across Quick Pass, QR Live Scan, and Class Representative delegations.",
      "falseEffect": "Freezes all attendance recording institution-wide; teachers and representatives cannot mark or submit rosters."
    },
    "quickPass": {
      "type": "boolean",
      "name": "Quick Pass Attendance",
      "desc": "One-click whole-class attendance entry mode designed for rapid classroom roll call.",
      "trueEffect": "Teachers can mark entire classes in seconds with bulk present/absent toggles and fast review.",
      "falseEffect": "Disables Quick Pass mode; teachers must use QR sessions or manual individual roll calls."
    },
    "liveSessions": {
      "type": "boolean",
      "name": "Live Passcode Sessions",
      "desc": "Dynamic rotating QR passcode self-attendance mechanism projected on smart classroom displays.",
      "trueEffect": "Enables rotating QR codes with 15-60s cryptographic rotation for student self-scanning.",
      "falseEffect": "Disables dynamic QR sessions; students cannot scan to mark attendance."
    },
    "forwardToRep": {
      "type": "boolean",
      "name": "Forward to Class Representative",
      "desc": "Allows faculty members to securely delegate period attendance recording to the designated class representative.",
      "trueEffect": "Faculty can assign a period's roll call to the authenticated class representative in emergencies.",
      "falseEffect": "Disallows delegation; only the assigned faculty member can record and submit attendance."
    },
    "allowAttendanceEdit": {
      "type": "boolean",
      "name": "Allow Attendance Edit",
      "desc": "Controls whether faculty can revise attendance records after initial submission.",
      "trueEffect": "Teachers can adjust previously submitted rosters within the backdate and lock duration window.",
      "falseEffect": "Submissions are permanently immutable once submitted; only Superadmins can authorize corrections."
    },
    "requirePeriodRemark": {
      "type": "boolean",
      "name": "Require Mandatory Period Remark",
      "desc": "Enforces syllabus coverage or instructional remarks before an attendance submission is accepted.",
      "trueEffect": "Teachers must enter a syllabus or session note before the system allows attendance submission.",
      "falseEffect": "Session remarks field is optional; attendance can be saved without entering text notes."
    },
    "forceTimetableSlots": {
      "type": "boolean",
      "name": "Force Only Timetable Slots",
      "desc": "Restricts attendance recording strictly to officially scheduled periods and rooms.",
      "trueEffect": "Teachers can only take attendance for periods, subjects, and rooms officially allocated in their timetable.",
      "falseEffect": "Allows flexible ad-hoc marking for substituted, combined, or rescheduled class sessions."
    },
    "timetableMatch": {
      "type": "select",
      "name": "Timetable Match Policy",
      "desc": "Defines validation behavior when marking unscheduled periods (warn, allow, or block).",
      "neutral": "Warn alerts teachers while allowing mark; Allow permits freely; Block forbids marking unscheduled slots."
    },
    "maxAttendanceBackdateDays": {
      "type": "number",
      "name": "Max Attendance Backdate (Days)",
      "desc": "Maximum number of past days for which a faculty member can retroactively record or update attendance.",
      "neutral": "Restricts historical edits (e.g. 3 days). Sessions older than this threshold require administrator unlock."
    },
    "autoLockAttendanceHours": {
      "type": "number",
      "name": "Auto-Lock Period (Hours)",
      "desc": "Elapsed hours after class conclusion before an attendance submission is automatically locked against further edits.",
      "neutral": "Locks submitted attendance records after specified hours (e.g. 24h), preventing subsequent faculty tampering."
    },
    "rotationCount": {
      "type": "number",
      "name": "Live Session Rotations",
      "desc": "Number of consecutive dynamic QR code rotations generated per live attendance session.",
      "neutral": "Controls how many QR refresh cycles occur (e.g. 2 rotations) before the live session automatically terminates."
    },
    "rotationTimeSec": {
      "type": "number",
      "name": "Rotation Duration (Seconds)",
      "desc": "Lifespan in seconds of each dynamic cryptographic QR passcode before cycling to the next token.",
      "neutral": "Sets QR token validity duration (e.g. 60s). Shorter intervals prevent unauthorized photo sharing or proxy scanning."
    },
    "defaultAttendanceStatus": {
      "type": "string",
      "name": "System Default Roster State",
      "desc": "Initial default status pre-assigned to all students upon opening a fresh attendance session.",
      "neutral": "Preset to 'Present' (for exception marking absentees) or 'Absent' (requiring affirmative check-in per student)."
    },
    "annualLeaveQuota": {
      "type": "number",
      "name": "Annual Total Leave Quota (Days)",
      "desc": "Total annual aggregate leave days allocated to permanent faculty members before loss-of-pay.",
      "neutral": "Sets maximum annual paid leave allowance (e.g. 15 days) across all general leave categories."
    },
    "casualLeaveAllowance": {
      "type": "number",
      "name": "Casual Leave (CL) Allowance",
      "desc": "Annual entitlement cap for short-term personal or unforeseen casual absences.",
      "neutral": "Caps casual leave days (e.g. 12 days per year); applications exceeding this deduct from LOP."
    },
    "medicalLeaveAllowance": {
      "type": "number",
      "name": "Medical Leave (ML) Allowance",
      "desc": "Dedicated annual pool of sick leave days allocated for genuine health conditions.",
      "neutral": "Limits medical leave days (e.g. 10 days per year); consecutive claims require doctor documentation."
    },
    "earnedLeaveAllowance": {
      "type": "number",
      "name": "Earned Leave (EL) Allowance",
      "desc": "Annual accrued vacation or earned leave quota credited based on active service.",
      "neutral": "Defines earned leave allocation (e.g. 15 days) eligible for vacation periods or rollover."
    },
    "maxConsecutiveLeaveDays": {
      "type": "number",
      "name": "Max Consecutive Leave Days",
      "desc": "Upper limit of continuous leave days that can be approved without institutional executive escalation.",
      "neutral": "Leaves exceeding this threshold (e.g. 3 consecutive days) trigger mandatory Principal approval."
    },
    "medicalDocThresholdDays": {
      "type": "number",
      "name": "Medical Certificate Due (Days)",
      "desc": "Consecutive medical leave duration that triggers mandatory medical certificate attachment.",
      "neutral": "Absences meeting or exceeding this number (e.g. 3 days) require an uploaded medical certificate to submit."
    },
    "requireSubstitution": {
      "type": "boolean",
      "name": "Require Mandatory Period Substitution",
      "desc": "Enforces faculty peer substitution for all affected timetable periods before leave submission.",
      "trueEffect": "Faculty must identify and secure substitute teachers for every affected period before leave submits.",
      "falseEffect": "Leave can be submitted without prior peer substitution; department arranges coverage post-approval."
    },
    "allowPeriodLeave": {
      "type": "boolean",
      "name": "Allow Hour / Period Permission Leaves",
      "desc": "Enables short-duration permission passes (1-2 periods) without deducting half or full leave days.",
      "trueEffect": "Faculty can apply for 1-2 period permission leaves for urgent work without full-day quota deduction.",
      "falseEffect": "Restricts faculty leave to full-day or standard half-day units only."
    },
    "allowSwaps": {
      "type": "boolean",
      "name": "Allow Class Swaps",
      "desc": "Lets two teachers take each other's class once, from My Schedule.",
      "trueEffect": "Teachers can ask a colleague to swap. It is final when the colleague accepts, and the HOD can cancel it before the class begins.",
      "falseEffect": "Teachers cannot ask for a swap. Swaps that were already accepted stay."
    },
    "carryForward": {
      "type": "boolean",
      "name": "Carry Forward Unused Earned Leaves",
      "desc": "Controls whether unexhausted earned leave days rollover into the subsequent academic calendar year.",
      "trueEffect": "Unused earned leave balances accumulate and carry over into the next academic year.",
      "falseEffect": "Unused earned leaves lapse automatically at the end of the academic year."
    },
    "autoEscalatePrincipal": {
      "type": "boolean",
      "name": "Auto-Escalate to Principal if HOD Unresponsive",
      "desc": "Automated escalation trigger when an HOD fails to review a pending leave request within timeout.",
      "trueEffect": "Unreviewed leave requests automatically escalate to the Principal's dashboard after the deadline.",
      "falseEffect": "Requests remain in the HOD's approval queue indefinitely until explicit manual action is taken."
    },
    "modelLeave": {
      "type": "boolean",
      "name": "Student & Faculty Leave / OD Subsystem",
      "desc": "Master feature toggle for the entire leave and on-duty application and approval workflow engine.",
      "trueEffect": "Leave and OD applications, multi-tier approvals, and substitution workflows are fully operational.",
      "falseEffect": "Disables the leave module globally; hides application forms, approval queues, and leave tabs."
    },
    "modelGrievances": {
      "type": "boolean",
      "name": "Grievance Redressal System",
      "desc": "Feature toggle for student, faculty, and parent grievance lodging and resolution workflows.",
      "trueEffect": "Users can file anonymous or named grievances, and administrators can manage resolution SLAs.",
      "falseEffect": "Hides the grievance redressal portal and blocks grievance submission endpoints."
    },
    "modelArchive": {
      "type": "boolean",
      "name": "Archive and Vault",
      "desc": "Moves finished batches and old grievances to an encrypted Google Drive vault.",
      "trueEffect": "Sudo Admins can archive a finished batch from the Control Panel, and the daily grievance and integrity jobs run.",
      "falseEffect": "Nothing is archived and the vault cannot be opened."
    },
    "modelExams": {
      "type": "boolean",
      "name": "Examination & Internal Assessment Module",
      "desc": "Controls access to examination scheduling, hall ticket generation, and internal marks compilation.",
      "trueEffect": "Enables exam schedules, assessment scoring, hall ticket clearance, and marks entry.",
      "falseEffect": "Disables examination interfaces and restricts marks entry tools across all portals."
    },
    "modelNotifications": {
      "type": "boolean",
      "name": "Push Notification & Alert Dispatcher",
      "desc": "Enables real-time push notification banners, SMS dispatches, and email event triggers.",
      "trueEffect": "Dispatches instant alerts for attendance defaulters, approved leaves, and campus broadcasts.",
      "falseEffect": "Suppresses automated notifications; only critical system errors are recorded in logs."
    },
    "modelBackup": {
      "type": "boolean",
      "name": "Automated Database Backup Engine",
      "desc": "Controls scheduled automated MongoDB database dumps and archive rotation.",
      "trueEffect": "Runs automated daily database snapshots to local storage and encrypted cloud destinations.",
      "falseEffect": "Suspends automated scheduled backups; requires manual administrative database dumps."
    },
    "modelUndo": {
      "type": "boolean",
      "name": "Soft-Delete with Undo Trash Bin",
      "desc": "Protects against accidental data loss by placing deleted items into a recoverable trash bin.",
      "trueEffect": "Deleted entities (students, classes, subjects) are archived with a temporary restore option.",
      "falseEffect": "Deletions execute immediately and permanently purge records from the database."
    },
    "modelAddStudent": {
      "type": "boolean",
      "name": "Direct Student Enrollment Interface",
      "desc": "Enables manual single-student registration dialogs in the administration portal.",
      "trueEffect": "Staff can manually enroll new students via the 'Add Student' modal dialog.",
      "falseEffect": "Restricts student creation exclusively to bulk CSV imports or external ERP synchronization."
    },
    "modelExportSheet": {
      "type": "boolean",
      "name": "Excel & CSV Export Engine",
      "desc": "Enables client-side and server-side spreadsheet export capabilities across data grids.",
      "trueEffect": "Users can export attendance rosters, student directories, and grade sheets to CSV/Excel.",
      "falseEffect": "Export buttons are hidden to prevent mass unauthorized extraction of student data."
    },
    "moduleDelUseAdminPass": {
      "type": "boolean",
      "name": "Admin Password Required for Deletions",
      "desc": "Security gate demanding the master admin password before executing high-impact deletions.",
      "trueEffect": "Deleting classes, batches, or departments prompts for the administrator's password.",
      "falseEffect": "Deletions proceed with standard confirmation dialogs without requiring re-authentication."
    },
    "modelSmartBoards": {
      "type": "boolean",
      "name": "Smart Classroom & Smart Board Sync",
      "desc": "Enables IoT companion view and projection synchronization for smart boards in classrooms.",
      "trueEffect": "Enables smart board interactive companion views and automated classroom display synchronization.",
      "falseEffect": "Disables smart board synchronization endpoints and hides classroom display options."
    },
    "allowSignIn": {
      "type": "boolean",
      "name": "Allow Sign-In",
      "desc": "Master switch controlling whether non-Sudo Admin users can sign in to Muster.",
      "trueEffect": "All eligible students, teachers, coordinators, HODs, principals, and admins can sign in normally.",
      "falseEffect": "All sign-ins are blocked except Sudo Admin accounts."
    },
    "forcePasswordChange": {
      "type": "boolean",
      "name": "Mandatory First-Login Password Change",
      "desc": "Forces users with temporary or default passwords to establish a private credential on initial sign-in.",
      "trueEffect": "Users logging in with default passwords must immediately configure a secure new password.",
      "falseEffect": "Users can continue utilizing default credentials indefinitely without being prompted."
    },
    "requireStrongPassword": {
      "type": "boolean",
      "name": "Enforce Complex Password Rules",
      "desc": "Enforces minimum complexity: 8+ characters including uppercase, lowercase, numbers, and symbols.",
      "trueEffect": "New passwords must satisfy complexity requirements; simple passwords are rejected.",
      "falseEffect": "Allows simple alphanumeric passwords with minimal length restrictions."
    },
    "sessionTimeout": {
      "type": "boolean",
      "name": "Inactive Session Timeout Gating",
      "desc": "Automatically invalidates authenticated browser tokens after an idle period to prevent session hijacking.",
      "trueEffect": "Idle browser sessions automatically log out after the configured timeout duration.",
      "falseEffect": "User sessions persist indefinitely until the user explicitly clicks log out."
    },
    "maxActiveSessionsPerUser": {
      "type": "enum",
      "name": "Limit Active Sessions per User",
      "desc": "Controls how many simultaneous login sessions a single user can keep active. New logins auto-logout the oldest conflicting session.",
      "neutral": "Off: no session limit. 1: one active session total (mobile & website). 2: one mobile phone session + one website/desktop session."
    },
    "sessionTimeoutMins": {
      "type": "number",
      "name": "Inactive Session Duration (Minutes)",
      "desc": "Idle minutes elapsed without user interaction before an authenticated session is revoked.",
      "neutral": "Controls session expiration (e.g. 60 min). Shorter intervals increase physical security."
    },
    "maxLoginAttempts": {
      "type": "number",
      "name": "Max Login Attempts",
      "desc": "Threshold of consecutive failed authentication attempts permitted before locking an account.",
      "neutral": "Protects against brute-force attacks (e.g. 3 attempts). Exceeding this triggers a timed lockout."
    },
    "lockoutDurationMins": {
      "type": "number",
      "name": "Lockout Duration (Minutes)",
      "desc": "Duration an account remains frozen after exceeding the maximum failed login attempt threshold.",
      "neutral": "Sets lockout cooldown (e.g. 15 min) before the account allows further password attempts."
    },
    "allowSubAdminLogs": {
      "type": "boolean",
      "name": "Allow Sub-Admin Action Logging",
      "desc": "Controls whether sub-administrator operations and config changes are tracked in audit trails.",
      "trueEffect": "Logs all actions and setting alterations made by delegated sub-admins into encrypted audit records.",
      "falseEffect": "Restricts detailed administrative audit logging strictly to root Superadmin operations."
    },
    "logRetentionDays": {
      "type": "number",
      "name": "Log Retention Horizon (Days)",
      "desc": "Retention lifespan for encrypted AES-256-GCM audit trail entries before archival or purging.",
      "neutral": "Configures audit log retention (0 = preserve indefinitely; e.g. 90 = purge after 90 days)."
    },
    "loginLocationRequired": {
      "type": "boolean",
      "name": "Require Geolocation on Authentication",
      "desc": "Requires mobile and desktop browsers to provide GPS coordinates during user login.",
      "trueEffect": "Authentication fails if the browser refuses to provide coordinates or if outside campus bounds.",
      "falseEffect": "Users can authenticate from any network or location without geolocation verification."
    },
    "loginLocationAccuracyCheck": {
      "type": "boolean",
      "name": "Strict GPS Accuracy Validation",
      "desc": "Validates GPS precision radius to filter out inaccurate cell tower triangulation or spoofed coordinates.",
      "trueEffect": "Rejects coarse or low-precision location readings exceeding the maximum accuracy threshold.",
      "falseEffect": "Accepts any coordinates returned by the browser regardless of uncertainty radius."
    },
    "loginLocationMaxAccuracyM": {
      "type": "number",
      "name": "Max Geolocation Accuracy (Meters)",
      "desc": "Maximum acceptable GPS uncertainty radius in meters for login verification.",
      "neutral": "Limits location fuzziness (e.g. 2000m). Fixes with wider uncertainty radii are rejected as imprecise."
    },
    "loginLocationMaxAgeSec": {
      "type": "number",
      "name": "Max Geolocation Age (Seconds)",
      "desc": "Maximum allowed age of cached GPS fixes to prevent replay of historic location coordinates.",
      "neutral": "Rejects cached coordinate fixes older than this threshold (e.g. 300s), ensuring live positioning."
    },
    "requireRegisteredDevice": {
      "type": "boolean",
      "name": "Require Registered Device for Self-Attendance",
      "desc": "Enforces cryptographic hardware binding for student self-attendance QR scanning.",
      "trueEffect": "Students can only check in using their pre-registered, cryptographic hardware-bound phone.",
      "falseEffect": "Students can mark attendance from any secondary phone, tablet, or shared desktop browser."
    },
    "studentSessionDays": {
      "type": "number",
      "name": "Student Session Duration (Days)",
      "desc": "Validity duration of a student's bound device authentication token before re-verification.",
      "neutral": "Sets device token lifespan (e.g. 15 days). When expired, the student must re-verify credentials."
    },
    "credentialTtlMin": {
      "type": "number",
      "name": "Registration Credential TTL (Minutes)",
      "desc": "Lifespan of the enrollment QR code or deep link issued for initial device binding.",
      "neutral": "Sets how long a device pairing invitation token remains active (e.g. 10 min) before expiry."
    },
    "credentialMaxAttempts": {
      "type": "number",
      "name": "Max Credential Pairing Attempts",
      "desc": "Maximum failed pairing attempts allowed before a device registration token is revoked.",
      "neutral": "Limits enrollment attempts (e.g. 5 attempts) to protect against pairing code interception."
    },
    "verifyCodeTtlMin": {
      "type": "number",
      "name": "6-Digit Code TTL (Minutes)",
      "desc": "Expiration window for 6-digit secondary verification codes dispatched for device transfers.",
      "neutral": "Sets one-time verification passcode lifespan (e.g. 5 min); expired codes are rejected."
    },
    "verifyCodeMaxAttempts": {
      "type": "number",
      "name": "Max 6-Digit Verify Attempts",
      "desc": "Maximum invalid 6-digit OTP code attempts allowed before revoking the verification session.",
      "neutral": "Limits passcode guessing attempts (e.g. 3 attempts) before locking the device registration attempt."
    },
    "replacementRequestsPerDay": {
      "type": "number",
      "name": "Replacement Requests Per Day",
      "desc": "Daily cap on how many device replacement or re-binding requests an individual student can initiate.",
      "neutral": "Prevents frequent device transfers (e.g. 3 per day) to deter student phone-swapping for proxy attendance."
    },
    "enabled": {
      "type": "boolean",
      "name": "Enable Trust Score Gating",
      "desc": "Master toggle for the student behavioral trust score engine and attendance integrity gating.",
      "trueEffect": "Evaluates student attendance integrity via dynamic trust scores (1-100), gating privileges.",
      "falseEffect": "Disables trust score calculations and restrictions; all students are treated with equal standing."
    },
    "countApprovedLeaveInFrequency": {
      "type": "boolean",
      "name": "Count Approved Leave in Frequency Rule",
      "desc": "Controls whether formally approved leaves contribute toward frequent absence pattern calculations.",
      "trueEffect": "Both approved leaves and unexcused absences factor into chronic absence pattern detection.",
      "falseEffect": "Only unauthorized absences count toward frequent absence penalty calculations."
    },
    "startScore": {
      "type": "number",
      "name": "Initial Baseline Score",
      "desc": "Default trust score assigned to newly enrolled students upon account creation.",
      "neutral": "Sets baseline starting score (typically 100); infractions reduce this score over time."
    },
    "bands.normal": {
      "type": "number",
      "name": "Normal Band Floor",
      "desc": "Minimum trust score threshold required to maintain unrestricted normal standing (Green Band).",
      "neutral": "Students at or above this score (e.g. 80) enjoy full self-check-in and Quick Pass privileges."
    },
    "bands.monitor": {
      "type": "number",
      "name": "Monitor Band Floor",
      "desc": "Trust score threshold defining the monitored standing zone (Amber Band).",
      "neutral": "Students in this range (e.g. 60-79) receive warnings and are subject to randomized GPS spot-checks."
    },
    "bands.verify": {
      "type": "number",
      "name": "Teacher Verify Band Floor",
      "desc": "Critical trust score threshold below which self-check-in privileges are revoked (Red Band).",
      "neutral": "Students below this score (e.g. <40) cannot self-scan QR codes; teacher must physically verify presence."
    },
    "uninformedAbsencePenalty": {
      "type": "number",
      "name": "Uninformed Absence Penalty",
      "desc": "Trust score points deducted when a student is absent without prior approved leave or OD.",
      "neutral": "Deducts points (e.g. 2 pts per day) from the student's trust score for unexcused non-attendance."
    },
    "frequentAbsenceThreshold": {
      "type": "number",
      "name": "Frequent Absence Threshold (Days)",
      "desc": "Number of absent days within a 30-day window that triggers chronic absence penalties.",
      "neutral": "Threshold of absences (e.g. 6 days) before compound frequent absence penalties apply."
    },
    "frequentAbsencePenalty": {
      "type": "number",
      "name": "Frequent Absence Penalty",
      "desc": "Compound trust score deduction applied when the frequent absence threshold is crossed.",
      "neutral": "Applies additional penalty points (e.g. 2 pts) for recurring attendance irregularities."
    },
    "teacherDeniedPenalty": {
      "type": "number",
      "name": "Teacher Denied Penalty",
      "desc": "Severe penalty applied when a faculty member denies a student's fraudulent attendance claim.",
      "neutral": "Deducts heavy score penalty (e.g. 40 pts) when a teacher catches a student proxy-marking or falsely claiming presence."
    },
    "teacherDeniedLockDays": {
      "type": "number",
      "name": "Teacher Denied Lock Duration (Days)",
      "desc": "Days a student's self-attendance is suspended following a teacher-denied attendance claim.",
      "neutral": "Locks self-scan capabilities (e.g. 2 days); student must be manually marked by the teacher."
    },
    "deviceShareLockDays": {
      "type": "number",
      "name": "Device Share Lock Duration (Days)",
      "desc": "Lockout penalty duration applied when a phone is detected submitting attendance for multiple students.",
      "neutral": "Suspends the device and implicated student accounts (e.g. 15 days) from digital self-attendance."
    },
    "deviceShareAbsentDays": {
      "type": "number",
      "name": "Device Share Absent Days",
      "desc": "Number of historical session days marked absent when fraudulent device sharing is detected.",
      "neutral": "Retroactively marks past days as absent (e.g. 7 days) upon confirmed buddy punching."
    },
    "deviceShareAttendancePenaltyPct": {
      "type": "number",
      "name": "Device Share Attendance Adjustment (%)",
      "desc": "Overall cumulative semester attendance percentage deducted upon confirmed proxy marking.",
      "neutral": "Directly reduces overall semester attendance percentage (e.g. 5%) as a disciplinary penalty."
    },
    "disputeWindowDays": {
      "type": "number",
      "name": "Dispute Window (Days)",
      "desc": "Calendar days a student has to file an electronic dispute against an attendance penalty or absence.",
      "neutral": "Allows students to submit evidence and appeal within window (e.g. 7 days); expired records cannot be disputed."
    },
    "disputeBonusPct": {
      "type": "number",
      "name": "Dispute Accepted Attendance Bonus (%)",
      "desc": "Attendance percentage restored or bonus applied when an administrator upholds a student's dispute.",
      "neutral": "Credits restitution percentage (e.g. 2%) and clears false penalty marks when an appeal is upheld."
    },
    "deviceWeights.key": {
      "type": "number",
      "name": "Cryptographic Key Signature Weight",
      "desc": "Integrity weight awarded when the request contains a valid hardware Keystore asymmetric signature.",
      "neutral": "Confidence score contribution (e.g. 25 pts) verifying the physical device TPM/secure enclave."
    },
    "deviceWeights.match": {
      "type": "number",
      "name": "Install ID & Fingerprint Match",
      "desc": "Integrity weight awarded when device hardware fingerprint matches stored enrollment credentials.",
      "neutral": "Confidence score contribution (e.g. 10 pts) for hardware fingerprint consistency."
    },
    "deviceWeights.location": {
      "type": "number",
      "name": "Classroom GPS Inside Radius",
      "desc": "Integrity weight awarded when student GPS coordinates lie strictly inside the scheduled classroom geofence.",
      "neutral": "Confidence score contribution (e.g. 10 pts) confirming physical presence within the room radius."
    },
    "deviceWeights.campusIp": {
      "type": "number",
      "name": "Campus Wi-Fi / IP Match",
      "desc": "Integrity weight awarded when the check-in request originates from the institutional Wi-Fi network.",
      "neutral": "Confidence score contribution (e.g. 5 pts) verifying connection to approved campus access points."
    },
    "deviceWeights.spoofPenalty": {
      "type": "number",
      "name": "Spoofing Detection Penalty",
      "desc": "Penalty deducted when mock location providers, VPNs, or location spoofers are detected.",
      "neutral": "Immediate score reduction (e.g. 10 pts) applied for mock location provider or proxy detection."
    },
    "academicYear": {
      "type": "string",
      "name": "Active Academic Year",
      "desc": "Current operational academic year governing student batches, terms, and curriculum versioning.",
      "neutral": "Controls academic session boundaries (e.g. '2026-2027') for course offerings and attendance records."
    },
    "currentSemesterType": {
      "type": "string",
      "name": "Current Semester Type",
      "desc": "Active academic semester cycle determining current class offerings (Odd vs Even).",
      "neutral": "Switches operational views and attendance tracking across Odd (Sem 1,3,5,7) or Even (Sem 2,4,6,8) terms."
    },
    "minAttendance": {
      "type": "number",
      "name": "Default Min. Attendance Requirement (%)",
      "desc": "Institutional minimum attendance percentage required for students to qualify for semester examinations.",
      "neutral": "Standard institutional threshold (e.g. 75%); students falling below this are barred from exams unless condoned."
    },
    "lowAttendanceThreshold": {
      "type": "number",
      "name": "Low Attendance Warning (%)",
      "desc": "Early-warning percentage threshold that flags students at risk of semester condonation or exam debarment.",
      "neutral": "Triggers automated warning notices and alerts parents/advisors when attendance falls below this point (e.g. 65%)."
    },
    "workingDays": {
      "type": "number",
      "name": "Working Days per Week",
      "desc": "Configures whether the institutional academic week runs for 5 days or 6 days.",
      "neutral": "Defines timetable schedule columns (Monday\u2013Friday vs Monday\u2013Saturday) and expected working day counts."
    },
    "periodsPerDay": {
      "type": "number",
      "name": "Academic Periods per Day",
      "desc": "Standard number of instructional timetable periods scheduled in each regular academic working day.",
      "neutral": "Establishes daily period slots (e.g. 7 or 8 periods) used to calculate total semester attendance hours."
    },
    "defaultPopupDurationSec": {
      "type": "number",
      "name": "Default Popup Duration (Seconds)",
      "desc": "Screen display duration in seconds before a mandatory institutional broadcast popup can be dismissed.",
      "neutral": "Forces users to view critical announcements for at least this long (e.g. 10s) before dismissal."
    },
    "autoExpireHours": {
      "type": "number",
      "name": "Auto-Expire Duration (Hours)",
      "desc": "Lifespan of published broadcast bulletins before they are automatically archived.",
      "neutral": "Broadcast notices auto-expire and disappear from dashboards after specified hours (e.g. 24h)."
    },
    "allowTeacherBroadcasts": {
      "type": "boolean",
      "name": "Allow Authorized Faculty Broadcasts",
      "desc": "Permits verified teaching faculty to dispatch targeted announcements to their enrolled class sections.",
      "trueEffect": "Faculty can send urgent class notifications directly to their enrolled student rosters.",
      "falseEffect": "Restricts broadcast authoring exclusively to central administrative accounts."
    },
    "debugMode": {
      "type": "boolean",
      "name": "Debug Mode",
      "desc": "Enables verbose diagnostic logging, API payload dumps, and execution latency profiling.",
      "trueEffect": "Outputs verbose debug information, performance traces, and database query logs to browser console.",
      "falseEffect": "Runs in clean production mode with standard suppressed error and log output."
    },
    "multiAdminSession": {
      "type": "boolean",
      "name": "Allow Multiple Admin Sessions",
      "desc": "Controls whether multiple administrators can maintain concurrent active sessions.",
      "trueEffect": "Allows multiple administrative users to log in simultaneously from different devices.",
      "falseEffect": "Logging in as administrator terminates any other active administrative sessions immediately."
    },
    "errorsCount": {
      "type": "number",
      "name": "Recent Error Logs Limit",
      "desc": "Maximum number of recent encrypted system exceptions and API failure traces displayed in System Health.",
      "neutral": "Sets maximum error log history capacity (e.g. 20 entries) rendered in the administrative diagnostic viewer."
    },
    "enforceAttendanceGeofence": {
      "type": "boolean",
      "name": "Enforce Classroom Geofencing",
      "desc": "Restricts student attendance check-ins to valid physical proximity within the classroom geofence.",
      "trueEffect": "Rejects attendance check-in attempts made outside the designated classroom radius or with coarse GPS fixes.",
      "falseEffect": "Bypasses geographical coordinates check; students may sign in regardless of GPS distance."
    },
    "attendanceMaxRadiusM": {
      "type": "number",
      "name": "Maximum Geofence Radius (Meters)",
      "desc": "Radial tolerance boundary around the classroom coordinates for QR and Quick Pass attendance check-in.",
      "neutral": "Students further than this distance from classroom coordinates are rejected with location out-of-bounds."
    },
    "attendanceMaxAccuracyM": {
      "type": "number",
      "name": "Maximum GPS Inaccuracy Allowed (Meters)",
      "desc": "Confidence radius threshold for mobile device GPS hardware fixes.",
      "neutral": "Rejects cellular triangulation or simulated/spoofed coarse coordinates exceeding this inaccuracy limit."
    },
    "modelStudentLeave": {
      "type": "boolean",
      "name": "Student Leave & OD Module",
      "desc": "Student-facing leave application submission, tracking, and advisor/warden approval workflows.",
      "trueEffect": "Student portal displays Leave navigation; students can submit leave/OD requests.",
      "falseEffect": "Hides student leave interfaces and returns 403 HTTP error on submission attempts."
    },
    "modelStaffLeave": {
      "type": "boolean",
      "name": "Faculty & Staff Leave Module",
      "desc": "Teacher and staff leave application, period substitution assignment, and executive approvals.",
      "trueEffect": "Teacher portal enables Leave application, substitution routing, and approval queues.",
      "falseEffect": "Hides faculty leave menus and rejects leave application endpoints with 403 HTTP error."
    },
    "bulkMailCredentials": {
      "type": "boolean",
      "name": "Bulk Mail Credentials",
      "desc": "Automatically sends email credentials when importing batches of students or teachers via CSV/Excel.",
      "trueEffect": "Generates welcome emails containing temporary passwords upon bulk roster ingestion.",
      "falseEffect": "Suppresses email dispatch during bulk user operations."
    },
    "sudoMfaRequired": {
      "type": "boolean",
      "name": "Sudo Admin MFA Required",
      "desc": "Mandates multi-factor authentication for root Sudo Administrator account logins.",
      "trueEffect": "Requires secondary verification token before granting root Sudo administrative session.",
      "falseEffect": "Permits standard password and IP verified sign-in for Sudo Administrator."
    },
    "sudoNotifyOnLogin": {
      "type": "boolean",
      "name": "Sudo Login Security Alerts",
      "desc": "Dispatches high-priority security notifications whenever a Sudo Administrator logs into the system.",
      "trueEffect": "Immediately records elevated security audit logs and dispatches alerts upon Sudo login.",
      "falseEffect": "Disables active notifications on Sudo sign-ins (standard audit log is still recorded)."
    },
    "sudoAllowedIps": {
      "type": "string",
      "name": "Authorized Sudo IP Addresses",
      "desc": "Comma-separated IPv4/IPv6 address whitelist allowed to authenticate as Sudo Administrator.",
      "neutral": "When configured, rejects any login attempt to Sudo accounts originating from unlisted IP addresses."
    },
    "sudoSessionTimeoutMins": {
      "type": "number",
      "name": "Sudo Inactivity Timeout (Minutes)",
      "desc": "Minutes of user idle inactivity before a Sudo Administrator session automatically expires.",
      "neutral": "Terminates idle Sudo sessions and requires re-authentication."
    },
    "sudoMaxSessionLifetimeHours": {
      "type": "number",
      "name": "Sudo Max Session Lifetime (Hours)",
      "desc": "Absolute maximum lifetime for a Sudo Administrator session regardless of continuous activity.",
      "neutral": "Hard expiration limit forcing fresh sign-in after designated elapsed hours."
    },
    "sudoForcePasswordChangeDays": {
      "type": "number",
      "name": "Sudo Password Expiry Period (Days)",
      "desc": "Maximum number of days before Sudo Administrator password must be changed.",
      "neutral": "Prompts mandatory password update when current password exceeds this age limit."
    },
    "backupSchedule": {
      "type": "string",
      "name": "Google Drive Backup Schedule",
      "desc": "Automated frequency for exporting encrypted database backups to Google Drive.",
      "neutral": "Controls cron schedule: disabled, daily, weekly, or monthly."
    },
    "backupFolderId": {
      "type": "string",
      "name": "Google Drive Backup Folder ID",
      "desc": "Unique Google Drive folder identifier where database archives and reports are stored.",
      "neutral": "Files are placed in this destination folder."
    },
    "syncAttendanceReports": {
      "type": "boolean",
      "name": "Sync Attendance Reports to Drive",
      "desc": "Automatically pushes formatted attendance spreadsheets to the configured Google Drive folder.",
      "trueEffect": "Enables automated sheet upload after daily attendance cutoff.",
      "falseEffect": "Disables attendance spreadsheet sync to Google Drive."
    },
    "syncSystemBackups": {
      "type": "boolean",
      "name": "Sync Database Backups to Drive",
      "desc": "Automatically uploads encrypted database archive backups to Google Drive.",
      "trueEffect": "Syncs full encrypted database backups according to the backup schedule.",
      "falseEffect": "Restricts database backups to local storage only."
    },
    "notifyOnAbsence": {
      "type": "boolean",
      "name": "Notify Students on Absence",
      "desc": "Sends automated email notifications to students and parents when marked absent.",
      "trueEffect": "Dispatches absence notification email immediately upon period attendance lock.",
      "falseEffect": "Absence emails are suppressed."
    },
    "notifyOnLeaveStatus": {
      "type": "boolean",
      "name": "Notify on Leave Status Change",
      "desc": "Sends email updates when student or faculty leave/OD requests are approved or rejected.",
      "trueEffect": "Emails applicants their updated approval status in real time.",
      "falseEffect": "Suppresses status notification emails."
    },
    "notifyOnSudoLogin": {
      "type": "boolean",
      "name": "Notify on Sudo Admin Sign-In",
      "desc": "Sends high-priority security alert emails when Sudo account signs in.",
      "trueEffect": "Immediately dispatches email security notice with client IP, timestamp, and device fingerprint.",
      "falseEffect": "Suppresses email alerts on Sudo login."
    },
    "provider": {
      "type": "string",
      "name": "Mail Delivery Provider",
      "desc": "Selects the outgoing email transport mechanism used for institutional alerts and credentials.",
      "neutral": "Supports Gmail API OAuth2, Standard SMTP, Gmail Workspace, SendGrid, Amazon SES, or simulated mode."
    },
    "fromName": {
      "type": "string",
      "name": "Sender Display Name",
      "desc": "Human-readable sender label shown in recipient inboxes alongside the sender address.",
      "neutral": "Used as the formatted From display name in outbound emails."
    },
    "fromEmail": {
      "type": "string",
      "name": "Sender Email Address",
      "desc": "Default institutional From address stamped on outgoing notifications.",
      "neutral": "Must match an authorized sender or verified domain for your mail provider."
    },
    "smtpHost": {
      "type": "string",
      "name": "SMTP Host Server",
      "desc": "Hostname of the outgoing SMTP relay server (e.g. smtp.gmail.com).",
      "neutral": "Required when delivering mail over Standard SMTP."
    },
    "smtpPort": {
      "type": "number",
      "name": "SMTP Port",
      "desc": "TCP port used for SMTP connections (typically 587 for STARTTLS or 465 for SSL/TLS).",
      "neutral": "Valid TCP port range: 1 to 65535."
    },
    "smtpUser": {
      "type": "string",
      "name": "SMTP Username",
      "desc": "Account username or email used to authenticate against the SMTP server.",
      "neutral": "Used during SMTP AUTH handshake."
    },
    "smtpPass": {
      "type": "string",
      "name": "SMTP Password / App Password",
      "desc": "Credential or app-specific password used to authenticate SMTP delivery.",
      "neutral": "Stored restricted to settings administrators."
    },
    "smtpSecure": {
      "type": "boolean",
      "name": "SMTP SSL/TLS Direct Mode",
      "desc": "Controls whether immediate TLS wrapping is negotiated upon socket connect (port 465 vs STARTTLS on 587).",
      "trueEffect": "Forces implicit SSL/TLS connection (port 465).",
      "falseEffect": "Uses standard STARTTLS upgrade where supported (port 587)."
    },
    "retentionDays": {
      "type": "number",
      "name": "Cloud Retention Period (Days)",
      "desc": "Number of days historical backups are retained in Google Drive before cleanup.",
      "neutral": "Valid retention range: 1 to 3650 days."
    },
    "serviceAccountEmail": {
      "type": "string",
      "name": "Google Service Account Email",
      "desc": "Service account address granted Editor access to the institutional Drive backup folder.",
      "neutral": "Optional contact/identifier for automated Drive backup credentials."
    }
  };

  function getKeyExplanation(key) {
    if (KEY_EXPLANATIONS[key]) {
      return KEY_EXPLANATIONS[key];
    }

    var regMatch = String(key || '').match(/^reg\.(.+)$/i);
    if (regMatch) {
      var regCode = regMatch[1];
      return {
        type: 'number',
        name: 'Regulation ' + regCode + ' Minimum Attendance (%)',
        desc: 'Mandatory minimum attendance percentage required for students enrolled under Regulation ' + regCode + ' to qualify for semester examinations.',
        neutral: 'Overrides the institutional default minAttendance. Batches under Regulation ' + regCode + ' falling below this percentage are marked as exam defaulters.'
      };
    }

    if (/^20\d\d$/i.test(String(key || ''))) {
      return {
        type: 'string',
        name: 'Curriculum Regulation ' + key,
        desc: 'Academic curriculum regulation code ' + key + ', defining subject syllabi, credit allocations, and passing standards for enrolled batches.',
        neutral: 'Identifies the curriculum regulation framework applied to student cohorts enrolled under this scheme.'
      };
    }

    return {
      type: 'string',
      name: String(key || '').replace(/([A-Z])/g, ' $1').replace(/^./, function (str) { return str.toUpperCase(); }),
      desc: 'System configuration property `' + String(key || '') + '` governing runtime behavior in the Muster database.',
      neutral: 'Modifying this parameter updates the operational rules for this setting domain.'
    };
  }

  function initKeyLabelHover() {
    if (global.__musterKeyLabelHoverBound) return;
    if (!global.document || !global.document.body) return;
    global.__musterKeyLabelHoverBound = true;

    var doc = global.document;
    var popover = doc.getElementById('key-label-popover');
    if (!popover) {
      popover = doc.createElement('div');
      popover.id = 'key-label-popover';
      popover.className = 'key-label-popover';
      doc.body.appendChild(popover);
    }

    var currentTarget = null;
    var hideTimeout = null;

    function renderPopoverContent(targetKey, info) {
      var typeClass = 'type-' + (info.type || 'string');
      var typeLabel = info.type === 'boolean' ? 'Toggle' : (info.type === 'tristate' ? 'Tri-State' : (info.type === 'number' ? 'Number' : 'Setting'));

      var html = '';
      html += '<div class="kl-pop-hd">';
      html += '  <span class="kl-pop-key">' + escHtml(targetKey) + '</span>';
      html += '  <span class="kl-pop-type ' + escHtml(typeClass) + '">' + typeLabel + '</span>';
      html += '</div>';

      if (info.name) {
        html += '<div class="kl-pop-name">' + escHtml(info.name) + '</div>';
      }

      html += '<div class="kl-pop-desc">' + escHtml(info.desc || 'System configuration parameter for this module.') + '</div>';

      html += '<div class="kl-pop-effects">';
      if (info.type === 'tristate' || info.effects) {
        var eff = info.effects || {};
        var enabledLabel = info.enabledLabel || 'Enabled';
        if (eff.enabled) {
          html += '  <div class="kl-pop-row row-enabled">';
          html += '    <span class="kl-pop-badge badge-enabled">' + escHtml(enabledLabel) + '</span>';
          html += '    <span class="kl-pop-text">' + escHtml(eff.enabled) + '</span>';
          html += '  </div>';
        }
        if (eff.disabled) {
          html += '  <div class="kl-pop-row row-disabled">';
          html += '    <span class="kl-pop-badge badge-disabled">Disabled</span>';
          html += '    <span class="kl-pop-text">' + escHtml(eff.disabled) + '</span>';
          html += '  </div>';
        }
        if (eff.hidden) {
          html += '  <div class="kl-pop-row row-hidden">';
          html += '    <span class="kl-pop-badge badge-hidden">Hidden</span>';
          html += '    <span class="kl-pop-text">' + escHtml(eff.hidden) + '</span>';
          html += '  </div>';
        }
      } else if (info.type === 'boolean' || info.trueEffect || info.falseEffect) {
        if (info.trueEffect) {
          html += '  <div class="kl-pop-row row-true">';
          html += '    <span class="kl-pop-badge badge-true">true</span>';
          html += '    <span class="kl-pop-text">' + escHtml(info.trueEffect) + '</span>';
          html += '  </div>';
        }
        if (info.falseEffect) {
          html += '  <div class="kl-pop-row row-false">';
          html += '    <span class="kl-pop-badge badge-false">false</span>';
          html += '    <span class="kl-pop-text">' + escHtml(info.falseEffect) + '</span>';
          html += '  </div>';
        }
      } else if (info.neutral) {
        html += '  <div class="kl-pop-row row-neutral">';
        html += '    <span class="kl-pop-badge badge-neutral">Effect</span>';
        html += '    <span class="kl-pop-text">' + escHtml(info.neutral) + '</span>';
        html += '  </div>';
      }
      html += '</div>';

      html += '<div class="kl-pop-ft">';
      html += '  <span class="ft-engine"><re-icon icon="sliders" size="12"></re-icon> Muster Configuration Engine</span>';
      html += '  <span>Active in real-time</span>';
      html += '</div>';

      popover.innerHTML = html;
    }

    function positionPopover(target) {
      if (!target) return;
      var rect = target.getBoundingClientRect();
      var popWidth = popover.offsetWidth || 340;
      var popHeight = popover.offsetHeight || 190;
      var pad = 12;

      var left = rect.left + (rect.width / 2) - (popWidth / 2);
      left = Math.max(pad, Math.min(global.innerWidth - popWidth - pad, left));

      var top = rect.top - popHeight - 10;
      if (top < pad) {
        top = rect.bottom + 10;
      }

      popover.style.left = Math.round(left) + 'px';
      popover.style.top = Math.round(top) + 'px';
    }

    function showFor(target) {
      global.clearTimeout(hideTimeout);
      currentTarget = target;
      var rawKey = (target.textContent || '').trim();
      if (!rawKey) return;

      var info = getKeyExplanation(rawKey);
      renderPopoverContent(rawKey, info);
      positionPopover(target);
      popover.classList.add('visible');
      if (typeof global.requestAnimationFrame === 'function') {
        global.requestAnimationFrame(function () {
          if (currentTarget) positionPopover(currentTarget);
        });
      }
    }

    function hide() {
      global.clearTimeout(hideTimeout);
      hideTimeout = global.setTimeout(function () {
        popover.classList.remove('visible');
        currentTarget = null;
      }, 120);
    }

    doc.addEventListener('mouseover', function (e) {
      var kl = e.target && e.target.closest ? e.target.closest('.key-label') : null;
      if (kl) {
        showFor(kl);
      } else if (!e.target || !e.target.closest || !e.target.closest('.key-label-popover')) {
        hide();
      }
    });

    doc.addEventListener('mouseout', function (e) {
      var kl = e.target && e.target.closest ? e.target.closest('.key-label') : null;
      if (kl) {
        var rel = e.relatedTarget;
        if (!rel || !rel.closest || (!rel.closest('.key-label-popover') && !rel.closest('.key-label'))) {
          hide();
        }
      }
    });

    popover.addEventListener('mouseenter', function () {
      global.clearTimeout(hideTimeout);
    });

    popover.addEventListener('mouseleave', function () {
      hide();
    });

    global.addEventListener('scroll', function () {
      if (currentTarget && popover.classList.contains('visible')) {
        positionPopover(currentTarget);
      }
    }, { passive: true });

    global.addEventListener('resize', function () {
      if (currentTarget && popover.classList.contains('visible')) {
        positionPopover(currentTarget);
      }
    }, { passive: true });
  }

  function boot() {
    if (!global.document) return;
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', initKeyLabelHover);
    } else {
      initKeyLabelHover();
    }
  }
  boot();

  global.KEY_EXPLANATIONS = KEY_EXPLANATIONS;
  global.getKeyExplanation = getKeyExplanation;
  global.initKeyLabelHover = initKeyLabelHover;
  global.MusterKeyLabels = {
    KEY_EXPLANATIONS: KEY_EXPLANATIONS,
    getKeyExplanation: getKeyExplanation,
    initKeyLabelHover: initKeyLabelHover
  };
})(typeof window !== 'undefined' ? window : globalThis);
