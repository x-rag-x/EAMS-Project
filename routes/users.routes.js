const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const bcrypt = require('@node-rs/bcrypt');
const M = require('../models');
const cfg = require('../config');
const countService = require('../services/countService');
const { authMiddleware, getRoleModel, requirePage, scopeFilter, assertInScope, invalidateUserStatusCache } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/users.schema');
const { logAction } = require('../utils/logAction');
const { decryptLog } = require('../utils/logCrypto');
const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { isSudo, isSudoAdmin, isSuperAdmin, isSubAdmin, isPrincipalUser, isAdminUser, hasSpecial, hasPageRight, canGrant, sanitizeTeacherPrivileges, getPrecomputedAccess, normalizePageRights } = require('../utils/access');
const { assertNotLastSudoAdmin } = require('../utils/adminGuards');
const { normalizeYearRange, toBatchTrackId } = require('../utils/yearFormat');
const { validatePassword } = require('../utils/passwordValidator');
const { setPassword, syncPasswordUsername, terminateUserSessions } = require('../utils/passwordService');
const { selfPasswordChangeLimiter } = require('../utils/rateLimiters');

// GET /api/users - List and search users with enriched profile and login status
router.get('/', authMiddleware, requirePage('control', 'view', { tab: 'usergrid' }), validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    const filter = {};
    const roleQuery = req.query.role && req.query.role !== 'all' ? sanitizeToString(req.query.role) : null;
    if (roleQuery) {
      if (roleQuery === 'admin') {
        // Virtual view: find teachers who hold specials.option: 'isAdmin'
        const adminTeachers = await M.Teacher.find({ 'specials.option': 'isAdmin' }).select('trackId').lean();
        const adminTrackIds = adminTeachers.map(t => t.trackId).filter(Boolean);
        filter.trackId = { $in: adminTrackIds };
        filter.role = { $in: ['teacher', 'admin'] };
      } else {
        filter.role = roleQuery;
      }
    }
    if (req.query.status && req.query.status !== 'all') {
      filter.status = sanitizeToString(req.query.status);
    }

    // Fetch all matching shadow users
    const users = await M.User.find(filter).sort({ role: 1, username: 1 }).lean();

    // Group track IDs by role for batch enrichment
    const teacherTrackIds = users.filter(u => u.role === 'teacher').map(u => u.trackId).filter(Boolean);
    const studentTrackIds = users.filter(u => u.role === 'student').map(u => u.trackId).filter(Boolean);
    const allTrackIds = users.map(u => u.trackId).filter(Boolean);

    const [teachers, students, loginHistories] = await Promise.all([
      teacherTrackIds.length ? M.Teacher.find({ trackId: { $in: teacherTrackIds } }).lean() : [],
      studentTrackIds.length ? M.Student.find({ trackId: { $in: studentTrackIds } }).lean() : [],
      allTrackIds.length ? M.LoginHistory.find({ trackId: { $in: allTrackIds } }).lean() : []
    ]);

    const teacherMap = new Map();
    const studentMap = new Map();
    const loginMap = new Map();

    teachers.forEach(t => teacherMap.set(t.trackId, t));
    students.forEach(s => studentMap.set(s.trackId, s));
    loginHistories.forEach(l => loginMap.set(l.trackId, l));

    // Combine and enrich user objects
    let enriched = users.map(u => {
      const login = loginMap.get(u.trackId) || {};
      const userLockedUntil = u.lockedUntil || login.lockedUntil;
      const isLocked = u.status === 'locked' || (userLockedUntil && new Date(userLockedUntil) > new Date());
      const effectiveStatus = isLocked ? 'locked' : (u.status || 'active');

      let profile = {};
      if (u.role === 'teacher') {
        const t = teacherMap.get(u.trackId) || {};
        const isAdm = hasSpecial(t, 'isAdmin');
        const access = getPrecomputedAccess(t);
        profile = {
          roleDocId: t._id || null,
          fullName: t.fullName || t.username || u.username,
          firstName: t.firstName || '',
          lastName: t.lastName || '',
          employeeNo: t.employeeNo || '',
          department: t.department || '',
          deptId: t.deptId || null,
          deptCode: t.deptCode || '',
          designation: t.designation || 'Assistant Professor',
          email: t.email || '',
          isAdmin: isAdm,
          isSudoAdmin: isSudoAdmin(t),
          access: access,
          pageRights: normalizePageRights(t.pageRights).filter(r => r && r.enabled !== false),
          defaultAttendanceStatus: t.preferences?.defaultAttendanceStatus || 'Present',
          specials: t.specials || [],
          mustChangePassword: !!t.mustChangePassword,
        };
      } else if (u.role === 'student') {
        const s = studentMap.get(u.trackId) || {};
        profile = {
          roleDocId: s._id || null,
          fullName: s.fullName || s.username || u.username,
          firstName: s.firstName || '',
          lastName: s.lastName || '',
          registerNo: s.registerNo || '',
          class: s.class || '',
          classId: s.classId || null,
          courseType: s.courseType || 'UG',
          branch: s.branch || '',
          department: s.department || '',
          deptId: s.deptId || null,
          admissionYear: s.admissionYear || '',
          batchTrackId: s.batchTrackId || '',
          email: s.email || '',
          isRep: !!s.isRep,
          mustChangePassword: !!s.mustChangePassword,
        };
      }

      return {
        _id: u._id,
        username: u.username,
        role: u.role,
        trackId: u.trackId || '',
        status: effectiveStatus,
        rawStatus: u.status,
        online: !!u.online,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        name: profile.fullName || u.username,
        ...profile,
        lastLogin: login.lastLogin || null,
        firstLogin: login.firstLogin || null,
        totalLogins: login.totalLogins || 0,
        failedLogins: (u.failedLogins !== undefined && u.failedLogins !== null) ? u.failedLogins : (login.failedLogins || 0),
        lockedUntil: u.lockedUntil || login.lockedUntil || null,
      };
    });

    // Department filter
    if (req.query.department) {
      const deptVal = String(req.query.department).toLowerCase().trim();
      enriched = enriched.filter(u =>
        (u.department && u.department.toLowerCase() === deptVal) ||
        (u.deptCode && u.deptCode.toLowerCase() === deptVal) ||
        (u.deptId && String(u.deptId) === req.query.department)
      );
    }

    // Server-side department scope filter for control panel
    const sFilter = scopeFilter(req, 'deptId', 'control');
    if (sFilter.deptId) {
      enriched = enriched.filter(u => u.deptId && String(u.deptId) === String(sFilter.deptId));
    }

    // Class filter
    if (req.query.class) {
      const clsVal = String(req.query.class).toLowerCase().trim();
      enriched = enriched.filter(u =>
        (u.class && u.class.toLowerCase() === clsVal) ||
        (u.classId && String(u.classId) === req.query.class)
      );
    }

    // Search query across multi-fields
    if (req.query.search) {
      const q = String(req.query.search).toLowerCase().trim();
      enriched = enriched.filter(u =>
        (u.username && u.username.toLowerCase().includes(q)) ||
        (u.name && u.name.toLowerCase().includes(q)) ||
        (u.fullName && u.fullName.toLowerCase().includes(q)) ||
        (u.email && u.email.toLowerCase().includes(q)) ||
        (u.registerNo && u.registerNo.toLowerCase().includes(q)) ||
        (u.employeeNo && u.employeeNo.toLowerCase().includes(q)) ||
        (u.department && u.department.toLowerCase().includes(q)) ||
        (u.class && u.class.toLowerCase().includes(q)) ||
        (u.designation && u.designation.toLowerCase().includes(q)) ||
        (u.trackId && u.trackId.toLowerCase().includes(q))
      );
    }

    // Global stats before pagination
    const stats = {
      total: enriched.length,
      active: enriched.filter(u => u.status === 'active').length,
      inactive: enriched.filter(u => u.status === 'inactive').length,
      locked: enriched.filter(u => u.status === 'locked').length,
      restricted: enriched.filter(u => u.status === 'restricted' || u.status === 'suspended').length,
    };

    // Sorting
    const sortBy = req.query.sortBy || 'name';
    const sortDir = req.query.sortDir === 'desc' ? -1 : 1;
    enriched.sort((a, b) => {
      let valA = a[sortBy] ?? '';
      let valB = b[sortBy] ?? '';
      if (typeof valA === 'string' && typeof valB === 'string') {
        return valA.localeCompare(valB, undefined, { numeric: true, sensitivity: 'base' }) * sortDir;
      }
      if (valA < valB) return -1 * sortDir;
      if (valA > valB) return 1 * sortDir;
      return 0;
    });

    // Pagination
    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limitParam = req.query.limit;
    const parsedLimit = (limitParam === '0' || limitParam === 'all') ? 200 : parseInt(limitParam || '50', 10);
    const limit = Math.min(200, Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 50));
    const total = enriched.length;
    const pages = Math.max(1, Math.ceil(total / limit));
    const paginated = enriched.slice((page - 1) * limit, page * limit);

    res.json({
      users: paginated,
      total,
      page,
      pages,
      limit,
      stats,
    });
  } catch (err) {
    return next(err);
  }
}));

