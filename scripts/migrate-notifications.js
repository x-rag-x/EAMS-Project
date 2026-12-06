/**
 * scripts/migrate-notifications.js (muster-features Notifications, card N3.1)
 *
 * Copies the old Notification rows into the new notification centre:
 *   - a row addressed to a teacher or student becomes one event and one inbox row, keeping read state
 *   - rows with no recipient are NOT migrated (owner's decision: drop them all)
 *   - nothing in the old collection is changed or deleted
 * Idempotent through NotificationEvent.legacyId: a second run adds nothing.
 *
 * Usage:
 *   node scripts/migrate-notifications.js            # dry run, prints counts
 *   node scripts/migrate-notifications.js --apply    # write
 */
'use strict';

const M = require('../models');
const { TYPES } = require('../services/notify/types');
const { plain } = require('../services/notify/render');

// Old type -> new type. Anything not listed becomes a plain "Notice from <sender>" for that person.
const TYPE_MAP = {
  'leave-request': 'leave.requested', 'leave-approval': 'leave.decided', 'leave-rejection': 'leave.decided',
  'leave-status': 'leave.decided', 'leave-returned': 'leave.returned', 'od-reminder': 'od.reminder',
  'attendance-alert': 'att.alert', 'trust-dispute': 'att.dispute',
  'substitution-request': 'sub.requested', 'substitution-accepted': 'sub.accepted', 'substitution-rejected': 'sub.declined',
  'substitution-assigned': 'sub.assigned', 'substitution-confirmed': 'sub.confirmed',
  'substitution-expired': 'sub.expired', 'substitution_cancelled': 'sub.cancelled', 'rep-share': 'rep.delegated',
  'timetable-share': 'tt.shared', 'timetable-share-info': 'tt.shared', 'timetable-share-done': 'tt.update',
  'timetable-verification': 'tt.verify', 'timetable-approval': 'tt.update', 'timetable-deploy': 'tt.deployed',
  'timetable-conflict': 'tt.conflict', 'timetable-access-request': 'tt.access_request',
  'timetable-subjectset-request': 'tt.subjectset_request', 'timetable-autogen': 'tt.update',
  'acting-role-active': 'acc.acting_role'
};
const ROLE_KEYS = { admin: 'adm', hod: 'hod', teacher: 'fac', student: 'stu', coordinator: 'tt', principal: 'prin' };

async function recipientOf(old) {
  if (old.toStudentId) return { model: 'Student', id: old.toStudentId };
  if (old.toTeacherId) return { model: 'Teacher', id: old.toTeacherId };
  const find = async (Model, query) => Model.findOne(query).select('_id').lean();
  if (old.toStudentTrackId) {
    const doc = await find(M.Student, { trackId: old.toStudentTrackId });
    return doc ? { model: 'Student', id: doc._id } : { unknown: true };
  }
  if (old.toTeacherTrackId) {
    const doc = await find(M.Teacher, { trackId: old.toTeacherTrackId });
    return doc ? { model: 'Teacher', id: doc._id } : { unknown: true };
  }
  if (old.toUserId) {
    const direct = await find(M.Teacher, { _id: old.toUserId });
    if (direct) return { model: 'Teacher', id: direct._id };
    const shadow = await M.User.findById(old.toUserId).select('trackId').lean();
    const doc = shadow && shadow.trackId ? await find(M.Teacher, { trackId: shadow.trackId }) : null;
    return doc ? { model: 'Teacher', id: doc._id } : { unknown: true };
  }
  return null;
}

/** Runs over the old rows; with apply=false nothing is written. Returns counts. */
async function migrate({ apply = false, batch = 500 } = {}) {
  const counts = { seen: 0, migrated: 0, alreadyDone: 0, droppedNoRecipient: 0, droppedUnknownRecipient: 0, byType: {} };
  let last = null;
  for (;;) {
    const rows = await M.Notification.find(last ? { _id: { $gt: last } } : {}).sort({ _id: 1 }).limit(batch).lean();
    if (!rows.length) break;
    last = rows[rows.length - 1]._id;
    for (const old of rows) {
      counts.seen++;
      const done = await M.NotificationEvent.findOne({ legacyId: old._id }).select('_id').lean();
      if (done) { counts.alreadyDone++; continue; }
      const to = await recipientOf(old);
      if (!to) { counts.droppedNoRecipient++; continue; }
      if (to.unknown) { counts.droppedUnknownRecipient++; continue; }

      const type = TYPE_MAP[old.type] || 'sys.notice';
      const def = TYPES[type];
      counts.migrated++;
      counts.byType[type] = (counts.byType[type] || 0) + 1;
      if (!apply) continue;

      const created = old.time || old.createdAt || new Date();
      const body = plain(old.message, 600);
      const title = plain(def.template({ name: plain(old.from, 64) }).title, 140);
      const event = await M.NotificationEvent.create({
        type,
        category: def.category,
        priority: ['High', 'Urgent'].includes(old.priority) ? old.priority : 'Normal',
        actor: { model: 'System', name: plain(old.from, 120), roleKey: ROLE_KEYS[String(old.fromRole || '').toLowerCase()] || 'sys' },
        title,
        body,
        actions: [],
        legacyId: old._id,
        createdAt: created
      });
      await M.Inbox.create({
        eventId: event._id,
        recipientId: to.id,
        recipientModel: to.model,
        category: def.category,
        title,
        body,
        reason: { code: 'chosen', params: {} },
        state: old.read ? 'read' : 'unread',
        readAt: old.read ? (old.readAt || created) : null,
        needsAction: false,
        createdAt: created
      });
    }
  }
  return counts;
}

async function main() {
  const mongoose = require('mongoose');
  const cfg = require('../config');
  const apply = process.argv.includes('--apply');
  // A dry run must not even create collections or indexes.
  await mongoose.connect(cfg.MONGO_URI, { dbName: cfg.DB_NAME, autoIndex: apply, autoCreate: apply });
  try {
    const counts = await migrate({ apply });
    console.log(apply ? 'Migration applied.' : 'Dry run: nothing was written. Pass --apply to write.');
    console.log(JSON.stringify(counts, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

module.exports = { migrate, TYPE_MAP };

if (require.main === module) {
  main().catch(err => {
    console.error('Migration failed:', err.name);
    process.exitCode = 1;
  });
}
