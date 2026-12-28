const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const mongoose = require('mongoose');
const M = require('../models');
const { sendNotice, settle } = require('../services/notify/legacy');
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/substitution.schema');
const { isSudoAdmin } = require('../utils/access');
const { isFacultyLeaveOwner, matchesUserDept } = require('../utils/leaveAuth');
const { logAction } = require('../utils/logAction');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { getFreeTeachers } = require('../utils/freeTeachers');
const { todayInInstitutionTz } = require('../utils/institutionTime');
const { autoSuggestSubstitutes, getLeaveAffectedSlotsWithCandidates, syncAcceptedSubstitutionToMatrices, releaseSubstitutionsFromMatrices, weekdayOfYmd } = require('../services/substitutionSyncService');
const { getTeacherIdentity, resolveTeacherRange } = require('../utils/teacherSchedule');
const { expandPeriodNumbers } = require('../utils/teacherMatch');
const audience = require('../services/notify/audience');

/**
 * GET /api/substitution/free-teachers
 * Search and rank available teachers for a specific date and period
 */
router.get('/free-teachers', authMiddleware, validate(S['GET /free-teachers']), asyncHandler(async (req, res, next) => {
  try {
    if (req.user.role === 'student') {
      return res.status(403).json({ error: 'Faculty or administrative access required' });
    }
    const dateStr = sanitizeToString(req.query.date);
    const periodNumber = Number(req.query.period);
    if (!dateStr || !periodNumber) {
      return res.status(400).json({ error: 'date and period are required' });
    }

    const deptCode = sanitizeToString(req.query.deptCode || req.query.dept);
    const classId = req.query.classId;
    const subjectId = req.query.subjectId;
    const subjectCode = sanitizeToString(req.query.subjectCode);
    const exclude = req.query.exclude ? String(req.query.exclude).split(',').map(s => s.trim()) : [];

    // Always exclude current user if teacher
    if (req.user.trackId && !exclude.includes(req.user.trackId)) {
      exclude.push(req.user.trackId);
    }

    const candidates = await getFreeTeachers({
      dateStr,
      periodNumber,
      deptCode,
      classId,
      subjectId,
      subjectCode,
      excludeTeacherTrackIds: exclude
    });

    res.json({ ok: true, candidates });
  } catch (err) {
    console.error('Free teachers search error:', err);
    return next(err);
  }
}));

/**
 * Strict role helper: Only HOD, Acting HOD, Timetable Coordinator (TTC),
 * Controller, Principal, or Sudo Admin may open the Leave Auto-Substitution Drawer
 * or dispatch substitution requests on behalf of a faculty leave.
 */
async function resolveTtcOrHodAuthority(req) {
  const u = req.user || {};
  const specials = Array.isArray(u.specials) ? u.specials : [];
  const hasSpecialRole = (opt) => specials.some(s => (typeof s === 'string' ? s : s && s.option) === opt);

  const isInstPriv = isSudoAdmin(u) ||
    u.isPrincipal === true || u.role === 'principal' || u.role === 'sudo' ||
    u.isController === true || u.role === 'controller' ||
    hasSpecialRole('isPrincipal') || hasSpecialRole('isController');

  const isHodOrTtc = isInstPriv ||
    u.isHod === true || u.role === 'hod' || hasSpecialRole('isHod') ||
    u.isTimeTableCoordinator === true || hasSpecialRole('isTimeTableCoordinator');

  let isActingHod = false;
  let actingDeptCodes = [];
  if (!isHodOrTtc && u.trackId) {
    const today = await todayInInstitutionTz();
    const actingRoles = await M.ActingRole.find({
      holderTrackId: u.trackId,
      role: 'hod',
      status: { $in: ['active', 'pending'] },
      from: { $lte: today },
      to: { $gte: today }
    }).lean();
    if (actingRoles && actingRoles.length > 0) {
      isActingHod = true;
      actingDeptCodes = actingRoles.map(a => String(a.key || a.deptCode || '').trim().toUpperCase()).filter(Boolean);
    }
  }

  return {
    allowed: isHodOrTtc || isActingHod,
    isInstPriv,
    isActingHod,
    actingDeptCodes,
    actorTag: isActingHod || u.isHod || hasSpecialRole('isHod')
      ? 'hod'
      : ((u.isTimeTableCoordinator || hasSpecialRole('isTimeTableCoordinator')) ? 'ttc' : (u.isPrincipal ? 'principal' : 'admin'))
  };
}

/**
 * GET /api/substitution/auto-suggest
 * TTC / HOD auto-suggest substitute finder for Timetable & Manage X Matrix:
 * Excludes HODs, prioritizes junior role & lower workload, rewards recent leave faculty,
 * and gives +30% preference boost to faculty teaching the affected class.
 */
