'use strict';

/** Admin > Attendance: the lists "By Student" and "By Department", and their Excel file (BUG-029). Read only. */
const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const M = require('../models');
const { authMiddleware, requirePage } = require('../middleware/auth');
const { checkModuleGuard } = require('../middleware/portalGuard');
const { validate } = require('../middleware/validate');
const { registryExportLimiter } = require('../utils/rateLimiters');
const { adminFilter } = require('../services/students/scope');
const lists = require('../services/students/attendanceLists');
const { todayIST } = require('../utils/institutionTime');
const { logAction } = require('../utils/logAction');
const S = require('../validation/attendanceLists.schema');

const router = express.Router();
const TAB = { tab: 'reports' };
/** The filters of the page, inside the departments this person may see. */
const queryOf = async req => ({ ...req.query, below: req.query.below === '1', scope: await adminFilter(req), today: todayIST() });

router.get('/students', authMiddleware, requirePage('admin', 'view', TAB), validate(S['GET /students']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await lists.byStudent(await queryOf(req)) });
}));

router.get('/departments', authMiddleware, requirePage('admin', 'view', TAB), validate(S['GET /departments']), asyncHandler(async (req, res) => {
  res.json({ ok: true, data: await lists.byDepartment(await queryOf(req)) });
}));

/** The filters in words, for the head of the file. */
async function wordsOf({ deptId, classId, q, below, from, to }) {
  const [dept, cls] = await Promise.all([deptId ? M.Department.findById(deptId).select('code').lean() : null, classId ? M.Class.findById(classId).select('name').lean() : null]);
  return [dept && `department ${dept.code}`, cls && `class ${cls.name}`, from && `from ${from}`, to && `to ${to}`, below && 'below the minimum', q && `search "${q}"`].filter(Boolean);
}

router.get('/export', authMiddleware, registryExportLimiter, checkModuleGuard('modelExportSheet', 'Export Sheet'), requirePage('admin', 'export', TAB), validate(S['GET /export']), asyncHandler(async (req, res) => {
  const { view } = req.query;
  const query = await queryOf(req);
  const list = view === 'students' ? await lists.studentRows(query) : await lists.byDepartment(query);
  const filters = await wordsOf(view === 'students' ? query : { deptId: query.deptId, from: query.from, to: query.to });
  const file = await lists.toExcel(view, list, filters);
  await logAction({
    req, action: 'Attendance List Exported', target: view, category: 'export',
    details: `${view === 'students' ? 'By Student' : 'By Department'}, ${list.rows.length} rows${filters.length ? `, ${filters.join(', ')}` : ''}`
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="attendance-by-${view === 'students' ? 'student' : 'department'}-${query.today}.xlsx"`);
  res.send(file);
}));

module.exports = router;
