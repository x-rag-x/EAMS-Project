'use strict';

/**
 * Notice cleanup (N5.2). Owner's choice: read 90 days after reading, archived 30 days, unread 180.
 * Security notices follow the same rules. Events with no rows left are removed too.
 */
const M = require('../../models');

const DAY = 24 * 60 * 60 * 1000;
const KEEP = { read: 90, archived: 30, unread: 180 };

async function purge(now = new Date()) {
  const before = days => new Date(now.getTime() - days * DAY);
  const read = await M.Inbox.deleteMany({ state: 'read', readAt: { $lt: before(KEEP.read) } });
  const archived = await M.Inbox.deleteMany({ state: 'archived', archivedAt: { $lt: before(KEEP.archived) } });
  const unread = await M.Inbox.deleteMany({ state: 'unread', createdAt: { $lt: before(KEEP.unread) } });

  // Only events older than the shortest window can have lost all their rows; newer ones may still be filling.
  let events = 0;
  let last = null;
  for (;;) {
    const filter = { createdAt: { $lt: before(KEEP.archived) } };
    if (last) filter._id = { $gt: last };
    const batch = await M.NotificationEvent.find(filter).sort({ _id: 1 }).limit(500).select('_id').lean();
    if (!batch.length) break;
    last = batch[batch.length - 1]._id;
    const used = new Set((await M.Inbox.find({ eventId: { $in: batch.map(e => e._id) } }).select('eventId').lean()).map(r => String(r.eventId)));
    const orphans = batch.filter(e => !used.has(String(e._id))).map(e => e._id);
    if (orphans.length) events += (await M.NotificationEvent.deleteMany({ _id: { $in: orphans } })).deletedCount || 0;
    if (batch.length < 500) break;
  }
  return { read: read.deletedCount || 0, archived: archived.deletedCount || 0, unread: unread.deletedCount || 0, events };
}

module.exports = { purge, KEEP };