router.get('/auto-suggest', authMiddleware, validate(S['GET /auto-suggest']), asyncHandler(async (req, res, next) => {
  try {
    const auth = await resolveTtcOrHodAuthority(req);
    if (!auth.allowed) {
      return res.status(403).json({ error: 'Access denied: Timetable Coordinator (TTC) or HOD privilege required' });
    }
    const dateStr = sanitizeToString(req.query.date);
    const periodNumber = Number(req.query.period);
    const classId = req.query.classId || null;
    const deptCode = sanitizeToString(req.query.deptCode || req.user.deptCode || '');
    const exclude = req.query.exclude ? String(req.query.exclude).split(',').map(s => s.trim()).filter(Boolean) : [];
    const candidates = await autoSuggestSubstitutes({
      dateStr,
      periodNumber,
      classId,
      deptCode,
      excludeTeacherTrackIds: exclude
    });
    return res.json({ ok: true, candidates });
  } catch (err) {
    console.error('Auto-suggest substitute error:', err);
    return next(err);
  }
}));

/**
 * GET /api/substitution/leave-plan/:leaveId
 * TTC / HOD Controller endpoint: returns affected production timetable slots for a faculty leave
 * with pre-ranked free, same-department substitute teacher candidates.
 */
router.get('/leave-plan/:leaveId', authMiddleware, validate(S['GET /leave-plan/:leaveId']), asyncHandler(async (req, res, next) => {
  try {
    const auth = await resolveTtcOrHodAuthority(req);
    if (!auth.allowed) {
      return res.status(403).json({ error: 'Access denied: Only HOD or Timetable Coordinator (TTC) can access the Auto-Substitution Planner' });
    }

    const leaveId = req.params.leaveId;
    const leaveReq = await M.TeacherLeaveRequest.findOne({
      $or: [
        { _id: mongoose.isValidObjectId(leaveId) ? leaveId : undefined },
        { requestId: leaveId }
      ].filter(Boolean)
    }).lean();

    if (!leaveReq) {
      return res.status(404).json({ error: 'Faculty leave request not found' });
    }

    if (!auth.isInstPriv) {
      const leaveDeptCode = String(leaveReq.deptCode || '').trim().toUpperCase();
      const deptMatch = matchesUserDept(req.user, leaveReq) || (leaveDeptCode && auth.actingDeptCodes.includes(leaveDeptCode));
      if (!deptMatch) {
        return res.status(403).json({ error: 'Access denied: Leave request belongs to another department' });
      }
    }

    const slots = await getLeaveAffectedSlotsWithCandidates({ leaveReq });

    return res.json({
      ok: true,
      leave: {
        _id: leaveReq._id,
        requestId: leaveReq.requestId || String(leaveReq._id),
        teacherName: leaveReq.teacherName,
        teacherTrackId: leaveReq.teacherTrackId,
        deptCode: leaveReq.deptCode || '',
        deptName: leaveReq.deptName || '',
        leaveType: leaveReq.leaveType || leaveReq.category || 'Leave',
        fromDate: leaveReq.fromDate,
        toDate: leaveReq.toDate,
        coverage: leaveReq.coverage || 'full_day',
        status: leaveReq.status
      },
      slots
    });
  } catch (err) {
    console.error('Leave substitution plan error:', err);
    return next(err);
  }
}));

/**
 * POST /api/substitution/leave-request-batch
 * TTC / HOD Controller endpoint: dispatches substitution REQUESTS (status: 'pending')
 * to the selected substitute teachers. Once the substitute teacher approves/accepts,
 * handleAcceptSubstitution validates the substitution and auto-updates Timetable,
 * Manage X Matrix, each Class Matrix, and both Teachers' Manage Matrices.
 */
