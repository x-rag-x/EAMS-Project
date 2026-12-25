'use strict';

/**
 * What the grievance routes and the auto-close job share: settings, people, the thread, notices,
 * attachments and linked records. No HTTP here.
 */
const M = require('../../models');
const notices = require('../notify');
const audience = require('../notify/audience');
const drive = require('../../utils/googleDrive');
const { inspectUploadedFile } = require('../../utils/uploadPolicy');
const { resolveAccess } = require('../../utils/resolveAccess');
const { isSudo, isSudoAdmin, isPrincipalUser, isHodUser } = require('../../utils/access');
const { holdsAdminTab } = require('../../utils/notificationScope');
const { getSettings } = require('../../utils/settingsCache');
const { getInstitutionTimezone } = require('../../utils/institutionTime');
const { DEFAULTS, computeDue } = require('./due');
const { PRIORITIES } = require('./constants');

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 3;

class DeskError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.publicMessage = message; // fixed sentences only, safe to send
  }
}

async function config() {
  const settings = await getSettings(['grievances', 'evidence']);
  return {
    cfg: settings.grievances || DEFAULTS,
    evCfg: settings.evidence || { maxMB: 5, types: ['pdf', 'jpg', 'png'] },
    tz: await getInstitutionTimezone()
  };
}

/** Role colour key of the signed-in user: the highest role wins. */
function roleKeyOfRequest(req) {
  if (isSudo(req)) return 'sudo';
  if (req.user.isPrincipal) return 'prin';
  if (holdsAdminTab(req, 'grievance') || (req.access && req.access.pages && req.access.pages.admin)) return 'adm';
  if (req.user.isHod) return 'hod';
  return 'fac';
}

function roleKeyOfTeacher(doc) {
  const access = resolveAccess('teacher', doc);
  if (access.isSudoAdmin || isSudoAdmin(Object.assign({}, doc, { role: 'teacher' }))) return 'sudo';
  if (isPrincipalUser(doc)) return 'prin';
  if (access.pages && access.pages.admin) return 'adm';
  if (isHodUser(doc)) return 'hod';
  return 'fac';
}

/** { id: person } for the teachers named, with their role colour key. */
async function people(ids) {
  const wanted = [...new Set(ids.filter(Boolean).map(String))];
  if (!wanted.length) return new Map();
  const docs = await M.Teacher.find({ _id: { $in: wanted } }).lean();
  return new Map(docs.map(d => [String(d._id), {
    id: String(d._id), name: d.fullName || d.name || '', roleKey: roleKeyOfTeacher(d),
    designation: d.designation || '', email: d.email || ''
  }]));
}

