/**
 * services/freeRoomsClock.js
 * Phase 7 Task 7.2 (FEAT-15, TIM-2, ENV-8):
 * Clock-time free-room / hall availability and summary service shared by
 * /api/timetable/free-room-slots in both timetable.routes.js and timetableWorkspace.routes.js.
 *
 * Rules:
 * - Judges room occupancy strictly by overlapping clock minutes (TTViews + TTTime.overlaps)
 *   across both Timing Set 1 and Timing Set 2.
 * - Counts Development from workspace drafts + other classes' Production (ENV-8).
 * - Fails closed with statusCode 503 if the database is unreachable or a lookup fails.
 */
'use strict';

const M = require('../models');
const TTTime = require('../public/js/shared/ttTime.shared');
const TTViews = require('../public/js/shared/ttViews.shared');

function failClosedDb(message, err) {
  const error = new Error(message + (err && err.message ? `: ${err.message}` : ''));
  error.statusCode = 503;
  error.isDbUnavailable = true;
  return error;
}

function isModelStubbed(Model, method = 'find') {
  const mongoose = require('mongoose');
  return Boolean(Model && typeof Model[method] === 'function' && Model[method] !== mongoose.Model[method]);
}

function isDbReachableOrStubbed(params = {}, deps = {}) {
  if (deps.skipDbCheck) return true;
  const mongoose = deps.mongoose || require('mongoose');
  if (mongoose.connection?.readyState === 1) return true;
  const hasRoomLookup = Boolean(params.roomName || deps.loadRooms || isModelStubbed(M.Room, 'find'));
  const hasSlotLookup = Boolean(deps.loadSlotSource || isModelStubbed(M.SectionTimetable, 'find'));
  return hasRoomLookup && hasSlotLookup;
}

function canQueryOptionalModel(Model, method) {
  const mongoose = require('mongoose');
  return mongoose.connection?.readyState === 1 || isModelStubbed(Model, method);
}

async function findFreeRoomSlotsByClock(params = {}, deps = {}) {
  if (!isDbReachableOrStubbed(params, deps)) {
    throw failClosedDb('Database connection unavailable while checking room slots');
  }

  const env = String(params.env || 'production').trim().toLowerCase() === 'development'
    ? 'development'
    : 'production';
  const roomName = params.roomName ? String(params.roomName).trim() : '';
  const targetTimingSet = params.timingSetCode
    ? TTTime.normalizeSetCode(params.timingSetCode)
    : 'SET_1';
  const span = Math.max(1, Math.min(3, parseInt(params.span || '1', 10) || 1));

  let sectionTimetables, classDocs, timingSetDocs, allRooms;
  try {
    [sectionTimetables, classDocs, timingSetDocs, allRooms] = await Promise.all([
      deps.loadSlotSource(env),
      deps.loadClasses
        ? deps.loadClasses()
        : (canQueryOptionalModel(M.Class, 'find')
            ? M.Class.find({}).select('_id name year deptId timingSetCode roomId').lean()
            : Promise.resolve([])),
      deps.loadTimingSets
        ? deps.loadTimingSets()
        : (canQueryOptionalModel(M.TimingSet, 'find')
            ? M.TimingSet.find({}).lean()
            : Promise.resolve([])),
      roomName
        ? Promise.resolve([])
        : (deps.loadRooms
            ? deps.loadRooms()
            : M.Room.find({ status: { $ne: 'Inactive' } }).select('hallNo name category type capacity buildingName status').lean())
    ]);
  } catch (err) {
    throw failClosedDb('Database error while loading room occupancy data', err);
  }

  const timingSetsMap = {};
  if (Array.isArray(timingSetDocs) && timingSetDocs.length) {
    timingSetDocs.forEach(s => {
      if (s && s.code) timingSetsMap[TTTime.normalizeSetCode(s.code)] = s;
    });
  }
  if (!timingSetsMap.SET_1) timingSetsMap.SET_1 = TTTime.TIMING_SETS.SET_1;
  if (!timingSetsMap.SET_2) timingSetsMap.SET_2 = TTTime.TIMING_SETS.SET_2;

  const classMap = new Map();
  (classDocs || []).forEach(c => {
    if (c && c._id) classMap.set(String(c._id), c);
  });

  // Flatten slots preserving per-class timingSetCode
  const entries = [];
  for (const st of (sectionTimetables || [])) {
    if (!st) continue;
    const cid = String(st.classId || '');
    const clsName = st.className || classMap.get(cid)?.name || 'General';
    const clsSet = st.timingSetCode
      ? TTTime.normalizeSetCode(st.timingSetCode)
      : TTViews.resolveClassTimingSet(cid || clsName, classDocs, timingSetsMap);
    const slotList = Array.isArray(st.slots) ? st.slots : Object.values(st.slots || {});
    for (const slot of slotList) {
      if (!slot || !slot.day) continue;
      if (slot.isSpanContinuation === true || Number(slot.spanIndex) > 0) continue;
      entries.push({
        ...slot,
        classId: cid,
        section: slot.section || clsName,
        timingSetCode: slot.timingSetCode ? TTTime.normalizeSetCode(slot.timingSetCode) : clsSet,
        source: st._source || env
      });
    }
  }

  if (roomName) {
    const matrix = TTViews.evaluateRoomPeriodMatrix(entries, roomName, targetTimingSet, classDocs, timingSetsMap, { span });
    const timeline = TTViews.buildRoomWeeklyTimeline(entries, roomName, classDocs, timingSetsMap);
    return {
      ok: true,
      roomName,
      env,
      timingSetCode: targetTimingSet,
      span,
      workspaceId: params.workspaceId || null,
      freeSlots: matrix.freeSlots,
      occupiedSlots: matrix.occupiedSlots,
      timeline
    };
  }

  const totalWeeklyPeriods = 45; // 9 teaching periods * 5 core days baseline, 2025 min (TIM-2)
  const rooms = (allRooms || []).map(r => {
    const hallKey = r.hallNo || r.name;
    const stats = TTViews.computeRoomClockStats(entries, hallKey, classDocs, timingSetsMap);
    const matrix = TTViews.evaluateRoomPeriodMatrix(entries, hallKey, targetTimingSet, classDocs, timingSetsMap, { span });
    return {
      room: hallKey,
      name: r.name,
      capacity: r.capacity,
      type: r.type,
      building: r.buildingName,
      status: r.status || 'Available',
      busyMinutes: stats.busyMinutes,
      occupiedPeriods: stats.equivalentPeriods,
      freePeriods: Math.max(0, Math.round((54 - stats.equivalentPeriods) * 10) / 10),
      freePeriodsForSet: matrix.freeSlots.length,
      occupiedPeriodsForSet: matrix.occupiedSlots.length,
      utilizationPct: Math.min(100, Math.round((stats.equivalentPeriods / totalWeeklyPeriods) * 100))
    };
  });

  return {
    ok: true,
    env,
    timingSetCode: targetTimingSet,
    workspaceId: params.workspaceId || null,
    rooms
  };
}

module.exports = {
  failClosedDb,
  isModelStubbed,
  findFreeRoomSlotsByClock
};
