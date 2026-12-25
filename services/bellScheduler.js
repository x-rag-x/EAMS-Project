/**
 * services/bellScheduler.js
 * Periodic scheduler that pushes timetable context updates to boards at period boundaries.
 * Runs every 30 seconds, detects boards whose period just changed, and calls pushContextToRoomBoards.
 */

const mongoose = require('mongoose');
const { resolveRoomCurrentContext } = require('../utils/timetableResolver');
const { pushContextToRoomBoards, activeBoardSockets } = require('./board.socket');
const { openAutoFile } = require('./boardMaterials.service');

let schedulerInterval = null;
let lastKnownPeriods = new Map(); // roomId -> { periodNumber, scheduleStatus }
const ROOMS_AT_ONCE = 6; // with 70+ boards one room after the other takes longer than a tick, all together would fill the database pool
let isTicking = false;

/**
 * Start the bell scheduler
 */
function startBellScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
  }

  // Run every 30 seconds
  schedulerInterval = setInterval(async () => {
    try {
      await tick();
    } catch (err) {
      console.error('[BellScheduler] Error during tick:', err.message);
    }
  }, 30000);

  // Bell scheduler initialized
}

/**
 * Stop the bell scheduler
 */
function stopBellScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
    lastKnownPeriods.clear();
    console.log('   ✓ Bell Scheduler: stopped');
  }
}

/**
 * Main scheduler tick - check all connected boards for period changes
 */
async function tick() {
  if (isTicking || !mongoose.connection || mongoose.connection.readyState !== 1) return;
  isTicking = true;
  try {
    const waiting = new Map(); // two boards in one room are checked once
    for (const { roomId } of activeBoardSockets.values()) {
      if (roomId) waiting.set(String(roomId), roomId);
    }
    const rooms = [...waiting.values()];
    await Promise.all(Array.from({ length: ROOMS_AT_ONCE }, async () => {
      while (rooms.length) await checkRoom(rooms.shift());
    }));
  } finally {
    isTicking = false;
  }
}

/**
 * Push the timetable to the boards of a room when its period, state or class changed, and open the file of the class
 */
async function checkRoom(roomId) {
  try {
    const context = await resolveRoomCurrentContext(roomId);
    const now = {
      periodNumber: context.period?.periodNumber || null,
      scheduleStatus: context.state,
      classId: context.slot?.classId ? String(context.slot.classId) : null
    };
    const key = String(roomId);
    const last = lastKnownPeriods.get(key);
    lastKnownPeriods.set(key, now);
    if (last && (last.periodNumber !== now.periodNumber || last.scheduleStatus !== now.scheduleStatus || last.classId !== now.classId)) {
      console.log(`[BellScheduler] Room ${roomId}: period ${last.periodNumber}->${now.periodNumber}, status ${last.scheduleStatus}->${now.scheduleStatus}, class ${last.classId}->${now.classId}`);
      await pushContextToRoomBoards(roomId);
    }
    await openAutoFile(roomId, context);
  } catch (err) {
    console.error(`[BellScheduler] Error updating room ${roomId}:`, err.message);
  }
}

/**
 * Force a context push for a specific room (e.g., after override creation)
 */
async function forcePushRoomContext(roomId) {
  try {
    await pushContextToRoomBoards(roomId);
    // Update our tracking
    const context = await resolveRoomCurrentContext(roomId);
    lastKnownPeriods.set(String(roomId), {
      periodNumber: context.period?.periodNumber || null,
      scheduleStatus: context.state,
      classId: context.slot?.classId ? String(context.slot.classId) : null
    });
    return true;
  } catch (err) {
    console.error(`[BellScheduler] Force push failed for room ${roomId}:`, err.message);
    return false;
  }
}

/**
 * Get scheduler status for monitoring
 */
function getSchedulerStatus() {
  return {
    running: !!schedulerInterval,
    trackedRooms: lastKnownPeriods.size,
    rooms: Array.from(lastKnownPeriods.entries()).map(([roomId, state]) => ({ roomId, ...state }))
  };
}

module.exports = {
  startBellScheduler,
  stopBellScheduler,
  tick,
  forcePushRoomContext,
  getSchedulerStatus
};