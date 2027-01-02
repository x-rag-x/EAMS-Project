<div align="center">

<img src="public/img/brand/muster-mark.svg" alt="Muster — Everyone, accounted for." width="88" />

<h1>Muster</h1>

<p> <strong>Electronic Attendance, Weft Timetable Studio &amp; Campus Operations Platform</strong><br /> <em>One unified, zero-framework institutional platform for students, faculty, coordinators, HODs, principals, smart boards, and admins.</em> </p>

<p> <a href="https://github.com/x-rag-x/EAMS-Project/actions/workflows/ci.yml"><img src="https://github.com/x-rag-x/EAMS-Project/actions/workflows/ci.yml/badge.svg" alt="CI" /></a> <img src="https://img.shields.io/badge/release-v3.19-1b5e20?style=flat-square" alt="Release v3.19" /> <img src="https://img.shields.io/badge/runtime-Node.js%2024%20%2B%20Express%204-2e7d32?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24 and Express 4" /> <img src="https://img.shields.io/badge/database-MongoDB%20%C2%B7%20Mongoose%209-388e3c?style=flat-square&logo=mongodb&logoColor=white" alt="MongoDB Mongoose 9" /> <img src="https://img.shields.io/badge/realtime-4%20WebSocket%20Channels-388e3c?style=flat-square" alt="4 WebSocket Channels" /> <img src="https://img.shields.io/badge/frontend-Zero--Framework%20HTML%2FCSS%2FJS-4caf50?style=flat-square" alt="Zero-Framework Frontend" /> <img src="https://img.shields.io/badge/qa-10--Ring%20Audit%20%2B%20Playwright-1b5e20?style=flat-square" alt="10-Ring QA" /> </p>

<p> <a href="#core-pillars">Highlights</a> &nbsp;&bull;&nbsp; <a href="#system-architecture">Architecture</a> &nbsp;&bull;&nbsp; <a href="#deep-engineering">Engineering</a> &nbsp;&bull;&nbsp; <a href="#portals--role-matrix">19 Portals</a> &nbsp;&bull;&nbsp; <a href="#security--defense-in-depth">Security</a> &nbsp;&bull;&nbsp; <a href="#10-ring-audit--qa-architecture">10-Ring QA</a> &nbsp;&bull;&nbsp; <a href="#codebase-anatomy">Codebase</a> &nbsp;&bull;&nbsp; <a href="#design-system">Design System</a> &nbsp;&bull;&nbsp; <a href="#release-history">Releases</a> &nbsp;&bull;&nbsp; <a href="#author">Author</a> </p>

<br />

<table> <tr> <td align="center" width="25%"><strong>19</strong><br /><sub>Role-Scoped Portals</sub></td> <td align="center" width="25%"><strong>~1,065</strong><br /><sub><code>/api</code> REST Handlers</sub></td> <td align="center" width="25%"><strong>69 · 184 · 71</strong><br /><sub>Models · Services · Zod Schemas</sub></td> <td align="center" width="25%"><strong>26 Jobs · 4 WS</strong><br /><sub>Workers &amp; Realtime Channels</sub></td> </tr> </table>

</div>

> [!NOTE]
> This repository is published as a **view-only architectural and codebase showcase** of **Muster (`v3.19`)**. Browse the source tree, engineering notes, and 10-Ring audit architecture below to explore how the platform is built.

---

## Core Pillars

Most campus attendance systems stop at a basic form or static QR code. **Muster** is built as a complete institutional operating layer—combining cryptographic anti-proxy attendance, a multi-threaded constraint solver for academic timetables, real-time classroom smart boards, audited document exports, and an encrypted graduate archive vault—with **zero frontend framework overhead**.

