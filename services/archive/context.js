'use strict';

/**
 * The ids an archive run works from. Everything is selected by ids that belong to the job's classes,
 * never by a name another batch could share.
 */
const M = require('../../models');

const modelByName = name => Object.values(M).find(m => m && m.modelName === name);

/** Class ids as text, plus track ids no class outside the job also uses. */
async function classRefsOf(classes) {
  const ids = classes.map(c => String(c._id));
  const trackIds = classes.map(c => c.trackId).filter(Boolean);
  if (!trackIds.length) return ids;
  const others = await M.Class.find({ trackId: { $in: trackIds }, _id: { $nin: classes.map(c => c._id) } }).select('trackId').lean();
  const shared = new Set(others.map(c => c.trackId));
  return [...ids, ...trackIds.filter(t => !shared.has(t))];
}

async function buildContext(job) {
  const classes = await M.Class.find({ _id: { $in: job.classIds } }).lean();
  const students = await M.Student.find({ classId: { $in: job.classIds } }).select('fullName trackId registerNo classId').lean();
  const outcome = new Map((job.outcomes || []).map(o => [String(o.studentId), o.outcome]));
  const graduates = students.filter(s => outcome.get(String(s._id)) === 'graduated');
  const arrears = students.filter(s => outcome.get(String(s._id)) === 'arrear');
  const tracks = list => list.map(s => s.trackId).filter(Boolean);
  return {
    batch: job.batch,
    classes,
    students,
    graduates,
    arrears,
    graduateIds: graduates.map(s => s._id),
    graduateTrackIds: tracks(graduates),
    graduateRegNos: graduates.map(s => s.registerNo).filter(Boolean),
    arrearIds: arrears.map(s => s._id),
    arrearTrackIds: tracks(arrears),
    classIds: classes.map(c => c._id),
    classRefs: await classRefsOf(classes),
    grievanceIds: [],
    solvedBefore: null
  };
}

module.exports = { buildContext, modelByName };
