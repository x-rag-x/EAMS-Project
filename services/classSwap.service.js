'use strict';

/**
 * Two teachers swap one class each. Each of them becomes the substitute of the other's class through the same Override a
 * substitute uses (attendance, Day view, boards), and the month timetable is changed the way an approved substitute changes it
 * (Week view, Manage x Matrix).
 */
const M = require('../models');
const L = require('../public/js/shared/taLogic.shared');
const { saveOverride, finish } = require('./sessionChange.service');
const { departmentDesk } = require('./departmentDesk');
const { syncAcceptedSubstitutionToMatrices, releaseSubstitutionsFromMatrices } = require('./substitutionSyncService');
const { sendNotice, settle } = require('./notify/legacy');
const { getTeacherIdentity, resolveTeacherRange, readOverrideSlot } = require('../utils/teacherSchedule');
const { staffAwayOn } = require('../utils/staffLeave');
const { nowParts } = require('../utils/institutionTime');
const { isSudoAdmin, isPrincipalUser, isHodUser } = require('../utils/access');
const { isActingHodOfDept } = require('../utils/actingHod');

const AHEAD = 13; // days after today: resolveTeacherRange reads 14 at most
const OPEN_LEAVE = ['pending_hod', 'pending_principal', 'Pending', 'approved', 'Approved'];
const refuse = (status, message) => Object.assign(new Error(message), { status, expose: true });
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dayRange = date => ({ $gte: new Date(`${date}T00:00:00.000Z`), $lte: new Date(`${date}T23:59:59.999Z`) });
const whenText = x => `${L.longDate(x.date).slice(0, 3)} ${L.dmy(x.date)}, ${L.periodLabel(x.periods)}, ${L.fmt12(x.start)}`;
const lessonText = x => `${x.className}${x.subject ? ` (${x.subject})` : ''}, ${whenText(x)}`;
const started = (x, now) => x.date < now.dateStr || (x.date === now.dateStr && x.start <= now.hhmm);
const firstOf = swap => (`${swap.give.date} ${swap.give.start}` <= `${swap.take.date} ${swap.take.start}` ? swap.give : swap.take);

async function identity(trackId) {
  const idn = await getTeacherIdentity({ trackId });
  if (!idn) throw refuse(404, 'That teacher was not found');
  return idn;
}

/** One teacher's days: their classes as My Schedule shows them, and whether they are free at a time. */
async function weekOf(idn, dates) {
  const sorted = [...dates].sort();
  const range = await resolveTeacherRange(idn, sorted[0], sorted[sorted.length - 1]);
  const days = new Map((range.days || range).map(d => [d.date, d]));
  const away = new Map(), promised = await M.TeacherLeaveRequest.find({
    status: { $in: OPEN_LEAVE }, substitutions: { $elemMatch: { substituteTeacherTrackId: idn.trackId, status: { $in: ['accepted', 'confirmed'] }, date: { $gte: sorted[0], $lte: sorted[sorted.length - 1] } } }
  }).select('substitutions').lean();
  const covers = promised.flatMap(l => l.substitutions).filter(s => s.substituteTeacherTrackId === idn.trackId && ['accepted', 'confirmed'].includes(s.status));
  for (const d of dates) away.set(d, await staffAwayOn(d));
  const blocks = date => L.mergeBlocks((days.get(date) || {}).slots || []);
  return {
    blocks,
    away: x => x.periods.some(p => away.get(x.date)(idn.trackId, p)),
    busy: x => x.periods.some(p => away.get(x.date)(idn.trackId, p) || covers.some(s => s.date === x.date && Number(s.periodNumber) === p)) ||
      blocks(x.date).some(b => ['scheduled', 'leave'].includes(b.status) && b.start < x.end && x.start < b.end)
  };
}

/** The teacher's own coming class as a swap stores it, or null when it cannot be swapped. */
function lessonOf(block, date, now) {
  if (block.role !== 'owner' || block.status !== 'scheduled' || (block.attendance && block.attendance.marked) || !/^[0-9a-f]{24}$/i.test(block.classId)) return null;
  if (block.slots.some(s => s.isCombined)) return null; // taught to several classes at once
  const lesson = { date, classId: block.classId, className: block.className, subject: block.subject, room: block.room, start: block.start, end: block.end,
    periods: block.periodNumbers.map(Number), starts: block.slots.map(s => Number(s.periodNumber)) };
  return started(lesson, now) ? null : lesson;
}
function findLesson(week, at, now) {
  const block = week.blocks(at.date).find(b => b.classId === String(at.classId) && b.periodNumbers.map(Number).includes(Number(at.period)));
  return block ? lessonOf(block, at.date, now) : null;
}
function checkDate(date, now) {
  if (date < now.dateStr || date > addDays(now.dateStr, AHEAD)) throw refuse(400, 'A swap can be for a class in the next two weeks');
}

