'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

const maxLen = (n, label) => ({
  validator: v => !Array.isArray(v) || v.length <= n,
  message: `${label} exceeds max length ${n}`
});

const PersonRefSchema = new Schema({
  trackId: { type: String, default: '', maxlength: 64, trim: true },
  name:    { type: String, default: '', maxlength: 120, trim: true }
}, { _id: false });

const EventListItemSchema = new Schema({
  kind:       { type: String, enum: ['type', 'category', 'subCategory', 'level', 'role'], required: true, maxlength: 32, trim: true },
  name:       { type: String, required: true, maxlength: 120, trim: true },
  nameKey:    { type: String, required: true, maxlength: 120, trim: true },
  parentId:   { type: Schema.Types.ObjectId, ref: 'EventListItem', default: null },
  hidden:     { type: Boolean, default: false },
  mergedInto: { type: Schema.Types.ObjectId, ref: 'EventListItem', default: null },
  createdBy:  { type: PersonRefSchema, default: () => ({}) }
}, { timestamps: true });

EventListItemSchema.index({ kind: 1, parentId: 1, nameKey: 1 }, { unique: true });

const BlockClassRuleSchema = new Schema({
  mode:      { type: String, enum: ['run', 'cancel'], default: 'run', maxlength: 16, trim: true },
  all:       { type: Boolean, default: false },
  deptCodes: { type: [{ type: String, maxlength: 64, trim: true }], default: [], validate: maxLen(100, 'deptCodes') },
  years:     { type: [Number], default: [], validate: maxLen(20, 'years') },
  classIds:  { type: [{ type: String, maxlength: 64, trim: true }], default: [], validate: maxLen(500, 'classIds') },
  periods:   { type: [Number], default: [], validate: maxLen(20, 'periods') }
}, { _id: false });

const EventBlockSchema = new Schema({
  key:        { type: String, required: true, maxlength: 32, trim: true },
  name:       { type: String, required: true, maxlength: 120, trim: true },
  venue:      { type: String, default: '', maxlength: 160, trim: true },
  afterHours: { type: Boolean, default: false },
  dates:      { type: [{ type: String, maxlength: 16, trim: true }], default: [], validate: maxLen(200, 'dates') },
  coverage:   { type: String, enum: ['full_day', 'fn', 'an', 'periods'], default: 'full_day', maxlength: 16, trim: true },
  periods:    { type: [Number], default: [], validate: maxLen(20, 'periods') },
  classRule:  { type: BlockClassRuleSchema, default: () => ({ mode: 'run' }) }
}, { _id: false });

const EventGroupSchema = new Schema({
  key:              { type: String, required: true, maxlength: 32, trim: true },
  name:             { type: String, required: true, maxlength: 120, trim: true },
  roleId:           { type: Schema.Types.ObjectId, ref: 'EventListItem', default: null },
  fromRegistration: { type: Boolean, default: false }
}, { _id: false });

const EventGridCellSchema = new Schema({
  groupKey: { type: String, required: true, maxlength: 32, trim: true },
  blockKey: { type: String, required: true, maxlength: 32, trim: true }
}, { _id: false });

const EventHelperSchema = new Schema({
  kind:      { type: String, enum: ['student', 'teacher'], required: true, maxlength: 16, trim: true },
  trackId:   { type: String, required: true, maxlength: 64, trim: true },
  name:      { type: String, default: '', maxlength: 120, trim: true },
  can:       { type: [{ type: String, enum: ['checkin', 'registrations'], maxlength: 32, trim: true }], default: ['checkin'], validate: maxLen(10, 'can') },
  blockKeys: { type: [{ type: String, maxlength: 32, trim: true }], default: [], validate: maxLen(100, 'blockKeys') }
}, { _id: false });

const EventApprovalSchema = new Schema({
  stage:    { type: String, enum: ['host', 'people', 'principal'], required: true, maxlength: 16, trim: true },
  deptCode: { type: String, default: '', maxlength: 64, trim: true },
  status:   { type: String, enum: ['pending', 'approved', 'returned', 'rejected'], default: 'pending', maxlength: 16, trim: true },
  by:       { type: PersonRefSchema, default: () => ({}) },
  at:       { type: Date, default: null },
  note:     { type: String, default: '', maxlength: 1000, trim: true }
}, { _id: false });

