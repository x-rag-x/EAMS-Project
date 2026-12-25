const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware, requirePage } = require('../middleware/auth');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { validate } = require('../middleware/validate');
const S = require('../validation/grievances.schema');
const { logAction } = require('../utils/logAction');
const { buildSearch } = require('../utils/search');
const { uploadFor } = require('../utils/uploadPolicy');
const { grievanceFileLimiter, grievanceMessageLimiter, grievanceAdminLimiter } = require('../utils/rateLimiters');
const mailer = require('../utils/mailer');
const drive = require('../utils/googleDrive');
const audience = require('../services/notify/audience');
const { settle } = require('../services/notify');
const { staffOnly, seesAll, departmentOf, departmentFilter, handlerScope, NOTHING } = require('../services/grievances/scope');
const desk = require('../services/grievances/desk');
const { applyMove, checkMove } = require('../services/grievances/transitions');
const { computeDue, addWorkingMs } = require('../services/grievances/due');
const { toStaffView, toFilerView, isOverdue } = require('../services/grievances/serialize');
const { nextTicketNo } = require('../services/grievances/ticketNo');
const C = require('../services/grievances/constants');

const { DeskError } = desk;
const DAY = 86400000;

// Guard all grievance endpoints against modelGrievances setting
router.use(authMiddleware, staffOnly, checkModuleGuard('modelGrievances', 'Grievances'));

const canView = requirePage('admin', 'view', { tab: 'grievance' });
const canEdit = requirePage('admin', 'edit', { tab: 'grievance' });
const canExport = requirePage('admin', 'export', { tab: 'grievance' });
const files = uploadFor('evidence', { maxMB: 5, files: desk.MAX_FILES }).array('files', desk.MAX_FILES);

/** Answers desk and transition errors in the API contract; anything else goes to the error handler. */
const handle = fn => asyncHandler(async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (err) {
    if (err instanceof DeskError || err.code === 'BAD_TRANSITION') {
      return res.status(err.status).json({ error: err.publicMessage, code: err.code, requestId: req.requestId });
    }
    return next(err);
  }
});

const notFound = () => new DeskError(404, 'NOT_FOUND', 'Grievance not found');
const mine = req => ({ teacherId: req.user._id });
const isFiler = (req, ticket) => String(ticket.teacherId) === String(req.user._id);
/** Tickets the caller handles. Their own are never among them: nobody decides their own grievance. */
const handledBy = async req => ({ $and: [await handlerScope(req), { teacherId: { $ne: req.user._id } }] });

async function loadHandled(req, id = req.params.id) {
  const ticket = await M.Grievance.findOne({ $and: [{ _id: id }, await handledBy(req)] }).lean();
  if (!ticket) throw notFound();
  return ticket;
}

async function loadOwn(req) {
  const ticket = await M.Grievance.findOne({ $and: [{ _id: req.params.id }, mine(req)] }).lean();
  if (!ticket) throw notFound();
  return ticket;
}

/** The ticket and how the caller may see it: `staff`, `filer` or `watcher`. Out of scope is 404. */
async function loadForCaller(req) {
  const handled = await M.Grievance.findOne({ $and: [{ _id: req.params.id }, await handledBy(req)] }).lean();
  if (handled) return { ticket: handled, as: 'staff' };
  const other = await M.Grievance.findOne({ $and: [{ _id: req.params.id }, { $or: [mine(req), { watchers: req.user._id }] }] }).lean();
  if (!other) throw notFound();
  return { ticket: other, as: isFiler(req, other) ? 'filer' : 'watcher' };
}

/** Runs a page guard as a question, for routes that serve both staff and filers. */
function allows(guard, req) {
  return new Promise((resolve, reject) => {
    const res = { status: () => ({ json: () => resolve(false) }) };
    Promise.resolve(guard(req, res, err => (err ? reject(err) : resolve(true)))).catch(reject);
  });
}

const thread = (ticket, staff) => M.GrievanceMessage
  .find(staff ? { grievanceId: ticket._id } : { grievanceId: ticket._id, kind: { $ne: 'note' } })
  .sort({ createdAt: 1 }).lean();

/** Writes a change only if the ticket is still in the status we read it in. */
async function save(ticket, storedStatus, set) {
  const res = await M.Grievance.updateOne({ _id: ticket._id, status: storedStatus }, { $set: set });
  if (!res.matchedCount) throw new DeskError(409, 'STALE', 'This grievance changed while you were working. Reload and try again');
}