const DEDICATED_RESTRICTION_ACTIONS = [
  'EXPORT_ACCESS_DENIED_RESTRICTED',
  'Account Restricted',
  'Account Unrestricted',
  'Account Unlocked',
  'Account Locked',
  'Student Sign-in Restricted',
  'Student Sign-in Allowed',
  'Login Failed (Locked)',
  'Location Access Denied / Timed Out (Account Locked)'
];
const LEGACY_STATUS_LOG_ACTIONS = [
  'User Updated',
  'Bulk User UNLOCK',
  'Bulk User ACTIVATE'
];
const RESTRICTION_LOG_ACTIONS = [...DEDICATED_RESTRICTION_ACTIONS, ...LEGACY_STATUS_LOG_ACTIONS];

function parseRestrictionPayload(logDoc) {
  let details = logDoc.details;
  let changes = logDoc.changes || null;
  let meta = {};
  if (logDoc.encryptedPayload) {
    const payload = decryptLog(logDoc.encryptedPayload);
    if (payload && typeof payload === 'object') {
      if (payload.details !== undefined) details = payload.details;
      if (payload.changes !== undefined) changes = payload.changes;
      meta = payload;
    }
  }
  let parsedDetails = null;
  if (details && typeof details === 'object') {
    parsedDetails = details;
  } else if (typeof details === 'string' && details.trim().startsWith('{')) {
    try { parsedDetails = JSON.parse(details); } catch (_) { parsedDetails = null; }
  }
  return { details, parsedDetails, changes, meta };
}

function classifyRestrictionEvent(logDoc, parsed) {
  const act = String(logDoc.action || '');
  const beforeStatus = String(parsed.changes?.before?.status || parsed.meta?.previousStatus || '').toLowerCase();
  const afterStatus = String(parsed.changes?.after?.status || parsed.meta?.newStatus || '').toLowerCase();

  if (act === 'EXPORT_ACCESS_DENIED_RESTRICTED' || act === 'Account Restricted' || act === 'Student Sign-in Restricted') {
    return {
      eventType: 'restricted',
      eventLabel: act === 'EXPORT_ACCESS_DENIED_RESTRICTED' ? 'Restricted (Export Security)' : (act === 'Student Sign-in Restricted' ? 'Restricted (Student)' : 'Restricted')
    };
  }
  if (act === 'Account Unrestricted' || act === 'Student Sign-in Allowed') {
    return { eventType: 'unrestricted', eventLabel: 'Unrestricted' };
  }
  if (act === 'Account Unlocked') {
    return {
      eventType: 'unrestricted',
      eventLabel: beforeStatus === 'restricted' ? 'Unrestricted' : 'Unlocked'
    };
  }
  if (act === 'Account Locked' || act === 'Login Failed (Locked)' || act === 'Location Access Denied / Timed Out (Account Locked)') {
    return {
      eventType: 'restricted',
      eventLabel: act === 'Location Access Denied / Timed Out (Account Locked)' ? 'Locked (Location)' : 'Locked (Security)'
    };
  }
  if (act === 'User Updated' || act === 'Bulk User UNLOCK' || act === 'Bulk User ACTIVATE') {
    if (['restricted', 'locked', 'suspended'].includes(afterStatus) && beforeStatus !== afterStatus) {
      return { eventType: 'restricted', eventLabel: afterStatus === 'locked' ? 'Locked' : 'Restricted' };
    }
    if (['restricted', 'locked', 'suspended'].includes(beforeStatus) && afterStatus === 'active') {
      return { eventType: 'unrestricted', eventLabel: beforeStatus === 'restricted' ? 'Unrestricted' : 'Unlocked' };
    }
    // Historical fallback for pre-upgrade User Updated / Bulk Unlock logs without changes metadata
    if (act === 'Bulk User UNLOCK') {
      return { eventType: 'unrestricted', eventLabel: 'Bulk Unlocked' };
    }
    return null;
  }
  return null;
}

function extractRestrictionReason(logDoc, parsed) {
  if (parsed.meta?.reason) return String(parsed.meta.reason);
  if (parsed.parsedDetails && parsed.parsedDetails.reason) {
    const ref = parsed.parsedDetails.trackId ? ` (Ref: ${parsed.parsedDetails.trackId})` : '';
    return `${parsed.parsedDetails.reason}${ref}`;
  }
  if (typeof parsed.details === 'string' && parsed.details.trim()) {
    const d = parsed.details.trim();
    if (d.includes('·')) {
      const parts = d.split('·');
      if (parts.length > 1 && parts.slice(1).join('·').trim()) {
        return parts.slice(1).join('·').trim();
      }
    }
    return d;
  }
  return logDoc.action || 'Status updated';
}