const EventHistorySchema = new Schema({
  action: { type: String, required: true, maxlength: 64, trim: true },
  by:     { type: PersonRefSchema, default: () => ({}) },
  at:     { type: Date, default: Date.now },
  note:   { type: String, default: '', maxlength: 1000, trim: true },
  rev:    { type: Number, default: 1 }
}, { _id: false });

const EventFormQuestionSchema = new Schema({
  key:      { type: String, required: true, maxlength: 32, trim: true },
  label:    { type: String, required: true, maxlength: 200, trim: true },
  type:     { type: String, enum: ['short', 'long', 'single', 'multi', 'number', 'bool', 'file'], required: true, maxlength: 16, trim: true },
  required: { type: Boolean, default: false },
  options:  { type: [{ type: String, maxlength: 120, trim: true }], default: [], validate: maxLen(50, 'options') }
}, { _id: false });

const EventRegistrationFormSchema = new Schema({
  open:       { type: Boolean, default: false },
  closesAt:   { type: Date, default: null },
  groupKey:   { type: String, default: '', maxlength: 32, trim: true },
  seats:      { type: Number, default: 0, min: 0, max: 10000 },
  takenSeats: { type: Number, default: 0, min: 0 },
  teamMin:    { type: Number, default: 1, min: 1, max: 50 },
  teamMax:    { type: Number, default: 1, min: 1, max: 50 },
  deptCodes:  { type: [{ type: String, maxlength: 64, trim: true }], default: [], validate: maxLen(100, 'deptCodes') },
  years:      { type: [Number], default: [], validate: maxLen(20, 'years') },
  classIds:   { type: [{ type: String, maxlength: 64, trim: true }], default: [], validate: maxLen(500, 'classIds') },
  questions:  { type: [EventFormQuestionSchema], default: [], validate: maxLen(50, 'questions') },
  closedNotifiedAt: { type: Date, default: null }
}, { _id: false });

const EventOutcomeSchema = new Schema({
  groupKey:     { type: String, default: '', maxlength: 32, trim: true },
  studentTrackId: { type: String, default: '', maxlength: 64, trim: true },
  outcome:      { type: String, default: 'Participated', maxlength: 64, trim: true },
  fileId:       { type: String, default: '', maxlength: 128, trim: true },
  fileName:     { type: String, default: '', maxlength: 200, trim: true },
  uploadedBy:   { type: PersonRefSchema, default: () => ({}) },
  uploadedAt:   { type: Date, default: Date.now }
}, { _id: false });

const CampusEventSchema = new Schema({
  trackId:       { type: String, required: true, unique: true, maxlength: 64, trim: true },
  name:          { type: String, required: true, maxlength: 160, trim: true },
  description:   { type: String, default: '', maxlength: 4000, trim: true },
  venue:         { type: String, default: '', maxlength: 200, trim: true },
  posterFileId:  { type: String, default: '', maxlength: 128, trim: true },
  collegeWide:   { type: Boolean, default: false },
  hostDepts:     { type: [{ type: String, maxlength: 64, trim: true }], default: [], validate: maxLen(50, 'hostDepts') },
  typeId:        { type: Schema.Types.ObjectId, ref: 'EventListItem', default: null },
  categoryId:    { type: Schema.Types.ObjectId, ref: 'EventListItem', default: null },
  subCategoryId: { type: Schema.Types.ObjectId, ref: 'EventListItem', default: null },
  levelId:       { type: Schema.Types.ObjectId, ref: 'EventListItem', default: null },
  owner: {
    trackId:  { type: String, required: true, maxlength: 64, trim: true },
    name:     { type: String, default: '', maxlength: 120, trim: true },
    deptCode: { type: String, default: '', maxlength: 64, trim: true }
  },
  helpers:   { type: [EventHelperSchema], default: [], validate: maxLen(200, 'helpers') },
  blocks:    { type: [EventBlockSchema], default: [], validate: maxLen(100, 'blocks') },
  groups:    { type: [EventGroupSchema], default: [], validate: maxLen(100, 'groups') },
  grid:      { type: [EventGridCellSchema], default: [], validate: maxLen(2000, 'grid') },
  status:    { type: String, enum: ['draft', 'pending', 'approved', 'returned', 'rejected', 'cancelled', 'completed'], default: 'draft', maxlength: 16, trim: true },
  approvals: { type: [EventApprovalSchema], default: [], validate: maxLen(100, 'approvals') },
  apply: {
    state:     { type: String, enum: ['idle', 'applying', 'applied', 'failed', 'releasing'], default: 'idle', maxlength: 16, trim: true },
    deptCodes: { type: [{ type: String, maxlength: 64, trim: true }], default: [], validate: maxLen(100, 'deptCodes') },
    error:     { type: String, default: '', maxlength: 1000, trim: true },
    startedAt: { type: Date, default: null }
  },
  revision:        { type: Number, default: 1, min: 1 },
  pendingEdit:     { type: Schema.Types.Mixed, default: null },
  history:         { type: [EventHistorySchema], default: [], validate: maxLen(500, 'history') },
  form:            { type: EventRegistrationFormSchema, default: () => ({}) },
  academicEventId: { type: Schema.Types.ObjectId, ref: 'AcademicEvent', default: null },
  outcomes:        { type: [EventOutcomeSchema], default: [], validate: maxLen(500, 'outcomes') },
  checkinSecret:   { type: String, default: '', select: false, maxlength: 128 },
  checkinCode: {
    value:     { type: String, default: '', select: false, maxlength: 16 },
    expiresAt: { type: Date, default: null },
    blockKey:  { type: String, default: '', maxlength: 32 },
    date:      { type: String, default: '', maxlength: 16 },
    tries:     { type: Number, default: 0 }
  },
  checkinReminded: { type: [{ type: String, maxlength: 64, trim: true }], default: [], validate: maxLen(500, 'checkinReminded') },
  firstDate:       { type: String, default: '', maxlength: 16, trim: true, index: true },
  lastDate:        { type: String, default: '', maxlength: 16, trim: true, index: true },
  copiedFrom:      { type: String, default: '', maxlength: 64, trim: true }
}, { timestamps: true });