/** The colleague's coming classes that this teacher is free to take. */
async function choices(user, { colleague, at }) {
  const now = await nowParts();
  checkDate(at.date, now);
  if (colleague === user.trackId) throw refuse(400, 'Choose a colleague');
  const dates = Array.from({ length: AHEAD + 1 }, (_, i) => addDays(now.dateStr, i));
  const [me, them] = await Promise.all([identity(user.trackId), identity(colleague)]);
  const [mine, theirs] = await Promise.all([weekOf(me, dates), weekOf(them, dates)]);
  const give = findLesson(mine, at, now);
  if (!give) throw refuse(409, 'This class can no longer be swapped. Refresh the page');
  if (theirs.busy(give)) throw refuse(409, `${them.fullName} is not free then`);
  const list = dates.flatMap(d => theirs.blocks(d).map(b => lessonOf(b, d, now)).filter(Boolean))
    // Giving my class away frees that time, so a class of theirs at the same moment is not a swap
    .filter(x => !(x.date === give.date && x.start < give.end && give.start < x.end) && !mine.busy(x) && !theirs.away(x));
  return { give, classes: list };
}

/** Both classes still as they were, and both teachers free. Returns fresh copies. */
async function validate({ requester, colleague, give, take }) {
  const now = await nowParts();
  for (const x of [give, take]) checkDate(x.date, now);
  const dates = [...new Set([give.date, take.date])];
  const [mine, theirs] = await Promise.all([weekOf(requester, dates), weekOf(colleague, dates)]);
  const a = findLesson(mine, { ...give, period: give.period || give.starts[0] }, now);
  const b = findLesson(theirs, { ...take, period: take.period || take.starts[0] }, now);
  if (!a || !b) throw refuse(409, 'One of the two classes has begun or has changed. It cannot be swapped any more');
  if (a.date === b.date && a.start < b.end && b.start < a.end) throw refuse(409, 'Both classes are at the same time');
  if (theirs.busy(a)) throw refuse(409, `${colleague.fullName} is not free for ${lessonText(a)}`);
  if (mine.busy(b)) throw refuse(409, `${requester.fullName} is not free for ${lessonText(b)}`);
  for (const x of [a, b]) {
    const rows = await M.ClassSession.find({ date: x.date, classId: x.classId, periodNumber: { $in: x.periods } }).select('status attendance.savedAt').lean();
    if (rows.some(r => r.status !== 'scheduled' || (r.attendance && r.attendance.savedAt))) throw refuse(409, `${lessonText(x)} cannot be swapped any more`);
    const month = await M.MxmDay.findOne({ classId: x.classId, date: x.date, env: 'production' }).select('dayType slots.period slots.state').lean();
    if (month && (month.dayType === 'leave' || month.slots.some(s => x.starts.includes(Number(s.period)) && !['same', 'edited'].includes(s.state)))) {
      throw refuse(409, `${lessonText(x)} was already changed in the month timetable`);
    }
    const cls = await M.Class.findById(x.classId).select('deptId archiveLock status').lean();
    if (!cls || cls.archiveLock || cls.status === 'archived') throw refuse(409, `${x.className} is being archived`);
    x.deptId = cls.deptId || null;
    const asked = await M.TeacherLeaveRequest.exists({ status: { $in: OPEN_LEAVE }, substitutions: { $elemMatch: { date: x.date, classId: x.classId, periodNumber: { $in: x.periods }, status: { $in: ['pending', 'requested', 'accepted', 'confirmed'] } } } });
    if (asked) throw refuse(409, `A substitute was already asked for ${lessonText(x)}`);
  }
  return { give: a, take: b };
}

const personOf = idn => ({ teacherId: idn._id, trackId: idn.trackId, name: idn.fullName });
const tell = (type, to, message, opts = {}) => sendNotice(type, { from: opts.from || 'Muster', fromRole: opts.from ? 'teacher' : 'system', toTeacherId: to, message },
  { reason: opts.reason || 'own_request', subject: opts.subject });

