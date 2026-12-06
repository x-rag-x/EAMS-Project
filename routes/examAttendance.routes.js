const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { validate } = require('../middleware/validate');
const S = require('../validation/examAttendance.schema');
const { authMiddleware, requireRole } = require('../middleware/auth');
const { logAction } = require('../utils/logAction');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { todayInInstitutionTz } = require('../utils/institutionTime');
const { isSudo, isSudoAdmin, isPrincipalUser, hasInstitutionReach, isHodUser } = require('../utils/access');
const { matchesUserDept } = require('../utils/leaveAuth');

router.use(authMiddleware, checkModuleGuard('modelExams', 'Exams Module'));

function hasExamManagePrivilege(req) {
  if (!req || !req.user) return false;
  if (isSudo(req) || isSudoAdmin(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user)) return true;
  const manage = req.access?.pages?.manage;
  return Boolean(manage && (manage.canEdit || manage.canCreate) && ['institution', 'department'].includes(manage.scope));
}

router.get('/', authMiddleware, validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.examTrackId)    filter.examTrackId    = sanitizeToString(req.query.examTrackId);
    if (req.query.date)           filter.date           = new Date(sanitizeToString(req.query.date) + 'T00:00:00');
    if (req.query.teacherTrackId) filter.teacherTrackId = sanitizeToString(req.query.teacherTrackId);
    if (req.query.hallNo)         filter.hallNo         = sanitizeToString(req.query.hallNo);

    // Students can only see their own exam attendance records
    if (req.user.role === 'student') {
      filter['records.studentTrackId'] = req.user.trackId;
    }

    const records = await M.ExamAttendance.find(filter).sort({ markedAt: -1 }).lean();

    // If student, filter each document's records array to only include their own entry
    if (req.user.role === 'student') {
      const studentRecords = records.map(r => ({
        ...r,
        records: (r.records || []).filter(rec => String(rec.studentTrackId) === String(req.user.trackId))
      }));
      return res.json(studentRecords);
    }

    res.json(records);
  } catch (err) { return next(err); }
}));

// GET /api/exam-attendance/halls-today  — summary per hall for a date
router.get('/halls-today', authMiddleware, requireRole('teacher', 'admin'), validate(S['GET /halls-today']), asyncHandler(async (req, res, next) => {
  try {
    const { examTrackId, date } = req.query;
    if (!examTrackId) return res.status(400).json({ error: 'examTrackId required' });
    const cleanExamTrackId = sanitizeToString(examTrackId);
    const exam = await M.Exam.findOne({ ExamTrackId: cleanExamTrackId }).select('deptId deptName isCommonExam').lean();
    if (!exam) return res.status(404).json({ error: 'Exam not found' });

    const isInstMgr = isSudo(req) || isSudoAdmin(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user);
    const isDeptMgr = isHodUser(req.user) || req.user.isHod || req.user.role === 'hod' || hasExamManagePrivilege(req);
    if (!isInstMgr && !exam.isCommonExam && (exam.deptId || exam.deptName) && !matchesUserDept(req.user, exam)) {
      return res.status(403).json({ error: 'Access denied: Exam belongs to another department' });
    }

    const dateStr = date || await todayInInstitutionTz();
    const dateObj = new Date(dateStr + 'T00:00:00');
    const query = { examTrackId: cleanExamTrackId, date: dateObj };
    if (!isInstMgr && !isDeptMgr) {
      query.teacherTrackId = req.user.trackId;
    }
    const records = await M.ExamAttendance.find(query).sort({ markedAt: 1 });
    res.json(records);
  } catch (err) { return next(err); }
}));

// GET /api/exam-attendance/:id
router.get('/:id', authMiddleware, validate(S['GET /:id']), asyncHandler(async (req, res, next) => {
  try {
    const rec = await M.ExamAttendance.findById(req.params.id).lean();
    if (!rec) return res.status(404).json({ error: 'Not found' });

    if (req.user.role === 'student') {
      const ownRecord = (rec.records || []).find(r => String(r.studentTrackId) === String(req.user.trackId));
      if (!ownRecord) {
        return res.status(403).json({ error: 'Access denied' });
      }
      rec.records = [ownRecord];
    }
    res.json(rec);
  } catch (err) { return next(err); }
}));