// GET /api/users/restriction-history - Audit history of all account restrictions & unrestrictions with reasons
router.get('/restriction-history', authMiddleware, requirePage('control', 'view', { tab: 'usergrid' }), validate(S['GET /restriction-history']), asyncHandler(async (req, res, next) => {
  try {
    const typeFilter = sanitizeToString(req.query.type) || 'all';
    const roleFilter = sanitizeToString(req.query.role) || 'all';
    const searchQ = (sanitizeToString(req.query.search) || '').toLowerCase().trim();

    const [dedicatedLogs, legacyLogs] = await Promise.all([
      M.Log.find({ action: { $in: DEDICATED_RESTRICTION_ACTIONS } })
        .sort({ createdAt: -1 })
        .limit(500)
        .lean(),
      M.Log.find({ action: { $in: LEGACY_STATUS_LOG_ACTIONS } })
        .sort({ createdAt: -1 })
        .limit(200)
        .lean()
    ]);
    const rawLogs = [...dedicatedLogs, ...legacyLogs].sort(
      (a, b) => new Date(b.createdAt || b.time || 0) - new Date(a.createdAt || a.time || 0)
    );

    const candidateUsernames = new Set();
    const candidateTrackIds = new Set();
    const parsedRows = [];

    for (const l of rawLogs) {
      const parsed = parseRestrictionPayload(l);
      const cls = classifyRestrictionEvent(l, parsed);
      if (!cls) continue;

      let targetUsername = String(parsed.meta?.targetUsername || '').trim().toLowerCase();
      let targetTrackId = String(parsed.meta?.targetTrackId || '').trim();
      let targetName = String(parsed.meta?.targetName || '').trim();
      let targetRole = String(parsed.meta?.targetRole || '').trim().toLowerCase();

      if (l.action === 'EXPORT_ACCESS_DENIED_RESTRICTED' || l.action === 'Login Failed (Locked)' || l.action === 'Location Access Denied / Timed Out (Account Locked)') {
        if (!targetName && l.userName) targetName = l.userName;
        const rawTid = l.trackId ? String(l.trackId) : '';
        if (!targetTrackId && rawTid && !/^[a-f0-9]{24}$/i.test(rawTid) && !/^TR-EXP-/i.test(rawTid)) {
          targetTrackId = rawTid;
        }
        if (!targetRole && l.role) targetRole = String(l.role).toLowerCase();
        if (!targetUsername && typeof parsed.details === 'string') {
          const m = parsed.details.match(/User\s+"([^"]+)"/i);
          if (m) targetUsername = m[1].toLowerCase();
        }
      } else if (l.action === 'Account Unlocked' || l.action === 'Account Restricted' || l.action === 'Account Unrestricted') {
        if (!targetUsername && typeof parsed.details === 'string') {
          const m = parsed.details.match(/user:\s*([a-z0-9._@-]+)/i);
          if (m) targetUsername = m[1].toLowerCase();
        }
      } else if (l.action === 'Student Sign-in Restricted' || l.action === 'Student Sign-in Allowed') {
        targetRole = targetRole || 'student';
        if (!targetTrackId && typeof parsed.details === 'string') {
          const idPart = parsed.details.split('·')[0].trim();
          if (idPart) targetTrackId = idPart;
        }
      }

      if (targetUsername) candidateUsernames.add(targetUsername);
      if (targetTrackId) candidateTrackIds.add(targetTrackId);
      if (l.trackId && /^[a-f0-9]{24}$/i.test(String(l.trackId))) candidateTrackIds.add(String(l.trackId));

      parsedRows.push({
        raw: l,
        parsed,
        cls,
        targetUsername,
        targetTrackId,
        targetName,
        targetRole
      });
    }

    const candidateNames = new Set(parsedRows.filter(r => !r.targetUsername && !r.targetTrackId && r.targetName).map(r => r.targetName));
    const userLookupQuery = [];
    if (candidateUsernames.size) userLookupQuery.push({ username: { $in: Array.from(candidateUsernames) } });
    if (candidateTrackIds.size) {
      const tids = Array.from(candidateTrackIds);
      userLookupQuery.push({ trackId: { $in: tids } });
      const oids = tids.filter(id => mongoose.Types.ObjectId.isValid(id));
      if (oids.length) userLookupQuery.push({ _id: { $in: oids } });
    }
    const profileLookupQuery = [...userLookupQuery];
    if (candidateNames.size) profileLookupQuery.push({ fullName: { $in: Array.from(candidateNames) } });

    const [shadowUsersInit, teacherDocs, studentDocs] = profileLookupQuery.length
      ? await Promise.all([
          userLookupQuery.length ? M.User.find({ $or: userLookupQuery }).select('username role trackId status').lean() : [],
          M.Teacher.find({ $or: profileLookupQuery }).select('username trackId fullName department deptId').lean(),
          M.Student.find({ $or: profileLookupQuery }).select('username trackId registerNo fullName department deptId').lean()
        ])
      : [[], [], []];

    const extraTrackIds = [...teacherDocs, ...studentDocs].map(p => p.trackId).filter(Boolean);
    const missingShadowTids = extraTrackIds.filter(tid => !shadowUsersInit.some(u => u.trackId === tid));
    const extraShadows = missingShadowTids.length
      ? await M.User.find({ trackId: { $in: missingShadowTids } }).select('username role trackId status').lean()
      : [];
    const shadowUsers = [...shadowUsersInit, ...extraShadows];

    const shadowByKey = new Map();
    const profileByKey = new Map();
    shadowUsers.forEach(u => {
      if (u.username) shadowByKey.set(`u:${u.username.toLowerCase()}`, u);
      if (u.trackId) shadowByKey.set(`t:${u.trackId}`, u);
      shadowByKey.set(`id:${String(u._id)}`, u);
    });
    [...teacherDocs, ...studentDocs].forEach(p => {
      if (p.username) profileByKey.set(`u:${p.username.toLowerCase()}`, p);
      if (p.trackId) profileByKey.set(`t:${p.trackId}`, p);
      if (p.registerNo) profileByKey.set(`t:${p.registerNo}`, p);
      if (p.fullName) profileByKey.set(`n:${p.fullName.toLowerCase()}`, p);
      profileByKey.set(`id:${String(p._id)}`, p);
    });

    const sFilter = scopeFilter(req, 'deptId', 'control');

    let items = parsedRows.map(row => {
      const l = row.raw;
      const prof = profileByKey.get(`u:${row.targetUsername}`) ||
        profileByKey.get(`t:${row.targetTrackId}`) ||
        profileByKey.get(`n:${String(row.targetName || '').toLowerCase()}`) ||
        profileByKey.get(`id:${String(l.trackId || '')}`) || null;
      const sh = shadowByKey.get(`u:${row.targetUsername}`) ||
        shadowByKey.get(`t:${row.targetTrackId}`) ||
        (prof?.trackId ? shadowByKey.get(`t:${prof.trackId}`) : null) ||
        (prof?.username ? shadowByKey.get(`u:${prof.username.toLowerCase()}`) : null) ||
        shadowByKey.get(`id:${String(l.trackId || '')}`) || null;

      const resolvedUsername = row.targetUsername || sh?.username || prof?.username || '';
      const resolvedTrackId = row.targetTrackId || sh?.trackId || prof?.trackId || (l.trackId && !/^[a-f0-9]{24}$/i.test(String(l.trackId)) ? String(l.trackId) : '');
      const resolvedName = row.targetName || prof?.fullName || resolvedUsername || l.userName || 'User';
      const resolvedRole = row.targetRole || sh?.role || l.role || 'teacher';
      const actorName = l.action === 'EXPORT_ACCESS_DENIED_RESTRICTED'
        ? 'System (Export Guard)'
        : (l.action === 'Login Failed (Locked)' || l.action === 'Location Access Denied / Timed Out (Account Locked)' ? 'System (Login Guard)' : (l.userName || 'Administrator'));

      return {
        id: String(l._id),
        logTrackId: l.logTrackId || '',
        timestamp: l.createdAt || l.time,
        eventType: row.cls.eventType,
        eventLabel: row.cls.eventLabel,
        action: l.action,
        targetUserId: sh ? String(sh._id) : null,
        targetName: resolvedName,
        targetUsername: resolvedUsername,
        targetTrackId: resolvedTrackId,
        targetRole: resolvedRole,
        department: prof?.department || '',
        deptId: prof?.deptId ? String(prof.deptId) : null,
        currentStatus: sh?.status || 'active',
        reason: extractRestrictionReason(l, row.parsed),
        referenceTrackId: row.parsed.parsedDetails?.trackId || row.parsed.meta?.trackId || '',
        actorName,
        actorRole: l.action === 'EXPORT_ACCESS_DENIED_RESTRICTED' ? 'system' : (l.role || ''),
        ip: l.ip || ''
      };
    });

    if (sFilter.deptId) {
      items = items.filter(it => it.deptId && String(it.deptId) === String(sFilter.deptId));
    }

    let restrictedUsersCount = 0;
    if (sFilter.deptId) {
      const [deptTeachers, deptStudents] = await Promise.all([
        M.Teacher.find({ deptId: sFilter.deptId }).select('trackId').lean(),
        M.Student.find({ deptId: sFilter.deptId }).select('trackId').lean()
      ]);
      const deptTrackIds = [...deptTeachers, ...deptStudents].map(d => d.trackId).filter(Boolean);
      restrictedUsersCount = deptTrackIds.length
        ? await M.User.countDocuments({ status: { $in: ['restricted', 'locked', 'suspended'] }, trackId: { $in: deptTrackIds } }).catch(() => 0)
        : 0;
    } else {
      restrictedUsersCount = await M.User.countDocuments({ status: { $in: ['restricted', 'locked', 'suspended'] } }).catch(() => 0);
    }

    const stats = {
      total: items.length,
      restricted: items.filter(i => i.eventType === 'restricted').length,
      unrestricted: items.filter(i => i.eventType === 'unrestricted').length,
      currentlyRestricted: restrictedUsersCount
    };

    if (typeFilter !== 'all') {
      items = items.filter(i => i.eventType === typeFilter);
    }
    if (roleFilter !== 'all') {
      items = items.filter(i => i.targetRole === roleFilter);
    }
    if (searchQ) {
      items = items.filter(i =>
        (i.targetName && i.targetName.toLowerCase().includes(searchQ)) ||
        (i.targetUsername && i.targetUsername.toLowerCase().includes(searchQ)) ||
        (i.targetTrackId && i.targetTrackId.toLowerCase().includes(searchQ)) ||
        (i.reason && i.reason.toLowerCase().includes(searchQ)) ||
        (i.eventLabel && i.eventLabel.toLowerCase().includes(searchQ)) ||
        (i.actorName && i.actorName.toLowerCase().includes(searchQ)) ||
        (i.referenceTrackId && i.referenceTrackId.toLowerCase().includes(searchQ)) ||
        (i.logTrackId && i.logTrackId.toLowerCase().includes(searchQ))
      );
    }

    const page = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
    const limitParam = req.query.limit;
    const parsedLimit = (limitParam === '0' || limitParam === 'all') ? 200 : parseInt(limitParam || '50', 10);
    const limit = Math.min(200, Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 50));
    const total = items.length;
    const pages = Math.max(1, Math.ceil(total / limit));
    const paginated = items.slice((page - 1) * limit, page * limit);

    res.json({
      ok: true,
      logs: paginated,
      total,
      page,
      pages,
      limit,
      stats
    });
  } catch (err) {
    return next(err);
  }
}));

