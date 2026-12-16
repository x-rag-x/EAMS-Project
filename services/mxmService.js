'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const ttAccess = require('./ttAccess');
const { getCoordinator } = require('../utils/departmentCoordinator');
const { todayInInstitutionTz, todayIST } = require('../utils/institutionTime');
const { resolveSaturdayWeekday } = require('../utils/timetableResolver');
const { getSettings } = require('../utils/settingsCache');
const { logAction } = require('../utils/logAction');
const { sendNotice } = require('./notify/legacy');
const TTBlocks = require('../utils/spanBlocks');
const { timingSetCodeForYear } = require('../utils/timingSet');

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ROMAN_YEARS = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };

function makeTrackId(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function normEnv(raw) {
  return String(raw || '').toLowerCase() === 'development' ? 'development' : 'production';
}

function normalizeYearRoman(yr) {
  const s = String(yr || '').trim().toUpperCase();
  const mRoman = s.match(/\b(IV|III|II|I)\b/);
  if (mRoman) return mRoman[1];
  const mNum = s.match(/\b([1-4])\b/);
  if (mNum && ROMAN_YEARS[mNum[1]]) return ROMAN_YEARS[mNum[1]];
  return ROMAN_YEARS[s] || s || 'I';
}

function getMonthBounds(monthStr) {
  const m = String(monthStr || '').match(/^(\d{4})-(\d{2})$/);
  const now = todayIST();
  const year = m ? Number(m[1]) : Number(now.slice(0, 4));
  const month = m ? Number(m[2]) : Number(now.slice(5, 7));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  const dates = [];
  for (let d = 1; d <= daysInMonth; d++) {
    dates.push(`${year}-${mm}-${String(d).padStart(2, '0')}`);
  }
  return {
    year,
    month,
    monthKey: `${year}-${mm}`,
    daysInMonth,
    firstDate: dates[0],
    lastDate: dates[dates.length - 1],
    dates
  };
}

function getWeekDates(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const mon = new Date(dt);
  mon.setUTCDate(dt.getUTCDate() + diffToMon);
  const out = [];
  for (let i = 0; i < 6; i++) {
    const cur = new Date(mon);
    cur.setUTCDate(mon.getUTCDate() + i);
    out.push(cur.toISOString().slice(0, 10));
  }
  return out;
}

function resolveTimingSetForClass(classDoc, timingSets = []) {
  if (!timingSets.length) {
    return {
      code: classDoc?.timingSetCode || 'SET_1',
      name: 'Timing Set 1',
      lunchAfter: 5,
      periods: Array.from({ length: 9 }, (_, i) => ({
        periodNumber: i + 1,
        start: `${String(8 + Math.floor((i * 45 + 30) / 60)).padStart(2, '0')}:${String((i * 45 + 30) % 60).padStart(2, '0')}`,
        end: `${String(8 + Math.floor(((i + 1) * 45 + 30) / 60)).padStart(2, '0')}:${String(((i + 1) * 45 + 30) % 60).padStart(2, '0')}`,
        label: `Period ${i + 1}`,
        type: 'period'
      }))
    };
  }
  const wantedCode = classDoc?.timingSetCode || timingSetCodeForYear(classDoc?.year);
  if (wantedCode) {
    const byCode = timingSets.find(ts => String(ts.code || '').toUpperCase() === String(wantedCode).toUpperCase());
    if (byCode) return byCode;
  }
  const yrRoman = normalizeYearRoman(classDoc?.year);
  const byYear = timingSets.find(ts => (ts.applicableYears || []).some(y => normalizeYearRoman(y) === yrRoman));
  if (byYear) return byYear;
  return timingSets.find(ts => ts.isDefault) || timingSets[0];
}

function getPeriodCountAndLunch(timingSet, classDoc) {
  const code = timingSet?.code || classDoc?.timingSetCode || timingSetCodeForYear(classDoc?.year) || 'SET_1';
  const lunchAfter = Number(timingSet?.lunchAfter || (code === 'SET_2' ? 6 : 5));
  const periods = (timingSet?.periods || []).filter(p => !p.isBreak && p.type === 'period');
  const maxPeriod = Math.max(9, periods.length || 0);
  return { lunchAfter, maxPeriod, timingSetCode: code };
}

function timeToMinutes(hm) {
  const parts = String(hm || '').split(':');
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

function isTimeOverlap(s1, e1, s2, e2) {
  const a1 = timeToMinutes(s1);
  const b1 = timeToMinutes(e1);
  const a2 = timeToMinutes(s2);
  const b2 = timeToMinutes(e2);
  if (a1 === null || b1 === null || a2 === null || b2 === null) return false;
  return a1 < b2 && b1 > a2;
}

async function resolveMxmScope(req) {
  const user = req.user;
  if (!user || user.role === 'student' || user.kind === 'student' || user.role === 'board') {
    const err = new Error('Timetable access is restricted to staff');
    err.status = 403;
    throw err;
  }

  const caller = await ttAccess.resolveCallerContext(req);
  const isSudo = ttAccess.isRealSudoUser(user);
  const isPrincipal = ttAccess.isPrincipalUser(user);
  const isHod = ttAccess.isHodUserRole(user, caller);
  const isAdmin = isSudo || user.role === 'admin' || user.isSuperAdmin === true;

  const depts = await M.Department.find({}).sort({ name: 1 }).lean();
  const classes = await M.Class.find({ status: { $ne: 'archived' } }).sort({ year: 1, name: 1 }).lean();

  // Determine which departments this user is TTC for via RoleAssignment (authoritative when assigned)
  const editableDeptIds = new Set();
  const deptHasAssignedCoord = new Map();
  for (const d of depts) {
    const ra = await ttAccess.resolveDeptCoordinator ? await (async () => {
      try { return await M.RoleAssignment.findOne({ deptId: d._id, role: 'timetable_coordinator', active: true }).lean(); } catch { return null; }
    })() : null;
    if (ra) deptHasAssignedCoord.set(String(d._id), true);
    if (await ttAccess.isCoordinatorForDept(d._id, user, caller)) {
      editableDeptIds.add(String(d._id));
    }
  }
  const userDeptId = caller?.deptId ? String(caller.deptId) : (user.deptId ? String(user.deptId) : '');
  const hasTtcFlag = Boolean(
    user.isTimeTableCoordinator === true ||
    caller?.isTtc === true ||
    (Array.isArray(user.specials) && user.specials.some(s => s && (s.option === 'isTimeTableCoordinator' || s.option === 'isSecondaryTimeTableCoordinator') && s.value !== false && s.value !== 'false'))
  );
  if (hasTtcFlag && userDeptId && !editableDeptIds.size && !deptHasAssignedCoord.get(userDeptId)) {
    editableDeptIds.add(userDeptId);
  }
  const isTtc = editableDeptIds.size > 0;
  const canAccessDev = Boolean(!isSudo && !isAdmin && (isTtc || isHod || isPrincipal));

  // Visible classes & departments
  let visibleClasses = classes;
  let visibleDepts = depts;
  let roleLabel = 'Teacher';
  if (isSudo) roleLabel = 'Sudo Admin';
  else if (isPrincipal) roleLabel = 'Principal';
  else if (isAdmin) roleLabel = 'Admin';
  else if (editableDeptIds.size > 0) roleLabel = 'Timetable Coordinator';
  else if (isHod) roleLabel = 'HOD';

  const canViewAllDepts = isSudo || isPrincipal || isAdmin || isTtc || isHod;
  if (!canViewAllDepts) {
    // Plain teacher: classes they teach (via SectionTimetable or Timetable) or their dept classes
    const teacherName = String(user.name || user.fullName || '').trim().toLowerCase();
    const myTrackId = String(user.trackId || '').trim();
    const myId = user._id ? String(user._id) : '';
    const prodDocs = await M.SectionTimetable.find({}).select('classId slots').lean();
    const taughtClassIds = new Set();
    for (const st of prodDocs) {
      for (const slot of Object.values(st.slots || {})) {
        if (!slot) continue;
        if (
          (myId && String(slot.teacherId) === myId) ||
          (myTrackId && String(slot.teacherTrackId) === myTrackId) ||
          (teacherName && String(slot.teacher || '').trim().toLowerCase() === teacherName)
        ) {
          taughtClassIds.add(String(st.classId));
        }
      }
    }
    if (taughtClassIds.size > 0) {
      visibleClasses = classes.filter(c => taughtClassIds.has(String(c._id)));
    } else if (userDeptId) {
      visibleClasses = classes.filter(c => String(c.deptId) === userDeptId);
    } else {
      visibleClasses = [];
    }
    const visDeptSet = new Set(visibleClasses.map(c => String(c.deptId)));
    visibleDepts = depts.filter(d => visDeptSet.has(String(d._id)));
  }

  // User's own primary dept (determines landing on one-dept board vs picker)
  const primaryDeptId = editableDeptIds.size === 1
    ? [...editableDeptIds][0]
    : (userDeptId && visibleDepts.some(d => String(d._id) === userDeptId) ? userDeptId : '');

  const singleDeptMode = !isSudo && !isPrincipal && visibleDepts.length === 1;
  const autoLandingDeptId = (editableDeptIds.size === 1 || singleDeptMode || (isHod && !isSudo && !isPrincipal && primaryDeptId))
    ? primaryDeptId
    : '';

  return {
    user,
    caller,
    roleLabel,
    isSudo,
    isPrincipal,
    isHod,
    isTtc,
    canAccessDev,
    editableDeptIds: [...editableDeptIds],
    primaryDeptId,
    autoLandingDeptId,
    canEditDept: (deptId) => {
      if (!deptId) return false;
      // M8: TTC edits their own department; HOD, Principal and Sudo Admin view.
      return editableDeptIds.has(String(deptId));
    },
    depts: visibleDepts.filter(d => visibleClasses.some(c => String(c.deptId) === String(d._id))),
    allDepts: depts,
    classes: visibleClasses
  };
}

function assertEnvAccess(scope, env) {
  if (normEnv(env) === 'development' && !scope.canAccessDev) {
    const err = new Error('Development environment access is restricted to HODs, Principals, and Timetable Coordinators.');
    err.status = 403;
    throw err;
  }
}

function pickSlotText(raw) {
  if (!raw) return null;
  return {
    subject: String(raw.subject || raw.activityLabel || raw.subjectName || '').trim(),
    subjectId: raw.subjectId || null,
    subjectCode: String(raw.subjectCode || '').trim(),
    teacher: String(raw.teacher || raw.teacherName || '').trim(),
    teacherId: raw.teacherId || null,
    teacherTrackId: String(raw.teacherTrackId || '').trim(),
    hall: String(raw.room || raw.hall || raw.hallNo || '').trim(),
    roomId: raw.roomId || null,
    kind: raw.kind || (raw.isLab ? 'lab' : 'single'),
    span: Math.max(1, Number(raw.span || 1)),
    isLab: Boolean(raw.isLab || raw.kind === 'lab'),
    note: String(raw.note || '').trim()
  };
}

function sameBaseSlot(a, b) {
  const sA = a || {};
  const sB = b || {};
  return (sA.subject || '') === (sB.subject || '') &&
    (sA.teacher || '') === (sB.teacher || '') &&
    (sA.hall || '') === (sB.hall || '');
}

async function loadDeptTemplateContext(deptIds, classes, env) {
  const classIds = classes.map(c => c._id);
  const [prodDocs, defaultWorkspaces, timingSets, satSettings] = await Promise.all([
    M.SectionTimetable.find({ classId: { $in: classIds } }).lean(),
    env === 'development' && deptIds.length
      ? M.TimetableWorkspace.find({ deptId: { $in: deptIds }, isDefault: true, status: 'open' }).lean()
      : Promise.resolve([]),
    M.TimingSet.find({}).lean(),
    getSettings(['academic']).catch(() => ({}))
  ]);

  const wsIds = defaultWorkspaces.map(w => w._id);
  const drafts = wsIds.length
    ? await M.WorkspaceClassDraft.find({ workspaceId: { $in: wsIds }, classId: { $in: classIds } }).lean()
    : [];

  const prodByClass = new Map(prodDocs.map(d => [String(d.classId), d]));
  const wsByDept = new Map(defaultWorkspaces.map(w => [String(w.deptId), w]));
  const draftByClass = new Map(drafts.map(d => [String(d.classId), d]));

  return { prodByClass, wsByDept, draftByClass, timingSets, academicSettings: satSettings?.academic || {} };
}

function lookupTemplateSlot(slotsObj, weekday, period) {
  if (!slotsObj || typeof slotsObj !== 'object') return null;
  const full = String(weekday || '');
  const short = full.slice(0, 3);
  return slotsObj[`${full}_${period}`] ||
    slotsObj[`${short}_${period}`] ||
    slotsObj[`${full.toLowerCase()}_${period}`] ||
    slotsObj[`${short.toLowerCase()}_${period}`] ||
    null;
}

function hasSeparateSaturdayTemplate(slotsObj) {
  if (!slotsObj || typeof slotsObj !== 'object') return false;
  for (let p = 1; p <= 20; p++) {
    const slot = lookupTemplateSlot(slotsObj, 'Saturday', p);
    if (slot && (slot.subject || slot.subjectCode || slot.subjectId || slot.activityId || slot.eventName)) {
      return true;
    }
  }
  return false;
}

function getTemplateForClass(classDoc, env, ctx) {
  const cid = String(classDoc._id);
  const did = String(classDoc.deptId || '');
  const prod = ctx.prodByClass.get(cid) || null;
  if (env === 'development') {
    const draft = ctx.draftByClass.get(cid);
    const ws = ctx.wsByDept.get(did);
    if (draft && Array.isArray(draft.grid) && draft.grid.length > 0) {
      const blocks = TTBlocks.blocksOf(draft.grid);
      return {
        kind: 'dev',
        versionId: draft.trackId || ws?.trackId || `v${draft.revision || 1}`,
        draftSeq: Number(draft.revision || draft.seq || ws?.seq || 1),
        label: `Development draft v${draft.revision || draft.seq || ws?.seq || 1}`,
        slotsObj: TTBlocks.toSlotsObj(blocks)
      };
    }
    if (prod) {
      return {
        kind: 'dev',
        versionId: ws?.trackId || prod.headTrackId || 'draft-1',
        draftSeq: Number(prod.headVersion || 1),
        label: `Development draft v${ws?.seq || prod.headVersion || 1}`,
        slotsObj: prod.slots || {}
      };
    }
    return { kind: 'dev', versionId: 'draft-1', draftSeq: 1, label: 'Development draft v1', slotsObj: {} };
  }

  return {
    kind: 'prod',
    versionId: prod?.prodTrackId || prod?.headTrackId || `prod-v${prod?.headVersion || 1}`,
    draftSeq: Number(prod?.headVersion || 1),
    label: `Production v${prod?.headVersion || 1}`,
    slotsObj: prod?.slots || {}
  };
}

function examMatchesClass(exam, classDoc) {
  if (!exam || exam.status === 'cancelled') return false;
  if (exam.isCommonExam) return true;
  if (Array.isArray(exam.classIds) && exam.classIds.length > 0) {
    return exam.classIds.some(id => String(id) === String(classDoc._id));
  }
  if (exam.deptId && classDoc.deptId && String(exam.deptId) !== String(classDoc.deptId)) return false;
  if (exam.year && classDoc.year && normalizeYearRoman(exam.year) !== normalizeYearRoman(classDoc.year)) return false;
  return true;
}

async function computeComputedDay({ classDoc, dateStr, env, ctx, calDay, examsOnDate, leavesOnDate, existingMxm }) {
  const timingSet = resolveTimingSetForClass(classDoc, ctx.timingSets);
  const { lunchAfter, maxPeriod } = getPeriodCountAndLunch(timingSet, classDoc);
  const tpl = getTemplateForClass(classDoc, env, ctx);

  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  const yrRoman = normalizeYearRoman(classDoc.year);

  // 1. College Calendar Day
  let dayType = dow === 0 ? 'leave' : 'working';
  let calendarComment = '';
  let saturdayFollows = '';
  if (calDay && Array.isArray(calDay.details) && calDay.details.length) {
    const det = calDay.details.find(x => normalizeYearRoman(x.year) === yrRoman) || calDay.details[0];
    if (det) {
      const dtLower = String(det.dayType || '').toLowerCase();
      if (['leave', 'holiday', 'vacation'].includes(dtLower)) dayType = 'leave';
      else if (dtLower === 'half-day' || dtLower === 'half') dayType = 'half';
      else if (dtLower === 'exam' || dtLower === 'assessment') dayType = 'exam';
      else dayType = 'working';
      calendarComment = det.comments || '';
    }
  }

  const isSaturday = dow === 6;
  const hasSeparateSatTT = isSaturday ? hasSeparateSaturdayTemplate(tpl.slotsObj) : false;
  let satMode = '';
  let effectiveWeekday = DAY_NAMES[dow];
  if (isSaturday && dayType !== 'leave') {
    if (existingMxm?.saturdayMode === 'Mode 1' && hasSeparateSatTT) {
      satMode = 'Mode 1';
      effectiveWeekday = 'Saturday';
      saturdayFollows = '';
    } else if (existingMxm?.saturdayMode === 'Mode 2' && existingMxm?.saturdayDayOrder) {
      satMode = 'Mode 2';
      saturdayFollows = existingMxm.saturdayDayOrder;
      effectiveWeekday = saturdayFollows;
    } else if (hasSeparateSatTT) {
      satMode = 'Mode 1';
      effectiveWeekday = 'Saturday';
      saturdayFollows = '';
    } else {
      satMode = 'Mode 2';
      saturdayFollows = await resolveSaturdayWeekday(dateStr, calDay, { settings: ctx.academicSettings });
      effectiveWeekday = saturdayFollows || 'Monday';
    }
  }

  // 2. Exams on date for this class
  const matchingExams = (examsOnDate || []).filter(ex => examMatchesClass(ex, classDoc));
  const examPeriodsMap = new Map();
  for (const ex of matchingExams) {
    const sessions = (ex.sessions || []).filter(s => String(s.date).slice(0, 10) === dateStr);
    const activeSessions = sessions.length ? sessions : [{ timing: ex.timing || { start: '09:30', end: '12:30' }, subjectName: ex.title, hallNames: [] }];
    const tsPeriods = (timingSet?.periods || []).filter(p => !p.isBreak && p.type === 'period');
    for (const sess of activeSessions) {
      const st = sess.timing?.start || ex.timing?.start || '08:30';
      const en = sess.timing?.end || ex.timing?.end || '11:30';
      let matchedAny = false;
      for (let idx = 0; idx < maxPeriod; idx++) {
        const pNum = idx + 1;
        const tp = tsPeriods[idx];
        const pStart = tp?.start || `${String(8 + Math.floor((idx * 45 + 30) / 60)).padStart(2, '0')}:${String((idx * 45 + 30) % 60).padStart(2, '0')}`;
        const pEnd = tp?.end || `${String(8 + Math.floor(((idx + 1) * 45 + 30) / 60)).padStart(2, '0')}:${String(((idx + 1) * 45 + 30) % 60).padStart(2, '0')}`;
        if (isTimeOverlap(pStart, pEnd, st, en)) {
          matchedAny = true;
          examPeriodsMap.set(pNum, {
            examId: ex._id,
            examTrackId: ex.ExamTrackId || '',
            title: `${ex.examType || 'Exam'} · ${sess.subjectName || ex.title}`,
            examType: ex.examType || 'Exam',
            hall: (sess.hallNames && sess.hallNames[0]) || classDoc.hallNo || '',
            invigilator: '',
            start: st,
            end: en,
            leaveWarning: dayType === 'leave'
          });
        }
      }
      if (!matchedAny) {
        [1, 2, 3].forEach(pNum => examPeriodsMap.set(pNum, {
          examId: ex._id,
          examTrackId: ex.ExamTrackId || '',
          title: `${ex.examType || 'Exam'} · ${sess.subjectName || ex.title}`,
          examType: ex.examType || 'Exam',
          hall: (sess.hallNames && sess.hallNames[0]) || classDoc.hallNo || '',
          invigilator: '',
          start: st,
          end: en,
          leaveWarning: dayType === 'leave'
        }));
      }
    }
  }

  if (matchingExams.length > 0 && dayType !== 'leave') {
    dayType = 'exam';
  }

  // 3. Build template base slots for this weekday
  const periodLimit = dayType === 'leave' ? 0 : (dayType === 'half' ? lunchAfter : maxPeriod);
  const existingSlotsByP = new Map((existingMxm?.slots || []).map(s => [Number(s.period), s]));

  // Approved leaves set for dateStr
  const leaveTeacherIds = new Set();
  const leaveTeacherNames = new Set();
  for (const lv of (leavesOnDate || [])) {
    const covered = new Set(Array.isArray(lv.dates) ? lv.dates : []);
    if (lv.fromDate && lv.toDate && dateStr >= lv.fromDate && dateStr <= lv.toDate) {
      covered.add(dateStr);
    }
    if (!covered.has(dateStr)) continue;
    if (lv.teacherId) leaveTeacherIds.add(String(lv.teacherId));
    if (lv.teacherTrackId) leaveTeacherIds.add(String(lv.teacherTrackId));
    if (lv.teacherName) leaveTeacherNames.add(String(lv.teacherName).trim().toLowerCase());
  }

  const slots = [];
  const attentionItems = [];

  for (let p = 1; p <= maxPeriod; p++) {
    const examOv = examPeriodsMap.get(p) || null;
    const rawTpl = p <= periodLimit ? lookupTemplateSlot(tpl.slotsObj, effectiveWeekday, p) : null;
    const baseData = rawTpl ? pickSlotText(rawTpl) : { subject: '', teacher: '', hall: '', kind: 'free', span: 1, isLab: false };
    const prevSlot = existingSlotsByP.get(p);

    if (examOv) {
      slots.push({
        period: p,
        kind: 'exam',
        span: 1,
        spanRootPeriod: null,
        isSpanContinuation: false,
        base: baseData,
        now: { subject: examOv.title, teacher: examOv.invigilator || '', hall: examOv.hall || '', kind: 'exam', span: 1, isLab: false },
        state: 'exam',
        sub: {},
        exam: examOv,
        templateChangedUnderneath: false
      });
      if (baseData.isLab && dayType === 'exam') {
        // Check if lab overlaps exam
        const already = attentionItems.some(a => a.kind === 'exam_overlap');
        if (!already) {
          attentionItems.push({
            kind: 'exam_overlap',
            period: p,
            title: 'Exam overlap',
            message: `${baseData.subject || 'Lab'} overlapped by ${examOv.title} has no free window yet.`
          });
        }
      }
      continue;
    }

    if (dayType === 'leave') {
      slots.push({
        period: p,
        kind: 'free',
        span: 1,
        spanRootPeriod: null,
        isSpanContinuation: false,
        base: { subject: '', teacher: '', hall: '', kind: 'free', span: 1, isLab: false },
        now: { subject: '', teacher: '', hall: '', kind: 'free', span: 1, isLab: false },
        state: 'same',
        sub: {},
        exam: null,
        templateChangedUnderneath: false
      });
      continue;
    }

    let slotObj;
    if (prevSlot && prevSlot.state && prevSlot.state !== 'same') {
      // M1 & M6: Preserve day edit even if template changed underneath; flag if base differs
      const tplChanged = !sameBaseSlot(prevSlot.base, baseData);
      slotObj = {
        period: p,
        kind: prevSlot.kind || prevSlot.now?.kind || baseData.kind || 'single',
        span: prevSlot.span || 1,
        spanRootPeriod: prevSlot.spanRootPeriod || null,
        isSpanContinuation: Boolean(prevSlot.isSpanContinuation),
        base: prevSlot.base || baseData,
        now: prevSlot.now || baseData,
        state: prevSlot.state,
        sub: prevSlot.sub || {},
        exam: null,
        templateChangedUnderneath: tplChanged,
        updatedAt: prevSlot.updatedAt || null,
        updatedBy: prevSlot.updatedBy || ''
      };
      if (tplChanged) {
        attentionItems.push({
          kind: 'template_changed',
          period: p,
          title: 'Template changed',
          message: `A new timetable went live under your P${p} ${slotObj.now?.subject || 'slot'} edit. Keep your edit or take the new one.`
        });
      }
    } else {
      // Untouched slot follows template (Rule M1)
      slotObj = {
        period: p,
        kind: baseData.subject ? (baseData.isLab ? 'lab' : (baseData.kind || 'single')) : 'free',
        span: rawTpl?.span || 1,
        spanRootPeriod: rawTpl?.spanRootPeriod || null,
        isSpanContinuation: Boolean(rawTpl?.isSpanContinuation),
        base: baseData,
        now: { ...baseData },
        state: 'same',
        sub: {},
        exam: null,
        templateChangedUnderneath: false
      };
    }

    // Check if active teacher is on approved leave without substitute
    const activeTeacher = slotObj.now?.teacher || '';
    const activeTeacherId = slotObj.now?.teacherId ? String(slotObj.now.teacherId) : '';
    const activeTrackId = slotObj.now?.teacherTrackId || '';
    const onLeave = slotObj.state !== 'cancelled' && slotObj.state !== 'sub' && activeTeacher && (
      (activeTeacherId && leaveTeacherIds.has(activeTeacherId)) ||
      (activeTrackId && leaveTeacherIds.has(activeTrackId)) ||
      leaveTeacherNames.has(activeTeacher.toLowerCase())
    );
    if (onLeave) {
      attentionItems.push({
        kind: 'no_teacher',
        period: p,
        title: 'No teacher',
        message: `P${p} ${slotObj.now?.subject || 'Class'} has no teacher because ${activeTeacher} is on leave.`
      });
    }

    slots.push(slotObj);
  }

  // Merge consecutive exam periods belonging to the same exam for clean Week View blocks
  let runStartIdx = -1;
  for (let i = 0; i < slots.length; i++) {
    const cur = slots[i];
    const prev = i > 0 ? slots[i - 1] : null;
    const sameExam = cur.state === 'exam' && prev && prev.state === 'exam' &&
      String(cur.exam?.examTrackId || cur.exam?.title || '') === String(prev.exam?.examTrackId || prev.exam?.title || '');
    if (cur.state === 'exam') {
      if (sameExam && runStartIdx !== -1) {
        slots[runStartIdx].span += 1;
        cur.isSpanContinuation = true;
        cur.spanRootPeriod = slots[runStartIdx].period;
      } else {
        runStartIdx = i;
        cur.span = 1;
        cur.isSpanContinuation = false;
        cur.spanRootPeriod = null;
      }
    } else {
      runStartIdx = -1;
    }
  }

  const editCount = slots.filter(s => ['edited', 'sub', 'cancelled', 'added'].includes(s.state)).length;
  const subCount = slots.filter(s => s.state === 'sub').length;
  const activePeriods = slots.filter(s => s.state !== 'cancelled' && s.state !== 'exam' && (s.now?.subject || s.base?.subject)).length;

  return {
    trackId: existingMxm?.trackId || null,
    classId: classDoc._id,
    className: classDoc.name,
    deptId: classDoc.deptId,
    deptCode: classDoc.deptCode,
    date: dateStr,
    month: dateStr.slice(0, 7),
    env,
    dayType,
    isSaturday,
    hasSeparateSatTT,
    saturdayMode: satMode,
    saturdayDayOrder: satMode === 'Mode 2' ? effectiveWeekday : '',
    effectiveWeekday,
    saturdayFollows,
    calendarComment,
    notes: existingMxm?.notes || calendarComment || (satMode === 'Mode 1' ? 'Sat TT (Mode 1)' : (saturdayFollows ? `Follows ${saturdayFollows.slice(0, 3)}` : '')),
    source: {
      kind: tpl.kind,
      versionId: tpl.versionId,
      label: tpl.label,
      draftSeq: tpl.draftSeq
    },
    lunchAfter,
    maxPeriod,
    timingSet,
    slots,
    rev: existingMxm?.rev || 1,
    editCount,
    subCount,
    activePeriods,
    examLabel: matchingExams[0] ? `${matchingExams[0].examType || 'Exam'} · P${slots.filter(s => s.state === 'exam').map(s => s.period).join(',')}` : '',
    needsAttention: attentionItems.length > 0,
    attentionItems,
    updatedBy: existingMxm?.updatedBy || '',
    updatedAt: existingMxm?.updatedAt || null,
    isPersisted: Boolean(existingMxm)
  };
}

async function isMonthSavedInManage(monthKey) {
  const [yyyy, mm] = String(monthKey || '').split('-');
  if (!yyyy || !mm) return false;
  const bounds = getMonthBounds(monthKey);
  const startDt = new Date(`${bounds.firstDate}T00:00:00.000Z`);
  const endDt = new Date(`${bounds.lastDate}T23:59:59.999Z`);
  const exists = await M.CalendarDay.exists({
    $or: [
      { month: mm, year: yyyy },
      { date: { $gte: startDt, $lte: endDt } }
    ]
  });
  return Boolean(exists);
}

async function fetchMonthSupportData(monthBounds, classIds, env) {
  const startDt = new Date(`${monthBounds.firstDate}T00:00:00.000Z`);
  const endDt = new Date(`${monthBounds.lastDate}T23:59:59.999Z`);
  const [yyyy, mm] = String(monthBounds.monthKey || '').split('-');

  const [calDocs, exams, leaves, mxmDocs] = await Promise.all([
    M.CalendarDay.find({
      $or: [
        { date: { $gte: startDt, $lte: endDt } },
        ...(yyyy && mm ? [{ month: mm, year: yyyy }] : [])
      ]
    }).lean(),
    M.Exam.find({
      status: { $in: ['upcoming', 'ongoing'] },
      $or: [
        { Dates: { $in: monthBounds.dates } },
        { 'sessions.date': { $in: monthBounds.dates } }
      ]
    }).lean(),
    M.TeacherLeaveRequest.find({
      status: { $in: ['Approved', 'approved'] },
      $or: [
        { dates: { $in: monthBounds.dates } },
        { fromDate: { $lte: monthBounds.lastDate }, toDate: { $gte: monthBounds.firstDate } }
      ]
    }).lean(),
    M.MxmDay.find({ classId: { $in: classIds }, month: monthBounds.monthKey, env }).lean()
  ]);

  const calByDate = new Map();
  for (const cd of calDocs) {
    const key = cd.date instanceof Date ? todayIST(cd.date) : String(cd.date || '').slice(0, 10);
    if (key) calByDate.set(key, cd);
  }

  const mxmByClassDate = new Map();
  for (const doc of mxmDocs) {
    mxmByClassDate.set(`${String(doc.classId)}_${doc.date}`, doc);
  }

  return { calByDate, exams, leaves, mxmByClassDate, monthSavedInManage: calDocs.length > 0 };
}

async function getOverviewPayload(req, { month, env, deptId } = {}) {
  const scope = await resolveMxmScope(req);
  const normE = env ? normEnv(env) : 'production';
  assertEnvAccess(scope, normE);
  const bounds = getMonthBounds(month);

  const [mxmMonthDocs, teachers, subjects, rooms] = await Promise.all([
    M.MxmDay.find({ month: bounds.monthKey, env: normE }).select('classId deptId date slots').lean(),
    M.Teacher.find({ status: { $ne: 'archived' } }).select('name fullName displayName trackId deptId deptCode designation').sort({ displayName: 1, name: 1 }).lean(),
    M.Subject.find({}).select('name code shortName deptId type credits').sort({ name: 1 }).lean(),
    M.Room.find({ status: { $ne: 'Inactive' } }).select('hallNo name category type capacity deptId').sort({ hallNo: 1 }).lean()
  ]);

  // Count edited days & subs per dept and per class
  const editedDaysByDept = new Map();
  const editedDaysByClass = new Map();
  const subsByClass = new Map();
  for (const d of mxmMonthDocs) {
    const edits = (d.slots || []).filter(s => ['edited', 'sub', 'cancelled', 'added'].includes(s.state));
    if (edits.length > 0) {
      const did = String(d.deptId || '');
      const cid = String(d.classId || '');
      editedDaysByDept.set(did, (editedDaysByDept.get(did) || 0) + 1);
      editedDaysByClass.set(cid, (editedDaysByClass.get(cid) || 0) + 1);
      const subCount = edits.filter(s => s.state === 'sub').length;
      if (subCount > 0) subsByClass.set(cid, (subsByClass.get(cid) || 0) + subCount);
    }
  }

  const deptsOut = scope.depts.map(d => {
    const did = String(d._id);
    const deptClasses = scope.classes.filter(c => String(c.deptId) === did);
    return {
      _id: d._id,
      name: d.name,
      code: d.code || d.threeLetterCode || d.name.slice(0, 4).toUpperCase(),
      classCount: deptClasses.length,
      editedDaysCount: editedDaysByDept.get(did) || 0,
      isUserDept: scope.primaryDeptId === did,
      canEdit: scope.canEditDept(did)
    };
  });

  const activeDeptId = deptId && deptsOut.some(d => String(d._id) === String(deptId))
    ? String(deptId)
    : (scope.autoLandingDeptId || (deptsOut[0] ? String(deptsOut[0]._id) : ''));

  const ctx = await loadDeptTemplateContext(deptsOut.map(d => d._id), scope.classes, normE);
  const support = await fetchMonthSupportData(bounds, scope.classes.map(c => c._id), normE);

  // Build mini-heatmap summaries for classes of activeDeptId (or all visible)
  const classesOut = [];
  for (const cls of scope.classes) {
    const cid = String(cls._id);
    const ts = resolveTimingSetForClass(cls, ctx.timingSets);
    const tpl = getTemplateForClass(cls, normE, ctx);
    let examDays = 0;
    const heatmap = [];
    if (support.monthSavedInManage) {
      for (const dateStr of bounds.dates) {
        const calDay = support.calByDate.get(dateStr) || null;
        const mxmDoc = support.mxmByClassDate.get(`${cid}_${dateStr}`) || null;
        const dt = new Date(`${dateStr}T00:00:00Z`);
        const dow = dt.getUTCDay();
        let type = dow === 0 ? 'leave' : 'working';
        if (calDay && Array.isArray(calDay.details) && calDay.details.length) {
          const det = calDay.details.find(x => normalizeYearRoman(x.year) === normalizeYearRoman(cls.year)) || calDay.details[0];
          const l = String(det?.dayType || '').toLowerCase();
          if (['leave', 'holiday', 'vacation'].includes(l)) type = 'leave';
          else if (l === 'half-day' || l === 'half') type = 'half';
        }
        const hasExam = support.exams.some(ex =>
          examMatchesClass(ex, cls) &&
          ((ex.Dates || []).includes(dateStr) || (ex.sessions || []).some(s => String(s.date).slice(0, 10) === dateStr))
        );
        if (hasExam) {
          type = 'exam';
          examDays++;
        }
        const hasEdits = mxmDoc ? (mxmDoc.slots || []).some(s => ['edited', 'sub', 'cancelled', 'added'].includes(s.state)) : false;
        heatmap.push({ date: dateStr, dow, type, edited: hasEdits });
      }
    }
    classesOut.push({
      _id: cls._id,
      name: cls.name,
      batch: cls.batch || '',
      deptId: cls.deptId,
      deptName: cls.deptName,
      deptCode: cls.deptCode,
      year: normalizeYearRoman(cls.year),
      sem: cls.sem,
      hallNo: cls.hallNo || '',
      timingSetCode: ts?.code || cls.timingSetCode || 'SET_1',
      timingSetLabel: (ts?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1',
      draftLabel: tpl.label,
      editedDaysCount: editedDaysByClass.get(cid) || 0,
      subsCount: subsByClass.get(cid) || 0,
      examDaysCount: examDays,
      heatmap
    });
  }

  return {
    today: await todayInInstitutionTz(),
    month: bounds.monthKey,
    monthSavedInManage: support.monthSavedInManage,
    env: normE,
    user: {
      name: scope.user.name || scope.user.fullName || 'User',
      roleLabel: scope.roleLabel,
      isTtc: scope.isTtc,
      isHod: scope.isHod,
      isPrincipal: scope.isPrincipal,
      isSudo: scope.isSudo,
      canAccessDev: scope.canAccessDev,
      autoLandingDeptId: scope.autoLandingDeptId,
      primaryDeptId: scope.primaryDeptId
    },
    activeDeptId,
    departments: deptsOut,
    classes: classesOut,
    teachers: teachers.map(t => ({
      _id: t._id,
      name: t.name || t.fullName,
      fullName: t.fullName || t.name || '',
      displayName: (t.displayName && String(t.displayName).trim()) || t.fullName || t.name || '',
      trackId: t.trackId || '',
      deptId: t.deptId,
      deptCode: t.deptCode || '',
      designation: t.designation || ''
    })),
    facultyCards: buildFacultyOverviewSummaries({
      teachers,
      allClasses: scope.allClasses || scope.classes,
      visibleDeptIds: new Set(deptsOut.map(d => String(d._id))),
      ctx,
      support,
      mxmMonthDocs,
      bounds
    }),
    roomCards: buildRoomOverviewSummaries({
      rooms,
      allClasses: scope.allClasses || scope.classes,
      ctx,
      support,
      mxmMonthDocs,
      bounds
    }),
    subjects: subjects.map(s => ({
      _id: s._id,
      name: s.name,
      code: s.code || '',
      shortName: s.shortName || s.name,
      deptId: s.deptId,
      type: s.type || 'Theory'
    })),
    rooms: rooms.map(r => ({
      _id: r._id,
      hallNo: r.hallNo,
      name: r.name || r.hallNo,
      type: r.type || 'Theory',
      capacity: r.capacity || 60
    }))
  };
}

async function getDepartmentBoardPayload(req, deptId, { month, env } = {}) {
  const scope = await resolveMxmScope(req);
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const bounds = getMonthBounds(month);
  const dept = scope.depts.find(d => String(d._id) === String(deptId) || (d.code && String(d.code) === String(deptId)));
  if (!dept) {
    const err = new Error('Department not found or access denied');
    err.status = 404;
    throw err;
  }

  const deptClasses = scope.classes.filter(c => String(c.deptId) === String(dept._id));
  const classIds = deptClasses.map(c => c._id);
  const ctx = await loadDeptTemplateContext([dept._id], deptClasses, normE);
  const support = await fetchMonthSupportData(bounds, classIds, normE);

  let editedDaysTotal = 0;
  let substitutionsTotal = 0;
  const examDateSet = new Set();
  const needsYou = [];
  const rows = [];
  let draftLabel = normE === 'development' ? 'Development draft v1' : 'Production v1';

  if (!support.monthSavedInManage) {
    const firstCls = deptClasses[0];
    if (firstCls) draftLabel = getTemplateForClass(firstCls, normE, ctx).label;
    return {
      department: {
        _id: dept._id,
        name: dept.name,
        code: dept.code || dept.name.slice(0, 4).toUpperCase(),
        canEdit: scope.canEditDept(dept._id)
      },
      month: bounds.monthKey,
      monthSavedInManage: false,
      env: normE,
      today: await todayInInstitutionTz(),
      draftLabel,
      dates: [],
      kpis: {
        classesCount: deptClasses.length,
        editedDaysCount: 0,
        substitutionsCount: 0,
        examDaysCount: 0,
        needsYouCount: 0
      },
      needsYou: [],
      rows: []
    };
  }

  for (const cls of deptClasses) {
    const cid = String(cls._id);
    const tpl = getTemplateForClass(cls, normE, ctx);
    draftLabel = tpl.label;
    const days = [];
    let clsEditedCount = 0;

    for (const dateStr of bounds.dates) {
      const calDay = support.calByDate.get(dateStr) || null;
      const mxmDoc = support.mxmByClassDate.get(`${cid}_${dateStr}`) || null;
      const examsOnDate = support.exams.filter(ex =>
        (ex.Dates || []).includes(dateStr) || (ex.sessions || []).some(s => String(s.date).slice(0, 10) === dateStr)
      );
      const computed = await computeComputedDay({
        classDoc: cls,
        dateStr,
        env: normE,
        ctx,
        calDay,
        examsOnDate,
        leavesOnDate: support.leaves,
        existingMxm: mxmDoc
      });

      if (computed.editCount > 0) {
        clsEditedCount++;
        editedDaysTotal++;
      }
      substitutionsTotal += computed.subCount;
      if (computed.dayType === 'exam') examDateSet.add(dateStr);

      for (const att of computed.attentionItems) {
        needsYou.push({
          classId: cls._id,
          className: cls.name,
          date: dateStr,
          kind: att.kind,
          period: att.period,
          badge: att.title,
          message: att.message
        });
      }

      days.push({
        date: dateStr,
        dayNum: Number(dateStr.slice(8, 10)),
        dow: SHORT_DAYS[new Date(`${dateStr}T00:00:00Z`).getUTCDay()].slice(0, 1),
        dayType: computed.dayType,
        edited: computed.editCount > 0,
        editCount: computed.editCount,
        subCount: computed.subCount,
        needsAttention: computed.needsAttention,
        attentionItems: computed.attentionItems,
        summary: computed.attentionItems[0]?.message || (computed.editCount ? `${computed.editCount} slot edit(s)` : `${computed.activePeriods} periods`)
      });
    }

    rows.push({
      classId: cls._id,
      className: cls.name,
      year: normalizeYearRoman(cls.year),
      sem: cls.sem,
      editedCount: clsEditedCount,
      days
    });
  }

  return {
    department: {
      _id: dept._id,
      name: dept.name,
      code: dept.code || dept.name.slice(0, 4).toUpperCase(),
      canEdit: scope.canEditDept(dept._id)
    },
    month: bounds.monthKey,
    monthSavedInManage: true,
    env: normE,
    today: await todayInInstitutionTz(),
    draftLabel,
    dates: bounds.dates.map(ds => ({
      date: ds,
      dayNum: Number(ds.slice(8, 10)),
      dowLetter: SHORT_DAYS[new Date(`${ds}T00:00:00Z`).getUTCDay()].slice(0, 1)
    })),
    kpis: {
      classesCount: deptClasses.length,
      editedDaysCount: editedDaysTotal,
      substitutionsCount: substitutionsTotal,
      examDaysCount: examDateSet.size,
      needsYouCount: needsYou.length
    },
    needsYou,
    rows
  };
}

async function resolveTargetClass(scope, classIdParam) {
  const cls = scope.classes.find(c => String(c._id) === String(classIdParam) || (c.trackId && String(c.trackId) === String(classIdParam)));
  if (!cls) {
    const err = new Error('Class not found or access denied');
    err.status = 404;
    throw err;
  }
  return cls;
}

async function getClassMonthPayload(req, classId, { month, env } = {}) {
  const scope = await resolveMxmScope(req);
  const cls = await resolveTargetClass(scope, classId);
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const bounds = getMonthBounds(month);

  const ctx = await loadDeptTemplateContext([cls.deptId], [cls], normE);
  const [support, monthState] = await Promise.all([
    fetchMonthSupportData(bounds, [cls._id], normE),
    M.MxmMonthState.findOne({ classId: cls._id, month: bounds.monthKey, env: normE }).lean()
  ]);
  const tpl = getTemplateForClass(cls, normE, ctx);
  const timingSet = resolveTimingSetForClass(cls, ctx.timingSets);
  const dept = scope.allDepts.find(d => String(d._id) === String(cls.deptId));

  if (!support.monthSavedInManage) {
    return {
      department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
      classInfo: {
        _id: cls._id,
        name: cls.name,
        year: normalizeYearRoman(cls.year),
        sem: cls.sem,
        hallNo: cls.hallNo || '',
        timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
      },
      canEdit: scope.canEditDept(cls.deptId),
      month: bounds.monthKey,
      monthSavedInManage: false,
      mxmMonthStatus: 'not_weaved',
      env: normE,
      today: await todayInInstitutionTz(),
      draftLabel: tpl.label,
      kpis: { workingCount: 0, halfDayCount: 0, examCount: 0, leaveCount: 0, editedDaysCount: 0 },
      days: []
    };
  }

  const hasSavedMxmDays = bounds.dates.some(ds => support.mxmByClassDate.has(`${String(cls._id)}_${ds}`));
  const mxmMonthStatus = monthState?.status || (hasSavedMxmDays ? 'draft' : 'not_filled');

  if (mxmMonthStatus === 'not_filled') {
    return {
      department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
      classInfo: {
        _id: cls._id,
        name: cls.name,
        year: normalizeYearRoman(cls.year),
        sem: cls.sem,
        hallNo: cls.hallNo || '',
        timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
      },
      canEdit: scope.canEditDept(cls.deptId),
      month: bounds.monthKey,
      monthSavedInManage: true,
      mxmMonthStatus: 'not_filled',
      publishedAt: null,
      autoFilledAt: null,
      env: normE,
      today: await todayInInstitutionTz(),
      draftLabel: tpl.label,
      kpis: { workingCount: 0, halfDayCount: 0, examCount: 0, leaveCount: 0, editedDaysCount: 0 },
      days: bounds.dates.map(dateStr => ({
        date: dateStr,
        month: bounds.monthKey,
        isUnfilled: true,
        dayType: 'blank',
        slots: [],
        activePeriods: 0,
        editCount: 0,
        subCount: 0
      }))
    };
  }

  let workingCount = 0;
  let halfDayCount = 0;
  let examCount = 0;
  let leaveCount = 0;
  let editedDaysCount = 0;

  const days = [];
  for (const dateStr of bounds.dates) {
    const calDay = support.calByDate.get(dateStr) || null;
    const mxmDoc = support.mxmByClassDate.get(`${String(cls._id)}_${dateStr}`) || null;
    const examsOnDate = support.exams.filter(ex =>
      (ex.Dates || []).includes(dateStr) || (ex.sessions || []).some(s => String(s.date).slice(0, 10) === dateStr)
    );
    const dayObj = await computeComputedDay({
      classDoc: cls,
      dateStr,
      env: normE,
      ctx,
      calDay,
      examsOnDate,
      leavesOnDate: support.leaves,
      existingMxm: mxmDoc
    });

    if (dayObj.dayType === 'working') workingCount++;
    else if (dayObj.dayType === 'half') halfDayCount++;
    else if (dayObj.dayType === 'exam') examCount++;
    else if (dayObj.dayType === 'leave') leaveCount++;
    if (dayObj.editCount > 0) editedDaysCount++;

    days.push(dayObj);
  }

  return {
    department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
    classInfo: {
      _id: cls._id,
      name: cls.name,
      year: normalizeYearRoman(cls.year),
      sem: cls.sem,
      hallNo: cls.hallNo || '',
      timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
    },
    canEdit: scope.canEditDept(cls.deptId),
    month: bounds.monthKey,
    monthSavedInManage: true,
    mxmMonthStatus,
    publishedAt: monthState?.publishedAt || null,
    autoFilledAt: monthState?.autoFilledAt || null,
    env: normE,
    today: await todayInInstitutionTz(),
    draftLabel: tpl.label,
    kpis: { workingCount, halfDayCount, examCount, leaveCount, editedDaysCount },
    days
  };
}

async function getClassWeekPayload(req, classId, { date, env } = {}) {
  const scope = await resolveMxmScope(req);
  const cls = await resolveTargetClass(scope, classId);
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const anchorDate = date || await todayInInstitutionTz();
  const weekDates = getWeekDates(anchorDate);

  const startDt = new Date(`${weekDates[0]}T00:00:00.000Z`);
  const endDt = new Date(`${weekDates[5]}T23:59:59.999Z`);
  const [ctx, calDocs, exams, leaves, mxmDocs] = await Promise.all([
    loadDeptTemplateContext([cls.deptId], [cls], normE),
    M.CalendarDay.find({ date: { $gte: startDt, $lte: endDt } }).lean(),
    M.Exam.find({
      status: { $in: ['upcoming', 'ongoing'] },
      $or: [{ Dates: { $in: weekDates } }, { 'sessions.date': { $in: weekDates } }]
    }).lean(),
    M.TeacherLeaveRequest.find({
      status: 'Approved',
      $or: [{ dates: { $in: weekDates } }, { fromDate: { $lte: weekDates[5] }, toDate: { $gte: weekDates[0] } }]
    }).lean(),
    M.MxmDay.find({ classId: cls._id, date: { $in: weekDates }, env: normE }).lean()
  ]);

  const calByDate = new Map(calDocs.map(cd => [cd.date instanceof Date ? todayIST(cd.date) : String(cd.date).slice(0, 10), cd]));
  const mxmByDate = new Map(mxmDocs.map(d => [d.date, d]));
  const tpl = getTemplateForClass(cls, normE, ctx);
  const timingSet = resolveTimingSetForClass(cls, ctx.timingSets);
  const dept = scope.allDepts.find(d => String(d._id) === String(cls.deptId));

  const uniqueWeekMonths = [...new Set(weekDates.map(d => d.slice(0, 7)))];
  const savedWeekMonths = new Set();
  for (const ym of uniqueWeekMonths) {
    if (await isMonthSavedInManage(ym)) savedWeekMonths.add(ym);
  }
  if (savedWeekMonths.size === 0) {
    return {
      department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
      classInfo: {
        _id: cls._id,
        name: cls.name,
        year: normalizeYearRoman(cls.year),
        sem: cls.sem,
        timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
      },
      canEdit: scope.canEditDept(cls.deptId),
      env: normE,
      monthSavedInManage: false,
      weekDates,
      draftLabel: tpl.label,
      timingSet,
      days: [],
      changes: []
    };
  }

  const days = [];
  const changes = [];
  for (const dateStr of weekDates) {
    if (!savedWeekMonths.has(dateStr.slice(0, 7))) {
      days.push({
        date: dateStr,
        month: dateStr.slice(0, 7),
        monthNotWeaved: true,
        dayType: 'leave',
        slots: [],
        activePeriods: 0,
        editCount: 0,
        subCount: 0
      });
      continue;
    }
    const examsOnDate = exams.filter(ex =>
      (ex.Dates || []).includes(dateStr) || (ex.sessions || []).some(s => String(s.date).slice(0, 10) === dateStr)
    );
    const dayObj = await computeComputedDay({
      classDoc: cls,
      dateStr,
      env: normE,
      ctx,
      calDay: calByDate.get(dateStr) || null,
      examsOnDate,
      leavesOnDate: leaves,
      existingMxm: mxmByDate.get(dateStr) || null
    });
    days.push(dayObj);

    for (const sl of dayObj.slots) {
      if (['edited', 'sub', 'cancelled', 'added'].includes(sl.state)) {
        changes.push({
          date: dateStr,
          period: sl.period,
          state: sl.state,
          subject: sl.now?.subject || sl.base?.subject || '',
          detail: sl.state === 'sub'
            ? `${sl.sub?.toName || sl.now?.teacher} for ${sl.sub?.fromName || sl.base?.teacher}`
            : sl.state === 'cancelled'
              ? `Cancelled by ${sl.updatedBy || 'Coordinator'}`
              : sl.now?.hall !== sl.base?.hall
                ? `Hall ${sl.base?.hall || '—'} to ${sl.now?.hall || '—'}`
                : `Edited (${sl.now?.subject || 'Slot'})`,
          kind: 'edit'
        });
      } else if (sl.state === 'exam' && sl.exam) {
        const already = changes.some(c => c.date === dateStr && c.kind === 'exam' && c.examTrackId === sl.exam.examTrackId);
        if (!already) {
          const examPeriods = dayObj.slots.filter(x => x.state === 'exam').map(x => x.period);
          changes.push({
            date: dateStr,
            period: examPeriods[0],
            periodRange: `P${Math.min(...examPeriods)}–P${Math.max(...examPeriods)}`,
            examTrackId: sl.exam.examTrackId,
            subject: sl.exam.examType || 'Exam',
            detail: `Exam ${sl.exam.title} covers these periods`,
            kind: 'exam'
          });
        }
      }
    }
  }

  return {
    department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
    classInfo: {
      _id: cls._id,
      name: cls.name,
      year: normalizeYearRoman(cls.year),
      sem: cls.sem,
      timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
    },
    canEdit: scope.canEditDept(cls.deptId),
    env: normE,
    monthSavedInManage: true,
    weekDates,
    draftLabel: tpl.label,
    timingSet,
    days,
    changes
  };
}

async function ensurePersistedDay(cls, dateStr, env, actor, ctx = null) {
  const normE = normEnv(env);
  let existing = await M.MxmDay.findOne({ classId: cls._id, date: dateStr, env: normE });
  if (existing) return existing;

  const localCtx = ctx || await loadDeptTemplateContext([cls.deptId], [cls], normE);
  const startDt = new Date(`${dateStr}T00:00:00.000Z`);
  const endDt = new Date(`${dateStr}T23:59:59.999Z`);
  const [calDay, examsOnDate, leavesOnDate] = await Promise.all([
    M.CalendarDay.findOne({ date: { $gte: startDt, $lte: endDt } }).lean(),
    M.Exam.find({
      status: { $in: ['upcoming', 'ongoing'] },
      $or: [{ Dates: dateStr }, { 'sessions.date': dateStr }]
    }).lean(),
    M.TeacherLeaveRequest.find({
      status: 'Approved',
      $or: [{ dates: dateStr }, { fromDate: { $lte: dateStr }, toDate: { $gte: dateStr } }]
    }).lean()
  ]);

  const computed = await computeComputedDay({
    classDoc: cls,
    dateStr,
    env: normE,
    ctx: localCtx,
    calDay,
    examsOnDate,
    leavesOnDate,
    existingMxm: null
  });

  existing = await M.MxmDay.create({
    trackId: makeTrackId('TR-MXMD'),
    classId: cls._id,
    className: cls.name,
    deptId: cls.deptId,
    deptCode: cls.deptCode || '',
    date: dateStr,
    month: dateStr.slice(0, 7),
    env: normE,
    dayType: computed.dayType,
    saturdayMode: computed.saturdayMode || '',
    saturdayDayOrder: computed.saturdayDayOrder || '',
    source: computed.source,
    slots: computed.slots,
    notes: computed.notes,
    rev: 1,
    needsAttention: computed.needsAttention,
    attentionItems: computed.attentionItems,
    updatedBy: actor?.name || 'Automatic',
    updatedById: actor?._id || null,
    updatedAt: new Date()
  });

  // Initial version snapshot (Rule M1 / M7)
  await M.MxmVersion.create({
    trackId: makeTrackId('TR-MXMV'),
    dayId: existing._id,
    classId: cls._id,
    date: dateStr,
    env: normE,
    versionNumber: 1,
    trigger: 'auto',
    summary: `Day created from ${computed.source.label}`,
    diffText: `Initial snapshot (${computed.dayType})`,
    authorName: 'Automatic',
    authorRole: 'System',
    snapshot: { dayType: existing.dayType, source: existing.source, slots: existing.slots, rev: 1 }
  });

  return existing;
}

async function getOrCreateDayPayload(req, classId, dateStr, { env } = {}) {
  const scope = await resolveMxmScope(req);
  const cls = await resolveTargetClass(scope, classId);
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const ctx = await loadDeptTemplateContext([cls.deptId], [cls], normE);
  const dept = scope.allDepts.find(d => String(d._id) === String(cls.deptId));

  const monthSaved = await isMonthSavedInManage(dateStr.slice(0, 7));
  if (!monthSaved) {
    const tpl = getTemplateForClass(cls, normE, ctx);
    const timingSet = resolveTimingSetForClass(cls, ctx.timingSets);
    return {
      department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
      classInfo: {
        _id: cls._id,
        name: cls.name,
        year: normalizeYearRoman(cls.year),
        sem: cls.sem,
        hallNo: cls.hallNo || '',
        timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
      },
      canEdit: scope.canEditDept(cls.deptId),
      monthSavedInManage: false,
      day: {
        date: dateStr,
        month: dateStr.slice(0, 7),
        monthNotWeaved: true,
        dayType: 'leave',
        slots: [],
        source: { label: tpl.label },
        timingSet
      },
      versions: [],
      ops: []
    };
  }

  const persisted = await ensurePersistedDay(cls, dateStr, normE, scope.user, ctx);

  const startDt = new Date(`${dateStr}T00:00:00.000Z`);
  const endDt = new Date(`${dateStr}T23:59:59.999Z`);
  const [calDay, examsOnDate, leavesOnDate, versions, ops] = await Promise.all([
    M.CalendarDay.findOne({ date: { $gte: startDt, $lte: endDt } }).lean(),
    M.Exam.find({
      status: { $in: ['upcoming', 'ongoing'] },
      $or: [{ Dates: dateStr }, { 'sessions.date': dateStr }]
    }).lean(),
    M.TeacherLeaveRequest.find({
      status: 'Approved',
      $or: [{ dates: dateStr }, { fromDate: { $lte: dateStr }, toDate: { $gte: dateStr } }]
    }).lean(),
    M.MxmVersion.find({ classId: cls._id, date: dateStr, env: normE }).sort({ versionNumber: -1 }).limit(30).lean(),
    M.MxmOp.find({ classId: cls._id, date: dateStr, env: normE }).sort({ when: -1 }).limit(40).lean()
  ]);

  const computed = await computeComputedDay({
    classDoc: cls,
    dateStr,
    env: normE,
    ctx,
    calDay,
    examsOnDate,
    leavesOnDate,
    existingMxm: persisted.toObject()
  });

  return {
    department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
    classInfo: {
      _id: cls._id,
      name: cls.name,
      year: normalizeYearRoman(cls.year),
      sem: cls.sem,
      hallNo: cls.hallNo || '',
      timingSetLabel: (computed.timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
    },
    canEdit: scope.canEditDept(cls.deptId),
    monthSavedInManage: true,
    day: computed,
    versions,
    ops
  };
}

async function notifyMxmProductionOrSub({ req, cls, dateStr, env, summary, action, subFrom, subTo }) {
  try {
    const actorName = req.user?.name || req.user?.fullName || 'Coordinator';
    if (env === 'production' && cls.deptId) {
      // Tell the department HOD when a Production one-day edit happens
      const coord = await getCoordinator(cls.deptId).catch(() => null);
      const hods = await M.Teacher.find({
        deptId: cls.deptId,
        $or: [
          { isHod: true },
          { 'specials.option': { $in: ['isHod', 'isSecondaryHod'] } }
        ]
      }).select('_id trackId name').lean().catch(() => []);
      for (const hod of hods) {
        if (String(hod._id) === String(req.user?._id)) continue;
        await sendNotice('mxm_prod_day_edit', {
          toTeacherId: hod._id,
          toTeacherTrackId: hod.trackId || '',
          from: actorName,
          fromRole: 'coordinator',
          title: `Manage × Matrix · ${cls.name} (${dateStr})`,
          message: `${actorName} updated ${cls.name} on ${dateStr}: ${summary}`,
          priority: 'Normal'
        }, { actor: req.user, reason: 'hod_notice' }).catch(() => {});
      }
      void coord;
    }

    if (action === 'substitute' || (action === 'reset_day' || action === 'reset_month' || action === 'reset_slot')) {
      const seenTeacherIds = new Set();
      for (const rawTarget of [subFrom, subTo].filter(Boolean)) {
        let targetId = rawTarget.teacherId || null;
        let targetTrackId = rawTarget.trackId || '';
        if (!targetId && rawTarget.name) {
          const escName = String(rawTarget.name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (escName) {
            const rx = new RegExp(`^${escName}$`, 'i');
            const foundT = await M.Teacher.findOne({ $or: [{ name: rx }, { fullName: rx }] }).select('_id trackId').lean().catch(() => null);
            if (foundT) {
              targetId = foundT._id;
              targetTrackId = targetTrackId || foundT.trackId || '';
            }
          }
        }
        if (!targetId && !targetTrackId) continue;
        const dedupKey = String(targetId || targetTrackId);
        if (seenTeacherIds.has(dedupKey)) continue;
        seenTeacherIds.add(dedupKey);
        await sendNotice('mxm_substitution', {
          toTeacherId: targetId || undefined,
          toTeacherTrackId: targetTrackId || undefined,
          from: actorName,
          fromRole: 'coordinator',
          title: `Substitution update · ${cls.name} (${dateStr})`,
          message: summary,
          priority: 'High'
        }, { actor: req.user, reason: 'substitution' }).catch(() => {});
      }
    }
  } catch { /* ignore notification errors */ }
}

async function performDayAction(req, classId, dateStr, body) {
  const scope = await resolveMxmScope(req);
  const cls = await resolveTargetClass(scope, classId);
  if (!scope.canEditDept(cls.deptId)) {
    const err = new Error('Only the department Timetable Coordinator can edit Manage × Matrix for this department (Rule M8)');
    err.status = 403;
    throw err;
  }

  const normE = normEnv(body.env);
  assertEnvAccess(scope, normE);
  if (!(await isMonthSavedInManage(dateStr.slice(0, 7)))) {
    const err = new Error(`Month ${dateStr.slice(0, 7)} is not weaved yet. Save this month in Manage → College Days first.`);
    err.status = 400;
    throw err;
  }
  const ctx = await loadDeptTemplateContext([cls.deptId], [cls], normE);
  const dayDoc = await ensurePersistedDay(cls, dateStr, normE, scope.user, ctx);

  const actorName = scope.user.name || scope.user.fullName || 'TTC';
  const period = body.period ? Number(body.period) : null;
  const action = body.action;
  const safeOid = (val) => (val && mongoose.isValidObjectId(val) ? val : null);

  const beforeSlots = JSON.parse(JSON.stringify(dayDoc.slots || []));
  const slots = dayDoc.slots || [];
  let summary = '';
  let diffText = '';
  let subNotifyFrom = null;
  let subNotifyTo = null;

  const findSlot = (p) => slots.find(s => Number(s.period) === Number(p));

  if (action === 'set_saturday_mode') {
    const dt = new Date(`${dateStr}T00:00:00.000Z`);
    if (dt.getUTCDay() !== 6) {
      const err = new Error('Saturday mode can only be changed on a Saturday');
      err.status = 400;
      throw err;
    }
    const tpl = getTemplateForClass(cls, normE, ctx);
    const hasSep = hasSeparateSaturdayTemplate(tpl.slotsObj);
    const reqMode = body.saturdayMode || (hasSep ? 'Mode 1' : 'Mode 2');
    if (reqMode === 'Mode 1' && !hasSep) {
      const err = new Error('No separate Saturday timetable found for this class; use Mode 2 to select Day Order');
      err.status = 400;
      throw err;
    }
    const chosenOrder = reqMode === 'Mode 2' ? (body.saturdayDayOrder || dayDoc.saturdayDayOrder || 'Monday') : '';
    dayDoc.saturdayMode = reqMode;
    dayDoc.saturdayDayOrder = chosenOrder;
    dayDoc.notes = reqMode === 'Mode 1' ? 'Sat TT (Mode 1)' : `Follows ${chosenOrder.slice(0, 3)}`;

    const startDt = new Date(`${dateStr}T00:00:00.000Z`);
    const endDt = new Date(`${dateStr}T23:59:59.999Z`);
    const calDay = await M.CalendarDay.findOne({ date: { $gte: startDt, $lte: endDt } }).lean();
    const computedFresh = await computeComputedDay({
      classDoc: cls,
      dateStr,
      env: normE,
      ctx,
      calDay,
      examsOnDate: [],
      leavesOnDate: [],
      existingMxm: { saturdayMode: reqMode, saturdayDayOrder: chosenOrder }
    });
    dayDoc.slots = slots.map(s => {
      if (s.state === 'exam') return s;
      const freshMatch = computedFresh.slots.find(f => Number(f.period) === Number(s.period));
      const base = freshMatch ? freshMatch.base : { subject: '', teacher: '', hall: '', kind: 'free', span: 1, isLab: false };
      return {
        ...s.toObject ? s.toObject() : s,
        base,
        now: { ...base },
        state: 'same',
        sub: {},
        templateChangedUnderneath: false,
        updatedAt: new Date(),
        updatedBy: actorName
      };
    });
    summary = reqMode === 'Mode 1'
      ? 'Saturday Mode 1 (Separate Saturday TT)'
      : `Saturday Mode 2 (Day Order: ${chosenOrder})`;
    diffText = summary;
  } else if (action === 'reset_day') {
    const startDt = new Date(`${dateStr}T00:00:00.000Z`);
    const endDt = new Date(`${dateStr}T23:59:59.999Z`);
    const calDay = await M.CalendarDay.findOne({ date: { $gte: startDt, $lte: endDt } }).lean();
    const computedFresh = await computeComputedDay({
      classDoc: cls,
      dateStr,
      env: normE,
      ctx,
      calDay,
      examsOnDate: [],
      leavesOnDate: [],
      existingMxm: dayDoc.saturdayMode ? { saturdayMode: dayDoc.saturdayMode, saturdayDayOrder: dayDoc.saturdayDayOrder } : null
    });
    // Preserve exam slots if any, reset all non-exam slots to base
    dayDoc.slots = slots.map(s => {
      if (s.state === 'exam') return s;
      const freshMatch = computedFresh.slots.find(f => Number(f.period) === Number(s.period));
      const base = freshMatch ? freshMatch.base : s.base;
      return {
        ...s.toObject ? s.toObject() : s,
        base,
        now: { ...base },
        state: 'same',
        sub: {},
        templateChangedUnderneath: false,
        updatedAt: new Date(),
        updatedBy: actorName
      };
    });
    summary = `Reset ${dateStr} to ${dayDoc.source?.label || normE}`;
    diffText = `All day edits cleared; follows ${dayDoc.source?.label || normE}`;
  } else {
    const sl = findSlot(period);
    if (!sl) {
      const err = new Error(`Period P${period} not found on ${dateStr}`);
      err.status = 400;
      throw err;
    }
    if (sl.state === 'exam') {
      const err = new Error('Exam periods are edited only in the Exam tab (Rule M5)');
      err.status = 400;
      throw err;
    }

    if (action === 'edit_slot' || action === 'add_slot') {
      const nextSubj = body.subject !== undefined ? String(body.subject).trim() : (sl.now?.subject || '');
      if (!nextSubj) {
        const err = new Error('Subject or event name is required');
        err.status = 400;
        throw err;
      }
      sl.now = {
        ...sl.now,
        subject: nextSubj,
        subjectCode: body.subjectCode !== undefined ? String(body.subjectCode).trim() : (sl.now?.subjectCode || ''),
        teacher: body.teacher !== undefined ? String(body.teacher).trim() : (sl.now?.teacher || ''),
        teacherId: body.teacherId !== undefined ? safeOid(body.teacherId) : (sl.now?.teacherId || null),
        teacherTrackId: body.teacherTrackId !== undefined ? String(body.teacherTrackId).trim() : (sl.now?.teacherTrackId || ''),
        hall: body.hall !== undefined ? String(body.hall).trim() : (sl.now?.hall || ''),
        roomId: body.roomId !== undefined ? safeOid(body.roomId) : (sl.now?.roomId || null),
        note: body.note !== undefined ? String(body.note).trim() : (sl.now?.note || ''),
        kind: body.kind || sl.now?.kind || 'single'
      };
      sl.kind = sl.now.kind || 'single';
      sl.state = action === 'add_slot' || !sl.base?.subject ? 'added' : 'edited';
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      summary = `${action === 'add_slot' ? 'Added' : 'Edited'} P${period} ${sl.now.subject || 'Slot'}`;
      diffText = `P${period} ${sl.base?.subject || 'Free'} -> ${sl.now.subject} (${sl.now.teacher || 'TBA'} · ${sl.now.hall || 'TBA'})`;
    } else if (action === 'substitute') {
      const fromName = sl.now?.teacher || sl.base?.teacher || 'Assigned faculty';
      const toName = String(body.teacher || body.substituteName || '').trim();
      if (!toName) {
        const err = new Error('Substitute teacher name is required');
        err.status = 400;
        throw err;
      }
      subNotifyFrom = { teacherId: sl.now?.teacherId || sl.base?.teacherId, trackId: sl.now?.teacherTrackId || sl.base?.teacherTrackId, name: fromName };
      subNotifyTo = { teacherId: safeOid(body.teacherId), trackId: body.teacherTrackId || '', name: toName };
      sl.sub = {
        fromName,
        fromTrackId: sl.now?.teacherTrackId || sl.base?.teacherTrackId || '',
        fromId: sl.now?.teacherId || sl.base?.teacherId || null,
        toName,
        toTrackId: body.teacherTrackId || '',
        toId: safeOid(body.teacherId),
        status: 'approved',
        reason: String(body.reason || '').trim()
      };
      sl.now = {
        ...sl.now,
        teacher: toName,
        teacherId: safeOid(body.teacherId),
        teacherTrackId: body.teacherTrackId || ''
      };
      sl.state = 'sub';
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      summary = `Substituted ${toName} for ${fromName} on P${period} ${sl.now?.subject || ''}`.trim();
      diffText = `P${period} ${sl.now?.subject || ''} teacher ${fromName} -> ${toName}`;
    } else if (action === 'change_hall') {
      const nextHall = String(body.hall || '').trim();
      if (!nextHall) {
        const err = new Error('Hall number is required');
        err.status = 400;
        throw err;
      }
      const prevHall = sl.now?.hall || sl.base?.hall || '—';
      sl.now = { ...sl.now, hall: nextHall, roomId: safeOid(body.roomId) };
      sl.state = 'edited';
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      summary = `Changed the hall of ${sl.now?.subject || 'Slot'}, P${period}, to ${nextHall}`;
      diffText = `P${period} ${sl.now?.subject || ''} hall ${prevHall} -> ${nextHall}`;
    } else if (action === 'swap') {
      const targetP = Number(body.targetPeriod);
      if (!Number.isInteger(targetP) || targetP === Number(period)) {
        const err = new Error('Choose a different target period to swap');
        err.status = 400;
        throw err;
      }
      const targetSlot = findSlot(targetP);
      if (!targetSlot || targetSlot.state === 'exam') {
        const err = new Error('Target period cannot be swapped');
        err.status = 400;
        throw err;
      }
      const copyA = JSON.parse(JSON.stringify(sl.now || {}));
      const copyB = JSON.parse(JSON.stringify(targetSlot.now || {}));
      sl.now = copyB;
      targetSlot.now = copyA;
      sl.state = 'edited';
      targetSlot.state = 'edited';
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      targetSlot.updatedAt = new Date();
      targetSlot.updatedBy = actorName;
      summary = `Swapped P${period} with P${targetP}`;
      diffText = `P${period} (${copyA.subject || 'Free'}) <-> P${targetP} (${copyB.subject || 'Free'})`;
    } else if (action === 'cancel') {
      sl.state = 'cancelled';
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      summary = `Cancelled ${sl.now?.subject || sl.base?.subject || 'Slot'}, P${period}`;
      diffText = `P${period} ${sl.now?.subject || ''} ${sl.now?.teacher || ''} · ${sl.now?.hall || ''} became Cancelled`.trim();
    } else if (action === 'undo_cancel' || action === 'reset_slot') {
      if (sl.state === 'sub' && (sl.sub?.toName || sl.sub?.fromName)) {
        subNotifyFrom = { teacherId: sl.sub.fromId, trackId: sl.sub.fromTrackId };
        subNotifyTo = { teacherId: sl.sub.toId, trackId: sl.sub.toTrackId };
      }
      sl.now = { ...(sl.base || {}) };
      sl.state = 'same';
      sl.sub = {};
      sl.templateChangedUnderneath = false;
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      summary = action === 'undo_cancel' ? `Restored cancelled P${period}` : `Reset P${period} to template`;
      diffText = `P${period} reset to ${sl.base?.subject || 'Free'}`;
    } else if (action === 'keep_mine') {
      sl.templateChangedUnderneath = false;
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      summary = `Kept day edit on P${period} over new template`;
      diffText = `P${period} kept ${sl.now?.subject || 'edit'}`;
    } else if (action === 'take_template') {
      const tpl = getTemplateForClass(cls, normE, ctx);
      const dt = new Date(`${dateStr}T00:00:00Z`);
      const effDay = dt.getUTCDay() === 6
        ? (dayDoc.saturdayMode === 'Mode 1' ? 'Saturday' : (dayDoc.saturdayDayOrder || 'Monday'))
        : DAY_NAMES[dt.getUTCDay()];
      const freshBase = pickSlotText(lookupTemplateSlot(tpl.slotsObj, effDay, period)) || { subject: '', teacher: '', hall: '', kind: 'free', span: 1, isLab: false };
      sl.base = freshBase;
      sl.now = { ...freshBase };
      sl.state = 'same';
      sl.sub = {};
      sl.templateChangedUnderneath = false;
      sl.updatedAt = new Date();
      sl.updatedBy = actorName;
      summary = `Accepted new template on P${period}`;
      diffText = `P${period} updated to template ${freshBase.subject || 'Free'}`;
    } else {
      const err = new Error(`Unsupported MxM action: ${action}`);
      err.status = 400;
      throw err;
    }
  }

  dayDoc.rev = Number(dayDoc.rev || 1) + 1;
  dayDoc.updatedBy = actorName;
  dayDoc.updatedById = scope.user._id || null;
  dayDoc.updatedAt = new Date();
  await dayDoc.save();

  const lastVer = await M.MxmVersion.findOne({ classId: cls._id, date: dateStr, env: normE }).sort({ versionNumber: -1 }).lean();
  const nextVerNum = (lastVer?.versionNumber || 0) + 1;

  await Promise.all([
    M.MxmOp.create({
      trackId: makeTrackId('TR-MXMO'),
      dayId: dayDoc._id,
      classId: cls._id,
      className: cls.name,
      date: dateStr,
      env: normE,
      period,
      action,
      summary,
      before: beforeSlots,
      after: dayDoc.slots,
      who: actorName,
      whoRole: scope.roleLabel,
      whoId: scope.user._id || null,
      when: new Date()
    }),
    M.MxmVersion.create({
      trackId: makeTrackId('TR-MXMV'),
      dayId: dayDoc._id,
      classId: cls._id,
      date: dateStr,
      env: normE,
      versionNumber: nextVerNum,
      trigger: action === 'reset_day' ? 'reset' : 'edit',
      summary,
      diffText,
      authorName: actorName,
      authorRole: scope.roleLabel,
      snapshot: { dayType: dayDoc.dayType, source: dayDoc.source, slots: dayDoc.slots, rev: dayDoc.rev }
    }),
    logAction({
      user: req.user,
      req,
      action: `mxm_${action}`,
      category: 'timetable',
      severity: normE === 'production' ? 'warn' : 'info',
      details: `${cls.name} (${dateStr}, ${normE}): ${summary}`,
      changes: { before: beforeSlots, after: dayDoc.slots }
    })
  ]);

  await notifyMxmProductionOrSub({
    req,
    cls,
    dateStr,
    env: normE,
    summary,
    action,
    subFrom: subNotifyFrom,
    subTo: subNotifyTo
  });

  return getOrCreateDayPayload(req, classId, dateStr, { env: normE });
}

async function getDayVersionsPayload(req, classId, dateStr, { env } = {}) {
  const scope = await resolveMxmScope(req);
  const cls = await resolveTargetClass(scope, classId);
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const [versions, ops] = await Promise.all([
    M.MxmVersion.find({ classId: cls._id, date: dateStr, env: normE }).sort({ versionNumber: -1 }).limit(50).lean(),
    M.MxmOp.find({ classId: cls._id, date: dateStr, env: normE }).sort({ when: -1 }).limit(50).lean()
  ]);
  return { versions, ops };
}

async function restoreDayVersion(req, classId, dateStr, { env, versionNumber, versionId } = {}) {
  const scope = await resolveMxmScope(req);
  const cls = await resolveTargetClass(scope, classId);
  if (!scope.canEditDept(cls.deptId)) {
    const err = new Error('Only the department Timetable Coordinator can restore MxM versions');
    err.status = 403;
    throw err;
  }

  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const dayDoc = await ensurePersistedDay(cls, dateStr, normE, scope.user);
  const targetQuery = { classId: cls._id, date: dateStr, env: normE };
  if (versionId && mongoose.isValidObjectId(versionId)) targetQuery._id = versionId;
  else if (versionNumber) targetQuery.versionNumber = Number(versionNumber);

  const targetVer = await M.MxmVersion.findOne(targetQuery).lean();
  if (!targetVer || !targetVer.snapshot || !Array.isArray(targetVer.snapshot.slots)) {
    const err = new Error('Target version snapshot not found');
    err.status = 404;
    throw err;
  }

  const actorName = scope.user.name || scope.user.fullName || 'TTC';
  const beforeSlots = JSON.parse(JSON.stringify(dayDoc.slots || []));
  dayDoc.slots = targetVer.snapshot.slots;
  dayDoc.rev = Number(dayDoc.rev || 1) + 1;
  dayDoc.updatedBy = actorName;
  dayDoc.updatedById = scope.user._id || null;
  dayDoc.updatedAt = new Date();
  await dayDoc.save();

  const lastVer = await M.MxmVersion.findOne({ classId: cls._id, date: dateStr, env: normE }).sort({ versionNumber: -1 }).lean();
  const nextVerNum = (lastVer?.versionNumber || 0) + 1;
  const summary = `Restored version ${targetVer.versionNumber}`;

  await Promise.all([
    M.MxmOp.create({
      trackId: makeTrackId('TR-MXMO'),
      dayId: dayDoc._id,
      classId: cls._id,
      className: cls.name,
      date: dateStr,
      env: normE,
      period: null,
      action: 'restore',
      summary,
      before: beforeSlots,
      after: dayDoc.slots,
      who: actorName,
      whoRole: scope.roleLabel,
      whoId: scope.user._id || null,
      when: new Date()
    }),
    M.MxmVersion.create({
      trackId: makeTrackId('TR-MXMV'),
      dayId: dayDoc._id,
      classId: cls._id,
      date: dateStr,
      env: normE,
      versionNumber: nextVerNum,
      trigger: 'restore',
      summary,
      diffText: `Restored state from version ${targetVer.versionNumber}`,
      authorName: actorName,
      authorRole: scope.roleLabel,
      snapshot: { dayType: dayDoc.dayType, source: dayDoc.source, slots: dayDoc.slots, rev: dayDoc.rev }
    }),
    logAction({
      user: req.user,
      req,
      action: 'mxm_restore',
      category: 'timetable',
      severity: normE === 'production' ? 'warn' : 'info',
      details: `${cls.name} (${dateStr}, ${normE}): ${summary}`
    })
  ]);

  return getOrCreateDayPayload(req, classId, dateStr, { env: normE });
}

async function prepareMonthForDepartment(req, deptId, { month, env } = {}) {
  const scope = await resolveMxmScope(req);
  if (!scope.canEditDept(deptId)) {
    const err = new Error('Only the department Timetable Coordinator can prepare a month');
    err.status = 403;
    throw err;
  }
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const bounds = getMonthBounds(month);
  if (!(await isMonthSavedInManage(bounds.monthKey))) {
    const err = new Error(`Month ${bounds.monthKey} is not weaved yet. Save this month in Manage → College Days first.`);
    err.status = 400;
    throw err;
  }
  const deptClasses = scope.classes.filter(c => String(c.deptId) === String(deptId));
  const ctx = await loadDeptTemplateContext([deptId], deptClasses, normE);

  const classProgress = [];
  for (const cls of deptClasses) {
    let createdCount = 0;
    let skippedEditedCount = 0;
    for (const dateStr of bounds.dates) {
      const existing = await M.MxmDay.findOne({ classId: cls._id, date: dateStr, env: normE }).lean();
      if (existing) {
        const hasEdits = (existing.slots || []).some(s => ['edited', 'sub', 'cancelled', 'added'].includes(s.state));
        if (hasEdits) {
          skippedEditedCount++;
          continue;
        }
      }
      if (!existing) {
        await ensurePersistedDay(cls, dateStr, normE, scope.user, ctx);
        createdCount++;
      }
    }
    classProgress.push({
      classId: cls._id,
      className: cls.name,
      createdCount,
      skippedEditedCount,
      status: 'done',
      pct: 100
    });
  }

  await logAction({
    user: req.user,
    req,
    action: 'mxm_prepare_month',
    category: 'timetable',
    severity: 'info',
    details: `Prepared ${bounds.monthKey} (${normE}) for ${deptClasses.length} classes`
  });

  return {
    month: bounds.monthKey,
    env: normE,
    totalClasses: deptClasses.length,
    totalDates: bounds.daysInMonth,
    classes: classProgress
  };
}

async function resetClassScope(req, classId, { scope: resetScope, date, month, env, confirmName } = {}) {
  const userScope = await resolveMxmScope(req);
  const cls = await resolveTargetClass(userScope, classId);
  if (!userScope.canEditDept(cls.deptId)) {
    const err = new Error('Only the department Timetable Coordinator can reset Manage × Matrix');
    err.status = 403;
    throw err;
  }

  const normE = normEnv(env);
  assertEnvAccess(userScope, normE);
  if (resetScope === 'month') {
    if (String(confirmName || '').trim().toLowerCase() !== String(cls.name || '').trim().toLowerCase()) {
      const err = new Error(`Please type "${cls.name}" to confirm resetting the whole month`);
      err.status = 400;
      throw err;
    }
  }

  let targetDates = [];
  if (resetScope === 'day') {
    targetDates = [date || await todayInInstitutionTz()];
  } else if (resetScope === 'week') {
    targetDates = getWeekDates(date || await todayInInstitutionTz());
  } else {
    targetDates = getMonthBounds(month).dates;
  }

  const actorName = userScope.user.name || userScope.user.fullName || 'TTC';
  const ctx = await loadDeptTemplateContext([cls.deptId], [cls], normE);
  let resetDaysCount = 0;
  let cancelledSubsCount = 0;

  for (const dateStr of targetDates) {
    const dayDoc = await M.MxmDay.findOne({ classId: cls._id, date: dateStr, env: normE });
    if (!dayDoc) continue;
    const hasEdits = (dayDoc.slots || []).some(s => ['edited', 'sub', 'cancelled', 'added'].includes(s.state));
    if (!hasEdits) continue;

    resetDaysCount++;
    const beforeSlots = JSON.parse(JSON.stringify(dayDoc.slots || []));
    const startDt = new Date(`${dateStr}T00:00:00.000Z`);
    const endDt = new Date(`${dateStr}T23:59:59.999Z`);
    const calDay = await M.CalendarDay.findOne({ date: { $gte: startDt, $lte: endDt } }).lean();
    const fresh = await computeComputedDay({
      classDoc: cls,
      dateStr,
      env: normE,
      ctx,
      calDay,
      examsOnDate: [],
      leavesOnDate: [],
      existingMxm: null
    });

    for (const s of dayDoc.slots || []) {
      if (s.state === 'sub' && s.sub?.toName) {
        cancelledSubsCount++;
        await notifyMxmProductionOrSub({
          req,
          cls,
          dateStr,
          env: normE,
          summary: `Substitution for ${cls.name} on ${dateStr} P${s.period} was cancelled due to ${resetScope} reset.`,
          action: 'reset_day',
          subTo: { teacherId: s.sub.toId, trackId: s.sub.toTrackId }
        });
      }
    }

    dayDoc.slots = (dayDoc.slots || []).map(s => {
      if (s.state === 'exam') return s;
      const freshMatch = fresh.slots.find(f => Number(f.period) === Number(s.period));
      const base = freshMatch ? freshMatch.base : s.base;
      return {
        ...(s.toObject ? s.toObject() : s),
        base,
        now: { ...base },
        state: 'same',
        sub: {},
        templateChangedUnderneath: false,
        updatedAt: new Date(),
        updatedBy: actorName
      };
    });
    dayDoc.rev = Number(dayDoc.rev || 1) + 1;
    dayDoc.updatedBy = actorName;
    dayDoc.updatedAt = new Date();
    await dayDoc.save();

    const lastVer = await M.MxmVersion.findOne({ classId: cls._id, date: dateStr, env: normE }).sort({ versionNumber: -1 }).lean();
    await Promise.all([
      M.MxmOp.create({
        trackId: makeTrackId('TR-MXMO'),
        dayId: dayDoc._id,
        classId: cls._id,
        className: cls.name,
        date: dateStr,
        env: normE,
        period: null,
        action: resetScope === 'week' ? 'reset_week' : (resetScope === 'month' ? 'reset_month' : 'reset_day'),
        summary: `Reset ${resetScope} to ${dayDoc.source?.label || normE}`,
        before: beforeSlots,
        after: dayDoc.slots,
        who: actorName,
        whoRole: userScope.roleLabel,
        whoId: userScope.user._id || null,
        when: new Date()
      }),
      M.MxmVersion.create({
        trackId: makeTrackId('TR-MXMV'),
        dayId: dayDoc._id,
        classId: cls._id,
        date: dateStr,
        env: normE,
        versionNumber: (lastVer?.versionNumber || 0) + 1,
        trigger: 'reset',
        summary: `Reset ${resetScope} to ${dayDoc.source?.label || normE}`,
        diffText: `Reset ${resetScope} cleared day edits`,
        authorName: actorName,
        authorRole: userScope.roleLabel,
        snapshot: { dayType: dayDoc.dayType, source: dayDoc.source, slots: dayDoc.slots, rev: dayDoc.rev }
      })
    ]);
  }

  await logAction({
    user: req.user,
    req,
    action: `mxm_reset_${resetScope}`,
    category: 'timetable',
    severity: normE === 'production' ? 'warn' : 'info',
    details: `${cls.name} (${normE}) ${resetScope} reset: ${resetDaysCount} day(s) reset, ${cancelledSubsCount} substitution(s) cancelled`
  });

  return {
    scope: resetScope,
    env: normE,
    resetDaysCount,
    cancelledSubsCount
  };
}

async function performMonthAction(req, classId, { env, month, action } = {}) {
  const scope = await resolveMxmScope(req);
  const cls = await resolveTargetClass(scope, classId);
  if (!scope.canEditDept(cls.deptId)) {
    const err = new Error('Only the department Timetable Coordinator can manage this month (Rule M8)');
    err.status = 403;
    throw err;
  }
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const bounds = getMonthBounds(month);
  if (!(await isMonthSavedInManage(bounds.monthKey))) {
    const err = new Error(`Month ${bounds.monthKey} is not weaved yet. Save this month in Manage → College Days first.`);
    err.status = 400;
    throw err;
  }

  const ctx = await loadDeptTemplateContext([cls.deptId], [cls], normE);
  for (const dateStr of bounds.dates) {
    await ensurePersistedDay(cls, dateStr, normE, scope.user, ctx);
  }

  const existingState = await M.MxmMonthState.findOne({ classId: cls._id, month: bounds.monthKey, env: normE }).lean();
  const now = new Date();
  let nextStatus = existingState?.status || 'draft';
  if (action === 'autofill') {
    nextStatus = existingState?.status === 'published' ? 'published' : 'draft';
  } else if (action === 'save_draft') {
    nextStatus = 'draft';
  } else if (action === 'publish') {
    nextStatus = 'published';
  }

  const updateFields = {
    deptId: cls.deptId || null,
    status: nextStatus,
    updatedBy: scope.user.name || scope.user.fullName || 'Coordinator',
    updatedById: scope.user._id || null
  };
  if (action === 'autofill') updateFields.autoFilledAt = now;
  if (action === 'publish') updateFields.publishedAt = now;

  await M.MxmMonthState.findOneAndUpdate(
    { classId: cls._id, month: bounds.monthKey, env: normE },
    {
      $set: updateFields,
      $setOnInsert: { trackId: makeTrackId('TR-MXMM'), classId: cls._id, month: bounds.monthKey, env: normE }
    },
    { upsert: true, returnDocument: 'after' }
  );

  await logAction({
    user: req.user,
    req,
    action: `mxm_month_${action}`,
    category: 'timetable',
    severity: action === 'publish' ? 'warn' : 'info',
    details: `${cls.name} (${bounds.monthKey}, ${normE}): month ${action} (${nextStatus})`
  });

  return getClassMonthPayload(req, classId, { month: bounds.monthKey, env: normE });
}

async function resolvePublishedClassesForUser(req) {
  const user = req.user;
  if (!user) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }

  const isStudent = user.role === 'student' || user.kind === 'student';
  if (isStudent) {
    let classId = user.classId || null;
    if (!classId && user._id) {
      const stu = await M.Student.findById(user._id).select('classId').lean().catch(() => null);
      classId = stu?.classId || null;
    }
    if (!classId) return [];
    const cls = await M.Class.findOne({ _id: classId, status: { $ne: 'archived' } }).lean();
    return cls ? [cls] : [];
  }

  const uId = user._id;
  const uTrack = String(user.trackId || '').trim();
  const orConds = [];
  if (uId && mongoose.isValidObjectId(uId)) {
    const oid = new mongoose.Types.ObjectId(uId);
    orConds.push({ advisorTeacherId: oid }, { secondaryAdvisorTeacherId: oid });
  }
  if (uTrack) {
    orConds.push({ advisorTeacherTrackId: uTrack }, { secondaryAdvisorTeacherTrackId: uTrack });
  }
  const specials = Array.isArray(user.specials) ? user.specials : [];
  const trackVals = [];
  specials.forEach(s => {
    if (s && (s.option === 'ClassAdvisorTrackId' || s.option === 'SecondaryClassAdvisorTrackId') && s.value) {
      trackVals.push(String(s.value).trim());
    }
  });
  if (trackVals.length) {
    orConds.push({ trackId: { $in: trackVals } }, { classTrackId: { $in: trackVals } });
  }
  if (user.advisorClassId && mongoose.isValidObjectId(user.advisorClassId)) {
    orConds.push({ _id: new mongoose.Types.ObjectId(user.advisorClassId) });
  }
  const directClasses = orConds.length
    ? await M.Class.find({ status: { $ne: 'archived' }, $or: orConds }).sort({ year: 1, name: 1 }).lean()
    : [];
  if (directClasses.length) return directClasses;

  const isInstAdmin = ttAccess.isRealSudoUser(user) || ttAccess.isPrincipalUser(user) || user.role === 'admin' || user.isSuperAdmin === true;
  if (isInstAdmin) {
    return M.Class.find({ status: { $ne: 'archived' } }).sort({ year: 1, name: 1 }).lean();
  }
  return [];
}

function pickPublishedTargetClass(classes, classIdParam) {
  if (!classes.length) {
    const err = new Error('No class timetable assigned to your account');
    err.status = 403;
    throw err;
  }
  if (!classIdParam) return classes[0];
  const found = classes.find(c => String(c._id) === String(classIdParam) || (c.trackId && String(c.trackId) === String(classIdParam)));
  if (!found) {
    const err = new Error('Access denied for this class timetable');
    err.status = 403;
    throw err;
  }
  return found;
}

async function getPublishedClassesPayload(req) {
  const classes = await resolvePublishedClassesForUser(req);
  return {
    classes: classes.map(c => ({
      _id: c._id,
      name: c.name,
      year: normalizeYearRoman(c.year),
      sem: c.sem,
      deptName: c.deptName || ''
    }))
  };
}

async function getPublishedMonthPayload(req, { classId, month } = {}) {
  const classes = await resolvePublishedClassesForUser(req);
  const cls = pickPublishedTargetClass(classes, classId);
  const bounds = getMonthBounds(month);
  const today = await todayInInstitutionTz();
  const timingSets = await M.TimingSet.find({}).lean();
  const timingSet = resolveTimingSetForClass(cls, timingSets);

  const pubState = await M.MxmMonthState.findOne({ classId: cls._id, month: bounds.monthKey, status: 'published' })
    .sort({ publishedAt: -1 })
    .lean();

  const classList = classes.map(c => ({ _id: c._id, name: c.name, year: normalizeYearRoman(c.year), sem: c.sem }));
  const classInfo = {
    _id: cls._id,
    name: cls.name,
    year: normalizeYearRoman(cls.year),
    sem: cls.sem,
    deptName: cls.deptName || '',
    hallNo: cls.hallNo || '',
    timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
  };

  if (!pubState) {
    return {
      published: false,
      readOnly: true,
      month: bounds.monthKey,
      today,
      classInfo,
      classes: classList,
      kpis: { workingCount: 0, halfDayCount: 0, examCount: 0, leaveCount: 0, editedDaysCount: 0 },
      days: []
    };
  }

  const pubEnv = pubState.env || 'production';
  const [ctx, support] = await Promise.all([
    loadDeptTemplateContext([cls.deptId], [cls], pubEnv),
    fetchMonthSupportData(bounds, [cls._id], pubEnv)
  ]);

  let workingCount = 0;
  let halfDayCount = 0;
  let examCount = 0;
  let leaveCount = 0;
  const days = [];
  for (const dateStr of bounds.dates) {
    const calDay = support.calByDate.get(dateStr) || null;
    const mxmDoc = support.mxmByClassDate.get(`${String(cls._id)}_${dateStr}`) || null;
    const examsOnDate = support.exams.filter(ex =>
      (ex.Dates || []).includes(dateStr) || (ex.sessions || []).some(s => String(s.date).slice(0, 10) === dateStr)
    );
    const dayObj = await computeComputedDay({
      classDoc: cls,
      dateStr,
      env: pubEnv,
      ctx,
      calDay,
      examsOnDate,
      leavesOnDate: support.leaves,
      existingMxm: mxmDoc
    });
    if (dayObj.dayType === 'working') workingCount++;
    else if (dayObj.dayType === 'half') halfDayCount++;
    else if (dayObj.dayType === 'exam') examCount++;
    else if (dayObj.dayType === 'leave') leaveCount++;
    days.push(dayObj);
  }

  return {
    published: true,
    publishedAt: pubState.publishedAt,
    readOnly: true,
    month: bounds.monthKey,
    today,
    classInfo,
    classes: classList,
    kpis: { workingCount, halfDayCount, examCount, leaveCount, editedDaysCount: 0 },
    days
  };
}

async function getPublishedWeekPayload(req, { classId, date } = {}) {
  const classes = await resolvePublishedClassesForUser(req);
  const cls = pickPublishedTargetClass(classes, classId);
  const today = await todayInInstitutionTz();
  const anchorDate = date || today;
  const weekDates = getWeekDates(anchorDate);
  const timingSets = await M.TimingSet.find({}).lean();
  const timingSet = resolveTimingSetForClass(cls, timingSets);

  const uniqueMonths = [...new Set(weekDates.map(d => d.slice(0, 7)))];
  const pubStates = await M.MxmMonthState.find({
    classId: cls._id,
    month: { $in: uniqueMonths },
    status: 'published'
  }).sort({ publishedAt: -1 }).lean();

  const pubByMonth = new Map();
  for (const ps of pubStates) {
    if (!pubByMonth.has(ps.month)) pubByMonth.set(ps.month, ps);
  }

  const classList = classes.map(c => ({ _id: c._id, name: c.name, year: normalizeYearRoman(c.year), sem: c.sem }));
  const classInfo = {
    _id: cls._id,
    name: cls.name,
    year: normalizeYearRoman(cls.year),
    sem: cls.sem,
    deptName: cls.deptName || '',
    timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
  };

  if (pubByMonth.size === 0) {
    return {
      published: false,
      readOnly: true,
      today,
      weekDates,
      classInfo,
      classes: classList,
      timingSet,
      days: []
    };
  }

  const startDt = new Date(`${weekDates[0]}T00:00:00.000Z`);
  const endDt = new Date(`${weekDates[5]}T23:59:59.999Z`);
  const envsNeeded = [...new Set([...pubByMonth.values()].map(x => x.env || 'production'))];
  const [calDocs, exams, leaves, mxmDocs] = await Promise.all([
    M.CalendarDay.find({ date: { $gte: startDt, $lte: endDt } }).lean(),
    M.Exam.find({
      status: { $in: ['upcoming', 'ongoing'] },
      $or: [{ Dates: { $in: weekDates } }, { 'sessions.date': { $in: weekDates } }]
    }).lean(),
    M.TeacherLeaveRequest.find({
      status: 'Approved',
      $or: [{ dates: { $in: weekDates } }, { fromDate: { $lte: weekDates[5] }, toDate: { $gte: weekDates[0] } }]
    }).lean(),
    M.MxmDay.find({ classId: cls._id, date: { $in: weekDates }, env: { $in: envsNeeded } }).lean()
  ]);

  const calByDate = new Map(calDocs.map(cd => [cd.date instanceof Date ? todayIST(cd.date) : String(cd.date).slice(0, 10), cd]));
  const ctxByEnv = new Map();
  for (const e of envsNeeded) {
    ctxByEnv.set(e, await loadDeptTemplateContext([cls.deptId], [cls], e));
  }

  const days = [];
  for (const dateStr of weekDates) {
    const ps = pubByMonth.get(dateStr.slice(0, 7));
    if (!ps) {
      days.push({ date: dateStr, month: dateStr.slice(0, 7), notPublished: true, dayType: 'leave', slots: [], activePeriods: 0 });
      continue;
    }
    const pubEnv = ps.env || 'production';
    const mxmDoc = mxmDocs.find(m => m.date === dateStr && m.env === pubEnv) || null;
    const examsOnDate = exams.filter(ex =>
      (ex.Dates || []).includes(dateStr) || (ex.sessions || []).some(s => String(s.date).slice(0, 10) === dateStr)
    );
    const dayObj = await computeComputedDay({
      classDoc: cls,
      dateStr,
      env: pubEnv,
      ctx: ctxByEnv.get(pubEnv),
      calDay: calByDate.get(dateStr) || null,
      examsOnDate,
      leavesOnDate: leaves,
      existingMxm: mxmDoc
    });
    days.push(dayObj);
  }

  return {
    published: true,
    readOnly: true,
    today,
    weekDates,
    classInfo,
    classes: classList,
    timingSet,
    days
  };
}

async function getPublishedDayPayload(req, { classId, date } = {}) {
  const classes = await resolvePublishedClassesForUser(req);
  const cls = pickPublishedTargetClass(classes, classId);
  const today = await todayInInstitutionTz();
  const monthKey = String(date || today).slice(0, 7);
  const timingSets = await M.TimingSet.find({}).lean();
  const timingSet = resolveTimingSetForClass(cls, timingSets);

  const pubState = await M.MxmMonthState.findOne({ classId: cls._id, month: monthKey, status: 'published' })
    .sort({ publishedAt: -1 })
    .lean();

  const classList = classes.map(c => ({ _id: c._id, name: c.name, year: normalizeYearRoman(c.year), sem: c.sem }));
  const classInfo = {
    _id: cls._id,
    name: cls.name,
    year: normalizeYearRoman(cls.year),
    sem: cls.sem,
    deptName: cls.deptName || '',
    timingSetLabel: (timingSet?.code === 'SET_2' || cls.timingSetCode === 'SET_2') ? 'Timing set 2' : 'Timing set 1'
  };

  if (!pubState) {
    return {
      published: false,
      readOnly: true,
      today,
      classInfo,
      classes: classList,
      day: { date, month: monthKey, notPublished: true, slots: [], timingSet }
    };
  }

  const pubEnv = pubState.env || 'production';
  const startDt = new Date(`${date}T00:00:00.000Z`);
  const endDt = new Date(`${date}T23:59:59.999Z`);
  const [ctx, calDay, examsOnDate, leavesOnDate, mxmDoc] = await Promise.all([
    loadDeptTemplateContext([cls.deptId], [cls], pubEnv),
    M.CalendarDay.findOne({ date: { $gte: startDt, $lte: endDt } }).lean(),
    M.Exam.find({
      status: { $in: ['upcoming', 'ongoing'] },
      $or: [{ Dates: date }, { 'sessions.date': date }]
    }).lean(),
    M.TeacherLeaveRequest.find({
      status: 'Approved',
      $or: [{ dates: date }, { fromDate: { $lte: date }, toDate: { $gte: date } }]
    }).lean(),
    M.MxmDay.findOne({ classId: cls._id, date, env: pubEnv }).lean()
  ]);

  const dayObj = await computeComputedDay({
    classDoc: cls,
    dateStr: date,
    env: pubEnv,
    ctx,
    calDay,
    examsOnDate,
    leavesOnDate,
    existingMxm: mxmDoc
  });

  return {
    published: true,
    publishedAt: pubState.publishedAt,
    readOnly: true,
    today,
    classInfo,
    classes: classList,
    day: dayObj
  };
}

function normTeacherText(v) {
  return String(v || '').trim().toLowerCase();
}

function buildTeacherMatcher(tDoc) {
  const idStr = tDoc && tDoc._id ? String(tDoc._id) : '';
  const trackStr = String(tDoc?.trackId || '').trim();
  const names = new Set(
    [tDoc?.name, tDoc?.fullName, tDoc?.displayName]
      .map(normTeacherText)
      .filter(Boolean)
  );
  return { idStr, trackStr, names };
}

function slotSideMatches(side, m) {
  if (!side) return false;
  if (side.teacherId && m.idStr && String(side.teacherId) === m.idStr) return true;
  if (side.teacherTrackId && m.trackStr && String(side.teacherTrackId).trim() === m.trackStr) return true;
  const nm = normTeacherText(side.teacher || side.teacherName || '');
  return Boolean(nm && m.names.has(nm));
}

function slotMatchesSubRecord(sl, m) {
  if (!sl || sl.state !== 'sub') return false;
  const sub = sl.sub || {};
  if (sub.toId && m.idStr && String(sub.toId) === m.idStr) return 'in';
  if (sub.toName && m.names.has(normTeacherText(sub.toName))) return 'in';
  if (sub.fromId && m.idStr && String(sub.fromId) === m.idStr) return 'out';
  if (sub.fromName && m.names.has(normTeacherText(sub.fromName))) return 'out';
  return null;
}

function buildFacultyLeaveMap(m, leaves, dates) {
  const dateSet = new Set(dates || []);
  const out = new Map();
  for (const lv of (leaves || [])) {
    const lvMatch = (lv.teacherId && m.idStr && String(lv.teacherId) === m.idStr)
      || (lv.teacherTrackId && m.trackStr && String(lv.teacherTrackId).trim() === m.trackStr)
      || (lv.teacherName && m.names.has(normTeacherText(lv.teacherName)));
    if (!lvMatch) continue;
    const covered = new Set(Array.isArray(lv.dates) ? lv.dates : []);
    for (const ds of dateSet) {
      if (covered.has(ds) || (lv.fromDate && lv.toDate && ds >= lv.fromDate && ds <= lv.toDate)) {
        if (!out.has(ds)) {
          out.set(ds, {
            requestId: lv.requestId || String(lv._id || ''),
            leaveType: lv.leaveType || lv.category || 'Leave',
            category: lv.category || 'Leave',
            slot: lv.slot || 'Full Day',
            coverage: lv.coverage || 'full_day',
            periods: Array.isArray(lv.periods) ? lv.periods : [],
            reason: lv.reason || ''
          });
        }
      }
    }
  }
  return out;
}

function leaveCoversPeriod(leaveInfo, periodNum, lunchAfter) {
  if (!leaveInfo) return false;
  const cov = String(leaveInfo.coverage || '').toLowerCase();
  const sl = String(leaveInfo.slot || '').toLowerCase();
  if (cov === 'full_day' || sl === 'full day') return true;
  if (cov === 'fn' || sl === 'fn') return Number(periodNum) <= Number(lunchAfter || 5);
  if (cov === 'an' || sl === 'an') return Number(periodNum) > Number(lunchAfter || 5);
  if (cov === 'periods' || sl === 'custom hours') {
    return Array.isArray(leaveInfo.periods) && leaveInfo.periods.map(Number).includes(Number(periodNum));
  }
  return true;
}

function buildFacultyOverviewSummaries({ teachers, allClasses, visibleDeptIds, ctx, support, mxmMonthDocs, bounds }) {
  const classNameById = new Map((allClasses || []).map(c => [String(c._id), c.name]));
  const calDefaultByDate = new Map();
  if (support.monthSavedInManage) {
    for (const dateStr of bounds.dates) {
      const calDay = support.calByDate.get(dateStr) || null;
      const dt = new Date(`${dateStr}T00:00:00Z`);
      const dow = dt.getUTCDay();
      let type = dow === 0 ? 'leave' : 'working';
      if (calDay && Array.isArray(calDay.details) && calDay.details.length) {
        const l = String(calDay.details[0]?.dayType || '').toLowerCase();
        if (['leave', 'holiday', 'vacation'].includes(l)) type = 'leave';
        else if (l === 'half-day' || l === 'half') type = 'half';
      }
      calDefaultByDate.set(dateStr, { dow, type });
    }
  }

  // Pre-index class templates per teacher
  const tplClassesByTeacherKey = new Map();
  const tplSlotsByTeacherKey = new Map();
  const addKeyHit = (key, clsName, isSlot) => {
    if (!key) return;
    if (!tplClassesByTeacherKey.has(key)) tplClassesByTeacherKey.set(key, new Set());
    tplClassesByTeacherKey.get(key).add(clsName);
    if (isSlot) tplSlotsByTeacherKey.set(key, (tplSlotsByTeacherKey.get(key) || 0) + 1);
  };
  for (const cls of (allClasses || [])) {
    const tpl = getTemplateForClass(cls, 'production', ctx);
    for (const raw of Object.values(tpl?.slotsObj || {})) {
      if (!raw || raw.isSpanContinuation) continue;
      if (raw.teacherId) addKeyHit(`id:${String(raw.teacherId)}`, cls.name, true);
      if (raw.teacherTrackId) addKeyHit(`tr:${String(raw.teacherTrackId).trim()}`, cls.name, true);
      const nm = normTeacherText(raw.teacher || raw.teacherName);
      if (nm) addKeyHit(`nm:${nm}`, cls.name, true);
    }
  }

  // Pre-index MxmDay subs/edits per teacher key
  const subDatesByKey = new Map();
  const editedDatesByKey = new Map();
  const subsCountByKey = new Map();
  const addMxmKey = (key, dateStr, isSub) => {
    if (!key) return;
    if (!editedDatesByKey.has(key)) editedDatesByKey.set(key, new Set());
    editedDatesByKey.get(key).add(dateStr);
    if (isSub) {
      if (!subDatesByKey.has(key)) subDatesByKey.set(key, new Set());
      subDatesByKey.get(key).add(dateStr);
      subsCountByKey.set(key, (subsCountByKey.get(key) || 0) + 1);
    }
  };
  for (const doc of (mxmMonthDocs || [])) {
    for (const sl of (doc.slots || [])) {
      if (!sl || sl.isSpanContinuation) continue;
      const isEdit = ['edited', 'sub', 'cancelled', 'added'].includes(sl.state);
      const isSub = sl.state === 'sub';
      const cname = classNameById.get(String(doc.classId)) || '';
      const keysForSlot = new Set();
      [sl.now, sl.base].forEach(side => {
        if (!side) return;
        if (side.teacherId) keysForSlot.add(`id:${String(side.teacherId)}`);
        if (side.teacherTrackId) keysForSlot.add(`tr:${String(side.teacherTrackId).trim()}`);
        const nm = normTeacherText(side.teacher || side.teacherName);
        if (nm) keysForSlot.add(`nm:${nm}`);
      });
      if (sl.sub?.toId) keysForSlot.add(`id:${String(sl.sub.toId)}`);
      if (sl.sub?.toName) keysForSlot.add(`nm:${normTeacherText(sl.sub.toName)}`);
      if (sl.sub?.fromId) keysForSlot.add(`id:${String(sl.sub.fromId)}`);
      if (sl.sub?.fromName) keysForSlot.add(`nm:${normTeacherText(sl.sub.fromName)}`);
      keysForSlot.forEach(k => {
        if (cname) addKeyHit(k, cname, false);
        if (isEdit) addMxmKey(k, doc.date, isSub);
      });
    }
  }

  const out = [];
  for (const t of (teachers || [])) {
    const did = t.deptId ? String(t.deptId) : '';
    if (visibleDeptIds && visibleDeptIds.size && did && !visibleDeptIds.has(did)) continue;
    const m = buildTeacherMatcher(t);
    const keys = [];
    if (m.idStr) keys.push(`id:${m.idStr}`);
    if (m.trackStr) keys.push(`tr:${m.trackStr}`);
    m.names.forEach(nm => keys.push(`nm:${nm}`));

    const clsSet = new Set();
    let weeklySlots = 0;
    const subDates = new Set();
    const editDates = new Set();
    let subsCount = 0;
    for (const k of keys) {
      (tplClassesByTeacherKey.get(k) || []).forEach(c => clsSet.add(c));
      if (!weeklySlots) weeklySlots = tplSlotsByTeacherKey.get(k) || 0;
      (subDatesByKey.get(k) || []).forEach(d => subDates.add(d));
      (editedDatesByKey.get(k) || []).forEach(d => editDates.add(d));
      subsCount = Math.max(subsCount, subsCountByKey.get(k) || 0);
    }

    const leaveMap = buildFacultyLeaveMap(m, support.leaves, bounds.dates);
    const heatmap = [];
    for (const dateStr of bounds.dates) {
      const def = calDefaultByDate.get(dateStr) || {
        dow: new Date(`${dateStr}T00:00:00Z`).getUTCDay(),
        type: new Date(`${dateStr}T00:00:00Z`).getUTCDay() === 0 ? 'leave' : 'working'
      };
      heatmap.push({
        date: dateStr,
        dow: def.dow,
        type: def.type,
        onLeave: leaveMap.has(dateStr),
        hasSub: subDates.has(dateStr),
        edited: editDates.has(dateStr)
      });
    }

    out.push({
      _id: t._id,
      name: t.name || t.fullName,
      fullName: t.fullName || t.name || '',
      displayName: (t.displayName && String(t.displayName).trim()) || t.fullName || t.name || '',
      trackId: t.trackId || '',
      deptId: t.deptId,
      deptCode: t.deptCode || '',
      designation: t.designation || '',
      weeklySlots,
      classCount: clsSet.size,
      classesList: Array.from(clsSet).sort(),
      subsCount,
      editedDaysCount: editDates.size,
      leaveDaysCount: leaveMap.size,
      heatmap
    });
  }
  return out;
}

async function resolveTargetTeacher(scope, teacherId) {
  let tDoc = null;
  if (mongoose.isValidObjectId(teacherId)) {
    tDoc = await M.Teacher.findById(teacherId).lean();
  }
  if (!tDoc) {
    tDoc = await M.Teacher.findOne({ trackId: String(teacherId || '').trim() }).lean();
  }
  if (!tDoc) {
    const err = new Error('Faculty member not found');
    err.status = 404;
    throw err;
  }
  const canViewAll = scope.isSudo || scope.isPrincipal || scope.isAdmin || scope.isTtc || scope.isHod;
  if (!canViewAll && String(tDoc._id) !== String(scope.user?._id)) {
    const err = new Error('Access denied for this faculty schedule');
    err.status = 403;
    throw err;
  }
  return tDoc;
}

async function resolveSignedInTeacherDoc(req) {
  const user = req.user;
  if (!user) {
    const err = new Error('Authentication required');
    err.status = 401;
    throw err;
  }
  if (user.role === 'student' || user.kind === 'student') {
    const err = new Error('Faculty schedule is not available for students');
    err.status = 403;
    throw err;
  }
  let tDoc = null;
  if (user._id && mongoose.isValidObjectId(user._id)) {
    tDoc = await M.Teacher.findById(user._id).lean();
  }
  if (!tDoc && user.trackId) {
    tDoc = await M.Teacher.findOne({ trackId: String(user.trackId).trim() }).lean();
  }
  if (!tDoc) {
    const err = new Error('Teacher profile not found for signed-in user');
    err.status = 404;
    throw err;
  }
  return tDoc;
}

function getPeriodTimingForClassDay(timingSet, periodNum) {
  const p = Number(periodNum);
  const periods = (timingSet && Array.isArray(timingSet.periods)) ? timingSet.periods : [];
  const hit = periods.find(x => !x.isBreak && Number(x.periodNumber) === p);
  if (hit && hit.start && hit.end) return [hit.start, hit.end];
  const fallback = [
    ['08:30', '09:15'], ['09:15', '10:00'], ['10:00', '10:45'], ['11:00', '11:45'],
    ['11:45', '12:30'], ['12:30', '13:15'], ['14:00', '14:45'], ['14:45', '15:30'], ['15:45', '16:30']
  ];
  return fallback[p - 1] || ['', ''];
}

async function buildFacultyCalendarDays({ teacherDoc, dates, env = 'production', includeAttendance = false }) {
  const normE = normEnv(env);
  const m = buildTeacherMatcher(teacherDoc);
  const dateList = Array.isArray(dates) ? dates : [];
  const firstDate = dateList[0];
  const lastDate = dateList[dateList.length - 1] || firstDate;
  const startDt = new Date(`${firstDate}T00:00:00.000Z`);
  const endDt = new Date(`${lastDate}T23:59:59.999Z`);
  const monthsNeeded = [...new Set(dateList.map(d => d.slice(0, 7)))];

  const [allClasses, calDocs, exams, leaves, mxmDocs] = await Promise.all([
    M.Class.find({ status: { $ne: 'archived' } }).sort({ year: 1, name: 1 }).lean(),
    M.CalendarDay.find({
      $or: [
        { date: { $gte: startDt, $lte: endDt } },
        ...monthsNeeded.map(ym => ({ month: ym.slice(5, 7), year: ym.slice(0, 4) }))
      ]
    }).lean(),
    M.Exam.find({
      status: { $in: ['upcoming', 'ongoing'] },
      $or: [{ Dates: { $in: dateList } }, { 'sessions.date': { $in: dateList } }]
    }).lean(),
    M.TeacherLeaveRequest.find({
      status: { $in: ['Approved', 'approved'] },
      $or: [
        { dates: { $in: dateList } },
        { fromDate: { $lte: lastDate }, toDate: { $gte: firstDate } }
      ]
    }).lean(),
    M.MxmDay.find({ date: { $in: dateList }, env: normE }).lean()
  ]);

  const deptIds = [...new Set(allClasses.map(c => c.deptId).filter(Boolean).map(String))];
  const ctx = await loadDeptTemplateContext(deptIds, allClasses, normE);

  const calByDate = new Map();
  for (const cd of calDocs) {
    const key = cd.date instanceof Date ? todayIST(cd.date) : String(cd.date || '').slice(0, 10);
    if (key) calByDate.set(key, cd);
  }
  const mxmByClassDate = new Map();
  const mxmHitClasses = new Set();
  for (const doc of mxmDocs) {
    mxmByClassDate.set(`${String(doc.classId)}_${doc.date}`, doc);
    for (const sl of (doc.slots || [])) {
      if (slotSideMatches(sl?.now, m) || slotSideMatches(sl?.base, m) || slotMatchesSubRecord(sl, m)) {
        mxmHitClasses.add(String(doc.classId));
      }
    }
  }

  const candidateClasses = allClasses.filter(cls => {
    if (mxmHitClasses.has(String(cls._id))) return true;
    const tpl = getTemplateForClass(cls, normE, ctx);
    return Object.values(tpl?.slotsObj || {}).some(raw => slotSideMatches(raw, m));
  });

  const sectionsByClassId = new Map();
  let sessionsByKey = new Map();
  let attByClassDate = new Map();
  let subjectsList = [];
  if (includeAttendance) {
    const candIds = candidateClasses.map(c => c._id);
    const [secDocs, sessDocs, attDocs, subDocs] = await Promise.all([
      candIds.length ? M.SectionTimetable.find({ classId: { $in: candIds } }).select('classId headTrackId').lean() : [],
      candIds.length ? M.ClassSession.find({ classId: { $in: candIds }, date: { $in: dateList } }).lean() : [],
      candIds.length ? M.ClassAttendance.find({ classId: { $in: candIds }, date: { $gte: startDt, $lte: endDt } }).lean() : [],
      M.Subject.find({}).select('name code shortForm shortName').lean()
    ]);
    secDocs.forEach(s => sectionsByClassId.set(String(s.classId), s));
    sessDocs.forEach(cs => sessionsByKey.set(`${String(cs.classId)}_${cs.date}_${Number(cs.periodNumber)}`, cs));
    attDocs.forEach(at => {
      const ds = at.date instanceof Date ? todayIST(at.date) : String(at.date || '').slice(0, 10);
      attByClassDate.set(`${String(at.classId)}_${ds}`, at);
    });
    subjectsList = subDocs || [];
  }

  const leaveMap = buildFacultyLeaveMap(m, leaves, dateList);
  const days = [];

  for (const dateStr of dateList) {
    const calDay = calByDate.get(dateStr) || null;
    const dt = new Date(`${dateStr}T00:00:00Z`);
    const dow = dt.getUTCDay();
    const examsOnDate = exams.filter(ex =>
      (ex.Dates || []).includes(dateStr) || (ex.sessions || []).some(s => String(s.date).slice(0, 10) === dateStr)
    );
    const leaveInfo = leaveMap.get(dateStr) || null;
    const teacherOnLeave = Boolean(leaveInfo);

    let dayType = dow === 0 ? 'leave' : 'working';
    let holidayReason = dow === 0 ? 'Sunday' : '';
    let calendarComment = calDay?.comment || '';
    let saturdayFollows = '';
    if (calDay && Array.isArray(calDay.details) && calDay.details.length) {
      const l = String(calDay.details[0]?.dayType || '').toLowerCase();
      if (['leave', 'holiday', 'vacation'].includes(l)) {
        dayType = 'leave';
        holidayReason = calDay.details[0]?.holidayReason || calDay.comment || 'College Holiday';
      } else if (l === 'half-day' || l === 'half') {
        dayType = 'half';
      }
      saturdayFollows = calDay.details[0]?.dayOrder || '';
    } else if (dow === 6 && dayType !== 'leave') {
      const resolved = await resolveSaturdayWeekday(dateStr).catch(() => null);
      if (resolved && typeof resolved === 'string') saturdayFollows = resolved;
    }

    const slots = [];
    let subInCount = 0;
    let subOutCount = 0;
    let cancelledCount = 0;
    let editCount = 0;
    let activePeriods = 0;
    let sawNonLeaveClass = false;
    let sawExamClass = false;

    for (const cls of candidateClasses) {
      const mxmDoc = mxmByClassDate.get(`${String(cls._id)}_${dateStr}`) || null;
      const clsDay = await computeComputedDay({
        classDoc: cls,
        dateStr,
        env: normE,
        ctx,
        calDay,
        examsOnDate,
        leavesOnDate: leaves,
        existingMxm: mxmDoc
      });
      if (clsDay.dayType !== 'leave') sawNonLeaveClass = true;
      if (clsDay.dayType === 'exam') sawExamClass = true;
      if (clsDay.saturdayFollows && !saturdayFollows) saturdayFollows = clsDay.saturdayFollows;
      if (clsDay.calendarComment && !calendarComment) calendarComment = clsDay.calendarComment;

      for (const sl of (clsDay.slots || [])) {
        if (!sl || sl.isSpanContinuation) continue;
        const nowMatch = slotSideMatches(sl.now, m);
        const subDir = slotMatchesSubRecord(sl, m);
        const baseMatch = slotSideMatches(sl.base, m);
        const isSubIn = Boolean(sl.state === 'sub' && (subDir === 'in' || (nowMatch && !baseMatch)));
        const isSubOut = Boolean(sl.state === 'sub' && !isSubIn && (subDir === 'out' || baseMatch));
        if (!nowMatch && !isSubIn && !isSubOut) continue;

        const [start, end] = getPeriodTimingForClassDay(clsDay.timingSet, sl.period);
        const span = Math.max(1, Number(sl.now?.span || sl.base?.span || 1));
        const pNums = Array.from({ length: span }, (_, idx) => Number(sl.period) + idx);
        const subjStr = isSubOut
          ? (sl.base?.subject || sl.now?.subject || 'Class')
          : (sl.now?.subject || sl.base?.subject || 'Class');
        const hallStr = isSubOut
          ? (sl.base?.hall || sl.now?.hall || cls.hallNo || '')
          : (sl.now?.hall || sl.base?.hall || cls.hallNo || '');

        const periodLeave = !isSubIn && !isSubOut && sl.state !== 'cancelled' && sl.state !== 'exam'
          && leaveCoversPeriod(leaveInfo, sl.period, clsDay.lunchAfter);

        let slotState = sl.state || 'same';
        let status = 'scheduled';
        let role = 'owner';
        let note = '';

        if (isSubIn) {
          slotState = 'sub_in';
          status = 'scheduled';
          role = 'substitute';
          subInCount++;
          note = `Substitute for ${sl.sub?.fromName || sl.base?.teacher || 'Faculty'}`;
        } else if (isSubOut) {
          slotState = 'sub_out';
          status = 'substituted';
          role = 'owner';
          subOutCount++;
          note = `Covered by ${sl.sub?.toName || sl.now?.teacher || 'Substitute'}`;
        } else if (sl.state === 'cancelled') {
          status = 'cancelled';
          cancelledCount++;
          editCount++;
          note = sl.attention?.title || 'Period cancelled';
        } else if (periodLeave) {
          slotState = 'leave';
          status = 'leave';
          note = `On Approved Leave (${leaveInfo.slot || 'Full Day'})`;
        } else if (sl.state === 'exam') {
          status = 'exam';
        } else if (['edited', 'added'].includes(sl.state)) {
          editCount++;
        }

        if (status === 'scheduled') activePeriods++;

        const slotPayload = {
          period: Number(sl.period),
          periodNumber: Number(sl.period),
          periodNumbers: pNums,
          periods: pNums,
          span,
          start,
          end,
          classId: String(cls._id),
          classTrackId: cls.trackId || '',
          className: cls.name,
          timingSetCode: clsDay.timingSet?.code || cls.timingSetCode || 'SET_1',
          subject: subjStr,
          subjectName: subjStr,
          subjectCode: sl.now?.subjectCode || sl.base?.subjectCode || '',
          subjectId: (sl.now?.subjectId || sl.base?.subjectId) ? String(sl.now?.subjectId || sl.base?.subjectId) : null,
          hall: hallStr,
          hallNo: hallStr,
          room: hallStr,
          isLab: Boolean(sl.now?.isLab || sl.base?.isLab),
          state: slotState,
          status,
          role,
          onLeave: periodLeave,
          subInfo: (isSubIn || isSubOut) ? {
            kind: isSubIn ? 'sub_in' : 'sub_out',
            fromName: sl.sub?.fromName || sl.base?.teacher || '',
            toName: sl.sub?.toName || sl.now?.teacher || ''
          } : null,
          originalTeacher: sl.sub?.fromName || sl.base?.teacher || '',
          substituteTeacher: sl.sub?.toName || sl.now?.teacher || '',
          exam: sl.exam || null,
          note
        };

        if (includeAttendance) {
          const secDoc = sectionsByClassId.get(String(cls._id));
          slotPayload.headTrackId = secDoc?.headTrackId || '';
          const sSess = sessionsByKey.get(`${String(cls._id)}_${dateStr}_${Number(sl.period)}`);
          slotPayload.sessionId = sSess ? String(sSess._id) : null;

          const attDoc = attByClassDate.get(`${String(cls._id)}_${dateStr}`);
          const matchAttP = attDoc && Array.isArray(attDoc.periods)
            ? attDoc.periods.find(p => (p.periodNumbers || []).includes(Number(sl.period)))
            : null;
          if (matchAttP) {
            slotPayload.attendance = {
              marked: true,
              finalized: Boolean(matchAttP.isFinal),
              present: (matchAttP.records || []).filter(r => r.status === 'P').length,
              total: (matchAttP.records || []).length,
              markedAt: matchAttP.markedAt || null,
              method: (matchAttP.source && matchAttP.source.method) || ''
            };
          } else if (sSess?.attendance?.savedAt) {
            slotPayload.attendance = { marked: true, finalized: true };
          }
          if (!slotPayload.subjectId && subjectsList.length) {
            const subNorm = normTeacherText(subjStr);
            const matchedSub = subjectsList.find(s =>
              normTeacherText(s.name) === subNorm ||
              normTeacherText(s.code) === subNorm ||
              normTeacherText(s.shortForm || s.shortName) === subNorm ||
              `${normTeacherText(s.code)} ${normTeacherText(s.shortForm || s.shortName)}`.trim() === subNorm
            );
            if (matchedSub) {
              slotPayload.subjectId = String(matchedSub._id);
              slotPayload.subjectCode = matchedSub.code || slotPayload.subjectCode;
            }
          }
          slotPayload.attendanceState = (slotPayload.attendance && slotPayload.attendance.marked)
            ? 'marked'
            : (status === 'cancelled' ? 'cancelled' : (status === 'substituted' ? 'substituted' : 'pending'));
          slotPayload.markAttendanceUrl = slotPayload.sessionId
            ? `/teacher/attendance?sessionId=${slotPayload.sessionId}&classId=${cls._id}&period=${sl.period}&date=${dateStr}`
            : `/teacher/attendance?classId=${cls._id}&period=${sl.period}&date=${dateStr}`;
        }

        slots.push(slotPayload);
      }
    }

    if (sawNonLeaveClass && dayType === 'leave') dayType = 'working';
    if (sawExamClass && dayType === 'working' && slots.length && slots.every(s => s.status === 'exam')) {
      dayType = 'exam';
    }

    slots.sort((a, b) => {
      const sa = timeToMinutes(a.start) ?? (a.period * 60);
      const sb = timeToMinutes(b.start) ?? (b.period * 60);
      return sa - sb || a.period - b.period || String(a.className).localeCompare(String(b.className));
    });

    const isHoliday = dayType === 'leave';
    days.push({
      date: dateStr,
      month: dateStr.slice(0, 7),
      dayType,
      isHoliday,
      holidayReason: isHoliday ? (holidayReason || 'Holiday') : '',
      onLeave: teacherOnLeave,
      teacherOnLeave,
      leaveSlot: leaveInfo ? (leaveInfo.slot || 'Full Day') : null,
      leaveInfo,
      saturdayFollows,
      calendarComment,
      notes: leaveInfo
        ? `On Leave (${leaveInfo.slot || 'Full Day'})`
        : (calendarComment || (saturdayFollows ? `Follows ${saturdayFollows.slice(0, 3)}` : '')),
      subInCount,
      subOutCount,
      subCount: subInCount + subOutCount,
      cancelledCount,
      editCount: editCount + subInCount + subOutCount,
      activePeriods,
      slots
    });
  }

  return {
    days,
    timingSets: ctx.timingSets,
    monthSavedInManage: calDocs.length > 0
  };
}

function summarizeFacultyDays(days) {
  let workingCount = 0;
  let leaveCount = 0;
  let teacherLeaveDays = 0;
  let examCount = 0;
  let subInCount = 0;
  let subOutCount = 0;
  let editedDaysCount = 0;
  let totalTeachingSlots = 0;
  for (const d of (days || [])) {
    if (d.dayType === 'working' || d.dayType === 'half') workingCount++;
    else if (d.dayType === 'exam') examCount++;
    else if (d.dayType === 'leave') leaveCount++;
    if (d.teacherOnLeave) teacherLeaveDays++;
    subInCount += Number(d.subInCount || 0);
    subOutCount += Number(d.subOutCount || 0);
    if (d.editCount > 0) editedDaysCount++;
    totalTeachingSlots += Number(d.activePeriods || 0);
  }
  return {
    workingCount,
    leaveCount,
    teacherLeaveDays,
    examCount,
    subInCount,
    subOutCount,
    subsCount: subInCount + subOutCount,
    editedDaysCount,
    totalTeachingSlots
  };
}

async function getFacultyMonthPayload(req, teacherId, { month, env } = {}) {
  const scope = await resolveMxmScope(req);
  const tDoc = await resolveTargetTeacher(scope, teacherId);
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const bounds = getMonthBounds(month);
  const dept = scope.allDepts.find(d => String(d._id) === String(tDoc.deptId));
  const built = await buildFacultyCalendarDays({ teacherDoc: tDoc, dates: bounds.dates, env: normE, includeAttendance: false });
  return {
    department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
    facultyInfo: {
      _id: tDoc._id,
      name: tDoc.name || tDoc.fullName || '',
      fullName: tDoc.fullName || tDoc.name || '',
      displayName: (tDoc.displayName && String(tDoc.displayName).trim()) || tDoc.fullName || tDoc.name || '',
      trackId: tDoc.trackId || '',
      designation: tDoc.designation || 'Faculty',
      deptCode: tDoc.deptCode || dept?.code || ''
    },
    month: bounds.monthKey,
    monthSavedInManage: built.monthSavedInManage,
    env: normE,
    today: await todayInInstitutionTz(),
    kpis: summarizeFacultyDays(built.days),
    timingSets: built.timingSets,
    days: built.days
  };
}

async function getFacultyWeekPayload(req, teacherId, { date, env } = {}) {
  const scope = await resolveMxmScope(req);
  const tDoc = await resolveTargetTeacher(scope, teacherId);
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const today = await todayInInstitutionTz();
  const weekDates = getWeekDates(date || today);
  const dept = scope.allDepts.find(d => String(d._id) === String(tDoc.deptId));
  const built = await buildFacultyCalendarDays({ teacherDoc: tDoc, dates: weekDates, env: normE, includeAttendance: false });
  return {
    department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
    facultyInfo: {
      _id: tDoc._id,
      name: tDoc.name || tDoc.fullName || '',
      fullName: tDoc.fullName || tDoc.name || '',
      displayName: (tDoc.displayName && String(tDoc.displayName).trim()) || tDoc.fullName || tDoc.name || '',
      trackId: tDoc.trackId || '',
      designation: tDoc.designation || 'Faculty',
      deptCode: tDoc.deptCode || dept?.code || ''
    },
    env: normE,
    today,
    weekDates,
    monthSavedInManage: built.monthSavedInManage,
    timingSets: built.timingSets,
    days: built.days
  };
}

async function getFacultyDayPayload(req, teacherId, { date, env } = {}) {
  const scope = await resolveMxmScope(req);
  const tDoc = await resolveTargetTeacher(scope, teacherId);
  const normE = normEnv(env);
  assertEnvAccess(scope, normE);
  const today = await todayInInstitutionTz();
  const targetDate = date || today;
  const dept = scope.allDepts.find(d => String(d._id) === String(tDoc.deptId));
  const built = await buildFacultyCalendarDays({ teacherDoc: tDoc, dates: [targetDate], env: normE, includeAttendance: false });
  return {
    department: dept ? { _id: dept._id, name: dept.name, code: dept.code } : null,
    facultyInfo: {
      _id: tDoc._id,
      name: tDoc.name || tDoc.fullName || '',
      fullName: tDoc.fullName || tDoc.name || '',
      displayName: (tDoc.displayName && String(tDoc.displayName).trim()) || tDoc.fullName || tDoc.name || '',
      trackId: tDoc.trackId || '',
      designation: tDoc.designation || 'Faculty',
      deptCode: tDoc.deptCode || dept?.code || ''
    },
    env: normE,
    today,
    monthSavedInManage: built.monthSavedInManage,
    timingSets: built.timingSets,
    day: built.days[0] || null
  };
}

async function getPublishedFacultyMonthPayload(req, { month, teacherId } = {}) {
  const tDoc = teacherId && (ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user))
    ? (await M.Teacher.findById(teacherId).lean() || await resolveSignedInTeacherDoc(req))
    : await resolveSignedInTeacherDoc(req);
  const bounds = getMonthBounds(month);
  const built = await buildFacultyCalendarDays({ teacherDoc: tDoc, dates: bounds.dates, env: 'production', includeAttendance: false });
  return {
    published: true,
    readOnly: true,
    facultyInfo: {
      _id: tDoc._id,
      name: tDoc.name || tDoc.fullName || '',
      fullName: tDoc.fullName || tDoc.name || '',
      displayName: (tDoc.displayName && String(tDoc.displayName).trim()) || tDoc.fullName || tDoc.name || '',
      trackId: tDoc.trackId || ''
    },
    month: bounds.monthKey,
    today: await todayInInstitutionTz(),
    kpis: summarizeFacultyDays(built.days),
    timingSets: built.timingSets,
    days: built.days
  };
}

async function getPublishedFacultyWeekPayload(req, { date, teacherId } = {}) {
  const tDoc = teacherId && (ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user))
    ? (await M.Teacher.findById(teacherId).lean() || await resolveSignedInTeacherDoc(req))
    : await resolveSignedInTeacherDoc(req);
  const today = await todayInInstitutionTz();
  const weekDates = getWeekDates(date || today);
  const built = await buildFacultyCalendarDays({ teacherDoc: tDoc, dates: weekDates, env: 'production', includeAttendance: true });
  return {
    published: true,
    readOnly: true,
    facultyInfo: {
      _id: tDoc._id,
      name: tDoc.name || tDoc.fullName || '',
      fullName: tDoc.fullName || tDoc.name || '',
      displayName: (tDoc.displayName && String(tDoc.displayName).trim()) || tDoc.fullName || tDoc.name || '',
      trackId: tDoc.trackId || ''
    },
    today,
    weekDates,
    timingSets: built.timingSets,
    days: built.days
  };
}

async function getPublishedFacultyDayPayload(req, { date, teacherId } = {}) {
  const tDoc = teacherId && (ttAccess.isRealSudoUser(req.user) || ttAccess.isPrincipalUser(req.user))
    ? (await M.Teacher.findById(teacherId).lean() || await resolveSignedInTeacherDoc(req))
    : await resolveSignedInTeacherDoc(req);
  const today = await todayInInstitutionTz();
  const targetDate = date || today;
  const built = await buildFacultyCalendarDays({ teacherDoc: tDoc, dates: [targetDate], env: 'production', includeAttendance: true });
  return {
    published: true,
    readOnly: true,
    facultyInfo: {
      _id: tDoc._id,
      name: tDoc.name || tDoc.fullName || '',
      fullName: tDoc.fullName || tDoc.name || '',
      displayName: (tDoc.displayName && String(tDoc.displayName).trim()) || tDoc.fullName || tDoc.name || '',
      trackId: tDoc.trackId || ''
    },
    today,
    timingSets: built.timingSets,
    day: built.days[0] || null
  };
}

function normRoomKey(v) {
  return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildRoomOverviewSummaries({ rooms, allClasses, ctx, support, mxmMonthDocs, bounds }) {
  const calDefaultByDate = new Map();
  if (support.monthSavedInManage) {
    for (const dateStr of bounds.dates) {
      const calDay = support.calByDate.get(dateStr) || null;
      const dt = new Date(`${dateStr}T00:00:00Z`);
      const dow = dt.getUTCDay();
      let type = dow === 0 ? 'leave' : 'working';
      if (calDay && Array.isArray(calDay.details) && calDay.details.length) {
        const l = String(calDay.details[0]?.dayType || '').toLowerCase();
        if (['leave', 'holiday', 'vacation'].includes(l)) type = 'leave';
        else if (l === 'half-day' || l === 'half') type = 'half';
      }
      calDefaultByDate.set(dateStr, { dow, type });
    }
  }

  const tplSlotsByRoom = new Map();
  const classesByRoom = new Map();
  for (const cls of (allClasses || [])) {
    const tpl = getTemplateForClass(cls, 'production', ctx);
    for (const raw of Object.values(tpl?.slotsObj || {})) {
      if (!raw || raw.isSpanContinuation) continue;
      const rk = normRoomKey(raw.hall || raw.hallNo || raw.room || cls.hallNo);
      if (!rk) continue;
      tplSlotsByRoom.set(rk, (tplSlotsByRoom.get(rk) || 0) + 1);
      if (!classesByRoom.has(rk)) classesByRoom.set(rk, new Set());
      classesByRoom.get(rk).add(cls.name);
    }
  }

  const editedDatesByRoom = new Map();
  const hallChangesByRoom = new Map();
  for (const doc of (mxmMonthDocs || [])) {
    for (const sl of (doc.slots || [])) {
      if (!sl || sl.isSpanContinuation) continue;
      const isHallChanged = (sl.state === 'edited' && sl.now?.hall && sl.base?.hall && sl.now.hall !== sl.base.hall)
        || sl.state === 'added'
        || sl.state === 'sub';
      if (!isHallChanged) continue;
      const rk = normRoomKey(sl.now?.hall || sl.base?.hall);
      if (!rk) continue;
      if (!editedDatesByRoom.has(rk)) editedDatesByRoom.set(rk, new Set());
      editedDatesByRoom.get(rk).add(doc.date);
      hallChangesByRoom.set(rk, (hallChangesByRoom.get(rk) || 0) + 1);
    }
  }

  const examDatesByRoom = new Map();
  for (const ex of (support.exams || [])) {
    const exDates = new Set(ex.Dates || []);
    for (const sess of (ex.sessions || [])) {
      const sd = sess.date ? String(sess.date).slice(0, 10) : '';
      const halls = Array.isArray(sess.hallNames) ? sess.hallNames : [];
      for (const h of halls) {
        const rk = normRoomKey(h);
        if (!rk) continue;
        if (!examDatesByRoom.has(rk)) examDatesByRoom.set(rk, new Set());
        if (sd) examDatesByRoom.get(rk).add(sd);
        else exDates.forEach(d => examDatesByRoom.get(rk).add(d));
      }
    }
  }

  return (rooms || []).map(r => {
    const rk = normRoomKey(r.hallNo || r.name);
    const exDates = examDatesByRoom.get(rk) || new Set();
    const edDates = editedDatesByRoom.get(rk) || new Set();
    const heatmap = bounds.dates.map(dateStr => {
      const def = calDefaultByDate.get(dateStr) || {
        dow: new Date(`${dateStr}T00:00:00Z`).getUTCDay(),
        type: new Date(`${dateStr}T00:00:00Z`).getUTCDay() === 0 ? 'leave' : 'working'
      };
      const hasExam = exDates.has(dateStr);
      return {
        date: dateStr,
        dow: def.dow,
        type: hasExam ? 'exam' : def.type,
        hasExam,
        edited: edDates.has(dateStr)
      };
    });
    return {
      _id: r._id,
      hallNo: r.hallNo || r.name,
      name: r.name || r.hallNo,
      type: r.type || r.category || (String(r.hallNo || '').toLowerCase().includes('lab') ? 'Lab' : 'Lecture Hall'),
      capacity: r.capacity || 60,
      deptId: r.deptId || null,
      weeklySlots: tplSlotsByRoom.get(rk) || 0,
      classesList: Array.from(classesByRoom.get(rk) || []).sort(),
      examDaysCount: exDates.size,
      hallChangesCount: hallChangesByRoom.get(rk) || 0,
      heatmap
    };
  });
}

async function resolveTargetRoom(roomId) {
  let rDoc = null;
  if (mongoose.isValidObjectId(roomId)) {
    rDoc = await M.Room.findById(roomId).lean();
  }
  if (!rDoc) {
    rDoc = await M.Room.findOne({ hallNo: String(roomId || '').trim() }).lean();
  }
  if (!rDoc) {
    const err = new Error('Room not found');
    err.status = 404;
    throw err;
  }
  return rDoc;
}

async function buildRoomCalendarDays({ roomDoc, dates, env = 'production' }) {
  const normE = normEnv(env);
  const targetRoomKey = normRoomKey(roomDoc.hallNo || roomDoc.name);
  const dateList = Array.isArray(dates) ? dates : [];
  const firstDate = dateList[0];
  const lastDate = dateList[dateList.length - 1] || firstDate;
  const startDt = new Date(`${firstDate}T00:00:00.000Z`);
  const endDt = new Date(`${lastDate}T23:59:59.999Z`);
  const monthsNeeded = [...new Set(dateList.map(d => d.slice(0, 7)))];

  const [allClasses, calDocs, exams, leaves, mxmDocs] = await Promise.all([
    M.Class.find({ status: { $ne: 'archived' } }).sort({ year: 1, name: 1 }).lean(),
    M.CalendarDay.find({
      $or: [
        { date: { $gte: startDt, $lte: endDt } },
        ...monthsNeeded.map(ym => ({ month: ym.slice(5, 7), year: ym.slice(0, 4) }))
      ]
    }).lean(),
    M.Exam.find({
      status: { $in: ['upcoming', 'ongoing'] },
      $or: [{ Dates: { $in: dateList } }, { 'sessions.date': { $in: dateList } }]
    }).lean(),
    M.TeacherLeaveRequest.find({
      status: { $in: ['Approved', 'approved'] },
      $or: [{ dates: { $in: dateList } }, { fromDate: { $lte: lastDate }, toDate: { $gte: firstDate } }]
    }).lean(),
    M.MxmDay.find({ date: { $in: dateList }, env: normE }).lean()
  ]);

  const deptIds = [...new Set(allClasses.map(c => c.deptId).filter(Boolean).map(String))];
  const ctx = await loadDeptTemplateContext(deptIds, allClasses, normE);

  const calByDate = new Map();
  for (const cd of calDocs) {
    const key = cd.date instanceof Date ? todayIST(cd.date) : String(cd.date || '').slice(0, 10);
    if (key) calByDate.set(key, cd);
  }
  const mxmByClassDate = new Map();
  const mxmHitClasses = new Set();
  for (const doc of mxmDocs) {
    mxmByClassDate.set(`${String(doc.classId)}_${doc.date}`, doc);
    for (const sl of (doc.slots || [])) {
      if (normRoomKey(sl?.now?.hall) === targetRoomKey || normRoomKey(sl?.base?.hall) === targetRoomKey) {
        mxmHitClasses.add(String(doc.classId));
      }
    }
  }

  const candidateClasses = allClasses.filter(cls => {
    if (normRoomKey(cls.hallNo) === targetRoomKey) return true;
    if (mxmHitClasses.has(String(cls._id))) return true;
    const tpl = getTemplateForClass(cls, normE, ctx);
    return Object.values(tpl?.slotsObj || {}).some(raw => normRoomKey(raw?.hall || raw?.hallNo || raw?.room) === targetRoomKey);
  });

  const days = [];
  for (const dateStr of dateList) {
    const calDay = calByDate.get(dateStr) || null;
    const dt = new Date(`${dateStr}T00:00:00Z`);
    const dow = dt.getUTCDay();
    const examsOnDate = exams.filter(ex =>
      (ex.Dates || []).includes(dateStr) || (ex.sessions || []).some(s => String(s.date).slice(0, 10) === dateStr)
    );

    let dayType = dow === 0 ? 'leave' : 'working';
    let holidayReason = dow === 0 ? 'Sunday' : '';
    if (calDay && Array.isArray(calDay.details) && calDay.details.length) {
      const l = String(calDay.details[0]?.dayType || '').toLowerCase();
      if (['leave', 'holiday', 'vacation'].includes(l)) {
        dayType = 'leave';
        holidayReason = calDay.details[0]?.holidayReason || calDay.comment || 'College Holiday';
      } else if (l === 'half-day' || l === 'half') {
        dayType = 'half';
      }
    }

    const slots = [];
    const seenExamKeys = new Set();
    let hallChangeCount = 0;
    let examSlotCount = 0;
    let sawNonLeave = false;

    for (const cls of candidateClasses) {
      const mxmDoc = mxmByClassDate.get(`${String(cls._id)}_${dateStr}`) || null;
      const clsDay = await computeComputedDay({
        classDoc: cls,
        dateStr,
        env: normE,
        ctx,
        calDay,
        examsOnDate,
        leavesOnDate: leaves,
        existingMxm: mxmDoc
      });
      if (clsDay.dayType !== 'leave') sawNonLeave = true;

      for (const sl of (clsDay.slots || [])) {
        if (!sl || sl.isSpanContinuation) continue;
        if (sl.state === 'cancelled') continue;
        const slHallKey = normRoomKey(sl.now?.hall || sl.base?.hall || cls.hallNo);
        if (slHallKey !== targetRoomKey) continue;
        if (!sl.now?.subject && sl.state !== 'exam') continue;

        const [start, end] = getPeriodTimingForClassDay(clsDay.timingSet, sl.period);
        const span = Math.max(1, Number(sl.now?.span || sl.base?.span || 1));
        const isHallMoved = Boolean(sl.state === 'edited' && sl.now?.hall && sl.base?.hall && normRoomKey(sl.now.hall) !== normRoomKey(sl.base.hall));
        if (isHallMoved) hallChangeCount++;
        if (sl.state === 'exam') {
          examSlotCount++;
          seenExamKeys.add(`${sl.period}_${sl.exam?.examId || sl.now?.subject}`);
        }
        slots.push({
          period: Number(sl.period),
          span,
          start,
          end,
          classId: String(cls._id),
          className: cls.name,
          timingSetCode: clsDay.timingSet?.code || cls.timingSetCode || 'SET_1',
          subject: sl.now?.subject || sl.exam?.title || 'Scheduled',
          teacher: sl.now?.teacher || '',
          hall: sl.now?.hall || roomDoc.hallNo,
          isLab: Boolean(sl.now?.isLab),
          state: isHallMoved ? 'hall_moved' : (sl.state || 'same'),
          note: isHallMoved ? `Moved from ${sl.base.hall}` : ''
        });
      }
    }

    // Add standalone exam hall sessions targeting this room if not already captured
    for (const ex of examsOnDate) {
      for (const sess of (ex.sessions || [])) {
        const sd = sess.date ? String(sess.date).slice(0, 10) : '';
        if (sd && sd !== dateStr) continue;
        const halls = Array.isArray(sess.hallNames) ? sess.hallNames : [];
        if (!halls.some(h => normRoomKey(h) === targetRoomKey)) continue;
        const key = `1_${ex._id}`;
        if (!seenExamKeys.has(key) && !slots.some(s => s.state === 'exam' && s.subject.includes(sess.subjectName || ex.title))) {
          examSlotCount++;
          slots.push({
            period: 1,
            span: 3,
            start: sess.timing?.start || '09:30',
            end: sess.timing?.end || '12:30',
            classId: '',
            className: (ex.targetClasses && ex.targetClasses[0]) || 'Exam Hall',
            timingSetCode: 'EXAM',
            subject: `${ex.examType || 'Exam'} · ${sess.subjectName || ex.title}`,
            teacher: '',
            hall: roomDoc.hallNo,
            isLab: false,
            state: 'exam',
            note: 'Exam Hall Allocation'
          });
        }
      }
    }

    if (sawNonLeave && dayType === 'leave') dayType = 'working';
    if (examSlotCount > 0 && dayType !== 'leave') dayType = 'exam';

    slots.sort((a, b) => (timeToMinutes(a.start) ?? a.period * 60) - (timeToMinutes(b.start) ?? b.period * 60) || a.period - b.period);

    const occupiedSet = new Set();
    slots.forEach(s => {
      for (let p = s.period; p < s.period + s.span; p++) occupiedSet.add(p);
    });
    const freePeriods = dayType === 'leave'
      ? []
      : [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(p => !occupiedSet.has(p));

    days.push({
      date: dateStr,
      month: dateStr.slice(0, 7),
      dayType,
      isHoliday: dayType === 'leave',
      holidayReason: dayType === 'leave' ? (holidayReason || 'Holiday') : '',
      occupiedPeriods: occupiedSet.size,
      freePeriods,
      examSlotCount,
      hallChangeCount,
      editCount: hallChangeCount,
      slots
    });
  }

  return { days, timingSets: ctx.timingSets, monthSavedInManage: calDocs.length > 0 };
}

async function getRoomMonthPayload(req, roomId, { month, env } = {}) {
  await resolveMxmScope(req);
  const rDoc = await resolveTargetRoom(roomId);
  const normE = normEnv(env);
  const bounds = getMonthBounds(month);
  const built = await buildRoomCalendarDays({ roomDoc: rDoc, dates: bounds.dates, env: normE });
  let workingCount = 0;
  let examCount = 0;
  let leaveCount = 0;
  let totalOccupied = 0;
  let hallChanges = 0;
  for (const d of built.days) {
    if (d.dayType === 'working' || d.dayType === 'half') workingCount++;
    else if (d.dayType === 'exam') examCount++;
    else if (d.dayType === 'leave') leaveCount++;
    totalOccupied += Number(d.occupiedPeriods || 0);
    hallChanges += Number(d.hallChangeCount || 0);
  }
  return {
    roomInfo: {
      _id: rDoc._id,
      hallNo: rDoc.hallNo || rDoc.name,
      name: rDoc.name || rDoc.hallNo,
      type: rDoc.type || rDoc.category || 'Lecture Hall',
      capacity: rDoc.capacity || 60
    },
    month: bounds.monthKey,
    monthSavedInManage: built.monthSavedInManage,
    env: normE,
    today: await todayInInstitutionTz(),
    kpis: { workingCount, examCount, leaveCount, totalOccupied, hallChanges },
    days: built.days
  };
}

async function getRoomWeekPayload(req, roomId, { date, env } = {}) {
  await resolveMxmScope(req);
  const rDoc = await resolveTargetRoom(roomId);
  const normE = normEnv(env);
  const today = await todayInInstitutionTz();
  const weekDates = getWeekDates(date || today);
  const built = await buildRoomCalendarDays({ roomDoc: rDoc, dates: weekDates, env: normE });
  return {
    roomInfo: {
      _id: rDoc._id,
      hallNo: rDoc.hallNo || rDoc.name,
      name: rDoc.name || rDoc.hallNo,
      type: rDoc.type || rDoc.category || 'Lecture Hall',
      capacity: rDoc.capacity || 60
    },
    env: normE,
    today,
    weekDates,
    days: built.days
  };
}

async function getRoomDayPayload(req, roomId, { date, env } = {}) {
  await resolveMxmScope(req);
  const rDoc = await resolveTargetRoom(roomId);
  const normE = normEnv(env);
  const today = await todayInInstitutionTz();
  const targetDate = date || today;
  const built = await buildRoomCalendarDays({ roomDoc: rDoc, dates: [targetDate], env: normE });
  return {
    roomInfo: {
      _id: rDoc._id,
      hallNo: rDoc.hallNo || rDoc.name,
      name: rDoc.name || rDoc.hallNo,
      type: rDoc.type || rDoc.category || 'Lecture Hall',
      capacity: rDoc.capacity || 60
    },
    env: normE,
    today,
    day: built.days[0] || null
  };
}

module.exports = {
  resolveMxmScope,
  getOverviewPayload,
  getDepartmentBoardPayload,
  getClassMonthPayload,
  getClassWeekPayload,
  getOrCreateDayPayload,
  performDayAction,
  performMonthAction,
  getDayVersionsPayload,
  restoreDayVersion,
  prepareMonthForDepartment,
  resetClassScope,
  getPublishedClassesPayload,
  getPublishedMonthPayload,
  getPublishedWeekPayload,
  getPublishedDayPayload,
  getFacultyMonthPayload,
  getFacultyWeekPayload,
  getFacultyDayPayload,
  getPublishedFacultyMonthPayload,
  getPublishedFacultyWeekPayload,
  getPublishedFacultyDayPayload,
  getRoomMonthPayload,
  getRoomWeekPayload,
  getRoomDayPayload
};