<table> <tr> <td width="50%" valign="top"> <h3>Cryptographic Anti-Proxy Attendance</h3> Rotating HMAC QR codes, 12-character Quick Pass, Class Rep handoffs, combined-class merged roll call, and weak-network offline Late Marks (QR Relay)—backed by <strong>WebCrypto ECDSA P-256</strong> device binding, Leaflet room geofences, and a frozen 7-signal trust score. </td> <td width="50%" valign="top"> <h3>Weft Timetable Studio &amp; AutoGen</h3> Isolated Development/Production workspaces, a <strong>141-rule Timetable Rulebook</strong> (15 chapters), <strong>Manage &times; Matrix (<code>MxM</code>)</strong> daily overrides, and a 5-step multi-restart <code>node:worker_threads</code> constraint solver. </td> </tr> <tr> <td width="50%" valign="top"> <h3>Audited Export Center &amp; Handshake</h3> <strong>22 active report cards</strong> + <strong>6 Timetable exporters</strong> producing ExcelJS workbooks and A4 portrait PDFs with Cambria typography, gated by a single-use SHA-256 8-character authorization flow (<code>TR-EXP-XXXXXX</code>). </td> <td width="50%" valign="top"> <h3>Smart Board Kiosks &amp; Live Cast</h3> Full-screen wall displays and ESP32 hardware paired via 6-digit codes over <code>/ws/board</code>, featuring live check-in feeds, period countdowns, substitution banners, reusable class materials, live cast, and offline caching. </td> </tr> <tr> <td width="50%" valign="top"> <h3>Leave, OD, Retro Credit &amp; Substitutions</h3> Mentor &rarr; Advisor &rarr; HoD On-Duty tracking, group OD team invitations, atomic <code>TR-RETRO-xxxxxx</code> retroactive attendance credit, class swaps, and a one-click <strong>Auto-Substitution Drawer</strong> with live board sync. </td> <td width="50%" valign="top"> <h3>Encrypted <code>.mvault</code> Archive Vault</h3> Finished-batch archival into a custom AES-256-GCM binary container stored on Google Drive, read via byte-range partial fetches with zero plaintext disk writes, backup recovery keys, and nightly integrity audits. </td> </tr> </table>

---

## System Architecture

```mermaid
flowchart TB
  subgraph Clients["19 Zero-Framework Portals & Hardware Kiosks"]
    P1["Student Portal & Attendance Pass (Strict CSP)"]
    P2["Teacher Portal & Controller Hub v4"]
    P3["Weft Timetable Studio, MxM & Shared Links"]
    P4["Admin, Manage, Control, Export, Bulk, Hostel & Settings"]
    P5["Classroom Smart Boards & ESP32 Kiosks"]
  end

  subgraph Edge["Express 4 Edge & Unified WebSocket Router"]
    MW["Helmet CSP Nonces · inputGuard · Rate Limiters · Scope & RBAC"]
    API["78 Route Modules (~1,065 /api Handlers · 71 Zod Schemas)"]
    WS["Unified WS Upgrade (/ws/board · /ws/monitor · /ws/timetable · /ws/notify)"]
  end

  subgraph Core["184 Domain Services, Worker Pool & 26 Background Jobs"]
    ATT["Attendance Capture, ECDSA P-256 Trust Engine & Geofencing"]
    TT["Weft Engine, 141-Rule Rulebook, MxM & AutoGen Worker Threads"]
    EXP["Export Center (ExcelJS / PDFKit / pdfmake) & SHA-256 Handshake"]
    OPS["OD/Leave, Retro Credit, Auto-Substitution, Bulk Import & Grievances"]
    ARC["Encrypted .mvault Archive Vault & Backup/Restore"]
    JOBS["26 Scheduled Jobs + 5 Core Schedulers"]
  end

  subgraph Persistence["Storage & External Integrations (Settings-Gated)"]
    DB[("MongoDB · Mongoose 9 (69 Models)")]
    GD["Google Drive API v3 (Backups · Bulk · Archive Vault)"]
    ML["Gmail OAuth2 API & SMTP Transport"]
  end

  Clients --> MW
  MW --> API
  Clients -.-> WS
  API --> Core
  WS --> Core
  Core --> DB
  ARC --> GD
  OPS --> ML
  EXP --> ML

  classDef green fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20
  classDef deep fill:#1b5e20,stroke:#1b5e20,color:#ffffff
  classDef navy fill:#ecebf7,stroke:#3b3770,color:#1d1b3a
  class P1,P2,P3,P4,P5,ATT,EXP,OPS,ARC,JOBS green
  class MW,API,WS,DB deep
  class TT,GD,ML navy
```

### Live Roll-Call & Verification Flow

