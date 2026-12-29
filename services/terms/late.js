'use strict';

/** Classes that a forced switch left without a timetable: they open as soon as their timetable is there. */
const M = require('../../models');
const { todayIST } = require('../../utils/institutionTime');
const { invalidateEffectiveCache } = require('../timetableEffective');
const { addDays } = require('./dates');
const { pushesOf } = require('./readiness');
const { tellHods } = require('./notices');
const { remakeSessions } = require('./switchContext');
const { deployPush, CATCH_UP_DAYS } = require('./switchSteps');

/**
 * A class that a forced switch left closed gets its timetable as soon as its push is approved and confirmed. The days
 * it could not be marked are open for a week.
 */
const TRY_AGAIN_MS = 60 * 60 * 1000; // a push that failed is tried once an hour
const lastTry = new Map();

async function publishLate(now = Date.now()) {
  const waiting = await M.ClassTerm.find({ attendanceOpen: false }).lean();
  if (!waiting.length) return 0;
  const terms = await M.Term.find({ trackId: { $in: [...new Set(waiting.map(w => w.termId))] }, status: 'active' }).lean();
  let opened = await openPublished(waiting, terms);
  for (const term of terms) {
    const pushes = await pushesOf([term]);
    const ids = waiting.filter(w => w.termId === term.trackId).map(w => String(w.classId)).filter(id => ['committed', 'failed'].includes(pushes.get(id)?.commit.status));
    for (const commitId of new Set(ids.map(id => pushes.get(id).commit.trackId))) {
      if (now - (lastTry.get(commitId) || 0) < TRY_AGAIN_MS) continue;
      lastTry.set(commitId, now);
      const classIds = ids.filter(id => pushes.get(id).commit.trackId === commitId);
      const problem = await deployPush(pushes.get(classIds[0]).commit, classIds, { dateKey: term.startDate, moving: new Map([[term.batch, term]]) });
      if (problem) {
        await M.ClassTerm.updateMany({ termId: term.trackId, classId: { $in: classIds } }, { $set: { closedReason: problem.slice(0, 500) } });
        const classes = await M.Class.find({ _id: { $in: classIds } }).select('name deptId').lean();
        await tellHods([...new Set(classes.map(c => String(c.deptId)))], `The timetable of ${classes.map(c => c.name).join(', ')} could not go live: ${problem}`, `term-late:${commitId}:${todayIST()}`);
      } else {
        opened += await openClasses(classIds, term);
      }
    }
  }
  return opened;
}

/** A class can also get its timetable from a normal push of the new semester. */
async function openPublished(waiting, terms) {
  const sections = await M.SectionTimetable.find({ classId: { $in: waiting.map(w => w.classId) } }).select('classId headTrackId').lean();
  const rows = await M.TimetableCommitClass.find({ commitTrackId: { $in: sections.map(s => s.headTrackId).filter(Boolean) } }).select('classId commitTrackId termId').lean();
  let opened = 0;
  for (const term of terms) {
    const live = waiting.filter(w => w.termId === term.trackId && rows.some(r => String(r.classId) === String(w.classId) && r.termId === term.trackId
      && sections.some(s => String(s.classId) === String(w.classId) && s.headTrackId === r.commitTrackId)));
    if (live.length) opened += await openClasses(live.map(w => String(w.classId)), term);
  }
  return opened;
}

/** Opens attendance for classes whose new timetable is live. */
async function openClasses(classIds, term) {
  const today = todayIST();
  const res = await M.ClassTerm.updateMany({ termId: term.trackId, classId: { $in: classIds }, attendanceOpen: false },
    { $set: { attendanceOpen: true, closedReason: '', catchUp: { from: term.startDate, to: today, until: addDays(today, CATCH_UP_DAYS) } } });
  if (!res.modifiedCount) return 0;
  invalidateEffectiveCache();
  const classes = await M.Class.find({ _id: { $in: classIds } }).lean();
  await remakeSessions({ to: term, classIds: classes.map(c => c._id) });
  return res.modifiedCount;
}

module.exports = { publishLate };
