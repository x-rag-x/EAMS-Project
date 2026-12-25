'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { resolveClassDaySchedule } = require('./timetableResolver');

const cleanRoomStr = (s) => String(s || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

async function findRoomByName(name) {
  const target = String(name || '').trim();
  if (!target) return null;
  const rooms = await M.Room.find({ status: { $ne: 'Inactive' } }).lean();
  const cleanTarget = cleanRoomStr(target);
  return (rooms || []).find(r =>
    (r.hallNo && String(r.hallNo).trim().toLowerCase() === target.toLowerCase()) ||
    (r.hallNo && cleanRoomStr(r.hallNo) === cleanTarget) ||
    (r.name && cleanRoomStr(r.name) === cleanTarget)
  ) || null;
}

/**
 * Derive roomId for an attendance session from:
 * 1) explicit teacher overrideRoomId
 * 2) the class+period slot in resolveClassDaySchedule
 * 3) the class's home roomId / hallNo
 */
async function resolveSessionRoom({ classId, date, periodNumber = 1, periodNumbers = [], overrideRoomId = null } = {}) {
  if (overrideRoomId && mongoose.isValidObjectId(overrideRoomId)) {
    const r = await M.Room.findById(overrideRoomId).lean();
    if (r) return { roomId: r._id, room: r };
  }

  const targetPeriod = Number((Array.isArray(periodNumbers) && periodNumbers[0]) || periodNumber || 1);

  if (classId && date) {
    try {
      const daySched = await resolveClassDaySchedule(classId, date);
      const slot = daySched && daySched.slots instanceof Map ? daySched.slots.get(targetPeriod) : null;
      if (slot) {
        if (slot.roomId && mongoose.isValidObjectId(slot.roomId)) {
          const r = await M.Room.findById(slot.roomId).lean();
          if (r) return { roomId: r._id, room: r };
        }
        if (slot.room) {
          const r = await findRoomByName(slot.room);
          if (r) return { roomId: r._id, room: r };
        }
      }
    } catch (_) {}
  }

  if (classId && mongoose.isValidObjectId(classId)) {
    const cls = await M.Class.findById(classId).select('roomId hallNo').lean();
    if (cls) {
      if (cls.roomId && mongoose.isValidObjectId(cls.roomId)) {
        const r = await M.Room.findById(cls.roomId).lean();
        if (r) return { roomId: r._id, room: r };
      }
      if (cls.hallNo) {
        const r = await findRoomByName(cls.hallNo);
        if (r) return { roomId: r._id, room: r };
      }
    }
  }

  return { roomId: null, room: null };
}

function maskRegNo(regNo) {
  const s = String(regNo || '').trim();
  if (!s) return '***';
  if (s.length <= 3) return '*'.repeat(Math.max(1, s.length - 1)) + s.slice(-1);
  return '*'.repeat(Math.min(6, s.length - 3)) + s.slice(-3);
}

module.exports = {
  resolveSessionRoom,
  findRoomByName,
  cleanRoomStr,
  maskRegNo
};
