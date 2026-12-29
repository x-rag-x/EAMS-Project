'use strict';

/** Class representatives of one class: one or two students of that class, the first one is the main rep. */
const mongoose = require('mongoose');
const M = require('../models');

const refuse = (status, error) => ({ status, error });

const repsOf = students => students.map((s, i) => ({
  studentId: s._id, studentTrackId: s.trackId || '', studentName: s.fullName || s.name || '', registerNo: s.registerNo || '', rollNo: s.rollNo || '', isPrimary: i === 0
}));

/** Every field of a class that names its representatives. An empty list clears them. */
function repFields(reps) {
  const [a, b] = reps;
  const [first, second] = [a?.studentTrackId || '', b?.studentTrackId || ''];
  return {
    classRepresentatives: reps,
    repTrackId: first, rep1TrackId: first, representative1TrackId: first,
    repTrackIds: reps.map(r => r.studentTrackId).filter(Boolean),
    representative1Id: a?.studentId || null, representative1Name: a?.studentName || '', representative1RegisterNo: a?.registerNo || '',
    representative2Id: b?.studentId || null, representative2Name: b?.studentName || '', representative2RegisterNo: b?.registerNo || '',
    representative2TrackId: second, rep2TrackId: second
  };
}

/** Representatives chosen before the semester began: those who are still in the class. */
async function plannedReps(classId, trackIds) {
  if (!(trackIds || []).length) return [];
  const found = await M.Student.find({ trackId: { $in: trackIds }, classId }).select('trackId fullName name registerNo rollNo').lean();
  return repsOf(trackIds.map(id => found.find(s => s.trackId === id)).filter(Boolean));
}

/** `cls` is a class document. Returns { before, after, reps } or { status, error }. */
async function assignClassReps(cls, repIds) {
  if (!repIds.length || !repIds[0]) return refuse(400, 'At least 1 class representative is required.');
  if (repIds.length > 2) return refuse(400, 'Maximum 2 class representatives allowed per class.');
  if (repIds.length === 2 && String(repIds[0]) === String(repIds[1])) return refuse(400, 'Representative 1 and Representative 2 must be different students.');

  const found = await M.Student.find({ $or: [{ _id: { $in: repIds.filter(id => mongoose.isValidObjectId(id)) } }, { trackId: { $in: repIds } }] });
  if (found.length < repIds.length) return refuse(404, 'One or more selected students could not be found.');
  const inClass = s => (s.classId && String(s.classId) === String(cls._id)) || (s.class && s.class.toLowerCase() === cls.name.toLowerCase());
  if (!found.every(inClass)) return refuse(400, 'Selected representatives must be enrolled in this class.');

  const ordered = repIds.map(id => found.find(s => String(s._id) === String(id) || String(s.trackId) === String(id))).filter(Boolean);
  const before = (cls.classRepresentatives || []).map(r => r.studentName).join(', ') || 'None';
  const reps = repsOf(ordered);
  Object.assign(cls, repFields(reps));
  await cls.save();

  const ids = ordered.map(s => s._id);
  await M.Student.updateMany({ classId: cls._id, _id: { $nin: ids } }, { $set: { isRep: false } });
  await M.Student.updateMany({ _id: { $in: ids } }, { $set: { isRep: true } });
  return { before, after: reps.map(r => `${r.studentName} (${r.registerNo || 'No Reg'})`).join(', '), reps };
}

module.exports = { assignClassReps, repFields, plannedReps };
