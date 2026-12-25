'use strict';

/**
 * services/sessionChange.service.js
 * A substitute, a cancelled period or a room change made on the controller page.
 * It checks clashes, keeps one Override for the class, date and period (My Schedule, the student page, the smart board and
 * the hourly day-start job all read it), updates the class session and tells the teachers.
 * A lab over several periods changes as one class.
 */

const mongoose = require('mongoose');
const M = require('../models');
const { getFreeTeachers } = require('../utils/freeTeachers');
const { blockRows } = require('../utils/sessionBlocks');
const { readOverrideSlot, buildOverrideSlot } = require('../utils/teacherSchedule');
const { normalizeRoomKey } = require('./boardCast.service');
const { forcePushRoomContext } = require('./bellScheduler');
const { sendNotice } = require('./notify/legacy');

const refuse = (status, message) => Object.assign(new Error(message), { status, expose: true });
const teacherOf = (session) => (session.actualTeacher && session.actualTeacher.trackId ? session.actualTeacher : session.scheduledTeacher) || {};
const nameOf = (t) => t.fullName || t.name || t.trackId;
const periodsOf = (rows) => rows.map(r => Number(r.periodNumber));
const periodText = (rows) => {
  const p = periodsOf(rows);
  return p.length > 1 ? `periods ${p[0]} to ${p[p.length - 1]}` : `period ${p[0]}`;
};
const label = (rows) => `${rows[0].className}, ${periodText(rows)} on ${rows[0].date}`;

/** Every row of the class block this session belongs to. */
async function loadBlock(session) {
  const rows = await M.ClassSession.find({ date: session.date, classId: session.classId }).sort({ periodNumber: 1 });
  return blockRows(rows, rows.find(r => String(r._id) === String(session._id)) || session);
}

function dayRange(date) {
  return { $gte: new Date(`${date}T00:00:00.000Z`), $lte: new Date(`${date}T23:59:59.999Z`) };
}

/** One Override per class, date and period: change the current one, or write the first. */
async function saveOverride(session, actor, { type, newSlot = {}, substitute = null, reason, source = null }) {
  if (!mongoose.isValidObjectId(session.classId)) return null;
  const period = Number(session.periodNumber);
  const live = await M.Override.find({
    classId: session.classId,
    date: dayRange(session.date),
    $or: [{ period }, { periodNumber: period }],
    status: { $nin: ['released', 'cancelled'] }
  }).sort({ createdAt: -1 });
  const [current, ...older] = live;
  for (const old of older) {
    old.status = 'released';
    await old.save();
  }

  const scheduled = session.scheduledTeacher || {};
  const before = current ? readOverrideSlot(current.originalSlot) : {};
  const originalSlot = {
    ...buildOverrideSlot({
      teacher: before.teacher || scheduled.name,
      teacherTrackId: before.teacherTrackId || scheduled.trackId,
      teacherId: before.teacherId,
      subject: before.subject || session.subjectName,
      room: before.room || session.room
    }),
    roomId: (current && current.originalSlot && current.originalSlot.roomId) || session.roomId || null
  };
  // What an earlier change set stays: a room move keeps the substitute, a new substitute keeps the moved room
  const kept = current && current.newSlot && typeof current.newSlot === 'object' ? current.newSlot : {};
  const slot = readOverrideSlot({ ...originalSlot, ...kept, ...newSlot });
  const doc = current || new M.Override({
    classId: session.classId,
    date: new Date(`${session.date}T00:00:00.000Z`),
    source: { type: 'HOD_ASSIGN' }
  });
  doc.set({
    period,
    periodNumber: period,
    type: type === 'room_change' && current && current.type === 'substitute' ? 'substitute' : type,
    originalSlot,
    newSlot: {
      ...buildOverrideSlot(slot),
      roomId: newSlot.roomId !== undefined ? newSlot.roomId : (kept.roomId || originalSlot.roomId)
    },
    reason,
    approvedBy: actor.name,
    status: 'confirmed',
    assignedBy: { trackId: actor.trackId, role: actor.role },
    originalTeacher: { trackId: scheduled.trackId || '', name: scheduled.name || '' }
  });
  // A swap that is given to somebody else is a normal substitute again
  if (source) doc.source = source;
  else if (substitute && doc.source && doc.source.type === 'SWAP') doc.source = { type: 'HOD_ASSIGN', requestId: '' };
  if (substitute) doc.substituteTeacher = { trackId: substitute.trackId, name: nameOf(substitute) };
  await doc.save();
  return doc;
}

async function tell(type, trackId, actor, message, priority = 'Normal') {
  if (!trackId || trackId === actor.trackId) return;
  await sendNotice(type, {
    type: type === 'sub.assigned' ? 'substitution-assigned' : 'info',
    from: actor.name.slice(0, 64),
    fromRole: actor.role,
    toTeacherTrackId: trackId,
    message,
    priority
  }, { params: { label: message }, detail: false })
    .catch(err => console.warn('[Session change] notice not sent:', err.name));
}

async function finish(rows, actor, change, note, override) {
  for (const row of rows) {
    row.set(change);
    row.notes.push({ by: actor.trackId, text: note, at: new Date() });
    await row.save();
  }
  const roomIds = override ? [override.newSlot && override.newSlot.roomId, override.originalSlot && override.originalSlot.roomId] : [rows[0].roomId];
  for (const id of new Set(roomIds.filter(Boolean).map(String))) await forcePushRoomContext(id);
}

/** Refused for a cancelled class or one on a day off. */
function mustBeRunning(session) {
  if (session.status === 'cancelled') throw refuse(409, 'This class is cancelled');
  if (session.status === 'holiday') throw refuse(409, 'This class is on a day off');
}

