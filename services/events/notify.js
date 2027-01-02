'use strict';

const M = require('../../models');
const { sendNotice } = require('../notify/legacy');

async function notifyHodOfDept(deptCode, type, event, fromName, extraParams = {}) {
  try {
    const dept = await M.Department.findOne({ $or: [{ code: deptCode }, { shortCode: deptCode }] }).select('_id hodTrackId').lean();
    if (!dept) return;
    const targets = new Set();
    if (dept.hodTrackId) targets.add(dept.hodTrackId);
    const acting = await M.ActingRole.find({
      deptId: dept._id,
      status: 'active',
      startsAt: { $lte: new Date() },
      endsAt: { $gte: new Date() }
    }).select('delegateTrackId').lean().catch(() => []);
    for (const a of acting) if (a.delegateTrackId) targets.add(a.delegateTrackId);
    for (const trackId of targets) {
      await sendNotice(type, {
        toTeacherTrackId: trackId,
        from: fromName || 'Muster',
        message: event.name
      }, {
        reason: 'hod_of',
        params: {
          name: fromName,
          label: event.name,
          dates: event.firstDate ? `${event.firstDate}${event.lastDate && event.lastDate !== event.firstDate ? ` to ${event.lastDate}` : ''}` : '',
          ...extraParams
        },
        subject: { kind: 'event', id: event.trackId }
      });
    }
  } catch (_) {}
}

async function notifyOwner(type, event, status, byName, note = '') {
  try {
    if (!event.owner?.trackId) return;
    await sendNotice(type, {
      toTeacherTrackId: event.owner.trackId,
      from: byName || 'Muster',
      message: note || event.name
    }, {
      reason: 'own_request',
      params: {
        name: byName,
        status,
        label: event.name,
        dates: event.firstDate ? `${event.firstDate}${event.lastDate && event.lastDate !== event.firstDate ? ` to ${event.lastDate}` : ''}` : ''
      },
      subject: { kind: 'event', id: event.trackId }
    });
  } catch (_) {}
}

module.exports = { notifyHodOfDept, notifyOwner };