router.post('/leave-request-batch', authMiddleware, validate(S['POST /leave-request-batch']), asyncHandler(async (req, res, next) => {
  try {
    const auth = await resolveTtcOrHodAuthority(req);
    if (!auth.allowed) {
      return res.status(403).json({ error: 'Access denied: Only HOD or Timetable Coordinator (TTC) can send substitution requests' });
    }

    const { leaveId, assignments } = req.body;
    const leaveReq = await M.TeacherLeaveRequest.findOne({
      $or: [
        { _id: mongoose.isValidObjectId(leaveId) ? leaveId : undefined },
        { requestId: leaveId }
      ].filter(Boolean)
    });

    if (!leaveReq) {
      return res.status(404).json({ error: 'Faculty leave request not found' });
    }

    const leaveStatusLower = String(leaveReq.status || '').trim().toLowerCase();
    if (['rejected', 'cancelled', 'withdrawn', 'draft'].includes(leaveStatusLower)) {
      return res.status(400).json({ error: `Cannot send substitution requests for a ${leaveReq.status} leave request` });
    }

    if (isFacultyLeaveOwner(req.user, leaveReq)) {
      return res.status(403).json({ error: 'Cannot dispatch controller auto-substitution requests for your own leave' });
    }

    if (!auth.isInstPriv) {
      const leaveDeptCode = String(leaveReq.deptCode || '').trim().toUpperCase();
      const deptMatch = matchesUserDept(req.user, leaveReq) || (leaveDeptCode && auth.actingDeptCodes.includes(leaveDeptCode));
      if (!deptMatch) {
        return res.status(403).json({ error: 'Access denied: Cannot assign substitutes for another department leave request' });
      }
    }

    const actorName = req.user.fullName || req.user.name || 'Coordinator';
    const actorId = req.user.trackId || String(req.user._id);
    const updatedSlots = [];
    const notifyQueue = [];

    for (const item of assignments) {
      const subTeacher = await M.Teacher.findOne({
        $or: [
          { trackId: item.substituteTrackId },
          { _id: mongoose.isValidObjectId(item.substituteTrackId) ? item.substituteTrackId : undefined }
        ].filter(Boolean)
      }).lean();

      if (!subTeacher) {
        return res.status(404).json({ error: `Substitute teacher not found: ${item.substituteTrackId}` });
      }
      if (isFacultyLeaveOwner(subTeacher, leaveReq)) {
        return res.status(400).json({ error: 'Cannot select the teacher on leave as their own substitute' });
      }

      const dateStr = String(item.date).slice(0, 10);
      const pNum = Number(item.periodNumber);
      const dayName = item.day || weekdayOfYmd(dateStr) || 'Monday';

      let slot = null;
      if (item.slotId && leaveReq.substitutions.id) {
        slot = leaveReq.substitutions.id(item.slotId);
      }
      if (!slot) {
        slot = leaveReq.substitutions.find(s =>
          s.date === dateStr && Number(s.periodNumber) === pNum &&
          (!item.classId || !s.classId || String(s.classId) === String(item.classId))
        );
      }

      if (slot) {
        slot.substituteTeacherId = subTeacher._id;
        slot.substituteTeacherTrackId = subTeacher.trackId;
        slot.substituteTeacherName = subTeacher.fullName || subTeacher.name;
        slot.status = 'pending'; // Awaits substitute teacher approval
        slot.assignedBy = auth.actorTag;
        slot.isUnresolved = false;
        slot.rejectionReason = '';
        if (item.classId && mongoose.isValidObjectId(item.classId)) slot.classId = item.classId;
        if (item.className) slot.className = item.className;
        if (item.subjectName) slot.subjectName = item.subjectName;
        if (item.subjectCode) slot.subjectCode = item.subjectCode;
        if (item.hallNo) slot.hallNo = item.hallNo;
        if (item.reason) slot.notes = item.reason.trim();
      } else {
        leaveReq.substitutions.push({
          date: dateStr,
          day: dayName,
          periodNumber: pNum,
          classId: (item.classId && mongoose.isValidObjectId(item.classId)) ? item.classId : undefined,
          className: item.className || '',
          subjectName: item.subjectName || '',
          subjectCode: item.subjectCode || '',
          hallNo: item.hallNo || '',
          substituteTeacherId: subTeacher._id,
          substituteTeacherTrackId: subTeacher.trackId,
          substituteTeacherName: subTeacher.fullName || subTeacher.name,
          status: 'pending', // Awaits substitute teacher approval
          assignedBy: auth.actorTag,
          isUnresolved: false,
          notes: item.reason ? item.reason.trim() : ''
        });
        slot = leaveReq.substitutions[leaveReq.substitutions.length - 1];
      }

      leaveReq.history.push({
        action: 'substitution_requested',
        actorId,
        actorName,
        actorRole: auth.actorTag,
        at: new Date(),
        comment: `Requested ${subTeacher.fullName || subTeacher.name} to cover ${slot.className || 'class'} P${pNum} on ${dateStr} (awaiting teacher approval).`
      });

      updatedSlots.push(slot);
      notifyQueue.push({
        slotId: slot._id,
        toTrackId: subTeacher.trackId,
        toName: subTeacher.fullName || subTeacher.name,
        dateStr,
        pNum,
        className: slot.className || 'Class',
        subjectName: slot.subjectName || ''
      });
    }

    await leaveReq.save();

    // Send notifications to each requested substitute teacher
    for (const n of notifyQueue) {
      await settle({ kind: 'substitution', id: n.slotId, archive: true }); // whoever was asked before
      await sendNotice('sub.requested', {
        type: 'substitution-requested',
        from: actorName,
        fromRole: auth.actorTag,
        toTeacherTrackId: n.toTrackId,
        message: `${actorName} (${auth.actorTag.toUpperCase()}) requested you to cover ${leaveReq.teacherName}'s ${n.className}${n.subjectName ? ' · ' + n.subjectName : ''} (Period ${n.pNum}, ${n.dateStr}). Open Substitutions to approve or decline.`,
        priority: 'High',
        time: new Date()
      }, { reason: 'chosen', subject: { kind: 'substitution', id: n.slotId } }).catch(err => console.warn('[notify] failed', 'substitution-requested', err.name));
    }

    await logAction(
      actorId,
      actorName,
      'controller',
      'Auto-Substitution Requests Dispatched',
      `Sent ${updatedSlots.length} substitution request(s) for ${leaveReq.teacherName} (${leaveReq.fromDate} – ${leaveReq.toDate})`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      {
        leaveRequestId: leaveReq.requestId || leaveReq._id,
        requestedCount: updatedSlots.length
      }
    );

    return res.json({
      ok: true,
      message: `${updatedSlots.length} substitution request(s) sent. Timetable & Manage X Matrix will auto-update once the teacher approves.`,
      requestedCount: updatedSlots.length,
      slots: updatedSlots,
      leaveRequest: leaveReq
    });
  } catch (err) {
    console.error('Batch leave substitution request error:', err);
    return next(err);
  }
}));