async function ask(user, { colleague, give, take, reason }) {
  if (colleague === user.trackId) throw refuse(400, 'Choose a colleague');
  const [me, them] = await Promise.all([identity(user.trackId), identity(colleague)]);
  const both = await validate({ requester: me, colleague: them, give, take });
  // A request nobody answered in time makes room for a new one
  await M.ClassSwap.updateMany({ 'requester.trackId': me.trackId, status: 'pending', 'give.date': { $lt: (await nowParts()).dateStr } }, { $set: { status: 'expired' } });
  const already = () => refuse(409, 'You already asked to swap this class. Withdraw that request first');
  // The unique index stops two requests at the same moment; this check also holds while the index is still being built
  if (await M.ClassSwap.exists({ 'requester.trackId': me.trackId, status: 'pending', 'give.classId': both.give.classId, 'give.date': both.give.date, 'give.start': both.give.start })) throw already();
  let swap;
  try {
    swap = await M.ClassSwap.create({ requester: personOf(me), colleague: personOf(them), ...both, reason });
  } catch (err) {
    if (err && err.code === 11000) throw already();
    throw err;
  }
  await tell('swap.asked', them._id, `${me.fullName} asks you to take ${lessonText(swap.give)}. In return ${me.fullName} takes your ${lessonText(swap.take)}. Reason: ${reason}`,
    { from: me.fullName, reason: 'chosen', subject: { kind: 'swap', id: swap._id } });
  return swap;
}

/** One timetable entry of the class, as the month timetable functions want a substitution. */
const entry = (x, start, taker) => ({ date: x.date, periodNumber: start, classId: x.classId, className: x.className, subjectName: x.subject, hallNo: x.room,
  substituteTeacherId: taker.teacherId, substituteTeacherTrackId: taker.trackId, substituteTeacherName: taker.name });

/** Hands one class to the other teacher, or gives it back to its own teacher. */
async function handOver(swap, x, owner, taker, actor) {
  for (const start of x.starts) {
    const at = x.starts.indexOf(start), next = x.starts[at + 1] || Infinity;
    const rows = await M.ClassSession.find({ date: x.date, classId: x.classId, periodNumber: { $in: x.periods.filter(p => p >= start && p < next) } }).sort({ periodNumber: 1 });
    const like = rows[0] || { date: x.date, classId: String(x.classId), periodNumber: start, subjectName: x.subject, room: x.room, roomId: null, scheduledTeacher: { trackId: owner.trackId, name: owner.name } };
    const reason = `Swapped with ${taker.name}`;
    const override = await saveOverride(like, actor, {
      type: 'substitute', reason, source: { type: 'SWAP', requestId: String(swap._id) }, substitute: { trackId: taker.trackId, name: taker.name },
      newSlot: { teacher: taker.name, teacherName: taker.name, teacherTrackId: taker.trackId, teacherId: String(taker.teacherId) }
    });
    await finish(rows, actor, { actualTeacher: { trackId: taker.trackId, name: taker.name }, source: 'substitution' }, reason, override);
    await syncAcceptedSubstitutionToMatrices({ leaveReq: { teacherId: owner.teacherId, teacherTrackId: owner.trackId, teacherName: owner.name, reason }, slot: entry(x, start, taker), actor });
  }
}
async function giveBack(swap, x, owner, taker, actor) {
  const overrides = await M.Override.find({ classId: x.classId, date: dayRange(x.date), 'source.type': 'SWAP', 'source.requestId': String(swap._id), status: 'confirmed' });
  for (const o of overrides) {
    if (((o.substituteTeacher || {}).trackId || '') !== taker.trackId) continue; // the HOD gave it to somebody else since
    const moved = readOverrideSlot(o.newSlot).room, usual = readOverrideSlot(o.originalSlot).room;
    if (moved && moved !== usual) { // the room change stays
      o.type = 'room_change';
      o.newSlot = { ...o.newSlot, teacher: owner.name, teacherName: owner.name, teacherTrackId: owner.trackId, teacherId: String(owner.teacherId) };
      o.substituteTeacher = { trackId: '', name: '' };
      o.source = { type: 'MANUAL', requestId: '' };
    } else o.status = 'cancelled';
    await o.save();
  }
  const rows = await M.ClassSession.find({ date: x.date, classId: x.classId, periodNumber: { $in: x.periods }, 'actualTeacher.trackId': taker.trackId });
  if (rows.length) await finish(rows, actor, { actualTeacher: { trackId: owner.trackId, name: owner.name }, source: 'timetable' }, 'Swap cancelled', overrides[0]);
  await releaseSubstitutionsFromMatrices({ leaveReq: { teacherTrackId: owner.trackId }, slots: x.starts.map(start => entry(x, start, taker)), actor });
}