CampusEventSchema.index({ status: 1, firstDate: 1 });
CampusEventSchema.index({ 'owner.trackId': 1, status: 1 });
CampusEventSchema.index({ hostDepts: 1, status: 1 });

const CampusEventMemberSchema = new Schema({
  eventTrackId: { type: String, required: true, maxlength: 64, trim: true },
  groupKey:     { type: String, required: true, maxlength: 32, trim: true },
  kind:         { type: String, enum: ['student', 'teacher'], required: true, maxlength: 16, trim: true },
  personId:     { type: Schema.Types.ObjectId, default: null },
  trackId:      { type: String, required: true, maxlength: 64, trim: true },
  name:         { type: String, default: '', maxlength: 120, trim: true },
  regNo:        { type: String, default: '', maxlength: 64, trim: true },
  classId:      { type: String, default: '', maxlength: 64, trim: true },
  className:    { type: String, default: '', maxlength: 120, trim: true },
  deptCode:     { type: String, default: '', maxlength: 64, trim: true },
  source:       { type: String, enum: ['picked', 'registered'], default: 'picked', maxlength: 16, trim: true },
  status:       { type: String, enum: ['active', 'removed', 'waiting', 'declined'], default: 'active', maxlength: 16, trim: true },
  skipDates:    { type: [{ type: String, maxlength: 16, trim: true }], default: [], validate: maxLen(200, 'skipDates') },
  addedBy:      { type: PersonRefSchema, default: () => ({}) },
  approvalDept: { type: String, default: '', maxlength: 64, trim: true }
}, { timestamps: true });

CampusEventMemberSchema.index({ eventTrackId: 1, groupKey: 1, trackId: 1 }, { unique: true });
CampusEventMemberSchema.index({ trackId: 1, status: 1 });
CampusEventMemberSchema.index({ classId: 1, status: 1 });
CampusEventMemberSchema.index({ eventTrackId: 1, deptCode: 1, status: 1 });