/**
 * POST /api/substitution/direct-assign
 * HOD, Acting HOD, Dept TT Coordinator direct assignment of a substitute
 */
router.post('/direct-assign', authMiddleware, validate(S['POST /direct-assign']), asyncHandler(async (req, res, next) => {
  try {
    const { leaveId, slotId, substituteTrackId, reason } = req.body;
    if (!leaveId || !substituteTrackId) {
      return res.status(400).json({ error: 'leaveId and substituteTrackId are required' });
    }

    // Permission check: HOD, Acting HOD, TT Coordinator, Admin
    const specials = Array.isArray(req.user.specials) ? req.user.specials : [];
    const isHodOrAdmin = isSudoAdmin(req.user) ||
      req.user.isHod === true ||
      req.user.isTimeTableCoordinator === true ||
      specials.some(s => ['isHod', 'isPrincipal', 'isTimeTableCoordinator'].includes(s.option));

    // Also check Acting HOD
    let isActingHod = false;
    let actingDeptCodes = [];
    if (!isHodOrAdmin && req.user.trackId) {
      const today = await todayInInstitutionTz();
      const actingRoles = await M.ActingRole.find({
        holderTrackId: req.user.trackId,
        role: 'hod',
        status: { $in: ['active', 'pending'] },
        from: { $lte: today },
        to: { $gte: today }
      }).lean();
      if (actingRoles && actingRoles.length > 0) {
        isActingHod = true;
        actingDeptCodes = actingRoles.map(a => String(a.key || a.deptCode || '').trim().toUpperCase()).filter(Boolean);
      }
    }

    if (!isHodOrAdmin && !isActingHod) {
      return res.status(403).json({ error: 'HOD, Timetable Coordinator, or Admin privilege required' });
    }

    const leaveReq = await M.TeacherLeaveRequest.findOne({
      $or: [
        { _id: mongoose.isValidObjectId(leaveId) ? leaveId : undefined },
        { requestId: leaveId }
      ].filter(Boolean)
    });

    if (!leaveReq) {
      return res.status(404).json({ error: 'Faculty leave request not found' });
    }

    // B9: Reject direct-assign on rejected/cancelled/withdrawn/draft leaves, own leave, or cross-department leave
    const leaveStatusLower = String(leaveReq.status || '').trim().toLowerCase();
    if (['rejected', 'cancelled', 'withdrawn', 'draft'].includes(leaveStatusLower)) {
      return res.status(400).json({ error: `Cannot assign substitute for a ${leaveReq.status} leave request` });
    }

    if (isFacultyLeaveOwner(req.user, leaveReq)) {
      return res.status(403).json({ error: 'Cannot assign substitutes for your own leave request' });
    }

    const isInstPriv = isSudoAdmin(req.user) || req.user.isPrincipal === true || req.user.role === 'principal' || req.user.role === 'sudo';
    if (!isInstPriv) {
      const leaveDeptCode = String(leaveReq.deptCode || '').trim().toUpperCase();
      const deptMatch = matchesUserDept(req.user, leaveReq) || (leaveDeptCode && actingDeptCodes.includes(leaveDeptCode));
      if (!deptMatch) {
        return res.status(403).json({ error: 'Access denied: Cannot direct-assign substitute for another department leave request' });
      }
    }

    const subTeacher = await M.Teacher.findOne({
      $or: [
        { trackId: substituteTrackId },
        { _id: mongoose.isValidObjectId(substituteTrackId) ? substituteTrackId : undefined }
      ].filter(Boolean)
    }).lean();

    if (!subTeacher) {
      return res.status(404).json({ error: 'Substitute teacher not found' });
    }

    if (
      (req.user.trackId && subTeacher.trackId && subTeacher.trackId === req.user.trackId) ||
      (req.user._id && subTeacher._id && String(subTeacher._id) === String(req.user._id)) ||
      isFacultyLeaveOwner(subTeacher, leaveReq)
    ) {
      return res.status(403).json({ error: 'Cannot self-assign yourself or the requesting teacher as substitute' });
    }

    // Find target substitution slot
    let slot = null;
    if (slotId) {
      slot = leaveReq.substitutions.id ? leaveReq.substitutions.id(slotId) : null;
      if (!slot) {
        slot = leaveReq.substitutions.find(s => String(s._id) === String(slotId));
      }
    }
    if (!slot && req.body.periodNumber && req.body.date) {
      slot = leaveReq.substitutions.find(s =>
        s.date === req.body.date && Number(s.periodNumber) === Number(req.body.periodNumber)
      );
    }
    if (!slot && leaveReq.substitutions.length === 1) {
      slot = leaveReq.substitutions[0];
    }

    if (!slot) {
      return res.status(404).json({ error: 'Substitution slot not found in leave request' });
    }

    // Direct assignment sets status to accepted (tentative, awaiting Principal final approval per LD9)
    slot.substituteTeacherId = subTeacher._id;
    slot.substituteTeacherTrackId = subTeacher.trackId;
    slot.substituteTeacherName = subTeacher.fullName || subTeacher.name;
    slot.status = 'accepted';
    slot.assignedBy = isActingHod || req.user.isHod ? 'hod' : (req.user.isTimeTableCoordinator ? 'ttc' : 'admin');
    slot.isUnresolved = false;
    slot.rejectionReason = '';
    if (reason) slot.notes = reason.trim();

    leaveReq.history.push({
      action: 'substitute_direct_assigned',
      actorId: req.user.trackId || String(req.user._id),
      actorName: req.user.fullName || req.user.name,
      actorRole: isActingHod ? 'acting_hod' : (req.user.isHod ? 'hod' : 'admin'),
      at: new Date(),
      comment: `Directly assigned ${subTeacher.fullName || subTeacher.name} to Period ${slot.periodNumber} on ${slot.date}. ${reason || ''}`.trim()
    });

    await leaveReq.save();

    await settle({ kind: 'substitution', id: slot._id, archive: true }); // whoever was asked before

    // Notify substitute teacher
    await sendNotice('sub.assigned', {
      type: 'substitution-assigned',
      from: req.user.fullName || req.user.name,
      fromRole: 'hod',
      toTeacherTrackId: subTeacher.trackId,
      message: `You have been assigned as substitute for ${leaveReq.teacherName} (Period ${slot.periodNumber}, ${slot.date}) by HOD.`,
      priority: 'Normal',
      time: new Date()
    }, { reason: 'chosen' }).catch(err => console.warn('[notify] failed', 'substitution-assigned', err.name));

    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name,
      'controller',
      'Direct Substitute Assigned',
      `Assigned ${subTeacher.fullName || subTeacher.name} for ${leaveReq.teacherName} on ${slot.date} P${slot.periodNumber}`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      {
        leaveRequestId: leaveReq.requestId || leaveReq._id,
        substituteTrackId: subTeacher.trackId,
        date: slot.date,
        period: slot.periodNumber
      }
    );

    res.json({ ok: true, message: 'Substitute assigned successfully', slot, leaveRequest: leaveReq });
  } catch (err) {
    console.error('Direct assign substitution error:', err);
    return next(err);
  }
}));

