'use strict';

/** Who is the class advisor: the primary or the secondary advisor named on the class. */
const mongoose = require('mongoose');
const M = require('../../models');

/** Mongo filter for the classes the user advises. A missing track id never matches a blank one. */
function advisedBy(user) {
  const any = [];
  if (user && user._id && mongoose.Types.ObjectId.isValid(String(user._id))) {
    any.push({ advisorTeacherId: user._id }, { secondaryAdvisorTeacherId: user._id });
  }
  if (user && user.trackId) {
    any.push({ advisorTeacherTrackId: user.trackId }, { secondaryAdvisorTeacherTrackId: user.trackId });
  }
  return any.length ? { $or: any } : { _id: null };
}

async function advisorClassIds(user) {
  if (!user || user.role === 'student') return [];
  const classes = await M.Class.find(advisedBy(user)).select('_id').lean();
  return classes.map(c => c._id);
}

async function isAdvisorOfClass(user, classId) {
  if (!classId) return false;
  const ids = await advisorClassIds(user);
  return ids.some(id => String(id) === String(classId));
}

module.exports = { advisorClassIds, isAdvisorOfClass };
