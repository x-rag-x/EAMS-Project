'use strict';

/**
 * What a department still has to do for the coming semester of its classes, and the home hall and class reps chosen for
 * it. The choice is kept on the ClassTerm of the coming semester; the switch puts it on the class.
 */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { toRoman } = require('../../utils/semester');
const { todayIST } = require('../../utils/institutionTime');
const { readinessOf } = require('./readiness');
const { isClosed } = require('./termOf');
const { withOpenTerms } = require('./assignments');
const { addDays } = require('./dates');

const SHOW_DAYS = 60; // a planned semester is shown to the departments this many days ahead, a booked one always
const MAX_REPS = 2;
const COMING = ['planned', 'scheduled'];
const refuse = (status, code, message) => Object.assign(new Error(message), { status, code });
const idsOf = (...values) => [...new Set(values.map(v => String(v || '')).filter(Boolean))];

/** The next semester of each batch that has dates and is not running yet: Map batch -> term. */
async function comingTerms(batches) {
  const terms = await M.Term.find({ batch: { $in: [...new Set(batches.map(normalizeYearRange))] }, status: { $in: COMING } }).sort({ semester: 1 }).lean();
  const next = new Map();
  for (const t of terms) if (!next.has(t.batch)) next.set(t.batch, t);
  return next;
}

/** Classes this person advises. */
const advisedBy = user => {
  const [ids, tracks] = [idsOf(user._id), idsOf(user.trackId)];
  return { $or: [{ advisorTeacherId: { $in: ids } }, { secondaryAdvisorTeacherId: { $in: ids } }, { advisorTeacherTrackId: { $in: tracks } }, { secondaryAdvisorTeacherTrackId: { $in: tracks } }] };
};
const isAdvisor = (user, cls) => [cls.advisorTeacherId, cls.secondaryAdvisorTeacherId].some(id => id && String(id) === String(user._id || ''))
  || [cls.advisorTeacherTrackId, cls.secondaryAdvisorTeacherTrackId].some(id => id && id === user.trackId);

/**
 * The coming semesters of some classes, batch by batch, with what is missing in each class.
 * @param {object} filter which classes
 */
async function comingOf(filter) {
  const classes = await M.Class.find({ ...filter, status: { $ne: 'archived' } }).select('_id batch').lean();
  const terms = [...(await comingTerms(classes.map(c => c.batch))).values()].filter(t => t.status === 'scheduled' || t.startDate <= addDays(todayIST(), SHOW_DAYS));
  if (!terms.length) return [];
  const [switches, plans] = await Promise.all([
    M.TermRollover.find({ toTermId: { $in: terms.map(t => t.trackId) }, open: true }).select('trackId toTermId status windowTrackId').lean(),
    M.ClassTerm.find({ termId: { $in: terms.map(t => t.trackId) }, classId: { $in: classes.map(c => c._id) } }).select('classId termId plan').lean()
  ]);
  const windows = await M.SystemMaintenanceWindow.find({ trackId: { $in: switches.map(s => s.windowTrackId) } }).select('trackId startTime endTime').lean();
  const mine = new Set(classes.map(c => String(c._id)));
  const today = todayIST();
  // Batches that begin on the same day are checked together: their teachers and rooms can clash
  const ready = new Map();
  for (const day of new Set(terms.map(t => t.startDate))) {
    for (const [batch, r] of await readinessOf(terms.filter(t => t.startDate === day).map(term => ({ term })))) ready.set(batch, r);
  }
  return terms.sort((a, b) => a.startDate.localeCompare(b.startDate)).map(t => {
    const own = switches.find(s => s.toTermId === t.trackId);
    const win = own && windows.find(w => w.trackId === own.windowTrackId);
    return {
      batch: t.batch, semester: t.semester, startDate: t.startDate, daysLeft: Math.max(0, Math.round((Date.parse(t.startDate) - Date.parse(today)) / 86400000)),
      booked: t.status === 'scheduled', blocked: Boolean(own && own.status === 'blocked'), closesAt: win ? win.startTime : null,
      classes: ready.get(t.batch).classes.filter(c => mine.has(c.classId)).map(({ classId, name, deptId, problems, warnings }) => {
        const plan = plans.find(p => p.termId === t.trackId && String(p.classId) === classId)?.plan || {};
        return { classId, name, deptId, problems, warnings, hallNo: plan.hallNo || '', reps: (plan.repTrackIds || []).length };
      })
    };
  }).filter(t => t.classes.length);
}

