const mongoose = require('mongoose');
const M = require('../models');
const { verifyCampusGeofence } = require('./geofence');
const { deriveSessionState } = require('./sessionState');
const { broadcastSSE } = require('./eventBus');
const { getSettings } = require('./settingsCache');
const { blockRows, blockTimeRange } = require('./sessionBlocks');

const teacherTrackIdOf = t => String((t && typeof t === 'object' ? t.trackId : t) || '').trim();

/**
 * Hook triggered when a teacher taps ▶ Start Class.
 * @param {Object} params
 * @param {string} params.sessionId
 * @param {string} params.teacherTrackId
 * @param {number|null} [params.lat]
 * @param {number|null} [params.lng]
 * @param {string} [params.geoStatus]
 * @returns {Promise<Object>} Updated session and geofence result
 */
async function onStartClass({ sessionId, teacherTrackId, isAdmin = false, lat = null, lng = null, geoStatus = null }) {
  const session = await M.ClassSession.findById(sessionId);
  if (!session) {
    throw Object.assign(new Error('Class session not found'), { status: 404 });
  }

  if (!isAdmin) {
    const callerId = String(teacherTrackId || '').trim();
    const scheduled = teacherTrackIdOf(session.scheduledTeacher);
    const actual = teacherTrackIdOf(session.actualTeacher);
    if (!callerId || (callerId !== scheduled && callerId !== actual)) {
      throw Object.assign(new Error('Forbidden: You are not assigned to start this class session'), { status: 403 });
    }
  }

  // Verify campus geofence
  const geoResult = await verifyCampusGeofence({ lat, lng, geoStatus });
  const startedAt = new Date();

  // Propagate start-class check-in across all periods of a double/lab block (Rule ATT-3)
  let targetRows = [session];
  if (Number(session.span || 1) > 1 && typeof M.ClassSession.find === 'function') {
    const dayRows = await M.ClassSession.find({ classId: String(session.classId), date: String(session.date) });
    const selfRow = dayRows.find(r => String(r._id) === String(session._id)) || session;
    const grouped = blockRows(dayRows, selfRow);
    if (grouped.length > 0) targetRows = grouped;
  }

  const settings = await getSettings(['controller']);
  for (const row of targetRows) {
    row.startClass = {
      at: startedAt,
      geo: geoResult.status // 'ok' | 'outside' | 'denied'
    };
    if (!Array.isArray(row.flags)) row.flags = [];
    if (geoResult.status === 'outside' && !row.flags.includes('outside_campus')) {
      row.flags.push('outside_campus');
    }
    if (geoResult.status === 'denied' && !row.flags.includes('location_denied')) {
      row.flags.push('location_denied');
    }
    row.updatedAt = startedAt;
    await row.save();

    const derived = deriveSessionState(row, startedAt, settings.controller);
    broadcastSSE('session.update', {
      sessionId: row._id,
      session: row,
      derived
    }, row.deptCode);
  }

  const updatedMain = targetRows.find(r => String(r._id) === String(session._id)) || session;
  return {
    session: updatedMain,
    geoResult
  };
}

/**
 * Hook triggered whenever attendance is saved for a period (or multi-period double/lab block).
 * @param {Object} params
 * @param {string} params.classId
 * @param {string} params.date - YYYY-MM-DD
 * @param {number} params.periodNumber
 * @param {number[]} [params.periodNumbers] - All periods covered by the saved register (Rule ATT-3)
 * @param {string} params.savedBy - trackId or username
 * @param {Object} params.counts - { present, absent, od, leave, hostelLeave, total }
 */
