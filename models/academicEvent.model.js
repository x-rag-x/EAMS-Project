const mongoose = require('mongoose');

const AcademicEventSchema = new mongoose.Schema({
  eventId:           { type: String, unique: true, required: true, maxlength: 64, trim: true }, // EVT-YYYY-XXXXXX
  name:              { type: String, required: true, trim: true, maxlength: 120 },
  organizer:         { type: String, required: true, trim: true, maxlength: 120 },
  type:              {
    type: String,
    required: true,
    enum: [
      'Technical',
      'Academic',
      'Placement',
      'Research',
      'Professional Development',
      'Co-Curricular',
      'Extra-Curricular',
      'Other'
    ],
    default: 'Technical', maxlength: 64, trim: true
  },
  subType:           { type: String, required: true, trim: true, maxlength: 64 },
  level:             {
    type: String,
    required: true,
    enum: [
      'Department',
      'College',
      'Inter-Collegiate',
      'University',
      'District',
      'State',
      'National',
      'International',
      'Industry',
      'Online'
    ],
    default: 'Inter-Collegiate', maxlength: 64, trim: true
  },
  mode:              { type: String, enum: ['Offline', 'Online', 'Hybrid'], default: 'Offline', maxlength: 64, trim: true },
  hostCollege:       { type: String, default: '', maxlength: 64, trim: true },
  city:              { type: String, default: '', maxlength: 120, trim: true },
  venue:             { type: String, default: '', maxlength: 120, trim: true },
  websiteUrl:        { type: String, default: '', maxlength: 2048, trim: true },
  startDate:         { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
  endDate:           { type: String, required: true, maxlength: 64, trim: true }, // YYYY-MM-DD
  description:       { type: String, default: '', maxlength: 2000, trim: true },
  createdBy: {
    trackId:         { type: String, required: true, maxlength: 64, trim: true },
    name:            { type: String, default: '', maxlength: 120, trim: true },
    role:            { type: String, default: '', maxlength: 64, trim: true }
  },
  participantsCount: { type: Number, default: 0 },
  status:            { type: String, enum: ['upcoming', 'ongoing', 'completed', 'cancelled'], default: 'upcoming', maxlength: 64, trim: true }
}, { timestamps: true });

AcademicEventSchema.index({ startDate: 1, endDate: 1 });
AcademicEventSchema.index({ level: 1, type: 1 });
AcademicEventSchema.index({ name: 'text', organizer: 'text', hostCollege: 'text' });

const AcademicEventModel = mongoose.models.AcademicEvent || mongoose.model('AcademicEvent', AcademicEventSchema);

module.exports = {
  AcademicEvent: AcademicEventModel
};