function isTargetAdminTier(targetRoleDoc, targetUser) {
  const target = targetRoleDoc || targetUser;
  if (!target) return false;
  return (
    isSudoAdmin(target) ||
    (targetUser && isSudoAdmin(targetUser)) ||
    isSuperAdmin(target) ||
    (targetUser && isSuperAdmin(targetUser)) ||
    isSubAdmin(target) ||
    (targetUser && isSubAdmin(targetUser)) ||
    isAdminUser(target) ||
    (targetUser && isAdminUser(targetUser)) ||
    isPrincipalUser(target) ||
    (targetUser && isPrincipalUser(targetUser)) ||
    (targetUser && ['admin', 'sudo'].includes(targetUser.role)) ||
    target.username === 'admin' ||
    target.trackId === 'TR-ADMIN001' ||
    (targetUser && (targetUser.username === 'admin' || targetUser.trackId === 'TR-ADMIN001')) ||
    hasSpecial(target, 'isHod') ||
    target.isHod ||
    (targetUser && (hasSpecial(targetUser, 'isHod') || targetUser.isHod)) ||
    hasSpecial(target, 'isTimeTableCoordinator') ||
    target.isTimeTableCoordinator ||
    (targetUser && (hasSpecial(targetUser, 'isTimeTableCoordinator') || targetUser.isTimeTableCoordinator))
  );
}