/** The period being answered. The named one comes first: the same teacher may be asked for several periods of one leave. */
function askedSlot(leaveReq, targetId, req) {
  const subs = leaveReq.substitutions;
  const { date, periodNumber } = req.body;
  return subs.find(s => String(s._id) === String(targetId)) ||
    (date && subs.find(s => s.date === date && Number(s.periodNumber) === Number(periodNumber))) ||
    subs.find(s => s.substituteTeacherTrackId === req.user.trackId);
}

/**
 * POST /api/substitution/:id/accept or POST /api/substitution/accept
 * Substitute faculty accepts requested slot
 */
const handleAcceptSubstitution = asyncHandler(async (req, res, next) => {
  try {
    const targetId = req.params.id || req.body.slotId || req.body.leaveId;
    const leaveId = req.body.leaveId;

    let leaveReq = null;
    let slot = null;

    if (leaveId) {
      leaveReq = await M.TeacherLeaveRequest.findOne({
        $or: [
          { _id: mongoose.isValidObjectId(leaveId) ? leaveId : undefined },
          { requestId: leaveId }
        ].filter(Boolean)
      });
      if (leaveReq) {
        slot = askedSlot(leaveReq, targetId, req);
      }
    }

    if (!slot) {
      // Search across requests with matching substitution subdocument ID
      leaveReq = await M.TeacherLeaveRequest.findOne({
        'substitutions._id': mongoose.isValidObjectId(targetId) ? targetId : undefined
      });
      if (leaveReq) {
        slot = leaveReq.substitutions.id(targetId);
      }
    }

    if (!slot) {
      // Fallback: search by current user's pending substitution
      leaveReq = await M.TeacherLeaveRequest.findOne({
        _id: mongoose.isValidObjectId(targetId) ? targetId : undefined,
        'substitutions.substituteTeacherTrackId': req.user.trackId
      });
      if (leaveReq) {
        slot = leaveReq.substitutions.find(s => s.substituteTeacherTrackId === req.user.trackId);
      }
    }

    if (!leaveReq || !slot) {
      return res.status(404).json({ error: 'Substitution request not found' });
    }

    // Verify authorized user (strictly the designated substitute teacher; B9)
    if (!req.user.trackId || slot.substituteTeacherTrackId !== req.user.trackId) {
      return res.status(403).json({ error: 'Unauthorized: You are not the requested substitute' });
    }
    const acceptLeaveStatus = String(leaveReq.status || '').trim().toLowerCase();
    if (['rejected', 'cancelled', 'withdrawn', 'draft'].includes(acceptLeaveStatus)) {
      return res.status(400).json({ error: `Cannot accept substitution for a ${leaveReq.status} leave request` });
    }

    // BUG-048: Refuse acceptance if the substitute already has a scheduled class or accepted/confirmed cover in that period
    const subDate = String(slot.date || '').slice(0, 10);
    const subPeriod = Number(slot.periodNumber);
    if (subDate && subPeriod > 0) {
      const idn = await getTeacherIdentity(req.user, req.user.trackId);
      if (idn) {
        const subDays = await resolveTeacherRange(idn, subDate, subDate);
        const dayObj = subDays && subDays[0];
        const clashSlot = dayObj && (dayObj.slots || []).find(s => {
          if (s.status !== 'scheduled') return false;
          if (s.role !== 'owner' && s.role !== 'substitute') return false;
          if (s.role === 'substitute' && String(s.classId || '') === String(slot.classId || '') && Number(s.periodNumber) === subPeriod) return false;
          const pList = expandPeriodNumbers(s.periodNumber, s.span, s.periods);
          return pList.includes(subPeriod);
        });
        if (clashSlot) {
          return res.status(409).json({
            error: `Schedule clash: you already have ${clashSlot.className || 'a class'} (${clashSlot.subjectName || 'scheduled'}) on ${subDate} in Period ${subPeriod}.`
          });
        }
      }
      const otherPromise = await M.TeacherLeaveRequest.findOne({
        _id: { $ne: leaveReq._id },
        status: { $nin: ['draft', 'rejected', 'withdrawn', 'cancelled', 'returned', 'Rejected', 'Cancelled', 'Returned'] },
        substitutions: {
          $elemMatch: {
            date: subDate,
            periodNumber: subPeriod,
            status: { $in: ['accepted', 'confirmed'] },
            $or: [
              { substituteTeacherTrackId: req.user.trackId },
              ...(mongoose.isValidObjectId(req.user._id) ? [{ substituteTeacherId: req.user._id }] : [])
            ]
          }
        }
      }).select('requestId teacherName').lean();
      if (otherPromise) {
        return res.status(409).json({
          error: `Schedule clash: you already accepted cover for ${otherPromise.teacherName || 'another teacher'} on ${subDate} in Period ${subPeriod}.`
        });
      }
    }

    slot.status = 'accepted';
    slot.isUnresolved = false;

    leaveReq.history.push({
      action: 'substitution_accepted',
      actorId: req.user.trackId || String(req.user._id),
      actorName: req.user.fullName || req.user.name,
      actorRole: 'teacher',
      at: new Date(),
      comment: `Accepted substitution for Period ${slot.periodNumber} on ${slot.date}.`
    });

    await leaveReq.save();

    // Auto-sync approved substitution to Timetable, Manage X Matrix, Class Matrix & Teacher Manage Matrices
    let matrixSync = { mxmUpdated: false, sessionUpdated: false, cacheInvalidated: false };
    try {
      matrixSync = await syncAcceptedSubstitutionToMatrices({ leaveReq, slot, actor: req.user });
    } catch (syncErr) {
      console.warn('[Substitution] Matrix auto-sync warning:', syncErr && syncErr.message ? syncErr.message : syncErr);
    }

    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Teacher',
      req.user.role || 'teacher',
      'Substitution Accepted',
      `Accepted substitution for ${leaveReq.teacherName} on ${slot.date} P${slot.periodNumber} (MxM synced: ${matrixSync.mxmUpdated ? 'yes' : 'no'})`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      { leaveId: leaveReq._id, slotId: slot._id, date: slot.date, periodNumber: slot.periodNumber, matrixSync }
    );

    await settle({ kind: 'substitution', id: slot._id });

    // Notify requesting teacher
    await sendNotice('sub.accepted', {
      type: 'substitution-accepted',
      from: req.user.fullName || req.user.name,
      fromRole: 'teacher',
      toTeacherTrackId: leaveReq.teacherTrackId,
      message: `${req.user.fullName || req.user.name} ACCEPTED your substitution request for ${slot.date} (Period ${slot.periodNumber}). Timetable and Manage X Matrix have been updated.`,
      priority: 'Normal',
      time: new Date()
    }, { reason: 'own_request' }).catch(err => console.warn('[notify] failed', 'substitution-accepted', err.name));

    res.json({
      ok: true,
      message: 'Substitution accepted and synced to Timetable & Manage X Matrix',
      slot,
      matrixSync
    });
  } catch (err) {
    console.error('Accept substitution error:', err);
    return next(err);
  }
});

