'use strict';

/**
 * While a batch is being archived, nothing may be written to its classes (Archive A-S9).
 * Mounted in front of the attendance, leave and timetable routers.
 */
const M = require('../models');

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function lockedRefs() {
  const locked = await M.Class.find({ archiveLock: { $ne: null } }).select('_id trackId archiveLock').lean();
  // A missing field also matches "not null" in memory, so check the value.
  return new Set(locked.filter(c => c.archiveLock).flatMap(c => [String(c._id), c.trackId].filter(Boolean)));
}

const mentioned = req => [
  req.body && req.body.classId, req.query && req.query.classId, req.params && req.params.classId,
  ...((req.body && Array.isArray(req.body.classIds) && req.body.classIds) || [])
].filter(v => typeof v === 'string' && v);

async function classArchiveGuard(req, res, next) {
  try {
    if (!WRITES.has(req.method)) return next();
    const wanted = mentioned(req);
    if (!wanted.length) return next();
    // With no database connection nothing can be written anyway; let the route answer.
    if (M.Class.db && M.Class.db.readyState === 0) return next();
    const locked = await lockedRefs();
    if (!wanted.some(id => locked.has(id))) return next();
    return res.status(409).json({ error: 'This class is being archived. Try again in a few minutes', code: 'CLASS_ARCHIVING' });
  } catch (err) {
    return next(err);
  }
}

module.exports = { classArchiveGuard };
