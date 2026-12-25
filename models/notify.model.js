'use strict';

/**
 * Notification centre (muster-features Notifications §3). A notice is stored once, with one inbox
 * row per recipient. Only services/notify writes to these collections.
 */
const mongoose = require('mongoose');
const { Schema } = mongoose;
const { CATEGORIES } = require('../services/notify/types');

const str = (max, extra) => Object.assign({ type: String, default: '', maxlength: max, trim: true }, extra);

const NotificationEventSchema = new Schema({
  type:     str(64, { required: true }),
  category: { type: String, enum: CATEGORIES, required: true, maxlength: 8 },
  priority: { type: String, enum: ['Normal', 'High', 'Urgent'], default: 'Normal', maxlength: 8 },
  actor: {
    id:      { type: Schema.Types.ObjectId, default: null },
    model:   { type: String, enum: ['Teacher', 'Student', 'System'], default: 'System', maxlength: 8 },
    name:    str(120),
    roleKey: str(8)
  },
  subject: {
    kind:  str(32),
    id:    str(64),
    label: str(200)
  },
  title:     str(140, { required: true }),
  body:      str(600),
  actions:   { type: [{ type: String, maxlength: 16 }], default: [] },
  dedupeKey: { type: String, maxlength: 160, trim: true },
  legacyId:  { type: Schema.Types.ObjectId },
  expiresAt: { type: Date, default: null }
}, { timestamps: true, collection: 'notification_events' });
NotificationEventSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });
NotificationEventSchema.index({ legacyId: 1 }, { sparse: true });
NotificationEventSchema.index({ 'subject.id': 1 }); // settle(): find the notices about one record

const InboxSchema = new Schema({
  eventId:        { type: Schema.Types.ObjectId, ref: 'NotificationEvent', required: true },
  recipientId:    { type: Schema.Types.ObjectId, required: true },
  recipientModel: { type: String, enum: ['Teacher', 'Student'], required: true, maxlength: 8 },
  // Copied from the event so the list, search and category counts need one query.
  category:       { type: String, enum: CATEGORIES, required: true, maxlength: 8 },
  title:          str(140),
  body:           str(600),
  reason: {
    code:   str(32),
    params: { type: Schema.Types.Mixed, default: {} }
  },
  state:       { type: String, enum: ['unread', 'read', 'archived'], default: 'unread', maxlength: 8 },
  needsAction: { type: Boolean, default: false },
  actionDone: {
    action: str(16),
    at:     { type: Date, default: null },
    result: str(8)
  },
  readAt:     { type: Date, default: null },
  archivedAt: { type: Date, default: null }
}, { timestamps: true, collection: 'notification_inbox' });
InboxSchema.index({ recipientId: 1, recipientModel: 1, state: 1, createdAt: -1 });
InboxSchema.index({ recipientId: 1, recipientModel: 1, needsAction: 1 });
InboxSchema.index({ eventId: 1, recipientId: 1, recipientModel: 1 }, { unique: true });

const NotificationPrefSchema = new Schema({
  userId:    { type: Schema.Types.ObjectId, required: true },
  userModel: { type: String, enum: ['Teacher', 'Student'], required: true, maxlength: 8 },
  channels:  { type: Schema.Types.Mixed, default: {} },
  quietHours: {
    on:   { type: Boolean, default: false },
    from: str(5, { default: '22:00' }),
    to:   str(5, { default: '07:00' })
  },
  digest: { type: String, enum: ['off', 'daily'], default: 'off', maxlength: 8 },
  lastDigestKey: str(10) // the date (YYYY-MM-DD) the last digest was handled, so one day sends one email
}, { timestamps: true, collection: 'notification_prefs' });
NotificationPrefSchema.index({ userId: 1, userModel: 1 }, { unique: true });

module.exports = {
  NotificationEvent: mongoose.model('NotificationEvent', NotificationEventSchema),
  Inbox:             mongoose.model('Inbox', InboxSchema),
  NotificationPref:  mongoose.model('NotificationPref', NotificationPrefSchema)
};