// POST /api/exam-attendance  — upsert by (examTrackId, date, hallNo, teacherTrackId)
router.post('/', authMiddleware, requireRole('teacher', 'admin'), checkModuleGuard('modelExams', 'Exams Module'), validate(S['POST /']), asyncHandler(async (req, res, next) => {
  try {
    const { examTrackId, date, hallNo, records, isFinalized } = req.body;
    if (typeof examTrackId !== 'string' || !examTrackId.trim() || examTrackId.trim().length > 64) {
      return res.status(400).json({ error: 'Valid examTrackId is required' });
    }
    if (typeof hallNo !== 'string' || !hallNo.trim() || hallNo.trim().length > 64) {
      return res.status(400).json({ error: 'Valid hallNo is required' });
    }
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    }
    const [dy, dm, dd] = date.split('-').map(Number);
    const checkDate = new Date(Date.UTC(dy, dm - 1, dd));
    if (checkDate.getUTCFullYear() !== dy || checkDate.getUTCMonth() !== dm - 1 || checkDate.getUTCDate() !== dd) {
      return res.status(400).json({ error: 'Invalid calendar date' });
    }
    if (records !== undefined && (!Array.isArray(records) || records.length > 500)) {
      return res.status(400).json({ error: 'records must be an array of at most 500 rows' });
    }

    const cleanExamTrackId = examTrackId.trim();
    const cleanHallNo = hallNo.trim();
    const dateObj = new Date(date + 'T00:00:00');

    // Convert status from 'present'/'absent' to 'P'/'AB' if needed and enforce enum before DB queries
    const normalizedRecords = [];
    for (const r of (records || [])) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        return res.status(400).json({ error: 'Invalid attendance record entry' });
      }
      const sid = r.studentTrackId !== undefined ? r.studentTrackId : r._id;
      if (typeof sid !== 'string' || !sid.trim() || sid.trim().length > 64) {
        return res.status(400).json({ error: 'Each record requires a valid studentTrackId' });
      }
      const rawStatus = typeof r.status === 'string' ? r.status.trim() : '';
      const normStatus = rawStatus === 'present' ? 'P' : rawStatus === 'absent' ? 'AB' : rawStatus;
      if (normStatus !== 'P' && normStatus !== 'AB') {
        return res.status(400).json({ error: 'Record status must be P or AB' });
      }
      const cleanRegNo = typeof r.regNo === 'string' ? r.regNo.trim().slice(0, 64) : undefined;
      normalizedRecords.push({
        studentTrackId: sid.trim(),
        ...(cleanRegNo !== undefined ? { regNo: cleanRegNo } : {}),
        status: normStatus
      });
    }

    const exam = await M.Exam.findOne({ ExamTrackId: cleanExamTrackId })
      .select('title examType status isFinalized deptId deptName isCommonExam Dates sessions')
      .lean();
    if (!exam) {
      return res.status(404).json({ error: 'Exam not found' });
    }
    if (exam.status === 'cancelled' || exam.isFinalized) {
      return res.status(409).json({ error: 'Cannot record attendance for a cancelled or finalized exam' });
    }
    if (Array.isArray(exam.Dates) && exam.Dates.length > 0 && !exam.Dates.includes(date)) {
      return res.status(400).json({ error: 'Selected date is not scheduled for this exam' });
    }

    const isInstOrAdmin = isSudo(req) || isSudoAdmin(req.user) || isPrincipalUser(req.user) || hasInstitutionReach(req.user);
    const hasMgr = hasExamManagePrivilege(req);

    if (!isInstOrAdmin && !exam.isCommonExam && (exam.deptId || exam.deptName) && !matchesUserDept(req.user, exam)) {
      return res.status(403).json({ error: 'Access denied: Exam belongs to another department' });
    }

    if (Array.isArray(exam.sessions) && exam.sessions.length > 0) {
      const dateSessions = exam.sessions.filter(s => s && String(s.date).split('T')[0] === date);
      const scheduledHallNames = dateSessions.flatMap(s => Array.isArray(s.hallNames) ? s.hallNames : [])
        .map(h => String(h).trim().toUpperCase())
        .filter(Boolean);
      if (scheduledHallNames.length > 0 && !scheduledHallNames.includes(cleanHallNo.toUpperCase()) && !isInstOrAdmin && !hasMgr) {
        return res.status(403).json({ error: 'Selected hall is not scheduled for this exam date' });
      }
    }

    const existingAtt = await M.ExamAttendance.findOne({ examTrackId: cleanExamTrackId, hallNo: cleanHallNo }).lean();
    if (existingAtt) {
      if (existingAtt.isFinalized) {
        return res.status(409).json({ error: 'Exam attendance for this hall is already finalized' });
      }
      if (existingAtt.teacherTrackId && existingAtt.teacherTrackId !== req.user.trackId && !isInstOrAdmin && !hasMgr) {
        return res.status(403).json({ error: 'This exam hall attendance record belongs to another invigilator' });
      }
    }

    const totalPresent = normalizedRecords.filter(r => r.status === 'P').length;
    const totalAbsent = normalizedRecords.filter(r => r.status === 'AB').length;

    const updateData = { examTrackId: cleanExamTrackId, examTitle: exam.title || '', examType: exam.examType || '', date: dateObj, hallNo: cleanHallNo, teacherTrackId: req.user.trackId,
      teacherName: req.user.name, markedAt: new Date(), records: normalizedRecords, totalPresent, totalAbsent };

    if (typeof isFinalized === 'boolean' && isFinalized) { updateData.isFinalized = true; }

    const doc = await M.ExamAttendance.findOneAndUpdate(
      { examTrackId: cleanExamTrackId, hallNo: cleanHallNo },
      { $set: updateData },
      { returnDocument: 'after', upsert: true }
    );
    
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Exam Attendance Submitted',
      `Hall ${hallNo} | ${date} | P:${totalPresent} A:${totalAbsent}`,
      'attendance',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: 'teacher',
        subType: 'attendance',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights
      }
    );
    res.json(doc);
  } catch (err) { return next(err); }
}));

module.exports = router;