/** The semesters that a teacher can still correct: “Sem III, open for correction until 18 January”. */
async function openForCorrection(user) {
  const taught = await M.Assignment.find(await withOpenTerms({ teacherId: { $in: idsOf(user._id, user.trackId) } })).distinct('classId');
  const classes = await M.Class.find({ $or: [{ _id: { $in: taught.filter(id => /^[0-9a-f]{24}$/i.test(id)) } }, { trackId: { $in: taught } }, ...advisedBy(user).$or] }).select('name batch').sort({ name: 1 }).lean();
  const terms = await M.Term.find({ batch: { $in: [...new Set(classes.map(c => normalizeYearRange(c.batch)))] }, status: 'correcting' }).sort({ correctionClosesOn: 1 }).lean();
  return terms.filter(t => !isClosed(t)).map(t => ({ batch: t.batch, semester: t.semester, until: t.correctionClosesOn, classes: classes.filter(c => normalizeYearRange(c.batch) === t.batch).map(c => c.name) }));
}

async function termAhead(cls) {
  const term = (await comingTerms([cls.batch])).get(normalizeYearRange(cls.batch));
  if (!term) throw refuse(409, 'NO_COMING_SEMESTER', `The next semester of batch ${normalizeYearRange(cls.batch)} has no date yet. It is entered in Manage, Years.`);
  return term;
}

/** The popup: what is chosen now, the halls, and the students of the class. */
async function planOf(cls) {
  const term = await termAhead(cls);
  const [own, rooms, others, students] = await Promise.all([
    M.ClassTerm.findOne({ classId: cls._id, termId: term.trackId }).select('plan').lean(),
    M.Room.find({ status: { $ne: 'Inactive' } }).select('hallNo name capacity buildingName status').sort({ hallNo: 1 }).lean(),
    M.ClassTerm.find({ classId: { $ne: cls._id }, 'plan.roomId': { $ne: null }, termId: { $in: await M.Term.find({ status: { $in: COMING } }).distinct('trackId') } }).select('classId plan.roomId').lean(),
    M.Student.find({ classId: cls._id }).select('trackId fullName registerNo rollNo').sort({ rollNo: 1, fullName: 1 }).lean()
  ]);
  const names = new Map((await M.Class.find({ _id: { $in: others.map(o => o.classId) } }).select('name').lean()).map(c => [String(c._id), c.name]));
  return {
    classId: String(cls._id), name: cls.name, semester: term.semester, startDate: term.startDate,
    hallNow: cls.hallNo || '', plan: { roomId: own?.plan?.roomId ? String(own.plan.roomId) : '', repTrackIds: own?.plan?.repTrackIds || [] },
    rooms: rooms.map(r => ({ id: String(r._id), hallNo: r.hallNo, name: r.name || '', capacity: r.capacity, building: r.buildingName || '', chosenBy: names.get(String(others.find(o => String(o.plan.roomId) === String(r._id))?.classId || '')) || '' })),
    students: students.map(s => ({ trackId: s.trackId || String(s._id), name: s.fullName || '', registerNo: s.registerNo || '', rollNo: s.rollNo || '' }))
  };
}

/** Saves the hall, the reps or both for the coming semester. An empty choice clears it. Answers what to write in the log. */
async function savePlan(cls, { roomId, repTrackIds }) {
  const term = await termAhead(cls);
  if (await M.TermRollover.exists({ toTermId: term.trackId, status: { $in: ['running', 'stopped'] } })) throw refuse(409, 'TOO_LATE', 'The semester is changing right now. Choose the hall and the reps on the class afterwards.');
  const set = {};
  const said = [];
  if (roomId !== undefined) {
    const room = roomId ? await M.Room.findById(roomId).select('hallNo status').lean() : null;
    if (roomId && (!room || room.status === 'Inactive')) throw refuse(404, 'NOT_FOUND', 'This hall was not found.');
    Object.assign(set, { 'plan.roomId': room ? room._id : null, 'plan.hallNo': room ? room.hallNo : '' });
    said.push(`hall ${room ? room.hallNo : 'cleared'}`);
  }
  if (repTrackIds !== undefined) {
    const ids = [...new Set(repTrackIds)];
    if (ids.length > MAX_REPS) throw refuse(400, 'REPS', `Choose at most ${MAX_REPS} class reps.`);
    const found = await M.Student.find({ trackId: { $in: ids }, classId: cls._id }).select('trackId fullName').lean();
    if (found.length !== ids.length) throw refuse(400, 'REPS', 'The class reps must be students of this class.');
    set['plan.repTrackIds'] = ids; // the first one is the main rep
    said.push(ids.length ? `reps ${ids.map(id => found.find(s => s.trackId === id).fullName).join(', ')}` : 'reps cleared');
  }
  await M.ClassTerm.updateOne({ classId: cls._id, termId: term.trackId }, { $set: set }, { upsert: true, runValidators: true });
  return { term, text: `${cls.name}, Sem ${toRoman(term.semester)}: ${said.join('; ')}` };
}

module.exports = { comingOf, openForCorrection, planOf, savePlan, advisedBy, isAdvisor };