/** The fields a status move may change. */
function moveFields(ticket) {
  const set = { status: ticket.status, category: C.normCategory(ticket.category) };
  for (const key of ['due', 'resolvedAt', 'closedAt', 'confirm', 'reopenCount']) {
    if (ticket[key] !== undefined) set[key] = ticket[key];
  }
  return set;
}

function audit(req, action, ticket, subType, severity = 'info') {
  // Who did what to which ticket. Never the subject or any message text.
  return logAction(
    req.user.trackId || req.user._id, req.user.name, req.user.role, action,
    `${ticket.ticketNo || ticket._id} ${C.STATUS_LABELS[C.normStatus(ticket.status)]}`,
    'data', severity, req.ip, req.user.sessionId,
    { module: subType === 'entry-create' ? 'teacher' : 'admin', subType, trackId: req.user.trackId, actingWithAdminRights: req.user.actingWithAdminRights }
  );
}

async function staffView(req, ticket, { messages } = {}) {
  const found = await desk.people([ticket.assigneeId, ticket.teacherId, ...(ticket.watchers || [])]);
  const filer = found.get(String(ticket.teacherId));
  const history = ticket.teacherId
    ? await M.Grievance.find({ $and: [await handlerScope(req), { teacherId: ticket.teacherId }] }).lean()
    : [];
  const yearStart = new Date(new Date().getFullYear(), 0, 1);
  const closeTimes = history.filter(g => g.resolvedAt && g.createdAt).map(g => new Date(g.resolvedAt) - new Date(g.createdAt));
  return toStaffView(ticket, {
    messages: messages || await thread(ticket, true),
    assignee: found.get(String(ticket.assigneeId)),
    watchers: (ticket.watchers || []).map(id => found.get(String(id))).filter(Boolean),
    filer: {
      roleKey: filer ? filer.roleKey : 'fac',
      designation: filer ? filer.designation : '',
      stats: {
        open: history.filter(g => C.OPEN_STATUSES.includes(C.normStatus(g.status))).length,
        thisYear: history.filter(g => new Date(g.createdAt) >= yearStart).length,
        avgCloseMs: closeTimes.length ? Math.round(closeTimes.reduce((a, b) => a + b, 0) / closeTimes.length) : null
      }
    }
  });
}

async function filerView(ticket) {
  const { cfg } = await desk.config();
  return toFilerView(ticket, { messages: await thread(ticket, false), cfg });
}

/* ── Lists and reports ─────────────────────────────────────────── */

const openStatuses = C.OPEN_STATUSES.flatMap(C.storedStatuses);
const doneStatuses = ['resolved', 'declined', 'closed'].flatMap(C.storedStatuses);

function overdueFilter(now) {
  return {
    status: { $in: ['new', 'progress'].flatMap(C.storedStatuses) },
    $or: [{ 'due.resolveBy': { $lt: now } }, { firstReplyAt: null, 'due.replyBy': { $lt: now } }]
  };
}

function viewFilter(view, req) {
  if (view === 'mine') return { assigneeId: req.user._id };
  if (view === 'unassigned') return { assigneeId: null };
  if (view === 'overdue') return overdueFilter(new Date());
  return {};
}

/** The query values only ever narrow what the caller may already see. */
async function narrowing(req) {
  const q = req.query;
  const clauses = [];
  if (q.status === 'done') clauses.push({ status: { $in: doneStatuses } });
  else if (q.status && q.status !== 'all') clauses.push({ status: { $in: C.storedStatuses(q.status) } });
  if (q.category && q.category !== 'all') clauses.push({ category: { $in: C.storedCategories(q.category) } });
  if (q.priority && q.priority !== 'all') clauses.push({ priority: q.priority });
  if (q.dept && q.dept !== 'all') {
    const dept = await M.Department.findOne({ $or: [{ name: q.dept }, { code: q.dept }, ...(/^[a-f0-9]{24}$/i.test(q.dept) ? [{ _id: q.dept }] : [])] }).lean();
    const keys = dept ? [String(dept._id), dept.name, dept.code] : [q.dept];
    clauses.push(departmentFilter({ id: dept ? String(dept._id) : null, keys }));
  }
  if (q.q) {
    const search = buildSearch(['subject', 'detail', 'teacherName', 'ticketNo'], q.q);
    if (search) clauses.push({ $or: search });
  }
  return clauses;
}