async function assignSubstitute(session, substitute, { actor, reason }) {
  mustBeRunning(session);
  const previous = teacherOf(session);
  if (substitute.trackId === actor.trackId) throw refuse(403, 'You cannot assign yourself as the substitute');
  if (substitute.trackId === (session.scheduledTeacher || {}).trackId) {
    throw refuse(400, `${nameOf(substitute)} already teaches this class`);
  }
  if (substitute.trackId === previous.trackId) throw refuse(400, `${nameOf(substitute)} is already the substitute for this class`);

  const rows = await loadBlock(session);
  for (const periodNumber of periodsOf(rows)) {
    const free = await getFreeTeachers({ dateStr: session.date, periodNumber, deptCode: session.deptCode });
    const candidate = free.find(t => t.trackId === substitute.trackId);
    if (!candidate) {
      throw refuse(409, `${nameOf(substitute)} is not free in period ${periodNumber}: another class or approved leave`);
    }
    if (candidate.isReserved) {
      throw refuse(409, `${nameOf(substitute)} has already agreed to cover another class in period ${periodNumber}`);
    }
  }

  const override = await saveOverride(rows[0], actor, {
    type: 'substitute',
    newSlot: { teacher: nameOf(substitute), teacherName: nameOf(substitute), teacherTrackId: substitute.trackId, teacherId: String(substitute._id) },
    substitute,
    reason
  });
  const change = { actualTeacher: { trackId: substitute.trackId, name: nameOf(substitute) }, source: 'substitution' };
  await finish(rows, actor, change, `Substitute assigned: ${nameOf(substitute)} (replacing ${previous.name || 'original faculty'}). Reason: ${reason}`, override);

  await tell('sub.assigned', substitute.trackId, actor, `You are the substitute for ${label(rows)}${session.room ? `, room ${session.room}` : ''}.`, 'High');
  await tell('tt.changed_for_you', previous.trackId, actor, `${nameOf(substitute)} will take ${label(rows)}.`);
  return { rows, previous };
}

async function cancelSession(session, { actor, reason }) {
  if (session.status === 'cancelled') throw refuse(409, 'This class is already cancelled');
  const rows = await loadBlock(session);
  const override = await saveOverride(rows[0], actor, { type: 'cancelled', reason });
  await finish(rows, actor, { status: 'cancelled' }, `Session cancelled by controller. Reason: ${reason}`, override);
  await tell('tt.changed_for_you', teacherOf(session).trackId, actor, `${label(rows)} is cancelled. Reason: ${reason}`, 'High');
  return { rows };
}

const minutes = (hhmm) => {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN;
};

/** The room the text names, when it can be used for this class. Null only when the college has no rooms set up. */
async function findFreeRoom(rows, wanted) {
  const { date, classId, start } = rows[0];
  const { end } = rows[rows.length - 1];
  const key = normalizeRoomKey(wanted);
  const rooms = await M.Room.find({}).select('hallNo name status bookings').lean();
  if (!rooms.length) return null;
  const room = rooms.find(r => normalizeRoomKey(r.hallNo) === key) || rooms.find(r => normalizeRoomKey(r.name) === key);
  if (!room) throw refuse(404, `Room ${wanted} was not found`);
  if (['Maintenance', 'Temporarily Unavailable', 'Inactive'].includes(room.status)) {
    throw refuse(409, `Room ${room.hallNo} cannot be used now (${room.status})`);
  }

  const keys = [room.hallNo, room.name].map(normalizeRoomKey).filter(Boolean);
  const others = await M.ClassSession.find({
    date,
    periodNumber: { $in: periodsOf(rows) },
    classId: { $ne: classId },
    status: { $nin: ['cancelled', 'holiday'] }
  }).select('className room periodNumber').lean();
  const inUse = others.find(s => keys.includes(normalizeRoomKey(s.room)));
  if (inUse) throw refuse(409, `Room ${room.hallNo} is used by ${inUse.className} in period ${inUse.periodNumber}`);

  const booking = (room.bookings || []).find(b => b.status !== 'Cancelled' &&
    new Date(b.date).toISOString().slice(0, 10) === date &&
    minutes(b.startTime) < minutes(end) && minutes(start) < minutes(b.endTime));
  if (booking) throw refuse(409, `Room ${room.hallNo} is booked for "${booking.title}" at that time`);
  return room;
}

async function moveRoom(session, wanted, { actor, reason }) {
  mustBeRunning(session);
  const previousRoom = session.room;
  if (normalizeRoomKey(previousRoom) === normalizeRoomKey(wanted)) throw refuse(400, `This class is already in room ${previousRoom}`);
  const rows = await loadBlock(session);
  const room = await findFreeRoom(rows, wanted);
  const newRoom = room ? room.hallNo : wanted;

  const override = await saveOverride(rows[0], actor, {
    type: 'room_change',
    newSlot: { room: newRoom, hallNo: newRoom, roomId: room ? room._id : null },
    reason
  });
  await finish(rows, actor, { room: newRoom, roomId: room ? room._id : null }, `Room changed from ${previousRoom || '—'} to ${newRoom}. Reason: ${reason}`, override);
  await tell('tt.changed_for_you', teacherOf(session).trackId, actor, `${label(rows)} moved from room ${previousRoom || '—'} to ${newRoom}.`, 'High');
  return { rows, previousRoom, newRoom };
}

module.exports = { assignSubstitute, cancelSession, moveRoom, periodText, saveOverride, finish };