```mermaid
flowchart LR
  TT["Live Timetable + MxM Overrides"] --> P["Period Starts (30s Class-Start Watcher)"]
  P --> T["Teacher Opens Session (Phone or Push to Board)"]
  T --> M["Rotating HMAC QR · Quick Pass · Rep Share · Manual"]
  M --> S["Student Registered Phone (WebCrypto ECDSA P-256)"]
  S --> TR{"Trust Score (0–100) & Room Geofence"}
  TR -->|Verified| R["Attendance Register & Live Board Check-In Feed"]
  TR -->|Flagged / Low Trust| C["In-Room Teacher Verification & Penalty Ledger"]
  C --> R
  R --> X["Roster · Registry · Authorized Excel / PDF Exports"]

  classDef mint fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20
  classDef deep fill:#1b5e20,stroke:#1b5e20,color:#ffffff
  class TT,P,T,M,S,TR,C,X mint
  class R deep
```

---

## Deep Engineering

### 1. Seven-Signal Device Trust & WebCrypto Engine (`utils/deviceTrust.js`)

Students bind one physical phone in person with their Class Advisor (15-day trusted session). Every self-attendance mark is signed by a non-extractable **WebCrypto ECDSA P-256** key pair and evaluated into a frozen security snapshot at mark time:

| Signal / Gate | Default Weight | Mechanism |
| :--- | :---: | :--- |
| **Cryptographic Key Proof** | `25 pts` | Verifies ECDSA P-256 signature over `{ sessionTrackId, qrTrackId \| code }` |
| **Device & Fingerprint Match** | `10 pts` | Compares browser `installId` and stable hardware `fingerprintHash` |
| **Room Geofence & GPS Accuracy** | `10 pts` | Validates Leaflet room polygon/radius and campus geofence accuracy |
| **Campus Network Match** | `5 pts` | Checks client IP against configured campus Wi-Fi CIDRs |
| **Spoof / Anomaly Penalty** | `-10 pts` | Flags shared devices, missing device IDs, or browser mismatches |
| **Trust Score & Lock Gate** | `0–100` (Floor `40`) | Blocks self-attendance when score `< 40` or account is locked; penalties are immutable, disputable ledger entries |

---

### 2. Weft Timetable Studio, AutoGen Solver & `MxM` (`services/autogen/`, `services/mxmService.js`)

* **Deterministic Worker-Thread Solver (`services/autogen/solver.js`, `runner.js`):** Executes off the main event loop inside `node:worker_threads` with **zero DB I/O**. Uses **FNV-1a 32-bit seeding**, iterative `place → rule-check → reassign / swap / ejection chain (depth ≤ 4)`, and up to **200 multi-restarts** (up to 5-minute search budgets). Retains a **top-32 candidate pool** enforcing `≥ 20%` grid diversity, supports cooperative stop via `SharedArrayBuffer` with `worker.terminate()` escalation, fences DB writes by `bootId`, and recovers interrupted runs automatically on boot.
* **Freeze-Then-Fill Pre-Run Verification:** Before AutoGen runs, coordinators classify each class as *Generate*, *Fixed / Reference* (hard-locking rooms, faculty, and weekly loads), or *Ignore*, blocking faculty/room clashes and infeasible lab spans before solving begins.
* **141-Rule Timetable Rulebook (`/timetable/rulebook`):** Expanded to **141 rules across 15 chapters** (**64 permanently locked invariants** including submit and go-live integrity gates `PUB-3`, `PUB-10`, `STF-4`, `HALL-1/2`, `PER-6` + **77 toggleable switches**, adding `STF-17` strong-subject preference, `STF-18` unavailable-slot grids, and `PER-17` balanced morning/afternoon labs), paired with database-backed **Bell Timing Sets** (9-period dual-set schedules: Set 1 Years I & IV, Set 2 Years II & III) and **Designation Workload Policies** with per-staff overrides.
* **Manage × Matrix (`MxM`):** Production-locked Month, Week, and Day override engine spanning **Classes**, **Faculty** (with a department-wide *Sub & Leave Radar*), and **Rooms** (utilization heatmaps), seamlessly layering exams, half-days, Saturday Mode 1/Mode 2 day orders, approved leaves, and accepted substitutions.

---