/** Everything a staff list or export shows, before paging. */
async function staffFilter(req) {
  const view = req.query.view || 'inbox';
  const clauses = [await handledBy(req), viewFilter(view, req), ...await narrowing(req)];
  // The tabs show open tickets unless a status was asked for.
  if (!req.query.status) clauses.push({ status: { $in: openStatuses } });
  return { $and: clauses };
}

async function assertDeptInScope(req) {
  const asked = req.query.dept;
  if (!asked || asked === 'all' || seesAll(req)) return;
  const dept = await departmentOf(req);
  if (!dept || !dept.keys.includes(asked)) throw new DeskError(403, 'OUT_OF_SCOPE', 'That department is outside your reach');
}

async function scopeLabel(req) {
  if (seesAll(req)) return { all: true, label: 'All departments' };
  const dept = await departmentOf(req);
  return { all: false, label: dept ? `${dept.code || dept.name} only` : 'No department' };
}

router.get('/', validate(S['GET /']), handle(async (req, res) => {
  const page = req.query.page || 1;
  const limit = req.query.limit || 50;
  const handled = await handlerScope(req);
  const isHandler = handled !== NOTHING;
  const staff = isHandler && req.query.view !== 'filed';

  let filter;
  if (staff) {
    await assertDeptInScope(req);
    filter = await staffFilter(req);
  } else {
    filter = { $and: [mine(req), ...await narrowing(req)] };
  }

  const sortKey = { created: 'createdAt', updated: 'updatedAt', due: 'due.resolveBy' }[req.query.sortBy] || (staff ? 'due.resolveBy' : 'createdAt');
  const sortDir = req.query.sortDir ? (req.query.sortDir === 'asc' ? 1 : -1) : (staff ? 1 : -1);
  const [rows, total] = await Promise.all([
    M.Grievance.find(filter).sort({ [sortKey]: sortDir }).skip((page - 1) * limit).limit(limit).lean(),
    M.Grievance.countDocuments(filter)
  ]);
  const meta = { page, limit, total, pages: Math.ceil(total / limit), handler: isHandler };

  if (!staff) {
    const { cfg } = await desk.config();
    return res.json({ ok: true, data: rows.map(g => toFilerView(g, { cfg })), meta });
  }

  const base = await handledBy(req);
  const open = { status: { $in: openStatuses } };
  const [inbox, assignedToMe, unassigned, overdue, found, scope] = await Promise.all([
    M.Grievance.countDocuments({ $and: [base, open] }),
    M.Grievance.countDocuments({ $and: [base, open, viewFilter('mine', req)] }),
    M.Grievance.countDocuments({ $and: [base, open, viewFilter('unassigned', req)] }),
    M.Grievance.countDocuments({ $and: [base, viewFilter('overdue', req)] }),
    desk.people(rows.flatMap(g => [g.assigneeId, g.teacherId])),
    scopeLabel(req)
  ]);
  const data = rows.map(g => {
    const filer = found.get(String(g.teacherId));
    return toStaffView(g, { assignee: found.get(String(g.assigneeId)), filer: filer ? { roleKey: filer.roleKey } : null });
  });
  return res.json({ ok: true, data, meta: Object.assign(meta, { scope, counts: { inbox, mine: assignedToMe, unassigned, overdue } }) });
}));

const median = values => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};
const replyTime = g => new Date(g.firstReplyAt) - new Date(g.createdAt);
const closedOn = g => g.resolvedAt || g.closedAt || (g.decline && g.decline.at) || null;
const isOpen = g => C.OPEN_STATUSES.includes(C.normStatus(g.status));

router.get('/summary', canView, validate(S['GET /summary']), handle(async (req, res) => {
  const rows = await M.Grievance.find(await handledBy(req)).sort({ createdAt: -1 }).limit(5000).lean();
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const recent = rows.filter(g => g.firstReplyAt && now - new Date(g.createdAt) < 90 * DAY);
  return res.json({
    ok: true,
    data: {
      open: rows.filter(isOpen).length,
      overdue: rows.filter(g => isOverdue(g, now)).length,
      unassigned: rows.filter(g => isOpen(g) && !g.assigneeId).length,
      medianFirstReplyMs: median(recent.map(replyTime)),
      closedThisMonth: rows.filter(g => !isOpen(g) && closedOn(g) && new Date(closedOn(g)) >= monthStart).length,
      month: now.toLocaleString('en-IN', { month: 'long' })
    }
  });
}));