// PUT /api/users/:id - Update user across shadow User and role document
// PUT /api/users/:id - Update user across shadow User and role document
router.put('/:id', authMiddleware, validate(S['PUT /:id']), asyncHandler(async (req, res, next) => {
  try {
    let user = null;
    if (mongoose.Types.ObjectId.isValid(req.params.id)) {
      user = await M.User.findById(req.params.id);
    }
    if (!user) {
      user = await M.User.findOne({ trackId: req.params.id });
    }
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Compare caller's trackId with target user's trackId to identify self-edit
    const isSelf = Boolean(
      req.user?.trackId &&
      user.trackId &&
      String(req.user.trackId).trim() === String(user.trackId).trim()
    );

    const model = getRoleModel(user.role);
    let roleDoc = null;
    if (model && user.trackId) {
      roleDoc = await model.findOne({ trackId: user.trackId }).select('+password +passwordHistory');
    }
    if (!roleDoc) return res.status(404).json({ error: 'Role profile document not found' });

    let passwordChanged = false;
    let targetStatus = user.status;
    let previousStatus = user.status;

    if (isSelf) {
      // ── Self-edit branch ──
      // N12, L6: Students are prohibited from changing institutional identity fields (name, email, regNo, deptId)
      if (req.user.role === 'student') {
        const hasIdentityChange = ['name', 'fullName', 'firstName', 'lastName', 'email', 'rollNumber', 'regNo', 'registerNo', 'deptId', 'department', 'class', 'classId'].some(f => req.body[f] !== undefined);
        if (hasIdentityChange) {
          return res.status(403).json({
            error: 'Students are not permitted to modify institutional identity fields (name, email, rollNumber, regNo, deptId).'
          });
        }
      }
      // Restrict strictly to allow-listed fields: name, email, password
      const { name, fullName, firstName, lastName, email, password, currentPassword } = req.body;

      if (fullName !== undefined || name !== undefined) {
        roleDoc.fullName = String(fullName || name).trim();
      }
      if (firstName !== undefined) {
        roleDoc.firstName = String(firstName).trim();
      }
      if (lastName !== undefined) {
        roleDoc.lastName = lastName ? String(lastName).trim() : null;
      }
      if (email !== undefined) {
        roleDoc.email = String(email).trim().toLowerCase();
      }

      // Self password change requires rate-limiting (L11) and current password verification
      if (password && String(password).trim()) {
        let rateLimitBlocked = false;
        await new Promise((resolve) => {
          selfPasswordChangeLimiter(req, res, (err) => {
            if (err) rateLimitBlocked = true;
            resolve();
          });
        });
        if (rateLimitBlocked || res.headersSent) return;

        if (!currentPassword) {
          return res.status(400).json({ error: 'Current password is required to change password' });
        }
        const pwDoc = user.trackId ? await M.Password.findOne({ trackId: user.trackId }).lean() : null;
        const currentHash = pwDoc?.hash || roleDoc.password;
        const match = currentHash ? await bcrypt.compare(currentPassword, currentHash) : false;
        if (!match) return res.status(401).json({ error: 'Current password incorrect' });

        const secSettings = await M.Settings.findOne({ key: 'security' });
        const requireStrong = secSettings?.value?.requireStrongPassword !== false;
        const validation = validatePassword(password, requireStrong, roleDoc.username || user.username);
        if (!validation.isValid) {
          return res.status(400).json({ error: validation.error });
        }

        const history = (pwDoc?.passwordHistory?.length ? pwDoc.passwordHistory : roleDoc.passwordHistory) || [];
        for (const prev of history.slice(-5)) {
          const prevMatch = await bcrypt.compare(password, prev.hash);
          if (prevMatch) {
            return res.status(400).json({ error: "Cannot reuse any of the user's last 5 passwords." });
          }
        }

        await setPassword(roleDoc, password, {
          mustChangePassword: false,
          saveRoleDoc: false,
          terminateSessions: false,
          migratedFrom: user.role
        });
        passwordChanged = true;
      }

      await roleDoc.save();
    } else {
      // ── Administrative edit branch ──
      // Caller must possess page permission for control/usergrid
      const pageGuard = requirePage('control', 'edit', { tab: 'usergrid' });
      let guardError = null;
      await new Promise((resolve) => {
        pageGuard(req, res, (err) => {
          if (err) guardError = err;
          resolve();
        });
      });
      if (guardError) return res.status(500).json({ error: guardError.message });
      if (res.headersSent) return;

      // Scope check: caller must have scope over target's department
      const targetDept = roleDoc.deptId || roleDoc.department || user.department;
      if (!assertInScope(req, targetDept)) {
        return res.status(403).json({ error: 'Access denied: user is outside your department scope' });
      }

      // Tier check: caller cannot edit an admin/elevated user unless canGrant passes
      if (isTargetAdminTier(roleDoc, user)) {
        if (!canGrant(req.user, user.trackId || user._id)) {
          return res.status(403).json({ error: 'Access denied: cannot edit user in this tier' });
        }
      }

      // Scope check on target department reassignment
      const newDept = req.body.deptId || req.body.department;
      if (newDept && !assertInScope(req, newDept)) {
        return res.status(403).json({ error: 'Access denied: target department is outside your department scope' });
      }

      const {
        name, fullName, firstName, lastName, username, email, status, active,
        department, deptId, deptCode, designation, employeeNo,
        registerNo, className, class: userClass, classId, courseType, branch, admissionYear, academicYear, batchTrackId, batch, isRep,
        isAdmin: userIsAdmin, defaultAttendanceStatus, specials, mustChangePassword,
        password, residency, gender, admissionType
      } = req.body;

      // Update username on shadow user if changed
      if (username && username.trim().toLowerCase() !== user.username) {
        const newUsername = username.trim().toLowerCase();
        const RESERVED_USERNAMES = ['admin', 'administrator', 'system', 'root', 'sudo', 'superuser'];
        if (RESERVED_USERNAMES.includes(newUsername)) {
          return res.status(400).json({ error: `Username '${newUsername}' is reserved by the system.` });
        }
        if (newUsername.startsWith('sb-') || newUsername.startsWith('tr-')) {
          return res.status(400).json({ error: "Username prefixes 'SB-' and 'TR-' are reserved for smart board device IDs" });
        }
        const existingUser = await M.User.findOne({ username: newUsername, _id: { $ne: user._id } });
        if (existingUser) {
          return res.status(400).json({ error: 'Username already taken' });
        }
        user.username = newUsername;
      }

      // Update shadow user status with last-admin guard
      previousStatus = user.status;
      targetStatus = status !== undefined ? status : (active !== undefined ? (active ? 'active' : 'inactive') : user.status);
      if (targetStatus !== 'active' && user.status === 'active') {
        const check = await assertNotLastSudoAdmin(user.trackId || user.username || user._id);
        if (!check.allowed) {
          return res.status(403).json({ error: check.error });
        }
      }
      user.status = targetStatus;
      if (targetStatus === 'active') {
        user.failedLogins = 0;
        user.lockedUntil = null;
        if (user.trackId) {
          await M.LoginHistory.updateOne(
            { trackId: user.trackId },
            { $set: { failedLogins: 0, lockedUntil: null } }
          ).catch(() => {});
        }
      }

      await user.save();
      invalidateUserStatusCache(user.trackId);

      // Sync active teachers count if status changed
      if (user.role === 'teacher' && previousStatus !== targetStatus) {
        if (previousStatus !== 'active' && targetStatus === 'active') {
          await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', 1)).catch(() => {});
        } else if (previousStatus === 'active' && targetStatus !== 'active') {
          await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', -1)).catch(() => {});
        }
      }

      // Update corresponding role model
      if (fullName !== undefined || name !== undefined) roleDoc.fullName = (fullName || name).trim();
      if (firstName !== undefined) roleDoc.firstName = firstName.trim();
      if (lastName !== undefined) roleDoc.lastName = lastName ? lastName.trim() : null;
      if (email !== undefined) roleDoc.email = email.trim().toLowerCase();
      if (username && username.trim().toLowerCase() !== roleDoc.username) {
        roleDoc.username = username.trim().toLowerCase();
        if (user.trackId) {
          await syncPasswordUsername(user.trackId, roleDoc.username);
        }
      }
      if (department !== undefined) roleDoc.department = department.trim();
      if (deptId !== undefined) roleDoc.deptId = deptId || null;
      if (deptCode !== undefined) roleDoc.deptCode = deptCode.trim().toUpperCase();
      if (mustChangePassword !== undefined) roleDoc.mustChangePassword = !!mustChangePassword;
      if (status !== undefined || active !== undefined) roleDoc.active = (targetStatus !== 'inactive');

      // Update role-specific fields
      if (user.role === 'teacher') {
        if (designation !== undefined) roleDoc.designation = designation.trim();
        if (employeeNo !== undefined) roleDoc.employeeNo = employeeNo.trim();

        // Privilege updates (userIsAdmin, specials, pageRights)
        if (userIsAdmin !== undefined || specials !== undefined || req.body.pageRights !== undefined) {
          let candidateSpecials = specials !== undefined && Array.isArray(specials) ? specials : (roleDoc.specials || []);
          let candidatePageRights = req.body.pageRights !== undefined ? req.body.pageRights : (roleDoc.pageRights || []);

          if (userIsAdmin !== undefined) {
            if (userIsAdmin) {
              if (!candidateSpecials.some(s => s && s.option === 'isAdmin')) {
                candidateSpecials = [...candidateSpecials, { option: 'isAdmin', value: true, key: '' }];
              }
            } else {
              candidateSpecials = candidateSpecials.filter(s => s && s.option !== 'isAdmin');
            }
          }

          const sanitized = sanitizeTeacherPrivileges(req.user, roleDoc, candidateSpecials, candidatePageRights);

          // Last Sudo Admin check if demoting
          const willRemainSudo = isSudoAdmin({ specials: sanitized.specials, pageRights: sanitized.pageRights });
          const willBeActive = user.status === 'active';
          if (!willRemainSudo || !willBeActive) {
            const check = await assertNotLastSudoAdmin(roleDoc.trackId || roleDoc._id);
            if (!check.allowed) {
              return res.status(403).json({ error: check.error });
            }
          }

          roleDoc.specials = sanitized.specials;
          roleDoc.pageRights = sanitized.pageRights;
          roleDoc.accessVersion = (roleDoc.accessVersion || 0) + 1;
        }
        if (defaultAttendanceStatus !== undefined) {
          if (!roleDoc.preferences) roleDoc.preferences = {};
          roleDoc.preferences.defaultAttendanceStatus = defaultAttendanceStatus;
        }
      } else if (user.role === 'student') {
        if (registerNo !== undefined) roleDoc.registerNo = registerNo.trim();
        if (className !== undefined || userClass !== undefined) roleDoc.class = (className || userClass || '').trim();
        if (classId !== undefined) roleDoc.classId = classId || null;
        if (courseType !== undefined) roleDoc.courseType = courseType;
        if (branch !== undefined) roleDoc.branch = branch;
        if (admissionYear !== undefined) roleDoc.admissionYear = normalizeYearRange(admissionYear);
        if (batch !== undefined) roleDoc.batch = normalizeYearRange(batch);
        if (batchTrackId !== undefined || batch !== undefined) {
          roleDoc.batchTrackId = toBatchTrackId(roleDoc.batch || batch || batchTrackId) || (batchTrackId || '').trim();
        }
        if (isRep !== undefined) roleDoc.isRep = !!isRep;
        if (gender !== undefined) {
          roleDoc.gender = String(gender).toLowerCase() === 'female' ? 'Female' : 'Male';
        }
        if (residency !== undefined) {
          roleDoc.residency = (String(residency).toLowerCase().includes('hostel')) ? 'hostel' : 'dayscholar';
        }
        if (admissionType !== undefined) {
          roleDoc.admissionType = (String(admissionType).toLowerCase().includes('lateral')) ? 'Lateral Entry' : 'Regular';
        }
      }

      // Admin password reset
      if (password && password.trim()) {
        const secSettings = await M.Settings.findOne({ key: 'security' });
        const requireStrong = secSettings?.value?.requireStrongPassword !== false;
        const validation = validatePassword(password, requireStrong);
        if (!validation.isValid) {
          return res.status(400).json({ error: validation.error });
        }

        const pwDoc = user.trackId ? await M.Password.findOne({ trackId: user.trackId }).lean() : null;
        const history = (pwDoc?.passwordHistory?.length ? pwDoc.passwordHistory : roleDoc.passwordHistory) || [];
        for (const prev of history.slice(-5)) {
          const prevMatch = await bcrypt.compare(password, prev.hash);
          if (prevMatch) {
            return res.status(400).json({ error: "Cannot reuse any of the user's last 5 passwords." });
          }
        }

        await setPassword(roleDoc, password, {
          mustChangePassword: mustChangePassword !== undefined ? !!mustChangePassword : true,
          saveRoleDoc: false,
          terminateSessions: false,
          migratedFrom: user.role
        });
        passwordChanged = true;
      }

      await roleDoc.save();
    }

    // Invalidate sessions on password change or deactivation
    if (passwordChanged || targetStatus !== 'active') {
      const logoutReason = targetStatus !== 'active' ? 'account_deactivated' : (isSelf ? 'password_change' : 'admin_reset');
      invalidateUserStatusCache(user.trackId);
      await terminateUserSessions(user.trackId, logoutReason, {
        excludeSessionId: (isSelf && targetStatus === 'active') ? req.user.sessionId : null,
        userId: user._id
      });
    } else if (targetStatus === 'active') {
      invalidateUserStatusCache(user.trackId);
    }

    const customReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const isStatusTransition = !isSelf && previousStatus !== targetStatus;
    let auditAction = isSelf ? 'Profile Updated' : 'User Updated';
    let auditDetails = isSelf ? `User self-updated profile: ${user.username}` : `Updated user: ${user.username} (${user.role})`;
    let auditCategory = 'data';
    let auditSeverity = 'info';

    if (isStatusTransition) {
      if (targetStatus === 'restricted' || targetStatus === 'suspended') {
        auditAction = 'Account Restricted';
        auditDetails = `Restricted account for user: ${user.username}${customReason ? ' · ' + customReason : ''}`;
        auditCategory = 'security';
        auditSeverity = 'warning';
      } else if (['restricted', 'locked', 'suspended'].includes(previousStatus) && targetStatus === 'active') {
        auditAction = previousStatus === 'restricted' ? 'Account Unrestricted' : 'Account Unlocked';
        auditDetails = `${previousStatus === 'restricted' ? 'Unrestricted' : 'Unlocked'} account for user: ${user.username}${customReason ? ' · ' + customReason : ''}`;
        auditCategory = 'security';
        auditSeverity = 'info';
      }
    }

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      auditAction,
      auditDetails,
      auditCategory,
      auditSeverity,
      req.ip,
      req.user.sessionId,
      {
        module: isSelf ? 'profile' : 'admin',
        subType: isStatusTransition ? 'status-change' : (isSelf ? 'self-update' : 'entry-update'),
        trackId: req.user.trackId,
        targetTrackId: user.trackId || '',
        targetUsername: user.username,
        targetName: roleDoc?.fullName || user.username,
        targetRole: user.role,
        reason: customReason || (isStatusTransition ? `${previousStatus} → ${targetStatus}` : ''),
        changes: isStatusTransition ? { before: { status: previousStatus }, after: { status: targetStatus } } : undefined
      }
    );

    res.json({ success: true, message: isSelf ? 'Profile updated successfully' : 'User updated successfully' });
  } catch (err) {
    return next(err);
  }
}));