router.post('/:id/accept', authMiddleware, validate(S['POST /:id/accept']), handleAcceptSubstitution);
router.post('/accept', authMiddleware, validate(S['POST /accept']), handleAcceptSubstitution);

/**
 * POST /api/substitution/:id/reject or POST /api/substitution/reject
 * Substitute faculty rejects requested slot with mandatory reason
 */
const handleRejectSubstitution = asyncHandler(async (req, res, next) => {
  try {
    const targetId = req.params.id || req.body.slotId || req.body.leaveId;
    const leaveId = req.body.leaveId;
    const reason = sanitizeToString(req.body.reason || req.body.remarks);

    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: 'Rejection reason is mandatory' });
    }

    let leaveReq = null;
    let slot = null;

    if (leaveId) {
      leaveReq = await M.TeacherLeaveRequest.findOne({
        $or: [
          { _id: mongoose.isValidObjectId(leaveId) ? leaveId : undefined },
          { requestId: leaveId }
        ].filter(Boolean)
      });
      if (leaveReq) {
        slot = askedSlot(leaveReq, targetId, req);
      }
    }

    if (!slot) {
      leaveReq = await M.TeacherLeaveRequest.findOne({
        'substitutions._id': mongoose.isValidObjectId(targetId) ? targetId : undefined
      });
      if (leaveReq) {
        slot = leaveReq.substitutions.id(targetId);
      }
    }

    if (!leaveReq || !slot) {
      return res.status(404).json({ error: 'Substitution request not found' });
    }

    // Verify authorized user (strictly the designated substitute teacher; B9)
    if (!req.user.trackId || slot.substituteTeacherTrackId !== req.user.trackId) {
      return res.status(403).json({ error: 'Unauthorized: You are not the requested substitute' });
    }
    const rejectLeaveStatus = String(leaveReq.status || '').trim().toLowerCase();
    if (['rejected', 'cancelled', 'withdrawn', 'draft'].includes(rejectLeaveStatus)) {
      return res.status(400).json({ error: `Cannot reject substitution for a ${leaveReq.status} leave request` });
    }

    slot.status = 'rejected';
    slot.rejectionReason = reason.trim();
    slot.isUnresolved = true;

    leaveReq.history.push({
      action: 'substitution_rejected',
      actorId: req.user.trackId || String(req.user._id),
      actorName: req.user.fullName || req.user.name,
      actorRole: 'teacher',
      at: new Date(),
      comment: `Rejected substitution for Period ${slot.periodNumber} on ${slot.date}. Reason: ${reason.trim()}`
    });

    await leaveReq.save();
    await releaseSubstitutionsFromMatrices({ leaveReq, slots: [slot], actor: req.user });

    await logAction(
      req.user.trackId || req.user._id,
      req.user.fullName || req.user.name || 'Teacher',
      req.user.role || 'teacher',
      'Substitution Rejected',
      `Rejected substitution for ${leaveReq.teacherName} on ${slot.date} P${slot.periodNumber}: ${reason.trim()}`,
      'attendance',
      'warning',
      req.ip,
      req.user.sessionId,
      { leaveId: leaveReq._id, slotId: slot._id, date: slot.date, periodNumber: slot.periodNumber }
    );

    await settle({ kind: 'substitution', id: slot._id });

    // Notify requesting teacher
    await sendNotice('sub.declined', {
      type: 'substitution-rejected',
      from: req.user.fullName || req.user.name,
      fromRole: 'teacher',
      toTeacherTrackId: leaveReq.teacherTrackId,
      message: `${req.user.fullName || req.user.name} DECLINED your substitution request for ${slot.date} (Period ${slot.periodNumber}): "${reason.trim()}". Please request another teacher.`,
      priority: 'High',
      time: new Date()
    }, { reason: 'own_request' }).catch(err => console.warn('[notify] failed', 'substitution-rejected', err.name));

    // BUG-053: Also notify the HOD (whoever needs to find replacement cover) with the decline reason
    if (leaveReq.deptId) {
      await sendNotice('sub.declined', {
        type: 'substitution-rejected',
        from: req.user.fullName || req.user.name,
        fromRole: 'teacher',
        message: `${req.user.fullName || req.user.name} declined cover for ${leaveReq.teacherName} (${slot.className || 'class'}, ${slot.date} P${slot.periodNumber}): "${reason.trim()}".`,
        priority: 'High',
        time: new Date()
      }, { to: [audience.hodOf(leaveReq.deptId)], reason: 'hod_of', subject: { kind: 'facultyLeaveHod', id: leaveReq._id } })
        .catch(err => console.warn('[notify] failed', 'substitution-rejected-hod', err.name));
    }

    res.json({ ok: true, message: 'Substitution rejected', slot });
  } catch (err) {
    console.error('Reject substitution error:', err);
    return next(err);
  }
});

