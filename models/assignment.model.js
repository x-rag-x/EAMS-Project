const mongoose = require('mongoose');

const AssignmentSchema = new mongoose.Schema({
  trackId:          { type: String, trim: true, maxlength: 64 },
  subjectId:        { type: String, required: true, maxlength: 64, trim: true },
  subjectName:      { type: String, maxlength: 120, trim: true },
  classId:          { type: String, required: true, maxlength: 64, trim: true },
  className:        { type: String, maxlength: 120, trim: true },
  teacherId:        { type: String, required: true, maxlength: 64, trim: true },
  teacherName:      { type: String, maxlength: 120, trim: true },
  hallNo:           { type: String, maxlength: 64, trim: true },
  roomId:           { type: mongoose.Schema.Types.ObjectId, ref: 'Room', default: null },
  periodsPerWeek:   { type: Number, default: 4 },
  isLab:            { type: Boolean, default: false },
  createdBy:        { type: mongoose.Schema.Types.Mixed, default: null },
  updatedBy:        { type: mongoose.Schema.Types.Mixed, default: null },          
  deptName:         { type: String, maxlength: 64, trim: true },
  deptCode:         { type: String, maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  remarks:          { type: String, default: '', trim: true, maxlength: 500 },
  source:           { type: String, enum: ['timetable', 'manual'], default: 'manual', maxlength: 64, trim: true },
  timetableTrackId: { type: String, default: null, maxlength: 64, trim: true },
  termId:           { type: String, default: null, maxlength: 64, trim: true },
  endedAt:          { type: Date, default: null } // rows of an old term are ended, never deleted
}, { timestamps: true });

AssignmentSchema.index({ subjectId: 1 });
AssignmentSchema.index({ classId: 1 });
AssignmentSchema.index({ teacherId: 1 });
AssignmentSchema.index({ roomId: 1 });

module.exports = {
  Assignment: mongoose.model('Assignment', AssignmentSchema),
};