// POST /api/users/:id/reset-password - Admin reset user password
router.post('/:id/reset-password', authMiddleware, requirePage('control', 'edit', { tab: 'usergrid' }), validate(S['POST /:id/reset-password']), asyncHandler(async (req, res, next) => {
  try {
    const { newPassword, requireChangeOnLogin } = req.body;
    if (!newPassword || newPassword.trim().length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    }

    const secSettings = await M.Settings.findOne({ key: 'security' });
    const requireStrong = secSettings?.value?.requireStrongPassword !== false;
    const validation = validatePassword(newPassword, requireStrong);
    if (!validation.isValid) {
      return res.status(400).json({ error: validation.error });
    }

    const user = await M.User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const model = getRoleModel(user.role);
    if (!model || !user.trackId) {
      return res.status(400).json({ error: 'Cannot find role profile for user' });
    }

    const roleDoc = await model.findOne({ trackId: user.trackId }).select('+password +passwordHistory');
    if (!roleDoc) return res.status(404).json({ error: 'Role document not found' });

    // Scope check: caller must have scope over target's department
    const targetDept = roleDoc.deptId || roleDoc.department || user.department;
    if (!assertInScope(req, targetDept)) {
      return res.status(403).json({ error: 'Access denied: user is outside your department scope' });
    }

    // Tier check: caller cannot reset password of an admin/elevated user unless canGrant passes
    if (isTargetAdminTier(roleDoc, user) && !canGrant(req.user, user.trackId || user._id)) {
      return res.status(403).json({ error: 'Access denied: cannot reset password for user in this tier' });
    }

    // Validate against last 5 passwords
    const pwDoc = user.trackId ? await M.Password.findOne({ trackId: user.trackId }).lean() : null;
    const history = (pwDoc?.passwordHistory?.length ? pwDoc.passwordHistory : roleDoc.passwordHistory) || [];
    for (const prev of history.slice(-5)) {
      const prevMatch = await bcrypt.compare(newPassword, prev.hash);
      if (prevMatch) {
        return res.status(400).json({ error: 'Cannot reuse any of the user\'s last 5 passwords.' });
      }
    }

    await setPassword(roleDoc, newPassword, {
      mustChangePassword: requireChangeOnLogin !== false,
      terminateSessions: false,
      migratedFrom: user.role
    });

    // Reset lockout state (lift temporary brute-force/location lock; preserve admin restrictions/suspensions/inactive)
    const previousStatus = user.status;
    const unlockedFromLock = previousStatus === 'locked';
    if (unlockedFromLock) {
      user.status = 'active';
    }
    user.failedLogins = 0;
    user.lockedUntil = null;
    await user.save();
    invalidateUserStatusCache(user.trackId);
    if (unlockedFromLock && user.role === 'teacher') {
      await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', 1)).catch(() => {});
    }
    await M.LoginHistory.updateOne(
      { trackId: user.trackId },
      { $set: { failedLogins: 0, lockedUntil: null } }
    );

    // Invalidate all active sessions in LoginSession and LoginHistory to force re-login
    await terminateUserSessions(user.trackId, 'admin_reset', { userId: user._id });

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Password Reset by Admin',
      `Reset password for user: ${user.username}`,
      'security',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'admin', subType: 'security', trackId: req.user.trackId }
    );

    if (unlockedFromLock) {
      await logAction(
        req.user.trackId || req.user._id,
        req.user.name,
        req.user.role,
        'Account Unlocked',
        `Unlocked account for user: ${user.username} · Unlocked via admin password reset`,
        'security',
        'info',
        req.ip,
        req.user.sessionId,
        {
          module: 'admin',
          subType: 'security',
          trackId: req.user.trackId,
          targetTrackId: user.trackId || '',
          targetUsername: user.username,
          targetName: roleDoc?.fullName || user.username,
          targetRole: user.role,
          reason: 'Unlocked via admin password reset',
          changes: { before: { status: 'locked' }, after: { status: 'active' } }
        }
      );
    }

    res.json({ success: true, message: `Password reset successfully for ${user.username}.` });
  } catch (err) {
    return next(err);
  }
}));

// POST /api/users/:id/unlock - Unlock locked user account
router.post('/:id/unlock', authMiddleware, requirePage('control', 'edit', { tab: 'usergrid' }), validate(S['POST /:id/unlock']), asyncHandler(async (req, res, next) => {
  try {
    const user = await M.User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const isSelf = Boolean(
      (req.user?._id && String(req.user._id) === String(user._id)) ||
      (req.user?.trackId && user.trackId && String(req.user.trackId).trim() === String(user.trackId).trim())
    );
    if (isSelf) {
      return res.status(403).json({ error: 'Access denied: cannot unlock your own account' });
    }

    const model = getRoleModel(user.role);
    const roleDoc = (model && user.trackId) ? await model.findOne({ trackId: user.trackId }).lean() : null;
    const targetDept = roleDoc?.deptId || roleDoc?.department || user.department;
    if (!assertInScope(req, targetDept)) {
      return res.status(403).json({ error: 'Access denied: user is outside your department scope' });
    }
    if (isTargetAdminTier(roleDoc, user) && !canGrant(req.user, user.trackId || user._id)) {
      return res.status(403).json({ error: 'Access denied: cannot unlock user in this tier' });
    }

    const previousStatus = user.status;
    user.status = 'active';
    user.failedLogins = 0;
    user.lockedUntil = null;
    await user.save();
    invalidateUserStatusCache(user.trackId);
    if (user.role === 'teacher' && previousStatus !== 'active') {
      await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', 1)).catch(() => {});
    }

    if (user.trackId) {
      await M.LoginHistory.updateOne(
        { trackId: user.trackId },
        { $set: { failedLogins: 0, lockedUntil: null } },
        { upsert: true }
      );
    }

    const unlockReason = (typeof req.body?.reason === 'string' && req.body.reason.trim())
      ? req.body.reason.trim()
      : (previousStatus === 'restricted' ? 'Restriction lifted by administrator in Control Panel' : 'Unlocked by administrator in Control Panel');
    const unlockAction = previousStatus === 'restricted' ? 'Account Unrestricted' : 'Account Unlocked';

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      unlockAction,
      `${previousStatus === 'restricted' ? 'Unrestricted' : 'Unlocked'} account for user: ${user.username} · ${unlockReason}`,
      'security',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'admin',
        subType: 'action',
        trackId: req.user.trackId,
        targetTrackId: user.trackId || '',
        targetUsername: user.username,
        targetName: roleDoc?.fullName || user.username,
        targetRole: user.role,
        reason: unlockReason,
        changes: { before: { status: previousStatus }, after: { status: 'active' } }
      }
    );

    res.json({ success: true, message: `Account for ${user.username} unlocked successfully.` });
  } catch (err) {
    return next(err);
  }
}));

