'use strict';

/** Class representatives of one class: one or two students of that class, the first one is the main rep. */
const mongoose = require('mongoose');
const M = require('../models');

const refuse = (status, error) => ({ status, error });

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
  const reps = ordered.map((s, i) => ({
    studentId: s._id, studentTrackId: s.trackId || '', studentName: s.fullName || s.name || '', registerNo: s.registerNo || '', rollNo: s.rollNo || '', isPrimary: i === 0
  }));
  const [a, b] = reps;
  cls.classRepresentatives = reps;
  cls.repTrackId = cls.rep1TrackId = cls.representative1TrackId = a?.studentTrackId || '';
  cls.repTrackIds = reps.map(r => r.studentTrackId).filter(Boolean);
  cls.representative1Id = a?.studentId || null;
  cls.representative1Name = a?.studentName || '';
  cls.representative1RegisterNo = a?.registerNo || '';
  cls.representative2Id = b?.studentId || null;
  cls.representative2Name = b?.studentName || '';
  cls.representative2TrackId = cls.rep2TrackId = b?.studentTrackId || '';
  cls.representative2RegisterNo = b?.registerNo || '';
  await cls.save();

  const ids = ordered.map(s => s._id);
  await M.Student.updateMany({ classId: cls._id, _id: { $nin: ids } }, { $set: { isRep: false } });
  await M.Student.updateMany({ _id: { $in: ids } }, { $set: { isRep: true } });
  return { before, after: reps.map(r => `${r.studentName} (${r.registerNo || 'No Reg'})`).join(', '), reps };
}

module.exports = { assignClassReps };
