'use strict';

/** The class a student is in, and that class's advisor. */
const mongoose = require('mongoose');
const M = require('../models');

async function classOf(student) {
  let cls = null;
  if (student.classId) {
    if (mongoose.isValidObjectId(student.classId)) cls = await M.Class.findById(student.classId).lean();
    if (!cls) cls = await M.Class.findOne({ trackId: student.classId }).lean();
  }
  if (!cls && student.class) cls = await M.Class.findOne({ $or: [{ name: student.class }, { trackId: student.class }] }).lean();
  return cls;
}

// Class.advisorTeacherId may not be filled in yet: the teacher's own record also names the class.
const advisorByRole = (cls, ...projection) => M.Teacher.findOne({
  'specials.option': 'isClassAdvisor',
  $or: [
    { 'specials.key': cls.name },
    { 'specials.key': cls.trackId },
    { 'specials.value': cls.name },
    { 'specials.value': cls.trackId },
    { 'specials.value': true, 'specials.key': cls.name }
  ]
}, ...projection).lean();

async function advisorOf(cls, ...projection) {
  if (!cls) return null;
  let advisor = null;
  if (cls.advisorTeacherId) {
    if (mongoose.isValidObjectId(cls.advisorTeacherId)) advisor = await M.Teacher.findById(cls.advisorTeacherId, ...projection).lean();
    if (!advisor) advisor = await M.Teacher.findOne({ trackId: cls.advisorTeacherId }, ...projection).lean();
  }
  if (!advisor && cls.advisorTeacherTrackId) advisor = await M.Teacher.findOne({ trackId: cls.advisorTeacherTrackId }, ...projection).lean();
  return advisor || advisorByRole(cls, ...projection);
}

/** The advisor's track ID, name and id as a request stores them. Keeps what the class itself holds when the teacher is not found. */
async function advisorContact(cls) {
  const fields = 'trackId fullName name';
  const contact = { advisorTrackId: cls?.advisorTeacherTrackId || '', advisorName: '', advisorId: cls?.advisorTeacherId || null };
  const use = adv => {
    if (adv) Object.assign(contact, { advisorTrackId: adv.trackId, advisorName: adv.fullName || adv.name, advisorId: adv._id });
  };
  if (cls?.advisorTeacherId) use(await M.Teacher.findById(cls.advisorTeacherId, fields).lean());
  if (!contact.advisorTrackId && cls?.advisorTeacherTrackId) use(await M.Teacher.findOne({ trackId: cls.advisorTeacherTrackId }, fields).lean());
  if (!contact.advisorTrackId && cls) use(await advisorByRole(cls, fields));
  return contact;
}

module.exports = { classOf, advisorByRole, advisorOf, advisorContact };