// POST /api/users/bulk-action - Batch action on multiple users
router.post('/bulk-action', authMiddleware, requirePage('control', 'edit', { tab: 'usergrid' }), validate(S['POST /bulk-action']), asyncHandler(async (req, res, next) => {
  try {
    const { userIds, action } = req.body;
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ error: 'No user IDs provided' });
    }

    const validActions = ['activate', 'deactivate', 'restrict', 'unlock', 'delete'];
    if (!validActions.includes(action)) {
      return res.status(400).json({ error: `Invalid action. Must be one of: ${validActions.join(', ')}` });
    }

    if (action === 'delete') {
      const deleteGuard = requirePage('control', 'delete', { tab: 'usergrid' });
      let guardError = null;
      await new Promise((resolve) => {
        deleteGuard(req, res, (err) => {
          if (err) guardError = err;
          resolve();
        });
      });
      if (guardError) return res.status(500).json({ error: guardError.message });
      if (res.headersSent) return;
    }

    const users = await M.User.find({ _id: { $in: userIds } });
    const trackIds = users.map(u => u.trackId).filter(Boolean);

    // Refuse acting on yourself
    const hitsSelf = users.some(u =>
      (req.user?._id && String(req.user._id) === String(u._id)) ||
      (req.user?.trackId && u.trackId && String(req.user.trackId).trim() === String(u.trackId).trim())
    );
    if (hitsSelf) {
      return res.status(403).json({ error: 'Access denied: cannot include your own account in a bulk action' });
    }

    // Scope and tier checks for EVERY target
    const teacherTIds = users.filter(u => u.role === 'teacher' && u.trackId).map(u => u.trackId);
    const studentTIds = users.filter(u => u.role === 'student' && u.trackId).map(u => u.trackId);
    const [bulkTeachers, bulkStudents] = await Promise.all([
      teacherTIds.length ? M.Teacher.find({ trackId: { $in: teacherTIds } }).lean() : [],
      studentTIds.length ? M.Student.find({ trackId: { $in: studentTIds } }).lean() : []
    ]);
    const bulkTMap = new Map(bulkTeachers.map(t => [t.trackId, t]));
    const bulkSMap = new Map(bulkStudents.map(s => [s.trackId, s]));

    for (const u of users) {
      const rDoc = u.role === 'teacher' ? bulkTMap.get(u.trackId) : (u.role === 'student' ? bulkSMap.get(u.trackId) : null);
      const targetDept = rDoc?.deptId || rDoc?.department || u.department;
      if (!assertInScope(req, targetDept)) {
        return res.status(403).json({ error: `Access denied: user '${u.username}' is outside your department scope` });
      }
      if (isTargetAdminTier(rDoc, u) && !canGrant(req.user, u.trackId || u._id)) {
        return res.status(403).json({ error: `Access denied: cannot perform '${action}' on user '${u.username}' in this tier` });
      }
    }

    if (action === 'deactivate' || action === 'delete' || action === 'restrict') {
      const targetIds = [
        ...trackIds,
        ...users.map(u => u.username).filter(Boolean),
        ...users.map(u => String(u._id))
      ];
      const check = await assertNotLastSudoAdmin(targetIds);
      if (!check.allowed) {
        return res.status(403).json({ error: check.error });
      }
    }

    let affectedCount = 0;

    if (action === 'activate') {
      const teacherCount = users.filter(u => u.role === 'teacher' && u.status !== 'active').length;
      await M.User.updateMany({ _id: { $in: userIds } }, { $set: { status: 'active', failedLogins: 0, lockedUntil: null } });
      await Promise.all([
        teacherTIds.length ? M.Teacher.updateMany({ trackId: { $in: teacherTIds } }, { $set: { active: true } }).catch(() => {}) : null,
        studentTIds.length ? M.Student.updateMany({ trackId: { $in: studentTIds } }, { $set: { active: true } }).catch(() => {}) : null
      ]);
      trackIds.forEach(invalidateUserStatusCache);
      if (trackIds.length) {
        await M.LoginHistory.updateMany({ trackId: { $in: trackIds } }, { $set: { failedLogins: 0, lockedUntil: null } });
      }
      if (teacherCount > 0) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', teacherCount)).catch(() => {});
      }
      affectedCount = users.length;
    } else if (action === 'deactivate') {
      const teacherCount = users.filter(u => u.role === 'teacher' && u.status === 'active').length;
      await M.User.updateMany({ _id: { $in: userIds } }, { $set: { status: 'inactive', online: false } });
      await Promise.all([
        teacherTIds.length ? M.Teacher.updateMany({ trackId: { $in: teacherTIds } }, { $set: { active: false } }).catch(() => {}) : null,
        studentTIds.length ? M.Student.updateMany({ trackId: { $in: studentTIds } }, { $set: { active: false } }).catch(() => {}) : null
      ]);
      trackIds.forEach(invalidateUserStatusCache);
      if (trackIds.length) {
        await Promise.all([
          M.LoginSession.updateMany(
            { trackId: { $in: trackIds }, active: true },
            { $set: { active: false, logoutAt: new Date(), logoutMethod: 'admin_reset' } }
          ).catch(() => {}),
          M.LoginHistory.updateMany(
            { trackId: { $in: trackIds } },
            {
              $set: {
                'history.$[elem].active': false,
                'history.$[elem].current': 'Logged Out',
                'history.$[elem].logoutTime': new Date(),
                'history.$[elem].logoutMethod': 'admin_reset'
              }
            },
            { arrayFilters: [{ 'elem.active': true }] }
          ).catch(() => {})
        ]);
      }
      await M.ActiveSession.deleteMany({ userId: { $in: userIds } }).catch(() => {});
      if (teacherCount > 0) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', -teacherCount)).catch(() => {});
      }
      affectedCount = users.length;
    } else if (action === 'restrict') {
      const teacherCount = users.filter(u => u.role === 'teacher' && u.status === 'active').length;
      await M.User.updateMany({ _id: { $in: userIds } }, { $set: { status: 'restricted', online: false } });
      trackIds.forEach(invalidateUserStatusCache);
      const now = new Date();
      if (trackIds.length) {
        await Promise.all([
          M.LoginSession.updateMany(
            { trackId: { $in: trackIds }, active: true },
            { $set: { active: false, logoutAt: now, logoutMethod: 'forced' } }
          ).catch(() => {}),
          M.LoginHistory.updateMany(
            { trackId: { $in: trackIds } },
            {
              $set: {
                'history.$[elem].active': false,
                'history.$[elem].current': 'Logged Out',
                'history.$[elem].logoutTime': now,
                'history.$[elem].logoutMethod': 'forced'
              }
            },
            { arrayFilters: [{ 'elem.active': true }] }
          ).catch(() => {})
        ]);
      }
      await M.ActiveSession.deleteMany({ userId: { $in: userIds } }).catch(() => {});
      if (M.DeviceSession) {
        await M.DeviceSession.updateMany(
          { userId: { $in: userIds }, active: true },
          { $set: { active: false, revokedAt: now } }
        ).catch(() => {});
      }
      if (teacherCount > 0) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', -teacherCount)).catch(() => {});
      }
      affectedCount = users.length;
    } else if (action === 'unlock') {
      const teacherCount = users.filter(u => u.role === 'teacher' && u.status !== 'active').length;
      await M.User.updateMany({ _id: { $in: userIds } }, { $set: { status: 'active', failedLogins: 0, lockedUntil: null } });
      await Promise.all([
        teacherTIds.length ? M.Teacher.updateMany({ trackId: { $in: teacherTIds } }, { $set: { active: true } }).catch(() => {}) : null,
        studentTIds.length ? M.Student.updateMany({ trackId: { $in: studentTIds } }, { $set: { active: true } }).catch(() => {}) : null
      ]);
      trackIds.forEach(invalidateUserStatusCache);
      if (trackIds.length) {
        await M.LoginHistory.updateMany({ trackId: { $in: trackIds } }, { $set: { failedLogins: 0, lockedUntil: null } });
      }
      if (teacherCount > 0) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', teacherCount)).catch(() => {});
      }
      affectedCount = users.length;
    } else if (action === 'delete') {
      const teacherUsers = users.filter(u => u.role === 'teacher');
      const activeTeacherCount = teacherUsers.filter(u => u.status === 'active').length;

      // Soft-delete with UndoLog snapshot
      for (const u of users) {
        const model = getRoleModel(u.role);
        const roleDoc = (model && u.trackId) ? await model.findOne({ trackId: u.trackId }).lean() : null;

        await M.UndoLog.create({
          collectionName: 'users',
          action: 'delete',
          label: `User ${u.username} (${u.role})`,
          snapshot: { user: u.toObject(), roleDoc },
          deletedBy: req.user.username || 'admin',
          expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
        }).catch(() => {});
      }

      await M.User.updateMany({ _id: { $in: userIds } }, { $set: { status: 'inactive', online: false } });
      await Promise.all([
        teacherTIds.length ? M.Teacher.updateMany({ trackId: { $in: teacherTIds } }, { $set: { active: false } }).catch(() => {}) : null,
        studentTIds.length ? M.Student.updateMany({ trackId: { $in: studentTIds } }, { $set: { active: false } }).catch(() => {}) : null
      ]);
      trackIds.forEach(invalidateUserStatusCache);
      if (trackIds.length) {
        await Promise.all([
          M.LoginSession.updateMany(
            { trackId: { $in: trackIds }, active: true },
            { $set: { active: false, logoutAt: new Date(), logoutMethod: 'admin_reset' } }
          ).catch(() => {}),
          M.LoginHistory.updateMany(
            { trackId: { $in: trackIds } },
            {
              $set: {
                'history.$[elem].active': false,
                'history.$[elem].current': 'Logged Out',
                'history.$[elem].logoutTime': new Date(),
                'history.$[elem].logoutMethod': 'admin_reset'
              }
            },
            { arrayFilters: [{ 'elem.active': true }] }
          ).catch(() => {})
        ]);
      }
      await M.ActiveSession.deleteMany({ userId: { $in: userIds } }).catch(() => {});

      if (activeTeacherCount > 0) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', -activeTeacherCount)).catch(() => {});
      }
      affectedCount = users.length;
    }

    const bulkReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (action === 'restrict') {
      for (const u of users) {
        const prevSt = String(u.status || 'active').toLowerCase();
        if (prevSt === 'restricted') continue;
        const rDoc = u.role === 'teacher' ? bulkTMap.get(u.trackId) : (u.role === 'student' ? bulkSMap.get(u.trackId) : null);
        const reasonText = bulkReason || 'Bulk restricted by administrator';
        await logAction(
          req.user.trackId || req.user._id,
          req.user.name,
          req.user.role,
          'Account Restricted',
          `Restricted account for user: ${u.username} · ${reasonText}`,
          'security',
          'warning',
          req.ip,
          req.user.sessionId,
          {
            module: 'admin',
            subType: 'bulk-action',
            trackId: req.user.trackId,
            targetTrackId: u.trackId || '',
            targetUsername: u.username,
            targetName: rDoc?.fullName || u.username,
            targetRole: u.role,
            reason: reasonText,
            changes: { before: { status: prevSt }, after: { status: 'restricted' } }
          }
        );
      }
    } else if (action === 'activate' || action === 'unlock') {
      const liftedUsers = users.filter(u => ['restricted', 'locked', 'suspended'].includes(String(u.status || '').toLowerCase()));
      for (const u of liftedUsers) {
        const prevSt = String(u.status || '').toLowerCase();
        const rDoc = u.role === 'teacher' ? bulkTMap.get(u.trackId) : (u.role === 'student' ? bulkSMap.get(u.trackId) : null);
        const reasonText = bulkReason || (prevSt === 'restricted' ? 'Bulk restriction lifted by administrator' : 'Bulk unlocked by administrator');
        await logAction(
          req.user.trackId || req.user._id,
          req.user.name,
          req.user.role,
          prevSt === 'restricted' ? 'Account Unrestricted' : 'Account Unlocked',
          `${prevSt === 'restricted' ? 'Unrestricted' : 'Unlocked'} account for user: ${u.username} · ${reasonText}`,
          'security',
          'info',
          req.ip,
          req.user.sessionId,
          {
            module: 'admin',
            subType: 'bulk-action',
            trackId: req.user.trackId,
            targetTrackId: u.trackId || '',
            targetUsername: u.username,
            targetName: rDoc?.fullName || u.username,
            targetRole: u.role,
            reason: reasonText,
            changes: { before: { status: prevSt }, after: { status: 'active' } }
          }
        );
      }
    }

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      `Bulk User ${action.toUpperCase()}`,
      `Action ${action} executed on ${affectedCount} user(s)`,
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'admin', subType: 'bulk-action', trackId: req.user.trackId }
    );

    res.json({ success: true, message: `Successfully performed '${action}' on ${affectedCount} user(s).`, affectedCount });
  } catch (err) {
    return next(err);
  }
}));