const CampusEventSlotSchema = new Schema({
  eventTrackId:  { type: String, required: true, maxlength: 64, trim: true },
  slotKey:       { type: String, required: true, maxlength: 240, trim: true },
  blockKey:      { type: String, required: true, maxlength: 32, trim: true },
  date:          { type: String, required: true, maxlength: 16, trim: true },
  classIds:      { type: [{ type: String, maxlength: 64, trim: true }], default: [], validate: maxLen(50, 'classIds') },
  classNames:    { type: [{ type: String, maxlength: 120, trim: true }], default: [], validate: maxLen(50, 'classNames') },
  deptCode:      { type: String, default: '', maxlength: 64, trim: true },
  start:         { type: String, default: '', maxlength: 16, trim: true },
  periods:       { type: [Number], default: [], validate: maxLen(20, 'periods') },
  starts:        { type: [{ type: String, maxlength: 16, trim: true }], default: [], validate: maxLen(20, 'starts') },
  subject:       { type: String, default: '', maxlength: 160, trim: true },
  room:          { type: String, default: '', maxlength: 64, trim: true },
  teacher: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name:    { type: String, default: '', maxlength: 120, trim: true },
    id:      { type: Schema.Types.ObjectId, default: null }
  },
  action:     { type: String, enum: ['cancel', 'substitute', 'open'], required: true, maxlength: 16, trim: true },
  substitute: {
    trackId: { type: String, default: '', maxlength: 64, trim: true },
    name:    { type: String, default: '', maxlength: 120, trim: true },
    id:      { type: Schema.Types.ObjectId, default: null }
  },
  status:        { type: String, enum: ['planned', 'applied', 'refused', 'released', 'skipped'], default: 'planned', maxlength: 16, trim: true },
  skipReason:    { type: String, default: '', maxlength: 240, trim: true },
  previous:      { type: Schema.Types.Mixed, default: null },
  refusedReason: { type: String, default: '', maxlength: 500, trim: true }
}, { timestamps: true });

CampusEventSlotSchema.index({ eventTrackId: 1, slotKey: 1 }, { unique: true });
CampusEventSlotSchema.index({ eventTrackId: 1, deptCode: 1, status: 1 });
CampusEventSlotSchema.index({ date: 1, status: 1 });
CampusEventSlotSchema.index({ 'substitute.trackId': 1, date: 1, status: 1 });

const CampusEventCheckinSchema = new Schema({
  eventTrackId:   { type: String, required: true, maxlength: 64, trim: true },
  blockKey:       { type: String, required: true, maxlength: 32, trim: true },
  date:           { type: String, required: true, maxlength: 16, trim: true },
  studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
  state:          { type: String, enum: ['in', 'absent'], required: true, maxlength: 16, trim: true },
  via:            { type: String, enum: ['qr', 'code', 'list', 'approval'], required: true, maxlength: 16, trim: true },
  by:             { type: PersonRefSchema, default: () => ({}) },
  at:             { type: Date, default: Date.now },
  clientId:       { type: String, default: '', maxlength: 128, trim: true }
}, { timestamps: true });

CampusEventCheckinSchema.index({ eventTrackId: 1, blockKey: 1, date: 1, studentTrackId: 1 }, { unique: true });

const CampusEventRegistrationSchema = new Schema({
  eventTrackId:   { type: String, required: true, maxlength: 64, trim: true },
  studentTrackId: { type: String, required: true, maxlength: 64, trim: true },
  studentName:    { type: String, default: '', maxlength: 120, trim: true },
  studentRegNo:   { type: String, default: '', maxlength: 64, trim: true },
  classId:        { type: String, default: '', maxlength: 64, trim: true },
  className:      { type: String, default: '', maxlength: 120, trim: true },
  deptCode:       { type: String, default: '', maxlength: 64, trim: true },
  answers:        { type: [Schema.Types.Mixed], default: [], validate: maxLen(100, 'answers') },
  team: {
    code: { type: String, default: '', maxlength: 32, trim: true },
    name: { type: String, default: '', maxlength: 120, trim: true },
    lead: { type: String, default: '', maxlength: 64, trim: true }
  },
  status: { type: String, enum: ['confirmed', 'waiting', 'invited', 'cancelled'], default: 'confirmed', maxlength: 16, trim: true },
  at:     { type: Date, default: Date.now }
}, { timestamps: true });

CampusEventRegistrationSchema.index({ eventTrackId: 1, studentTrackId: 1 }, { unique: true });
CampusEventRegistrationSchema.index({ eventTrackId: 1, status: 1, at: 1 });

module.exports = {
  EventListItem:           mongoose.model('EventListItem', EventListItemSchema),
  CampusEvent:             mongoose.model('CampusEvent', CampusEventSchema),
  CampusEventMember:       mongoose.model('CampusEventMember', CampusEventMemberSchema),
  CampusEventSlot:         mongoose.model('CampusEventSlot', CampusEventSlotSchema),
  CampusEventCheckin:      mongoose.model('CampusEventCheckin', CampusEventCheckinSchema),
  CampusEventRegistration: mongoose.model('CampusEventRegistration', CampusEventRegistrationSchema)
};