async function onAttendanceSaved({ classId, date, periodNumber, periodNumbers = null, savedBy, counts, sessionId = null }) {
  let session = null;
  if (sessionId) {
    session = await M.ClassSession.findById(sessionId);
  }
  if (!session) {
    session = await M.ClassSession.findOne({
      classId: String(classId),
      date: String(date),
      periodNumber: Number(periodNumber)
    });
  }

  if (!session) {
    // If no ClassSession pre-created yet for this slot, return silently
    return null;
  }

  // Expand to every period row in the double/lab block AND any explicit periodNumbers saved together (Rule ATT-3)
  const explicitNums = Array.isArray(periodNumbers)
    ? [...new Set(periodNumbers.map(Number).filter(n => Number.isInteger(n) && n > 0))]
    : [];
  let targetRows = [session];
  if ((Number(session.span || 1) > 1 || explicitNums.length > 1) && typeof M.ClassSession.find === 'function') {
    const dayRows = await M.ClassSession.find({ classId: String(session.classId), date: String(session.date) });
    const rowById = new Map();
    const selfRow = dayRows.find(r => String(r._id) === String(session._id)) || session;
    for (const r of blockRows(dayRows, selfRow)) rowById.set(String(r._id), r);
    if (explicitNums.length > 0) {
      for (const r of dayRows) {
        if (explicitNums.includes(Number(r.periodNumber))) rowById.set(String(r._id), r);
      }
    }
    if (rowById.size > 0) {
      targetRows = [...rowById.values()].sort((a, b) => Number(a.periodNumber) - Number(b.periodNumber));
    }
  }

  const settings = await getSettings(['controller']);
  const deadlineMin = Number(settings.controller?.attendanceDeadlineMin) || 10;

  // Calculate minutes after the BLOCK's earliest start time (Rule ATT-3: marked once against block start)
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now);
  const rawHour = parts.find(p => p.type === 'hour')?.value || '0';
  const hour = Number(rawHour === '24' ? 0 : rawHour);
  const min = Number(parts.find(p => p.type === 'minute')?.value || 0);
  const currentMinutes = hour * 60 + min;

  const { start: blockStart } = blockTimeRange(targetRows);
  const [startH, startM] = (blockStart || session.start || '00:00').split(':').map(Number);
  const startMinutes = (startH || 0) * 60 + (startM || 0);
  const minutesAfterStart = Math.max(0, currentMinutes - startMinutes);
  const onTime = minutesAfterStart <= deadlineMin;

  let prodVersionId = '';
  if (targetRows.some(r => !r.productionVersionId)) {
    try {
      const { getTimetable } = require('../services/timetableEffective');
      const tt = await getTimetable(session.classId, session.date);
      const ver = session.timetableVersion || tt?.headVersion || 1;
      prodVersionId = tt?.headTrackId ? `${tt.headTrackId}_v${ver}` : '';
    } catch (_) {}
  }

  const isAlertQueryable = (mongoose.connection && mongoose.connection.readyState === 1) || (M.Alert && M.Alert.findOneAndUpdate !== mongoose.Model.findOneAndUpdate);
  const resolvedPeriodNums = new Set([...explicitNums, ...targetRows.map(r => Number(r.periodNumber))]);

  for (const row of targetRows) {
    if (!row.productionVersionId && prodVersionId) {
      row.timetableVersion = row.timetableVersion || session.timetableVersion || 1;
      row.productionVersionId = prodVersionId;
    }
    // BUG-062: Keep the first save timestamp and on-time verdict when correcting an already-saved register
    const prevAtt = row.attendance && row.attendance.savedAt ? row.attendance : null;
    row.attendance = {
      savedAt: prevAtt ? prevAtt.savedAt : now,
      savedBy: prevAtt ? (prevAtt.savedBy || savedBy) : savedBy,
      lastEditedAt: prevAtt ? now : null,
      lastEditedBy: prevAtt ? savedBy : null,
      minutesAfterStart: (prevAtt && typeof prevAtt.minutesAfterStart === 'number') ? prevAtt.minutesAfterStart : minutesAfterStart,
      onTime: (prevAtt && typeof prevAtt.onTime === 'boolean') ? prevAtt.onTime : onTime,
      present: counts.present || 0,
      absent: counts.absent || 0,
      od: counts.od || 0,
      leave: counts.leave || 0,
      hostelLeave: counts.hostelLeave || 0,
      total: counts.total || (counts.present + counts.absent)
    };

    if (!Array.isArray(row.flags)) row.flags = [];
    if (!row.startClass?.at && !row.flags.includes('no_start_tap')) {
      row.flags.push('no_start_tap');
    }

    row.updatedAt = now;
    await row.save();

    // Broadcast session tile update to Live Board
    const derived = deriveSessionState(row, now, settings.controller);
    broadcastSSE('session.update', {
      sessionId: row._id,
      session: row,
      derived
    }, row.deptCode);
  }

  // Auto-resolve Alert A1 for every period in the saved block
  if (isAlertQueryable && typeof M.Alert?.findOneAndUpdate === 'function') {
    for (const pNum of resolvedPeriodNums) {
      const alertKey = `A1:${date}:${classId}:${pNum}`;
      try {
        const alertDoc = await M.Alert.findOneAndUpdate(
          { alertKey, status: 'active' },
          {
            status: 'resolved',
            resolvedAt: now,
            autoResolved: true
          },
          { returnDocument: 'after' }
        );
        if (alertDoc) {
          broadcastSSE('alert.resolved', { alertId: alertDoc._id, alertKey }, session.deptCode);
        }
      } catch (_) {}
    }
  }

  return targetRows.find(r => String(r._id) === String(session._id)) || targetRows[0];
}

module.exports = {
  onStartClass,
  onAttendanceSaved
};
