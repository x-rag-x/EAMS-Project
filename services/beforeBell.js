'use strict';

/**
 * Ten minutes before a period starts: classes with nobody to teach them and rooms given to two classes go to the HOD and
 * the timetable coordinator of the department; smart boards that are off go to the Sudo Admins. One notice per period.
 */
const M = require('../models');
const { nowParts } = require('../utils/institutionTime');
const { staffAwayOn } = require('../utils/staffLeave');
const { sendNotice } = require('./notify/legacy');
const audience = require('./notify/audience');
const { departmentDesk } = require('./departmentDesk');
const BoardSignal = require('../public/js/shared/boardSignal.shared');

const EARLY = 10;     // minutes before the start
const SHOW = 6;       // lines in one notice; the rest are counted
const LESSONS = ['theory', 'lab']; // library, sports or training may have no teacher
const done = new Set();       // `${date}|${start}` already looked at by this server
const boardsTold = new Set(); // `${date}|${board}`: a board is reported once a day until it comes back

const minutes = hhmm => { const [h, m] = String(hhmm || '').split(':').map(Number); return h * 60 + m; };
const roomKey = v => String(v || '').trim().toUpperCase();
const listed = lines => lines.slice(0, SHOW).join(' ') + (lines.length > SHOW ? ` And ${lines.length - SHOW} more.` : '');

/** The day as it stands now: who really teaches each class, after substitutes and cancelled classes. */
async function readDay(date) {
  const [sessions, overrides, away] = await Promise.all([
    M.ClassSession.find({ date, status: { $nin: ['cancelled', 'holiday'] } })
      .select('classId className deptCode periodNumber span start end slotType subjectName room scheduledTeacher actualTeacher status').lean(),
    M.Override.find({ date: { $gte: new Date(`${date}T00:00:00Z`), $lte: new Date(`${date}T23:59:59.999Z`) }, status: { $nin: ['released', 'cancelled'] } })
      .select('classId period periodNumber type substituteTeacher newSlot').lean(),
    staffAwayOn(date)
  ]);
  const changed = (s, type) => overrides.find(o => {
    const p = Number(o.period || o.periodNumber), n = Number(s.periodNumber);
    return o.type === type && String(o.classId) === String(s.classId) && (p === n || (Number(s.span) > 1 && n > p && n < p + Number(s.span)));
  });
  return sessions.filter(s => !changed(s, 'cancelled')).map(s => {
    const sub = changed(s, 'substitute');
    const named = t => (t && (t.trackId || t.name) ? { trackId: t.trackId || '', name: t.name || '' } : null);
    let teacher = (sub && (named(sub.substituteTeacher) || named({ trackId: (sub.newSlot || {}).teacherTrackId, name: (sub.newSlot || {}).teacher }))) ||
      named(s.actualTeacher) || named(s.scheduledTeacher);
    const leave = teacher && away(teacher.trackId, s.periodNumber);
    // A substitute who said yes counts, also before the hourly job has written it into the day
    const promised = leave && (leave.substitutions || []).find(x => x.date === date && Number(x.periodNumber) === Number(s.periodNumber) &&
      (!x.classId || String(x.classId) === String(s.classId)) && ['accepted', 'confirmed'].includes(x.status));
    let problem = '';
    if (!teacher) problem = 'has no teacher';
    else if (promised && !away(promised.substituteTeacherTrackId, s.periodNumber)) teacher = { trackId: promised.substituteTeacherTrackId, name: promised.substituteTeacherName };
    else if (leave) problem = `has no teacher: ${teacher.name || 'the teacher'} is on leave`;
    return { ...s, teacher, problem: LESSONS.includes(s.slotType) && s.status !== 'exam' ? problem : '' };
  });
}

/** Two classes in one room at one time. Classes taught together (same teacher, or same subject without one) are fine. */
function roomClashes(day, starting) {
  const out = [], seen = new Set();
  const together = (a, b) => (a.teacher && b.teacher ? a.teacher.trackId === b.teacher.trackId && a.teacher.name === b.teacher.name : a.subjectName === b.subjectName);
  for (const a of starting) {
    if (!roomKey(a.room)) continue;
    for (const b of day) {
      const pair = [String(a.classId), String(b.classId)].sort().join('|');
      if (String(a.classId) === String(b.classId) || seen.has(pair) || roomKey(a.room) !== roomKey(b.room) || together(a, b)) continue;
      if (minutes(b.start) < minutes(a.end) && minutes(a.start) < minutes(b.end)) { seen.add(pair); out.push([a, b]); }
    }
  }
  return out;
}

