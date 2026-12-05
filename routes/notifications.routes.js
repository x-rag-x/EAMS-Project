const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/notifications.schema');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { visibleFilter } = require('../utils/notificationScope');

router.use(authMiddleware, checkModuleGuard('modelNotifications', 'Notifications'));

router.get('/', authMiddleware, validate(S['GET /']), asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  const filter = visibleFilter(req);
  const docs = await M.Notification.find(filter).sort({ time: -1, createdAt: -1 }).limit(50).lean();
  const normalized = docs.map(d => {
    let effectiveStatus = d.status;
    if (d.read) {
      if (d.status !== 'Solved' && d.status !== 'Cancelled') {
        effectiveStatus = 'Read';
      }
    } else {
      if (d.type !== 'request' && !d.grievanceId) {
        effectiveStatus = 'Delivered';
      } else if (!effectiveStatus || effectiveStatus === 'Pending') {
        effectiveStatus = 'Pending';
      }
    }
    return {
      ...d,
      status: effectiveStatus || (d.read ? 'Read' : 'Delivered'),
      read: Boolean(d.read),
      readAt: d.readAt || null,
      time: d.time || d.createdAt || new Date()
    };
  });
  res.json(normalized);
}));

// Bulk mark all notifications as read for current user
router.put('/read-all', authMiddleware, validate(S['PUT /read-all']), asyncHandler(async (req, res, next) => {
  try {
    const baseFilter = visibleFilter(req);
    const filter = {
      $and: [
        baseFilter,
        { read: { $ne: true } }
      ]
    };
    const now = new Date();
    const result = await M.Notification.updateMany(filter, {
      $set: {
        read: true,
        readAt: now
      }
    });

    // Also update status to 'Read' where not Solved or Cancelled
    await M.Notification.updateMany(
      { ...baseFilter, status: { $nin: ['Solved', 'Cancelled'] }, read: true },
      { $set: { status: 'Read' } }
    );

    res.json({ ok: true, message: 'All notifications marked as read', modifiedCount: result.modifiedCount });
  } catch (err) {
    return next(err);
  }
}));

// Only a notice the caller can see can be changed, and only its read state (N0.2).
router.put('/:id', authMiddleware, validate(S['PUT /:id']), asyncHandler(async (req, res, next) => {
  try {
    const notif = await M.Notification.findOne({ $and: [{ _id: req.params.id }, visibleFilter(req)] });
    if (!notif) return res.status(404).json({ error: 'Notification not found' });

    const read = req.body.read !== undefined ? Boolean(req.body.read) : (req.body.status === 'Read' ? true : undefined);
    if (read !== undefined) {
      notif.read = read;
      if (read) {
        notif.readAt = new Date();
        if (notif.status !== 'Solved' && notif.status !== 'Cancelled') notif.status = 'Read';
      } else {
        notif.readAt = null;
        if (notif.status === 'Read') notif.status = 'Delivered';
      }
      await notif.save();
    }
    res.json(notif);
  } catch (err) { return next(err); }
}));

module.exports = router;