async function mustFind(id) {
  const swap = await M.ClassSwap.findById(id);
  if (!swap) throw refuse(404, 'This swap was not found');
  return swap;
}
/** Moves the swap on only if nobody else did in the meantime. */
async function move(swap, from, set) {
  const out = await M.ClassSwap.findOneAndUpdate({ _id: swap._id, status: from }, { $set: set }, { returnDocument: 'after' });
  if (!out) throw refuse(409, 'This request was already answered');
  return out;
}

async function accept(user, id) {
  const swap = await mustFind(id);
  if (swap.colleague.trackId !== user.trackId) throw refuse(403, 'Only the colleague who was asked can accept');
  if (swap.status !== 'pending') throw refuse(409, 'This request was already answered');
  const [requester, colleague] = await Promise.all([identity(swap.requester.trackId), identity(swap.colleague.trackId)]);
  const plain = swap.toObject();
  try {
    await validate({ requester, colleague, give: plain.give, take: plain.take });
  } catch (err) {
    if (!err.expose) throw err;
    // The classes or the teachers changed since it was asked: close it, so the requester can ask again
    await move(swap, 'pending', { status: 'expired', answer: err.message, decidedAt: new Date() });
    await settle({ kind: 'swap', id: swap._id });
    await tell('swap.failed', plain.requester.teacherId, `${plain.colleague.name} said yes, but the swap of ${lessonText(plain.give)} is no longer possible. ${err.message}.`);
    throw err;
  }
  await move(swap, 'pending', { status: 'applying' });
  const actor = { trackId: user.trackId, name: colleague.fullName, role: 'teacher' };
  try {
    await handOver(swap, plain.give, plain.requester, plain.colleague, actor);
    await handOver(swap, plain.take, plain.colleague, plain.requester, actor);
  } catch (err) {
    // Never leave one class handed over and the other not
    await giveBack(swap, plain.give, plain.requester, plain.colleague, actor).catch(() => {});
    await giveBack(swap, plain.take, plain.colleague, plain.requester, actor).catch(() => {});
    await M.ClassSwap.updateOne({ _id: swap._id }, { $set: { status: 'pending' } });
    throw err;
  }
  const done = await move(swap, 'applying', { status: 'accepted', decidedAt: new Date() });
  await settle({ kind: 'swap', id: swap._id });
  await tell('swap.accepted', plain.requester.teacherId, `${plain.colleague.name} takes ${lessonText(plain.give)}. You take ${lessonText(plain.take)}.`);
  const depts = [...new Set([plain.give.deptId, plain.take.deptId].filter(Boolean).map(String))];
  const teachers = [plain.requester.teacherId, plain.colleague.teacherId].map(String);
  const desk = (await Promise.all(depts.map(d => departmentDesk(d)))).flat().filter(p => !teachers.includes(p.id));
  await sendNotice('swap.agreed', { from: 'Muster', fromRole: 'system',
    message: `${plain.colleague.name} takes ${lessonText(plain.give)} from ${plain.requester.name}, who takes ${lessonText(plain.take)}. Reason: ${plain.reason}. You can cancel it before the first of the two classes begins.` },
  { to: [desk], subject: { kind: 'swap', id: swap._id } });
  return done;
}

async function decline(user, id, reason) {
  const swap = await mustFind(id);
  if (swap.colleague.trackId !== user.trackId) throw refuse(403, 'Only the colleague who was asked can decline');
  const done = await move(swap, 'pending', { status: 'declined', answer: reason, decidedAt: new Date() });
  await settle({ kind: 'swap', id: swap._id });
  await tell('swap.declined', swap.requester.teacherId, `${swap.colleague.name} cannot swap ${lessonText(swap.give)}. Reason: ${reason}`);
  return done;
}

async function withdraw(user, id) {
  const swap = await mustFind(id);
  if (swap.requester.trackId !== user.trackId) throw refuse(403, 'Only the teacher who asked can withdraw it');
  const done = await move(swap, 'pending', { status: 'withdrawn', decidedAt: new Date() });
  await settle({ kind: 'swap', id: swap._id, archive: true });
  return done;
}

