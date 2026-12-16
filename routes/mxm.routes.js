'use strict';

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const { authMiddleware } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/mxm.schema');
const mxmService = require('../services/mxmService');

router.get('/overview', authMiddleware, validate(S['GET /overview']), asyncHandler(async (req, res) => {
  const data = await mxmService.getOverviewPayload(req, req.query);
  res.json({ ok: true, message: 'Manage × Matrix overview loaded', data });
}));

router.get('/department/:deptId/board', authMiddleware, validate(S['GET /department/:deptId/board']), asyncHandler(async (req, res) => {
  const data = await mxmService.getDepartmentBoardPayload(req, req.params.deptId, req.query);
  res.json({ ok: true, message: 'Department month board loaded', data });
}));

router.get('/class/:classId/month', authMiddleware, validate(S['GET /class/:classId/month']), asyncHandler(async (req, res) => {
  const data = await mxmService.getClassMonthPayload(req, req.params.classId, req.query);
  res.json({ ok: true, message: 'Class month matrix loaded', data });
}));

router.get('/class/:classId/week', authMiddleware, validate(S['GET /class/:classId/week']), asyncHandler(async (req, res) => {
  const data = await mxmService.getClassWeekPayload(req, req.params.classId, req.query);
  res.json({ ok: true, message: 'Class week matrix loaded', data });
}));

router.get('/class/:classId/day/:date', authMiddleware, validate(S['GET /class/:classId/day/:date']), asyncHandler(async (req, res) => {
  const data = await mxmService.getOrCreateDayPayload(req, req.params.classId, req.params.date, req.query);
  res.json({ ok: true, message: 'Day matrix loaded', data });
}));

router.post('/class/:classId/day/:date/action', authMiddleware, validate(S['POST /class/:classId/day/:date/action']), asyncHandler(async (req, res) => {
  const data = await mxmService.performDayAction(req, req.params.classId, req.params.date, req.body);
  res.json({ ok: true, message: 'Day matrix updated', data });
}));

router.get('/class/:classId/day/:date/versions', authMiddleware, validate(S['GET /class/:classId/day/:date/versions']), asyncHandler(async (req, res) => {
  const data = await mxmService.getDayVersionsPayload(req, req.params.classId, req.params.date, req.query);
  res.json({ ok: true, message: 'Version history loaded', data });
}));

router.post('/class/:classId/day/:date/restore', authMiddleware, validate(S['POST /class/:classId/day/:date/restore']), asyncHandler(async (req, res) => {
  const data = await mxmService.restoreDayVersion(req, req.params.classId, req.params.date, req.body);
  res.json({ ok: true, message: 'Day version restored', data });
}));

router.post('/department/:deptId/prepare-month', authMiddleware, validate(S['POST /department/:deptId/prepare-month']), asyncHandler(async (req, res) => {
  const data = await mxmService.prepareMonthForDepartment(req, req.params.deptId, req.body);
  res.json({ ok: true, message: 'Month prepared from template', data });
}));

router.post('/class/:classId/reset', authMiddleware, validate(S['POST /class/:classId/reset']), asyncHandler(async (req, res) => {
  const data = await mxmService.resetClassScope(req, req.params.classId, req.body);
  res.json({ ok: true, message: 'Manage × Matrix reset complete', data });
}));

router.post('/class/:classId/month-action', authMiddleware, validate(S['POST /class/:classId/month-action']), asyncHandler(async (req, res) => {
  const data = await mxmService.performMonthAction(req, req.params.classId, req.body);
  res.json({ ok: true, message: 'Month action completed', data });
}));

router.get('/published/classes', authMiddleware, validate(S['GET /published/classes']), asyncHandler(async (req, res) => {
  const data = await mxmService.getPublishedClassesPayload(req);
  res.json({ ok: true, message: 'Published timetable classes loaded', data });
}));

router.get('/published/month', authMiddleware, validate(S['GET /published/month']), asyncHandler(async (req, res) => {
  const data = await mxmService.getPublishedMonthPayload(req, req.query);
  res.json({ ok: true, message: 'Published month timetable loaded', data });
}));

router.get('/published/week', authMiddleware, validate(S['GET /published/week']), asyncHandler(async (req, res) => {
  const data = await mxmService.getPublishedWeekPayload(req, req.query);
  res.json({ ok: true, message: 'Published week timetable loaded', data });
}));

router.get('/published/day', authMiddleware, validate(S['GET /published/day']), asyncHandler(async (req, res) => {
  const data = await mxmService.getPublishedDayPayload(req, req.query);
  res.json({ ok: true, message: 'Published day timetable loaded', data });
}));

router.get('/faculty/:teacherId/month', authMiddleware, validate(S['GET /faculty/:teacherId/month']), asyncHandler(async (req, res) => {
  const data = await mxmService.getFacultyMonthPayload(req, req.params.teacherId, req.query);
  res.json({ ok: true, message: 'Faculty month matrix loaded', data });
}));

router.get('/faculty/:teacherId/week', authMiddleware, validate(S['GET /faculty/:teacherId/week']), asyncHandler(async (req, res) => {
  const data = await mxmService.getFacultyWeekPayload(req, req.params.teacherId, req.query);
  res.json({ ok: true, message: 'Faculty week matrix loaded', data });
}));

router.get('/faculty/:teacherId/day', authMiddleware, validate(S['GET /faculty/:teacherId/day']), asyncHandler(async (req, res) => {
  const data = await mxmService.getFacultyDayPayload(req, req.params.teacherId, req.query);
  res.json({ ok: true, message: 'Faculty day matrix loaded', data });
}));

router.get('/published/faculty/month', authMiddleware, validate(S['GET /published/faculty/month']), asyncHandler(async (req, res) => {
  const data = await mxmService.getPublishedFacultyMonthPayload(req, req.query);
  res.json({ ok: true, message: 'Published faculty month timetable loaded', data });
}));

router.get('/published/faculty/week', authMiddleware, validate(S['GET /published/faculty/week']), asyncHandler(async (req, res) => {
  const data = await mxmService.getPublishedFacultyWeekPayload(req, req.query);
  res.json({ ok: true, message: 'Published faculty week timetable loaded', data });
}));

router.get('/published/faculty/day', authMiddleware, validate(S['GET /published/faculty/day']), asyncHandler(async (req, res) => {
  const data = await mxmService.getPublishedFacultyDayPayload(req, req.query);
  res.json({ ok: true, message: 'Published faculty day timetable loaded', data });
}));

router.get('/room/:roomId/month', authMiddleware, validate(S['GET /room/:roomId/month']), asyncHandler(async (req, res) => {
  const data = await mxmService.getRoomMonthPayload(req, req.params.roomId, req.query);
  res.json({ ok: true, message: 'Room month matrix loaded', data });
}));

router.get('/room/:roomId/week', authMiddleware, validate(S['GET /room/:roomId/week']), asyncHandler(async (req, res) => {
  const data = await mxmService.getRoomWeekPayload(req, req.params.roomId, req.query);
  res.json({ ok: true, message: 'Room week matrix loaded', data });
}));

router.get('/room/:roomId/day', authMiddleware, validate(S['GET /room/:roomId/day']), asyncHandler(async (req, res) => {
  const data = await mxmService.getRoomDayPayload(req, req.params.roomId, req.query);
  res.json({ ok: true, message: 'Room day matrix loaded', data });
}));

module.exports = router;