// DELETE /api/users/:id - Safe deactivate or delete user with undo log
router.delete('/:id', authMiddleware, requirePage('control', 'delete', { tab: 'usergrid' }), validate(S['DELETE /:id']), asyncHandler(async (req, res, next) => {
  try {
    const user = await M.User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const isSelf = Boolean(
      (req.user?._id && String(req.user._id) === String(user._id)) ||
      (req.user?.trackId && user.trackId && String(req.user.trackId).trim() === String(user.trackId).trim())
    );
    if (isSelf) {
      return res.status(403).json({ error: 'Access denied: cannot delete or deactivate your own account' });
    }

    const model = getRoleModel(user.role);
    const roleDoc = (model && user.trackId) ? await model.findOne({ trackId: user.trackId }).lean() : null;

    const targetDept = roleDoc?.deptId || roleDoc?.department || user.department;
    if (!assertInScope(req, targetDept)) {
      return res.status(403).json({ error: 'Access denied: user is outside your department scope' });
    }
    if (isTargetAdminTier(roleDoc, user) && !canGrant(req.user, user.trackId || user._id)) {
      return res.status(403).json({ error: 'Access denied: cannot delete user in this tier' });
    }

    const check = await assertNotLastSudoAdmin(user.trackId || user.username || user._id);
    if (!check.allowed) {
      return res.status(403).json({ error: check.error });
    }

    // Capture snapshot for undo log recovery
    await M.UndoLog.create({
      collectionName: 'users',
      action: 'delete',
      label: `User ${user.username} (${user.role})`,
      snapshot: { user: user.toObject(), roleDoc },
      deletedBy: req.user.username || 'admin',
      expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    }).catch(() => {});

    const isPermanent = req.query.permanent === 'true' || req.query.permanent === true || req.body?.permanent === true;
    const wasActive = user.status === 'active';
    let deletedRoleCount = 0;

    if (isPermanent) {
      await M.User.deleteOne({ _id: user._id });
      if (model && user.trackId) {
        const delRoleRes = await model.deleteOne({ trackId: user.trackId }).catch(() => null);
        deletedRoleCount = delRoleRes && typeof delRoleRes.deletedCount === 'number'
          ? delRoleRes.deletedCount
          : (delRoleRes ? 1 : 0);
      }
    } else {
      user.status = 'inactive';
      user.online = false;
      await user.save();
      if (model && user.trackId) {
        await model.updateOne({ trackId: user.trackId }, { $set: { active: false } }).catch(() => {});
      }
    }

    if (user.role === 'teacher') {
      if (wasActive) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('activeTeachers', -1)).catch(() => {});
      }
      if (isPermanent && deletedRoleCount > 0) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('teachers', -deletedRoleCount)).catch(() => {});
      }
    } else if (user.role === 'student' && isPermanent && deletedRoleCount > 0) {
      await Promise.resolve(countService.modifyCount && countService.modifyCount('students', -deletedRoleCount)).catch(() => {});
    }

    if (user.trackId) {
      invalidateUserStatusCache(user.trackId);
      await terminateUserSessions(user.trackId, 'account_deactivated', { userId: user._id });
    } else {
      await M.ActiveSession.deleteMany({ userId: user._id }).catch(() => {});
    }

    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      isPermanent ? 'User Permanently Deleted' : 'User Deactivated',
      isPermanent ? `User ${user.username} permanently deleted` : `User ${user.username} deactivated & snapshot stored in Recycle Bin`,
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      { module: 'admin', subType: 'entry-delete', trackId: req.user.trackId }
    );

    res.json({
      success: true,
      deleted: true,
      message: isPermanent ? `User ${user.username} permanently deleted.` : `User ${user.username} deactivated successfully.`
    });
  } catch (err) {
    return next(err);
  }
}));

module.exports = router;