function weekStart(date) {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const groupBy = (rows, key) => rows.reduce((map, row) => {
  const k = key(row);
  if (k) map.set(k, [...(map.get(k) || []), row]);
  return map;
}, new Map());

router.get('/insights', canView, validate(S['GET /insights']), handle(async (req, res) => {
  const to = req.query.to ? new Date(`${req.query.to}T23:59:59.999Z`) : new Date();
  const from = req.query.from ? new Date(`${req.query.from}T00:00:00Z`) : new Date(to.getTime() - 180 * DAY);
  const base = await handledBy(req);
  const [rows, openRows, departments] = await Promise.all([
    M.Grievance.find({ $and: [base, { createdAt: { $gte: from, $lte: to } }] }).limit(5000).lean(),
    M.Grievance.find({ $and: [base, { status: { $in: openStatuses } }] }).limit(5000).lean(),
    M.Department.find({}).lean()
  ]);
  const deptName = new Map(departments.map(d => [String(d._id), d.name]));
  const found = await desk.people(rows.map(g => g.teacherId));

  const byCategory = [...groupBy(rows, g => C.normCategory(g.category))]
    .map(([key, list]) => ({ key, label: C.CATEGORY_LABELS[key], count: list.length }))
    .sort((a, b) => b.count - a.count);
  const weekly = [...groupBy(rows.filter(g => g.firstReplyAt), g => weekStart(g.createdAt))]
    .map(([week, list]) => ({ week, medianMs: median(list.map(replyTime)), count: list.length }))
    .sort((a, b) => a.week.localeCompare(b.week));
  const openByDept = [...groupBy(openRows, g => deptName.get(String(g.deptId)) || g.teacherDept || 'No department')]
    .map(([dept, list]) => ({ dept, count: list.length }))
    .sort((a, b) => b.count - a.count);
  const repeats = [...groupBy(rows.filter(g => g.teacherId && g.link && g.link.id), g => `${g.teacherId}|${C.normCategory(g.category)}|${g.link.id}`)]
    .filter(([, list]) => list.length >= 3)
    .map(([, list]) => ({
      filer: list[0].teacherName,
      roleKey: (found.get(String(list[0].teacherId)) || {}).roleKey || 'fac',
      category: C.CATEGORY_LABELS[C.normCategory(list[0].category)],
      link: list[0].link.label,
      count: list.length,
      latestId: String(list[list.length - 1]._id)
    }))
    .sort((a, b) => b.count - a.count);
  const resolved = rows.filter(g => g.resolvedAt);
  const timed = resolved.filter(g => g.due && g.due.resolveBy);

  return res.json({
    ok: true,
    data: {
      from, to,
      tiles: {
        filed: rows.length,
        resolved: resolved.length,
        medianResolveMs: median(resolved.map(g => new Date(g.resolvedAt) - new Date(g.createdAt))),
        reopened: rows.filter(g => g.reopenCount > 0).length,
        withinTargetPct: timed.length ? Math.round(timed.filter(g => new Date(g.resolvedAt) <= new Date(g.due.resolveBy)).length / timed.length * 100) : null
      },
      byCategory, weekly, openByDept, repeats
    }
  });
}));

// A cell that starts like a formula is quoted so a spreadsheet shows it instead of running it.
const csvCell = value => {
  let s = value instanceof Date ? value.toISOString() : String(value === null || value === undefined ? '' : value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

router.get('/export', canExport, validate(S['GET /export']), handle(async (req, res) => {
  await assertDeptInScope(req);
  const rows = await M.Grievance.find(await staffFilter(req)).sort({ createdAt: -1 }).limit(5000).lean();
  const found = await desk.people(rows.map(g => g.assigneeId));
  const header = 'Ticket,Filed,Subject,Category,Priority,Status,Department,Filed by,Assignee,First reply,Resolved,Resolve by';
  const lines = rows.map(g => [
    g.ticketNo, g.createdAt, g.subject, C.CATEGORY_LABELS[C.normCategory(g.category)], g.priority,
    C.STATUS_LABELS[C.normStatus(g.status)], g.teacherDept, g.teacherName || g.studentName,
    (found.get(String(g.assigneeId)) || {}).name, g.firstReplyAt, g.resolvedAt, g.due && g.due.resolveBy
  ].map(csvCell).join(','));
  await logAction(req.user.trackId || req.user._id, req.user.name, req.user.role, 'Grievances Exported', `${rows.length} rows`, 'data', 'info', req.ip, req.user.sessionId, { module: 'admin', subType: 'export', trackId: req.user.trackId });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="grievances.csv"');
  return res.send([header, ...lines].join('\r\n'));
}));

/** The department a ticket of the caller belongs to. */
async function departmentOfFiler(req) {
  const filer = await M.Teacher.findById(req.user._id).lean();
  const deptId = (filer && filer.deptId) || req.user.deptId || null;
  const dept = deptId ? await M.Department.findById(deptId).lean() : null;
  return { deptId, teacherDept: (dept && (dept.code || dept.name)) || req.user.dept || req.user.deptCode || '' };
}

router.get('/link-options', validate(S['GET /link-options']), handle(async (req, res) => {
  const from = await departmentOfFiler(req);
  const [data, meta] = await Promise.all([
    desk.linkOptions(req.user.trackId),
    desk.filingInfo(Object.assign({ userId: req.user._id }, from))
  ]);
  res.json({ ok: true, data, meta });
}));

/* ── One ticket ────────────────────────────────────────────────── */

router.get('/:id', validate(S['GET /:id']), handle(async (req, res) => {
  const { ticket, as } = await loadForCaller(req);
  if (as !== 'staff') return res.json({ ok: true, data: await filerView(ticket), meta: { as } });
  const view = await staffView(req, ticket);
  return res.json({ ok: true, data: view, meta: { as, canEdit: await allows(canEdit, req) } });
}));

router.get('/:id/assignees', canView, validate(S['GET /:id/assignees']), handle(async (req, res) => {
  const ticket = await loadHandled(req);
  res.json({ ok: true, data: await desk.eligibleAssignees(ticket) });
}));

router.get('/:id/attachments/:docId', validate(S['GET /:id/attachments/:docId']), handle(async (req, res) => {
  const { ticket, as } = await loadForCaller(req);
  const filter = { grievanceId: ticket._id, 'attachments.fileId': req.params.docId };
  if (as !== 'staff') filter.kind = { $ne: 'note' };
  const message = await M.GrievanceMessage.findOne(filter).lean();
  const attachment = message && message.attachments.find(a => a.fileId === req.params.docId);
  if (!attachment) throw notFound();
  const buffer = await drive.downloadDriveFile(attachment.fileId, desk.MAX_FILE_BYTES);
  if (!buffer) throw new DeskError(503, 'STORAGE_UNAVAILABLE', 'File storage is not available right now');
  res.setHeader('Content-Type', ['application/pdf', 'image/png', 'image/jpeg'].includes(attachment.mime) ? attachment.mime : 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}`);
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.end(buffer);
}));

router.post('/', grievanceFileLimiter, files, validate(S['POST /']), handle(async (req, res) => {
  const { subject, detail, linkKind, linkId } = req.body;
  const priority = req.body.priority || 'Normal';
  const { cfg, evCfg, tz } = await desk.config();
  const checked = desk.checkFiles(req.files, evCfg);
  const link = linkKind || linkId ? await desk.linkedRecord(req.user.trackId, linkKind, linkId) : undefined;

  const { deptId, teacherDept } = await departmentOfFiler(req);

  const attachments = await desk.storeFiles(checked);
  const created = await M.Grievance.create({
    ticketNo: await nextTicketNo(),
    subject, detail,
    category: req.body.category || 'other',
    priority,
    teacherId: req.user._id,
    teacherName: req.user.name,
    teacherDept,
    ...(deptId ? { deptId } : {}),
    ...(link ? { link } : {}),
    status: 'new',
    due: computeDue(priority, new Date(), cfg, tz)
  });
  const ticket = created.toObject ? created.toObject() : created;
  if (attachments.length) await desk.addMessage(req, ticket, { kind: 'reply', body: '', attachments });

  await desk.tell('grv.filed', ticket, {
    actor: desk.actorOf(req),
    to: [audience.grievanceHandlers(ticket.deptId || teacherDept), audience.sudoAdmins()],
    priority: ['High', 'Urgent'].includes(priority) ? priority : undefined
  });
  await audit(req, 'Grievance Filed', ticket, 'entry-create', priority === 'Urgent' ? 'warn' : 'info');
  return res.status(201).json({ ok: true, data: await filerView(ticket) });
}));

router.post('/:id/messages', grievanceMessageLimiter, files, validate(S['POST /:id/messages']), handle(async (req, res) => {
  const { ticket, as } = await loadForCaller(req);
  const kind = req.body.kind || 'reply';
  const staff = as === 'staff';
  if (staff ? !(await allows(canEdit, req)) : (as !== 'filer' || kind !== 'reply' || req.body.status)) {
    throw new DeskError(403, 'FORBIDDEN', 'You cannot post that here');
  }
  const body = String(req.body.body || '').trim();
  const { evCfg } = await desk.config();
  const checked = desk.checkFiles(req.files, evCfg);
  if (!body && !checked.length) throw new DeskError(400, 'EMPTY', 'Write a message or attach a file');
  if (kind === 'note' && req.body.status) throw new DeskError(400, 'BAD_INPUT', 'A note does not change the status');

  const current = C.normStatus(ticket.status);
  const open = C.OPEN_STATUSES.includes(current);
  if (kind === 'reply' && !(open || (staff && current === 'resolved'))) {
    throw new DeskError(409, 'CLOSED', 'This grievance no longer takes replies');
  }

  // A staff reply takes a new ticket into progress; the filer's reply ends the wait.
  let target = null;
  if (kind === 'reply') {
    if (staff) target = req.body.status || (current === 'new' ? 'progress' : null);
    else if (current === 'waiting') target = 'progress';
    if (target === current) target = null;
  }
  const { cfg, tz } = await desk.config();
  const stored = ticket.status;
  const changed = Object.assign({}, ticket);
  if (target) applyMove(changed, target, { by: staff ? 'admin' : 'filer', cfg, tz });

  const attachments = await desk.storeFiles(checked);
  const set = target ? moveFields(changed) : {};
  if (staff && kind === 'reply' && !ticket.firstReplyAt) set.firstReplyAt = changed.firstReplyAt = new Date();
  set.updatedAt = new Date();
  await save(ticket, stored, set);

  await desk.addMessage(req, ticket, { kind, body, attachments });
  if (target) await desk.addEvent(req, ticket, 'status', current, target);

  if (kind === 'reply') {
    if (staff) {
      await desk.tell('grv.reply', ticket, { actor: desk.actorOf(req), to: [desk.filerOf(ticket)] });
    } else {
      await desk.tell('grv.filer_reply', ticket, { actor: desk.actorOf(req), to: desk.handlersOf(ticket) });
    }
  }
  await audit(req, kind === 'note' ? 'Grievance Note' : 'Grievance Reply', changed, 'entry-update');
  return res.status(201).json({ ok: true, data: staff ? await staffView(req, changed) : await filerView(changed) });
}));

/**
 * Status (progress or waiting), priority, category and assignee, from PATCH and bulk.
 * Returns the changed ticket, or null when nothing would change.
 */
async function change(req, ticket, wanted) {
  const { cfg, tz } = await desk.config();
  const current = C.normStatus(ticket.status);
  const changed = Object.assign({}, ticket);
  const set = {};
  const events = [];
  let assigned = null;

  if (wanted.status && wanted.status !== current) {
    applyMove(changed, wanted.status, { by: 'admin', cfg, tz });
    Object.assign(set, moveFields(changed));
    events.push(['status', current, wanted.status]);
  }
  if (wanted.priority && wanted.priority !== ticket.priority) {
    changed.priority = wanted.priority;
    set.priority = wanted.priority;
    events.push(['priority', ticket.priority, wanted.priority]);
    if (C.OPEN_STATUSES.includes(C.normStatus(changed.status))) {
      // Targets count from filing; time already spent waiting on the filer is given back.
      const before = changed.due || {};
      const due = computeDue(wanted.priority, ticket.createdAt, cfg, tz);
      const paused = before.pausedWorkingMs || 0;
      if (paused) {
        due.replyBy = addWorkingMs(due.replyBy, paused, cfg, tz);
        due.resolveBy = addWorkingMs(due.resolveBy, paused, cfg, tz);
      }
      changed.due = set.due = Object.assign(due, { pausedAt: before.pausedAt || null, pausedTotalMs: before.pausedTotalMs || 0, pausedWorkingMs: paused });
    }
  }
  if (wanted.category && wanted.category !== C.normCategory(ticket.category)) {
    changed.category = wanted.category;
    set.category = wanted.category;
    events.push(['category', C.CATEGORY_LABELS[C.normCategory(ticket.category)], C.CATEGORY_LABELS[wanted.category]]);
  }
  if (wanted.assigneeId !== undefined && String(wanted.assigneeId || '') !== String(ticket.assigneeId || '')) {
    let name = '';
    if (wanted.assigneeId) {
      assigned = (await desk.eligibleAssignees(ticket)).find(p => p.id === String(wanted.assigneeId));
      if (!assigned) throw new DeskError(400, 'BAD_ASSIGNEE', 'That person does not handle this department’s grievances');
      name = assigned.name;
    }
    changed.assigneeId = wanted.assigneeId || null;
    set.assigneeId = changed.assigneeId;
    events.push(['assignee', '', name]);
  }
  if (!events.length) return null;

  set.updatedAt = new Date();
  await save(ticket, ticket.status, set);
  for (const [type, from, to] of events) await desk.addEvent(req, ticket, type, from, to);

  if (assigned) await desk.tell('grv.assigned', ticket, { actor: desk.actorOf(req), to: [audience.userRef(assigned.id, 'grievance_handler')] });
  if (events.some(e => e[0] === 'status')) {
    await desk.tell('grv.status', ticket, { actor: desk.actorOf(req), to: [desk.filerOf(ticket)], status: C.STATUS_LABELS[changed.status].toLowerCase() });
  }
  await audit(req, `Grievance ${events.map(e => e[0]).join(', ')} changed`, changed, 'grievance-update');
  return changed;
}

router.patch('/:id', canEdit, grievanceAdminLimiter, validate(S['PATCH /:id']), handle(async (req, res) => {
  const ticket = await loadHandled(req);
  const changed = await change(req, ticket, req.body);
  return res.json({ ok: true, data: await staffView(req, changed || ticket) });
}));

router.post('/bulk', canEdit, grievanceAdminLimiter, validate(S['POST /bulk']), handle(async (req, res) => {
  const { ids, op, value } = req.body;
  if (op === 'priority' && !value) throw new DeskError(400, 'BAD_INPUT', 'Choose a priority');
  const wanted = op === 'assign_me' ? { assigneeId: String(req.user._id) } : op === 'progress' ? { status: 'progress' } : { priority: value };
  let changed = 0;
  const unique = [...new Set(ids)];
  for (const id of unique) {
    try {
      // Every id is checked against the caller's scope on its own.
      const ticket = await loadHandled(req, id);
      if (!C.OPEN_STATUSES.includes(C.normStatus(ticket.status))) continue;
      // A ticket waiting on the filer only moves when they reply.
      if (wanted.status && checkMove(ticket, wanted.status, { by: 'admin' })) continue;
      if (await change(req, ticket, wanted)) changed++;
    } catch (err) {
      if (!(err instanceof DeskError) && err.code !== 'BAD_TRANSITION') throw err;
    }
  }
  return res.json({ ok: true, data: { changed, skipped: unique.length - changed } });
}));

router.post('/:id/resolve', canEdit, grievanceAdminLimiter, validate(S['POST /:id/resolve']), handle(async (req, res) => {
  const ticket = await loadHandled(req);
  const { summary } = req.body;
  const askConfirm = req.body.askConfirm !== false;
  const { cfg, tz } = await desk.config();
  const current = C.normStatus(ticket.status);
  const changed = Object.assign({}, ticket);
  applyMove(changed, 'resolved', { by: 'admin', cfg, tz });
  if (askConfirm) changed.confirm = Object.assign({}, changed.confirm, { askedAt: new Date() });
  const outcome = {
    resolutionNote: summary,
    resolvedBy: req.user.name,
    firstReplyAt: ticket.firstReplyAt || new Date()
  };
  Object.assign(changed, outcome);
  await save(ticket, ticket.status, Object.assign(moveFields(changed), outcome, { updatedAt: new Date() }));
  await desk.addMessage(req, ticket, { kind: 'reply', body: summary });
  await desk.addEvent(req, ticket, 'status', current, 'resolved');

  await desk.tell(askConfirm ? 'grv.confirm_request' : 'grv.status', ticket, { actor: desk.actorOf(req), to: [desk.filerOf(ticket)], status: askConfirm ? undefined : 'resolved' });
  if ((req.body.notify || []).includes('email')) {
    const filer = (await desk.people([ticket.teacherId])).get(String(ticket.teacherId));
    if (filer && filer.email) {
      mailer.sendGenericMail({
        to: filer.email,
        ...require('../services/mail/formats').grievanceResolved({ name: filer.name, ticketNo: ticket.ticketNo })
      }).catch(err => console.warn('[grievances] email failed', err.name));
    }
  }
  await audit(req, 'Grievance Resolved', changed, 'grievance-resolve');
  return res.json({ ok: true, data: await staffView(req, changed) });
}));

router.post('/:id/decline', canEdit, grievanceAdminLimiter, validate(S['POST /:id/decline']), handle(async (req, res) => {
  const ticket = await loadHandled(req);
  const { reason, message } = req.body;
  const { cfg, tz } = await desk.config();
  const current = C.normStatus(ticket.status);
  const changed = Object.assign({}, ticket);
  applyMove(changed, 'declined', { by: 'admin', cfg, tz });
  const outcome = {
    decline: { reason, at: new Date(), by: req.user.name },
    resolutionNote: message,
    cancelledAt: new Date(),
    firstReplyAt: ticket.firstReplyAt || new Date()
  };
  Object.assign(changed, outcome);
  await save(ticket, ticket.status, Object.assign(moveFields(changed), outcome, { updatedAt: new Date() }));
  await desk.addMessage(req, ticket, { kind: 'reply', body: message });
  await desk.addEvent(req, ticket, 'status', current, 'declined');
  await desk.tell('grv.status', ticket, { actor: desk.actorOf(req), to: [desk.filerOf(ticket)], status: 'declined' });
  await audit(req, 'Grievance Declined', changed, 'grievance-resolve');
  return res.json({ ok: true, data: await staffView(req, changed) });
}));

router.post('/:id/confirm', grievanceMessageLimiter, validate(S['POST /:id/confirm']), handle(async (req, res) => {
  const ticket = await loadOwn(req);
  const { cfg, tz } = await desk.config();
  const current = C.normStatus(ticket.status);
  const changed = Object.assign({}, ticket);
  applyMove(changed, 'closed', { by: 'filer', cfg, tz });
  await save(ticket, ticket.status, Object.assign(moveFields(changed), { updatedAt: new Date() }));
  await desk.addEvent(req, ticket, 'status', current, 'closed');
  await settle({ kind: 'grievance', id: ticket._id });
  await audit(req, 'Grievance Confirmed', changed, 'entry-update');
  return res.json({ ok: true, data: await filerView(changed) });
}));

router.post('/:id/reopen', grievanceMessageLimiter, validate(S['POST /:id/reopen']), handle(async (req, res) => {
  const ticket = await loadOwn(req);
  const { cfg, tz } = await desk.config();
  const current = C.normStatus(ticket.status);
  // `progress` is also where a filer's reply sends a waiting ticket; reopening is only for finished ones.
  if (current !== 'resolved' && current !== 'closed') throw new DeskError(409, 'BAD_TRANSITION', 'Only a resolved grievance can be reopened');
  const changed = Object.assign({}, ticket);
  applyMove(changed, 'progress', { by: 'filer', cfg, tz });
  await save(ticket, ticket.status, Object.assign(moveFields(changed), { updatedAt: new Date() }));
  await desk.addMessage(req, ticket, { kind: 'reply', body: req.body.message });
  await desk.addEvent(req, ticket, 'status', current, 'progress');
  await desk.tell('grv.reopened', ticket, { actor: desk.actorOf(req), to: desk.handlersOf(ticket) });
  await settle({ kind: 'grievance', id: ticket._id });
  await audit(req, 'Grievance Reopened', changed, 'entry-update');
  return res.json({ ok: true, data: await filerView(changed) });
}));

module.exports = router;