/** Who a ticket may be assigned to: grievance admins of its department, Sudo Admins and the Principal. */
async function eligibleAssignees(ticket) {
  const picked = (await Promise.all([
    audience.grievanceHandlers(ticket.deptId || ticket.teacherDept),
    audience.sudoAdmins(),
    audience.principals()
  ])).flat();
  const ids = picked.map(p => p.id).filter(id => id !== String(ticket.teacherId));
  const found = await people(ids);
  return [...found.values()]
    .map(p => ({ id: p.id, name: p.name, roleKey: p.roleKey }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const actorOf = req => ({ id: req.user._id, model: 'Teacher', name: req.user.name, roleKey: roleKeyOfRequest(req) });

/** Sends a grievance notice. Only the ticket number and subject travel, never the conversation. */
async function tell(type, ticket, { actor, to, status, priority } = {}) {
  const label = [ticket.ticketNo, ticket.subject].filter(Boolean).join(' ');
  try {
    await notices.notify(type, {
      actor,
      to,
      subject: { kind: 'grievance', id: ticket._id, label },
      params: Object.assign({ label, name: actor && actor.name }, status ? { status } : {}),
      ...(priority ? { priority } : {})
    });
  } catch (err) {
    console.warn('[grievances] notice failed', type, err.name);
  }
}

const filerOf = (ticket, reason = 'grievance_filer') => audience.userRef(ticket.teacherId, reason);

/** The assignee if there is one, otherwise everyone who handles the department. */
function handlersOf(ticket) {
  if (ticket.assigneeId) return [audience.userRef(ticket.assigneeId, 'grievance_handler')];
  return [audience.grievanceHandlers(ticket.deptId || ticket.teacherDept), audience.sudoAdmins()];
}

function addMessage(req, ticket, extra) {
  return M.GrievanceMessage.create(Object.assign({
    grievanceId: ticket._id,
    authorId: req ? req.user._id : null,
    authorModel: req ? 'Teacher' : 'System',
    authorName: req ? req.user.name : 'Muster',
    authorRoleKey: req ? roleKeyOfRequest(req) : 'sys'
  }, extra));
}

const addEvent = (req, ticket, type, from, to) =>
  addMessage(req, ticket, { kind: 'event', event: { type, from: String(from || ''), to: String(to || '') } });

/** The size and types a file may have. The upload itself stops at MAX_FILE_BYTES, whatever the setting says. */
function fileRules(evCfg) {
  return {
    maxMB: Math.min(Number(evCfg?.maxMB ?? 5), MAX_FILE_BYTES / (1024 * 1024)),
    types: Array.isArray(evCfg?.types) && evCfg.types.length ? evCfg.types : ['pdf', 'jpg', 'png']
  };
}

/** Refuses anything that isn't an allowed small, genuine PDF or image, before anything is stored. */
function checkFiles(files = [], evCfg = null) {
  if (files.length > MAX_FILES) throw new DeskError(400, 'TOO_MANY_FILES', `Attach at most ${MAX_FILES} files`);
  const { maxMB, types: allowedTypes } = fileRules(evCfg);
  const maxBytes = maxMB * 1024 * 1024;
  return files.map(file => {
    if (file.size > maxBytes) throw new DeskError(413, 'FILE_TOO_LARGE', `Each file must be ${maxMB} MB or smaller`);
    const checked = inspectUploadedFile(file, 'evidence', { allowedTypes });
    const safe = checked.ok && drive.validateEvidenceSecurity({ buffer: file.buffer, originalName: checked.safeDisplayName, mimeType: checked.mimeType });
    if (!safe || !safe.valid) throw new DeskError(400, 'BAD_FILE', `Only ${allowedTypes.map(t => String(t).toUpperCase()).join(', ')} files are accepted`);
    return { buffer: file.buffer, name: checked.safeDisplayName, storedName: checked.storedName, mime: checked.mimeType, size: file.size };
  });
}

/** Files go to a private Drive folder; they are only ever served through the ticket's own route. */
async function storeFiles(checked) {
  if (!checked.length) return [];
  if (typeof drive.isDriveSyncEnabled === 'function' && !(await drive.isDriveSyncEnabled())) {
    throw new DeskError(403, 'DRIVE_SYNC_DISABLED', drive.DRIVE_DISABLED_MSG || 'Google Drive Sync is turned off in Settings › Google Drive Sync.');
  }
  const folder = await drive.ensureDriveFolderPath(['EAMS_PROJECT', 'GRIEVANCES']);
  const stored = [];
  for (const file of checked) {
    const out = folder ? await drive.uploadBufferToDrive(file.buffer, file.storedName, file.mime, folder) : null;
    if (!out || !out.fileId) throw new DeskError(503, 'STORAGE_UNAVAILABLE', 'File storage is not available right now');
    stored.push({ fileId: out.fileId, name: file.name, size: file.size, mime: file.mime });
  }
  return stored;
}

const sessionLabel = s => [s.className, s.date, `P${s.periodNumber}`, s.subjectName].filter(Boolean).join(' · ');
const leaveLabel = l => [l.requestId, l.leaveType, l.fromDate === l.toDate ? l.fromDate : `${l.fromDate} to ${l.toDate}`].filter(Boolean).join(' · ');
const taughtBy = trackId => ({ $or: [{ 'scheduledTeacher.trackId': trackId }, { 'actualTeacher.trackId': trackId }] });

/** The records a teacher may point a grievance at: classes they taught and their own leaves. */
async function linkOptions(trackId) {
  if (!trackId) return [];
  const [sessions, leaves] = await Promise.all([
    M.ClassSession.find(taughtBy(trackId)).sort({ date: -1, periodNumber: -1 }).limit(30).lean(),
    M.TeacherLeaveRequest.find({ teacherTrackId: trackId }).sort({ createdAt: -1 }).limit(10).lean()
  ]);
  return [
    ...sessions.map(s => ({ kind: 'class_session', id: String(s._id), label: sessionLabel(s).slice(0, 200) })),
    ...leaves.map(l => ({ kind: 'leave', id: String(l._id), label: leaveLabel(l).slice(0, 200) }))
  ];
}

/**
 * What the filing form shows before anything is filed: when each priority is answered and solved, whose
 * department it goes to ('' when only the Sudo Admins get it) and which files are accepted.
 */
async function filingInfo({ userId, deptId, teacherDept }, now = new Date()) {
  const [{ cfg, evCfg, tz }, handlers, on] = await Promise.all([
    config(), audience.grievanceHandlers(deptId || teacherDept), drive.isDriveSyncEnabled()
  ]);
  const { dayStart, dayEnd, workingDays } = Object.assign({}, DEFAULTS, cfg);
  return {
    due: Object.fromEntries(PRIORITIES.map(priority => {
      const { replyBy, resolveBy } = computeDue(priority, now, cfg, tz);
      return [priority, { replyBy, resolveBy }];
    })),
    hours: { from: dayStart, to: dayEnd, days: workingDays },
    dept: handlers.some(h => String(h.id) !== String(userId)) ? teacherDept : '',
    files: Object.assign({ on, max: MAX_FILES }, fileRules(evCfg))
  };
}

async function linkedRecord(trackId, kind, id) {
  let record = null;
  if (trackId && kind === 'class_session') record = await M.ClassSession.findOne(Object.assign({ _id: id }, taughtBy(trackId))).lean();
  if (trackId && kind === 'leave') record = await M.TeacherLeaveRequest.findOne({ _id: id, teacherTrackId: trackId }).lean();
  if (!record) throw new DeskError(400, 'BAD_LINK', 'That record is not one of yours');
  return { kind, id: String(record._id), label: (kind === 'leave' ? leaveLabel(record) : sessionLabel(record)).slice(0, 200) };
}

module.exports = {
  DeskError, config, roleKeyOfRequest, people, eligibleAssignees, actorOf, tell, filerOf, handlersOf,
  addMessage, addEvent, checkFiles, storeFiles, linkOptions, filingInfo, linkedRecord, MAX_FILES, MAX_FILE_BYTES
};
