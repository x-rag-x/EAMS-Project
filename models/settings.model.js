const mongoose = require('mongoose');
const { BROADCAST_CATEGORIES } = require('../utils/broadcastCategory');

const editFieldHistory = new mongoose.Schema({
  editedModule : { type: String, required: true, maxlength: 64, trim: true},
  editedField : { type: String, required: true, maxlength: 64, trim: true},
  updatedBy : {
    role:     { type: String, required: true, maxlength: 64, trim: true},
    username: { type: String, required: true, maxlength: 120, trim: true, lowercase: true},
    trackId:  { type: String, required: true, maxlength: 64, trim: true},
  },
  time: { type: Date, default: Date.now },
}, { timestamps:true });

const DataManagementSchema = new mongoose.Schema({
  key: { type: String, unique: true, maxlength: 64, trim: true }, // "ADM-2025"
  value: {
    currentSem: Number,
    currentYear: Number,
    batch: { type: String, maxlength: 64, trim: true },  
  },
  updatedBy : { type: String, maxlength: 64, trim: true },
}, { timestamps:true }); 

const SettingsSchema = new mongoose.Schema({
  card: { 
    type: String, 
    enum: [
      'Institution Details', 
      'Pages & Portals', 
      'Attendance Policy', 
      'Academic Settings',
      'Password Policy', 
      'Models & Features',
      'System Broadcasts',
      'System Utilities',
      'Settings',
      'Controller Settings',
      'Student Leave Policy',
      'On-Duty (OD) Settings',
      'Approval Engine Settings',
      'Faculty Substitution Settings',
      'Faculty Leave Settings',
      'Teachers Management',
      'Evidence & Drive Storage',
      'Hostel Settings',
      'Trust & Devices',
      'Google Drive Sync',
      'Google OAuth Vault',
      'Google OAuth Pending States',
      'Mail Notifications',
      'Grievances',
      'Data & Safety',
      'Timetable Rule Book'
    ], 
    required: true, maxlength: 64, trim: true 
  },
  key:   { type: String, required: true, unique: true, maxlength: 64, trim: true },
  value: { type: mongoose.Schema.Types.Mixed },
  updatedBy: { type: String, required: true, maxlength: 64, trim: true },
}, { timestamps: true });

const SettingHistorySchema = new mongoose.Schema({
  card:          { type: String, required: true, maxlength: 64, trim: true },
  key:           { type: String, required: true, maxlength: 64, trim: true },
  field:         { type: String, required: true, maxlength: 64, trim: true },
  previousValue: { type: mongoose.Schema.Types.Mixed },
  newValue:      { type: mongoose.Schema.Types.Mixed },
  updatedBy: {
    role:     { type: String, default: 'admin', maxlength: 64, trim: true },
    username: { type: String, default: 'admin', maxlength: 120, trim: true, lowercase: true },
    name:     { type: String, default: 'Administrator', maxlength: 120, trim: true },
    trackId:  { type: String, default: '', maxlength: 64, trim: true },
    ip:       { type: String, default: '', maxlength: 64, trim: true },
  },
  timestamp:     { type: Date, default: Date.now },
}, { timestamps: true });
SettingHistorySchema.index({ timestamp: -1 });
SettingHistorySchema.index({ card: 1, key: 1 });

const BroadcastHistorySchema = new mongoose.Schema({
  message:          { type: String, required: true, maxlength: 2000, trim: true },
  category:         { type: String, enum: BROADCAST_CATEGORIES, default: 'announcement', maxlength: 64, trim: true },
  emergency:        { type: Boolean, default: false },
  statusTier:       { type: String, enum: ['imp', 'normal', 'new'], default: 'normal', maxlength: 16, trim: true },
  pushPriority:     { type: String, enum: ['P0', 'P1', 'P2', 'P3'], default: 'P1', maxlength: 8, trim: true },
  level:            { type: String, enum: ['info', 'warning', 'urgent', 'success', 'message'], default: 'info', maxlength: 64, trim: true },
  tag:              { type: String, enum: ['admin', 'hod', 'principal', 'coordinator', 'system'], default: 'admin', maxlength: 64, trim: true },
  targetRoles:      { type: [{ type: String, maxlength: 64, trim: true }], default: ['all'] },
  targetDeptId:     { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  targetDeptCode:   { type: String, default: '', maxlength: 64, trim: true, match: /^(?:$|[A-Za-z0-9._:/ -]+)$/ },
  broadcastType:    { type: String, enum: ['general', 'meet_defaulters'], default: 'general', maxlength: 64, trim: true },
  source:           { type: String, enum: ['control', 'controller', 'timetable', 'system'], default: 'control', maxlength: 32, trim: true },
  active:           { type: Boolean, default: true },
  retractedAt:      { type: Date, default: null },
  endsAt:           { type: Date, default: null },
  expiresAt:        { type: Date, default: null },
  isForcedAll:      { type: Boolean, default: false },
  popupDurationSec: { type: Number, default: 10 },
  sentCount:        { type: Number, default: 0 },
  sentUserIds:      { type: [{ type: String, maxlength: 500, trim: true }], default: [] },
  failedCount:      { type: Number, default: 0 },
  failedDetails:    { type: [{ userId: { type: String, maxlength: 64, trim: true }, error: { type: String, maxlength: 500, trim: true } }], validate: { validator: v => !Array.isArray(v) || v.length <= 200, message: 'failedDetails exceeds max length 200' } },
  dispatchedBy: {
    role:     { type: String, default: 'admin', maxlength: 64, trim: true },
    username: { type: String, default: 'admin', maxlength: 120, trim: true, lowercase: true },
    name:     { type: String, default: 'Administrator', maxlength: 120, trim: true },
    trackId:  { type: String, default: '', maxlength: 64, trim: true },
    ip:       { type: String, default: '', maxlength: 64, trim: true },
  },
  dispatchedAt:     { type: Date, default: Date.now },
}, { timestamps: true });
BroadcastHistorySchema.index({ dispatchedAt: -1 });
BroadcastHistorySchema.index({ category: 1, dispatchedAt: -1 });
BroadcastHistorySchema.index({ active: 1, dispatchedAt: -1 });

const UndoLogSchema = new mongoose.Schema({
  collectionName: { type: String, required: true, maxlength: 120, trim: true },
  action:   { type: String, default: 'delete', maxlength: 64, trim: true },
  label:    { type: String, required: true, maxlength: 120, trim: true },
  snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  deletedBy:{ type: String, default: 'admin', maxlength: 120, trim: true },
  expiresAt:{ type: Date, required: true, default: () => new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) },
}, { timestamps: true });
UndoLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
UndoLogSchema.index({ collectionName: 1, createdAt: -1 });
UndoLogSchema.index({ createdAt: -1 });

module.exports = {
  Settings:         mongoose.model('Settings',          SettingsSchema),
  SettingHistory:   mongoose.model('SettingHistory',    SettingHistorySchema),
  BroadcastHistory: mongoose.model('BroadcastHistory',  BroadcastHistorySchema),
  UndoLog:          mongoose.model('UndoLog',           UndoLogSchema),
  DataManagement:   mongoose.model('DataManagement',    DataManagementSchema),
  editFieldHistory: mongoose.model('editFieldHistory',  editFieldHistory),
};