router.post('/:id/reject', authMiddleware, validate(S['POST /:id/reject']), handleRejectSubstitution);
router.post('/reject', authMiddleware, validate(S['POST /reject']), handleRejectSubstitution);

/**
 * GET /api/substitution/mine
 * List substitution requests and assignments for the logged-in teacher
 */
router.get('/mine', authMiddleware, validate(S['GET /mine']), asyncHandler(async (req, res, next) => {
  try {
    const trackId = req.user.trackId;
    if (!trackId) {
      return res.status(400).json({ error: 'User trackId not found' });
    }

    const requests = await M.TeacherLeaveRequest.find({
      'substitutions.substituteTeacherTrackId': trackId,
      status: { $nin: ['Cancelled', 'cancelled', 'Rejected', 'rejected', 'Withdrawn', 'withdrawn', 'draft'] }
    })
      .sort({ createdAt: -1 })
      .lean();

    const mySubstitutions = [];
    for (const r of requests) {
      for (const s of (r.substitutions || [])) {
        if (s.substituteTeacherTrackId !== trackId) continue;
        if (String(s.status || '').toLowerCase() === 'released') continue;
        mySubstitutions.push({
          leaveId: r._id,
          requestId: r.requestId || `FLV-${r._id}`,
          slotTrackId: s.slotTrackId || (r.requestId ? `${r.requestId}-S${String(r.substitutions.indexOf(s) + 1).padStart(2, '0')}` : ''),
          teacherName: r.teacherName,
          teacherTrackId: r.teacherTrackId,
          leaveType: r.leaveType,
          leaveStatus: r.status,
          isEmergency: Boolean(r.isEmergency),
          slotId: s._id,
          date: s.date,
          day: s.day,
          periodNumber: s.periodNumber,
          classId: s.classId || null,
          className: s.className,
          subjectId: s.subjectId || null,
          subjectName: s.subjectName,
          subjectCode: s.subjectCode,
          hallNo: s.hallNo,
          status: s.status,
          assignedBy: s.assignedBy,
          notes: s.notes,
          rejectionReason: s.rejectionReason,
          createdAt: r.createdAt
        });
      }
    }

    res.json({ ok: true, substitutions: mySubstitutions });
  } catch (err) {
    console.error('Get my substitutions error:', err);
    return next(err);
  }
}));

module.exports = router;