### 3. Unified 4-Channel WebSocket Architecture (`server.js`)

All realtime traffic routes through a single `server.on('upgrade')` dispatcher in `server.js` with production lock checks and automatic `404` teardown for unrecognized paths:

| Endpoint | Implementation | Authentication | Protocol & Highlights |
| :--- | :--- | :--- | :--- |
| **`/ws/board`** | `services/board.socket.js` | Isolated Board JWT | Classroom Smart Boards & ESP32 devices; auto-IP detection, heartbeats, telemetry, live QR/check-in feeds, substitution banners, remote `reload`/`resync`/`identify`; capped at `300` signed-in boards/IP (`10` unauthenticated sockets/IP) & `20` attempts/min per device |
| **`/ws/monitor`** | `services/board.socket.js` | Admin JWT | Powers the Rooms Live Wall with real-time board status and 5-minute offline alerts |
| **`/ws/timetable`** | `services/timetable.socket.js` | Verified User JWT | Multi-user draft collaboration: per-class presence, timed slot holds (`draftId:classId:slotKey`), `OP_BROADCAST`, `COMMENT_CREATED`/`COMMENT_RESOLVED`, instant `ACCESS_REVOKED` teardown |
| **`/ws/notify`** | `services/notify/socket.js` | `Sec-WebSocket-Protocol: ['muster', token]` | Privacy-first count-only stream (`N-S8`)—never passes tokens in query strings; auto-sweeps ended sessions every `4s` |

---

### 4. Audited Export Center & One-Time Handshake (`services/export/`, `services/exportAuthorizationService.js`)

* **24 Report Builders Across 7 Domains:** Student, Class, Subject, Teacher, Department, Bulk Packs, and Scheduled—presented as **22 active Export Center cards** plus **6 Timetable Export Center cards** (*Class*, *Faculty Work Matrix*, *Room Utilization*, *Batch*, *Department Matrix*, and *All Faculty Matrix*).
* **Format Locks & Executive Typography:** Formal reports lock strictly to PDF or XLSX (`PDF_ONLY_REPORTS` / `XLSX_ONLY_REPORTS`). ExcelJS workbooks ship with live `COUNTIF` and utilization formulas; PDFs render in A4 portrait using bundled **Cambria** font (`13.5 pt` subject short names, `12 pt` hall/faculty text), Settings-uploaded college header banners, and white Muster logos.
* **Cryptographic Authorization Handshake (`TR-EXP-XXXXXX` / `TR-EPTT-XXXX`):** Non-Export portals request files via `POST /api/export/request`, issuing a user-bound, single-use **8-character code** (unambiguous alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, SHA-256 hashed, verified via `crypto.timingSafeEqual`) redeemed at `/export/authorize` with optional `multipart/mixed` email attachment delivery. Students are blocked (`403 NO_STUDENT_EXPORT`), and refused or reused codes are logged safely without restricting the account or ending the session.

---

### 5. Encrypted `.mvault` Archive Vault (`services/archive/`)

Finished student batches are archived off live MongoDB into a custom AES-256-GCM binary container stored in a private Google Drive vault:

```text
.mvault Binary Container Format:
[ 'MVLT' (4B) ] [ Version (1B) ] [ Header Len (4B) ] [ Header JSON ] [ AES-256-GCM Chunk Ciphertexts ]
```

* **Envelope Encryption:** Every `.mvault` file generates its own random data key wrapped with `AES-256-GCM` + `AAD ("mvault-key")` under isolated master and index keys with zero fallback to other secrets.
* **Zero-Disk Byte-Range Reads:** `services/archive/vault.js` fetches only the header and requested chunk via Google Drive byte-range reads; decrypted records are never written to disk.
* **Write-Blocking & Nightly Audits:** `middleware/classArchiveGuard.js` blocks writes to classes undergoing archival; supports dry-run previews, step-up confirmation, cryptographic receipts, PDF record exports, 7-day undo snapshots, and nightly full-decrypt integrity checks (`jobs/archiveIntegrity.js`).

---

### 6. Automated Background Workers (`jobs/`, `server.js`)

<details> <summary><b>Inspect all 26 Background Jobs &amp; 5 Core Schedulers</b></summary>