async function boardsOff(date, starting) {
  const keys = new Set(starting.map(s => roomKey(s.room)).filter(Boolean));
  if (!keys.size) return [];
  const rooms = (await M.Room.find({}).select('hallNo name').lean()).filter(r => keys.has(roomKey(r.hallNo)) || keys.has(roomKey(r.name)));
  const boards = await M.SmartBoard.find({ roomId: { $in: rooms.map(r => r._id) }, status: 'Active' }).select('boardName roomId connectionStatus lastSeenAt lastHeartbeatAt').lean();
  const fresh = [];
  for (const b of boards) {
    const key = `${date}|${b._id}`;
    if (BoardSignal.state(b) === 'online') boardsTold.delete(key);
    else if (!boardsTold.has(key)) {
      boardsTold.add(key);
      fresh.push(`${rooms.find(r => String(r._id) === String(b.roomId)).hallNo} (${b.boardName})`);
    }
  }
  return fresh.sort();
}

async function checkStart(date, start) {
  const day = await readDay(date);
  const starting = day.filter(s => s.start === start);
  if (!starting.length) return { departments: 0, boards: 0 };
  const lines = new Map(); // department code -> sentences
  const say = (code, text) => { if (!lines.has(code)) lines.set(code, []); if (!lines.get(code).includes(text)) lines.get(code).push(text); };
  const teacherless = s => s && s.problem;

  for (const s of starting) {
    // A lab over several periods is reported at its start, not in every period
    const before = day.find(x => String(x.classId) === String(s.classId) && Number(x.periodNumber) === Number(s.periodNumber) - 1);
    if (teacherless(s) && !(Number(s.span) > 1 && teacherless(before) && before.subjectName === s.subjectName)) {
      say(s.deptCode, `${s.className}${s.subjectName ? `, ${s.subjectName}` : ''}, ${s.problem}.`);
    }
  }
  for (const [a, b] of roomClashes(day, starting)) {
    const both = b.start === a.start ? [a, b].sort((x, y) => x.className.localeCompare(y.className)) : [a, b];
    for (const s of both) say(s.deptCode, `Room ${a.room} is given to ${both[0].className} and ${both[1].className}.`);
  }

  const depts = new Map((await M.Department.find({ code: { $in: [...lines.keys()] } }).select('code').lean()).map(d => [String(d.code).toUpperCase(), d._id]));
  const when = `Period ${starting[0].periodNumber}, ${start}`;
  const told = { departments: 0, boards: 0 };
  for (const [code, list] of lines) {
    const out = await sendNotice('tt.before_bell', { from: 'Muster', fromRole: 'system', message: `${when}: ${listed(list)}`, dedupeKey: `bell:${date}:${start}:${code}` },
      { to: [departmentDesk(depts.get(code), { coordinator: true })], once: true });
    if (out.recipients) told.departments++;
  }
  const off = await boardsOff(date, starting);
  if (off.length) {
    const one = off.length === 1;
    await sendNotice('sys.boards_off', { from: 'Muster', fromRole: 'system', dedupeKey: `bell-boards:${date}:${start}`,
      message: `${when}: the smart board${one ? '' : 's'} in ${off.slice(0, 12).join(', ')}${off.length > 12 ? ` and ${off.length - 12} more rooms` : ''} ${one ? 'is' : 'are'} off, and a class starts there.` },
    { to: [audience.sudoAdmins()], once: true });
    told.boards = off.length;
  }
  return told;
}

/** Looks at every start time in the next ten minutes that this server has not looked at yet. */
async function checkUpcoming(now = new Date()) {
  const { dateStr: date, hhmm } = await nowParts(now);
  for (const set of [done, boardsTold]) for (const key of set) if (!key.startsWith(date)) set.delete(key);
  const at = minutes(hhmm);
  const starts = (await M.ClassSession.distinct('start', { date, status: 'scheduled' }))
    .filter(s => minutes(s) > at && minutes(s) <= at + EARLY && !done.has(`${date}|${s}`)).sort();
  const out = [];
  for (const start of starts) {
    out.push({ start, ...await checkStart(date, start) });
    done.add(`${date}|${start}`); // only when it went through, so a failure is tried again a minute later
  }
  return out;
}

module.exports = { checkUpcoming, _forget: () => { done.clear(); boardsTold.clear(); } };