async function mayCancel(user, swap) {
  if (isSudoAdmin(user) || isPrincipalUser(user)) return true;
  const depts = [swap.give.deptId, swap.take.deptId].filter(Boolean).map(String);
  if (isHodUser(user)) {
    const me = await M.Teacher.findOne({ trackId: user.trackId }).select('deptId').lean();
    if (me && depts.includes(String(me.deptId))) return true;
  }
  for (const d of depts) if (await isActingHodOfDept(user.trackId, d)) return true;
  return false;
}

async function cancel(user, id, reason) {
  const swap = await mustFind(id);
  if (!await mayCancel(user, swap)) throw refuse(403, 'Only the HOD of one of the two classes can cancel a swap');
  if (swap.status !== 'accepted') throw refuse(409, 'This swap is not active');
  if (started(firstOf(swap), await nowParts())) throw refuse(409, 'One of the two classes has already begun, so the swap stays');
  return takeBack(swap, { trackId: user.trackId || '', name: user.fullName || user.name || 'HOD', role: isHodUser(user) ? 'hod' : 'admin' }, reason);
}

/** Gives both classes back to their own teachers and tells them. */
async function takeBack(swap, actor, reason) {
  const plain = swap.toObject(), { name } = actor;
  await move(swap, 'accepted', { status: 'applying' });
  try {
    await giveBack(swap, plain.give, plain.requester, plain.colleague, actor);
    await giveBack(swap, plain.take, plain.colleague, plain.requester, actor);
  } catch (err) {
    await M.ClassSwap.updateOne({ _id: swap._id }, { $set: { status: 'accepted' } }); // cancelling again finishes the rest
    throw err;
  }
  const done = await move(swap, 'applying', { status: 'cancelled', answer: reason, cancelledBy: { trackId: actor.trackId, name } });
  await settle({ kind: 'swap', id: swap._id });
  for (const [who, own, other] of [[plain.requester, plain.give, plain.take], [plain.colleague, plain.take, plain.give]]) {
    await tell('swap.cancelled', who.teacherId, `${name} cancelled the swap. You take your own class again: ${lessonText(own)}. You no longer take ${lessonText(other)}. Reason: ${reason}`);
  }
  return done;
}

/**
 * The classes begin a new semester on `from`, with other lessons: swaps from that day on end. Returns how many.
 * One that was left half cancelled by a stopped server is finished.
 */
async function endFrom(classIds, from, reason) {
  const later = { $or: ['give', 'take'].map(side => ({ [`${side}.classId`]: { $in: classIds }, [`${side}.date`]: { $gte: from } })) };
  const asked = await M.ClassSwap.find({ ...later, status: 'pending' });
  for (const swap of asked) {
    await move(swap, 'pending', { status: 'cancelled', answer: reason, decidedAt: new Date() });
    await settle({ kind: 'swap', id: swap._id });
    await tell('swap.cancelled', swap.requester.teacherId, `Your request to swap ${lessonText(swap.give)} has ended. ${reason}`);
  }
  await M.ClassSwap.updateMany({ ...later, status: 'applying' }, { $set: { status: 'accepted' } });
  const agreed = await M.ClassSwap.find({ ...later, status: 'accepted' });
  for (const swap of agreed) await takeBack(swap, { trackId: '', name: 'Muster', role: 'admin' }, reason);
  return asked.length + agreed.length;
}

/** Open requests from and to this teacher, for the line under a class in My Schedule. */
async function mine(user) {
  const now = await nowParts();
  const rows = await M.ClassSwap.find({ status: 'pending', $or: [{ 'requester.trackId': user.trackId }, { 'colleague.trackId': user.trackId }], 'give.date': { $gte: now.dateStr }, 'take.date': { $gte: now.dateStr } })
    .sort({ createdAt: -1 }).limit(100).lean();
  return rows.filter(s => !started(firstOf(s), now)).map(s => {
    const asked = s.requester.trackId === user.trackId;
    return { id: String(s._id), asked, name: asked ? s.colleague.name : s.requester.name, own: brief(asked ? s.give : s.take), other: brief(asked ? s.take : s.give), reason: s.reason };
  });
}
function brief(x) {
  return { date: x.date, classId: String(x.classId), className: x.className, subject: x.subject, room: x.room, start: x.start, end: x.end, periods: x.periods };
}

module.exports = { choices, ask, accept, decline, withdraw, cancel, endFrom, mine, brief, lessonText };