**5 Core Schedulers:** `bellScheduler` (30s) · `subAdminExpiryService` (60s) · `trustDailyService` (24h) · `bulk/sweeper` · `timetableGoLive`

**26 Background Jobs (`jobs/*.js`):**

| Job | Cadence | Responsibility |
| :--- | :--- | :--- |
| `systemMaintenance.js` | `20s` | Activates/expires scheduled maintenance windows & countdown banners |
| `alertTick.js` | `60s` | Periodic live campus alert evaluation |
| `beforeBell.js` | `60s` *(prod only)* | Warns before period start for missing teachers, clashes, or offline Smart Boards |
| `timetableViewRun.js` | `60s` | Post-publish timetable view/break runs (Rules `PUB-15`, `PUB-16`) |
| `systemBackup.js` | `60s` | Automated encrypted database backup scheduler |
| `timetableVersionClose.js` | `5m` | Closes expired 30-minute IST `DraftVersion` buckets |
| `bulkMailQueue.js` | `5m` | Dispatches scheduled bulk-import onboarding login emails |
| `importWindow.js` | `10m` | Opens/closes scheduled student bulk import windows |
| `substitutionExpiry.js` | `15m` | Expires unanswered substitution requests within 2h of class |
| `notifyDigest.js` | `15m` | Checks and sends scheduled daily notice summaries |
| `attendanceWarning.js` | `15m` *(Mon `07:30 IST`, prod)* | Sends weekly low-attendance warnings to students and class advisors |
| `odCompletion.js` | `60m` | Tracks completed OD events and proof/outcome deadlines |
| `actingRoles.js` | `60m` | Activates/expires Acting HOD and temporary role assignments |
| `dayStart.js` | `60m` | Daily institutional rollover & session preparation |
| `archiveCleanup.js` | `60m` | Purges expired 7-day archival safety snapshots |
| `grievanceAutoClose.js` | `60m` | Auto-closes resolved grievances without filer response |
| `workspaceShareExpiry.js` | `6h` | Expires manual timetable `WorkspaceShare` grants (`SHR-4`/`SHR-10`) |
| `approvalReminders.js` | Daily `09:00 IST` | Sends daily reminders for pending timetable commits (`PUB-11`) |
| `actionLogArchive.js` | `24h` | Archives aged `M.Log` audit records to Google Drive (`HIS-7`) |
| `archiveIntegrity.js` | Nightly | Verifies every `.mvault` size/checksum + 1 full decrypt round-trip |
| `grievanceArchive.js` | Daily | Moves closed aged grievances to archival storage |
| `notifyRetention.js` | Daily | Enforces notification retention policy (`N5.2`) |
| `termRollover.js` | `20s` | Runs, resumes and takes back booked semester switches; warns HODs 7 and 2 days before |
| `academicYear.js` | `5m` | Makes the next academic year the current one on its date |
| `termClose.js` | `60m` | Closes a semester when its 15 correction days are over and saves the final results |
| `timetableGoLive.js` | Continuous | Promotes approved `TimetableCommit`s to Production at `goLiveAt` |

</details>

---

## Portals & Role Matrix

Muster serves **19 standalone HTML portals** from `public/`, enforced server-side by `config/pageRegistry.js`, `middleware/pageAccess.js`, and `middleware/scope.js`:

| Portal | File | Target Roles | Highlights |
| :--- | :--- | :--- | :--- |
| **Unified Sign-In** | `index.html` | Everyone | Single-form role detection, fast maintenance pre-check, Caps Lock & offline notices |
| **App Hub** | `selector.html` | All Staff | Workspace launcher, access requests, personal landing preferences |
| **Student Portal** | `student.html` | Students, Class Reps | Attendance buffers (`canMiss`/`need`), Year I–IV eligibility, OD/Leave, Retro Claims, read-only `MxM` timetable |
| **Attendance Pass** | `attendance.html` | Students | Lightweight weak-network Live QR & Quick Pass check-in with strict non-inline CSP, offline Late Marks (QR Relay), geofence, and ECDSA device proof |
| **Teacher Portal** | `teacher.html` | Faculty, Class Advisors | Live roll-call, combined-class attendance, QR-to-Board push, class materials & board mirror dock, keyboard-triage Approvals (`J/K/A/R/X`), My Schedule (`MxM` sync) |
| **Controller Hub** | `controller.html` | HOD, Acting HOD, Principal | Role-adaptive Management console (17 server-enforced rights), Campus Pulse, Approval Inbox & History, Auto-Substitution Drawer, Defaulter Warnings |
| **Timetable Studio** | `timetable.html` | TTC, HOD, Super/Sudo Admin | Weft Dashboard, Matrix Editor, `MxM`, 5-Step AutoGen Studio, Workload, Rooms, 141-Rule Rulebook |
| **Shared Timetable** | `timetable-share.html` | Invited Users | Scoped `shareCode` matrix viewer/editor with live WebSocket slot comments |
| **Admin Dashboard** | `admin.html` | Sudo, Super & Sub-Admins | Roll-call hero, Departments, Students, Teachers, Executive Roles, Trust, Grievances |
| **Manage Portal** | `manage.html` | Admins | Academic Calendar, Working Days, Exams, Subjects, Regulations, Years |
| **Control Panel** | `control.html` | Sudo & Scoped Admins | Attendance Roster & Registry, User Grid & Restriction History, Backups, Drive, Recycle Bin, Archive Vault |
| **Export Center** | `export.html` | Authorized Staff | 22 Report Cards, 6 Timetable Exporters, History filters, `/export/authorize` verification |
| **Bulk Upload** | `bulk.html` | Sudo & Scoped Admins | Multi-stage resumable Excel import (Dept → Teacher → Class → Subject → Student) & Restore |
| **Room & Board Manager** | `rooms.html` | Admins | Buildings/rooms, Leaflet geofences, Smart Board Live Wall, Exam Hall Shifts |
| **Hostel Portal** | `hostel.html` | Hostel Staff | Hostel attendance, self check-in, class-hours outing guard, home-leave monthly/blackout limits |
| **Activity Logs** | `logs.html` | Admins | Decrypted AES-256-GCM audit viewer across Security, Auth, Attendance, Export & System, plus Sudo-only *Sign-in security* tab |
| **System Settings** | `settings.html` | Sudo Admin | Institution branding & header logo, page visibility locks, attendance/hostel/trust rules, Mail/Drive switches |
| **Smart Board Kiosk** | `board.html` | Classroom Displays | 6-digit paired kiosk (`TR-BOD-XXX`), rotating QR, live check-ins, chimes, broadcasts, offline cache & standby |
| **Maintenance Mode** | `maintenance.html` | Public | Live countdown banner and status probe during scheduled maintenance windows |

---

## Security & Defense in Depth

| Layer | Implementation |
| :--- | :--- |
| **HTTP & Browser Hardening** | `helmet` with per-request cryptographic CSP nonces; strict zero-inline CSP (`script-src-attr 'none'`) on `/student` and `/attendance`; pinned CDN paths; `X-Request-Id` tracing; production `prodGuard` & `systemLockGuard`. |
| **Injection Prevention** | `app.set('query parser', 'simple')`, global `middleware/inputGuard.js` (blocks `$` NoSQL operators, prototype keys, excessive depth/key counts), 71 Zod schemas (`validation/`), and static AST XSS checks. |
| **Authentication & Key Isolation** | `@node-rs/bcrypt`, `jsonwebtoken` with separated Smart Board secrets, startup secret quality enforcement (`>= 32` chars, key separation), 3-step email Forgot Password recovery, Quick sign-in pause, active session limits (`Off`/`1`/`2`), password re-confirmation for sensitive actions, login lockout policies, and instant session revocation. |
| **Granular RBAC & Scoping** | `config/pageRegistry.js` tab/action grants, `middleware/scope.js` department/class isolation, `middleware/controllerCapabilities.js` server-enforced capabilities, and `middleware/classArchiveGuard.js`. |
| **Encryption at Rest** | Dedicated AES-256-GCM / CBC keys across audit logs, timetable scratchpads, QR tokens, session IDs, settings, backups, bulk queues, and `.mvault` graduate archives. |
| **Fail-Closed Integrations** | Mail (Gmail OAuth2 / SMTP) and Google Drive API v3 operations fail closed whenever disabled in `SystemSettings`. |

---

## 10-Ring Audit & QA Architecture

Muster is verified by **`muster-test`** (`tests/_tool/`), a custom **10-Ring testing and security audit harness** built on Node 24's native test runner, an isolated `mongodb-memory-server` replica set, `supertest`, and Playwright—complete with a 9-tab reporting UI and HTML, JUnit, and SARIF exporters integrated into GitHub Actions (`.github/workflows/ci.yml`).

| Ring | Suite | Verification Scope |
| :---: | :--- | :--- |
| **0** | `00-static` | AST circular dependencies, XSS guard patterns, enum/schema parity, script & dependency hygiene |
| **1** | `01-unit` | Timetable Rulebook logic, core utility math, all 71 Zod validation schemas |
| **2** | `02-db` | Real MongoDB index sync, transactions, race conditions, migration idempotency |
| **3** | `03-contracts` | Automatic route discovery (~1,065 `/api` handlers; 1,078 total), RBAC policy manifest & contract enforcement |
| **4** | `04-middleware` | All 18 middleware modules & invariant spies |
| **5** | `05-domains` | 13 end-to-end API domain suites (Academic, Archive, Attendance, Auth, AutoGen, Bulk, Controller, Exports, Hostel/Trust, MxM, Notify, Requests, Timetable) |
| **6** | `06-realtime-and-jobs` | Idempotency across all 26 background jobs & all 4 WebSocket protocols |
| **7** | `07-security-and-chaos` | 8-suite `sec-*` battery + OWASP API Top 10 & chaos tests (10 files: Auth/JWT, BOLA/BFLA, NoSQL injection, CSP/Uploads/SSRF, Crypto/Logs, DoS/Pagination, Zero-Write Schema Fuzzing, Ownership & Boards) |
| **8** | `08-browser-e2e` | Playwright normal-desktop browser verification across all 19 portals |
| **9** | `09-perf-and-soak` | Performance benchmarks & soak stability |

---

## Codebase Anatomy

| Layer | Technologies |
| :--- | :--- |
| **Backend Runtime** | Node.js `22`, Express `4.18`, `compression`, `cors`, `helmet`, `express-rate-limit`, `multer`, `proxy-addr` |
| **Database & Validation** | MongoDB, Mongoose `9.7`, Zod `4.6` |
| **Realtime & Crypto** | Native WebSockets (`ws`), `@node-rs/bcrypt`, `jsonwebtoken`, Node `crypto` (AES-256-GCM/CBC, HMAC-SHA256, `timingSafeEqual`) |
| **Document Engine** | `exceljs`, `pdfmake` (with bundled Cambria VFS), `pdfkit`, `qrcode`, `nodemailer` |
| **Frontend** | Zero-framework HTML5, modular CSS, vanilla ES JavaScript, `morphdom`, `<re-icon>` SVG component, Leaflet |
| **QA & Tooling** | Node 24 native test runner (`muster-test`), `mongodb-memory-server`, `supertest`, `@playwright/test`, `eslint` 10, `acorn` |

```text
EAMS-Project/
├── server.js             # HTTP server, unified WS upgrade router, 26 background jobs & graceful shutdown
├── app.js                # Express pipeline, CSP nonces, inputGuard, static gzip cache, /livez, /healthz & /readyz
├── config/               # Env invariants, MongoDB init, pageRegistry, defaultSettings (6 files)
├── middleware/           # Auth, RBAC, scope, inputGuard, rateLimiter, archive & lock guards (18 files)
├── models/               # Mongoose schemas across attendance, timetable, trust, hostel, archive (69 models + index.js)
├── routes/               # Mounted REST API domains & bulk sub-routers (78 modules + 2 index.js, ~1,065 /api handlers)
├── validation/           # Zod schemas for REST & WebSocket payloads (71 files)
├── services/             # Domain engines: autogen/, archive/, bulk/, export/, notify/, grievances/ (184 files)
├── jobs/                 # Scheduled maintenance, go-live, backup, warning, retention & integrity workers (26 files)
├── utils/                # Crypto, deviceTrust, geofence, mailer, drive, timetable & attendance math (110 files)
├── public/               # 19 HTML portals, 73 CSS files, 179 JS files, logos & SVG brand assets (278 files)
├── scripts/              # Dev runner, setup CLI, HTML/XSS/sidebar/route auditors & DB migrations (70 files)
├── tests/                # 10-Ring audit & test suite (Rings 0–9), fixtures & muster-test CLI (218 active files excl. _legacy)
└── .github/workflows/    # ci.yml (ESLint, Rings 0–7, Playwright Ring 8, Ring 9 Perf & HTML/JUnit/SARIF)
```

---

## Design System

Muster pairs two cohesive, accessible light-first visual systems built entirely in native CSS without external UI frameworks:

| System | Palette Tokens | Typography & Primitives |
| :--- | :--- | :--- |
| **Muster Core** (`public/css/base.css`) | `--gD #1b5e20` · `--gK #2e7d32` · `--gL #66bb6a` · `--gLt #e8f5e9` · `--gP #f4f7f4` | `Poppins` body, `Playfair Display` headings, `<re-icon>` SVG component, `MusterSkeleton` shimmers, stacked `dbToast` notifications |
| **Weft Timetable** (`public/css/timetable.tokens.css`) | Dev Lens `#3b3770` / `#ecebf7` · Prod Lens `#b3361b` / `#ff6b4a` / `#fff0ec` · WCAG AA `--tmu #5c5a80` (6.5:1) | 14-tone subject color coding, `#wm-loader` weave splash, split-view keyboard grid & diff delta tokens |
| **Shared Popups & Phone Shell** (`public/css/popup.css`, `mobile.shell.css`, `phone.bar.css`, `phone.portal.css`) | Inherits active page theme (Muster green or Weft) | Four popup sizes (`sm`/`md`/`lg`/`side`), pinned header/footer, keyboard & focus trapping, reduced-motion safety, compact phone top bar & card tables |

---

## Release History

See [CHANGELOG.md](CHANGELOG.md) for the complete version log.

| Version | Date | Highlights |
| :---: | :--- | :--- |
| **`v3.19`** | 02 Jan 2027 | Campus Events platform (7-step builder, DB-strict options, `< 2 MB` GridFS poster uploads, HOD/Principal approvals, QR/code check-in, registration/waitlists, `pageEvents` Control tri-state, Muster fonts, animations & `.ev-sk` skeletons), period-level OD entitlements, global Sudo-only sign-in restriction, dynamic academic year defaults, and popup close polish |
| **`v3.18`** | 01 Jan 2027 | Bug fixes and polish across portals, double-slot/lab sync, advisor Device Reg & OTP flows, OD/Management UI redesign, leave review, Rep Share, student rep attendance, frozen spinner watchdogs, and mobile low-data states |
| **`v3.17`** | 30 Dec 2026 | Redesigned Student & Teacher phone layouts (floating pill dock, interactive period bars, SVG attendance arc gauge, capped pills, `?v=3.17.0`), Subjects Manager `390px` wrapping, frontend CSS/WebSocket fixes, 22 new frontend ESLint rules & `escapeHtml` deduplication, and Sudo/Principal & Ring 8 test alignment |
| **`v3.16`** | 28 Dec 2026 | Full per-semester term lifecycle (`Term`, `ClassTerm`, `TermResult`, `TermRollover`, 4-step switch, 15-day correction window & `scripts/migrateTerms.js`), strict Sudo Admin/Principal separation, advisor-only OD overdue alerts, merged double/lab tiles, Subjects *All* card view, and Bulk skeleton fixes |
| **`v3.15`** | 27 Dec 2026 | Unified atomic `CODE-YY-NNNNNN` tracking IDs (with legacy support), split/merge multi-period teacher cover & searchable substitute finder, Roster off-day views, button watchdog, Trust `'disabled'` enum fix, and Ring 8 phone/popup fixes |

---

## Author

Built and maintained by **[@x-rag-x](https://github.com/x-rag-x)**.

* **GitHub:** [github.com/x-rag-x](https://github.com/x-rag-x)
* **Repository:** [x-rag-x/EAMS-Project](https://github.com/x-rag-x/EAMS-Project)

---

<div align="center"> <img src="public/img/brand/muster-mark.svg" alt="Muster" width="40" /><br /> <strong>Muster</strong> &middot; <em>Everyone, accounted for.</em> </div>
