const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
const { registerParamChecks } = require('../middleware/paramChecks');
registerParamChecks(router);
const M = require('../models');
const { authMiddleware, requirePage, scopeFilter, assertInScope } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const S = require('../validation/subjects.schema');
const { isSudo } = require('../utils/access');
const { logAction } = require('../utils/logAction');
const countService = require('../services/countService');
const { sanitizeToString } = require('../utils/sanitizeQuery');
const { getSetting } = require('../utils/settingsCache');
function normalizeSubjectFields(body) {
  if (body.slotsMin !== undefined) {
    const v = Number(body.slotsMin);
    body.slotsMin = Number.isFinite(v) ? Math.max(0, v) : 5;
  }
  if (body.slotsTarget !== undefined) {
    const v = Number(body.slotsTarget);
    body.slotsTarget = Number.isFinite(v) ? Math.max(1, v) : 5;
  }
  if (body.slotsMax !== undefined) {
    const v = Number(body.slotsMax);
    body.slotsMax = Number.isFinite(v) ? Math.max(1, v) : 7;
  }
  if (body.blockLength !== undefined) {
    body.blockLength = Math.max(1, Math.min(4, Number(body.blockLength) || 1));
  }
  if (body.isBlend !== undefined) {
    body.isBlend = Boolean(body.isBlend);
  }
  if (body.blendTheorySlots !== undefined) {
    const v = Number(body.blendTheorySlots);
    body.blendTheorySlots = Number.isFinite(v) ? Math.max(0, v) : 0;
  }
  if (body.blendLabSlots !== undefined) {
    const v = Number(body.blendLabSlots);
    body.blendLabSlots = Number.isFinite(v) ? Math.max(0, v) : 0;
  }
  if (body.category !== undefined) {
    const cat = String(body.category).toLowerCase().trim();
    body.category = ['important', 'easy', 'hard'].includes(cat) ? cat : 'easy';
  }
  if (body.component && ['theory','lab','both'].includes(body.component)) {
    body.component = body.component;
  } else if (body.type === 'Lab') {
    body.component = 'lab';
  } else if (body.isBlend) {
    body.component = 'both';
  } else {
    body.component = 'theory';
  }
  if (body.labComponentId !== undefined) {
    body.labComponentId = body.labComponentId || null;
  }
  if (body.theoryComponentId !== undefined) {
    body.theoryComponentId = body.theoryComponentId || null;
  }
  // The theory and lab teacher of a blend (PER-11, STF-1): a valid id or empty, and only for a blend
  const asTeacherId = v => (/^[0-9a-f]{24}$/i.test(String(v || '')) ? String(v) : null);
  if (body.theoryTeacherId !== undefined) body.theoryTeacherId = body.isBlend ? asTeacherId(body.theoryTeacherId) : null;
  if (body.labTeacherId !== undefined) body.labTeacherId = body.isBlend ? asTeacherId(body.labTeacherId) : null;
}

const allowedSubjectFields = [
  'name', 'code', 'shortForm', 'shortName', 'subjectCode', 'courseCode',
  'type', 'credits', 'periodsPerWeek', 'deptId', 'deptCode', 'deptName',
  'year', 'semester', 'syllabusLink', 'regulation', 'electiveGroup',
  'isElective', 'isLab', 'remarks',
  'slotsMin', 'slotsTarget', 'slotsMax', 'blockLength',
  'isBlend', 'blendTheorySlots', 'blendLabSlots', 'category',
  'component', 'labComponentId', 'theoryComponentId',
  'theoryTeacherId', 'labTeacherId'
];

async function syncBlendCounterparts(subj, reqBody = {}) {
  if (!subj || !subj.courseCode) return;
  const isBlend = Boolean(subj.isBlend);

  if (isBlend) {
    if (subj.type === 'Theory') {
      let labDoc = null;
      if (subj.labComponentId) {
        labDoc = await M.Subject.findById(subj.labComponentId);
      }
      if (!labDoc) {
        labDoc = await M.Subject.findOne({
          _id: { $ne: subj._id },
          courseCode: subj.courseCode,
          type: 'Lab',
          ...(subj.deptId ? { deptId: subj.deptId } : {})
        });
      }

      if (!labDoc && (reqBody.autoCreateLab === true || reqBody.createLabComponent === true)) {
        const labShortForm = (reqBody.labShortCode || `${subj.shortForm || subj.shortName || 'SUB'}-L`).trim().toUpperCase();
        const labName = (reqBody.labName || `${subj.name} Lab`).trim();
        const labSubjectCode = `${subj.courseCode}-${labShortForm}`;
        const existingLabCode = await M.Subject.findOne({
          subjectCode: { $regex: new RegExp(`^${labSubjectCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
        });
        if (!existingLabCode) {
          const labSlots = Math.max(3, Math.ceil((Number(subj.blendLabSlots) || 3) / 3) * 3);
          labDoc = await M.Subject.create({
            name: labName,
            courseCode: subj.courseCode,
            code: subj.courseCode,
            shortForm: labShortForm,
            shortName: labShortForm,
            subjectCode: labSubjectCode,
            deptId: subj.deptId,
            deptName: subj.deptName,
            deptCode: subj.deptCode,
            regulation: subj.regulation,
            type: 'Lab',
            component: 'lab',
            credits: Number(reqBody.labCredits) || 1,
            blockLength: 3,
            slotsMin: labSlots,
            slotsTarget: labSlots,
            slotsMax: labSlots,
            isBlend: true,
            blendTheorySlots: subj.blendTheorySlots || 0,
            blendLabSlots: labSlots,
            category: subj.category || 'easy',
            theoryComponentId: subj._id
          });
          await countService.modifyCount('subjects', 1).catch(() => {});
        } else {
          labDoc = existingLabCode;
        }
      }

      if (labDoc) {
        if (String(subj.labComponentId) !== String(labDoc._id)) {
          await M.Subject.findByIdAndUpdate(subj._id, { labComponentId: labDoc._id, isBlend: true });
        }
        const labSlots = Math.max(3, Math.ceil((Number(subj.blendLabSlots) || 3) / 3) * 3);
        if (String(labDoc.theoryComponentId) !== String(subj._id) || !labDoc.isBlend || labDoc.blendTheorySlots !== subj.blendTheorySlots || labDoc.blendLabSlots !== labSlots) {
          await M.Subject.findByIdAndUpdate(labDoc._id, {
            type: 'Lab',
            component: 'lab',
            blockLength: 3,
            theoryComponentId: subj._id,
            isBlend: true,
            blendTheorySlots: subj.blendTheorySlots || 0,
            blendLabSlots: labSlots,
            slotsMin: labSlots,
            slotsTarget: labSlots,
            slotsMax: labSlots
          });
        }
      }
    } else if (subj.type === 'Lab') {
      let theoryDoc = null;
      if (subj.theoryComponentId) {
        theoryDoc = await M.Subject.findById(subj.theoryComponentId);
      }
      if (!theoryDoc) {
        theoryDoc = await M.Subject.findOne({
          _id: { $ne: subj._id },
          courseCode: subj.courseCode,
          type: 'Theory',
          ...(subj.deptId ? { deptId: subj.deptId } : {})
        });
      }
      if (theoryDoc) {
        if (String(subj.theoryComponentId) !== String(theoryDoc._id)) {
          await M.Subject.findByIdAndUpdate(subj._id, { type: 'Lab', component: 'lab', theoryComponentId: theoryDoc._id, isBlend: true });
        }
        if (String(theoryDoc.labComponentId) !== String(subj._id) || !theoryDoc.isBlend) {
          await M.Subject.findByIdAndUpdate(theoryDoc._id, {
            type: 'Theory',
            component: 'both',
            labComponentId: subj._id,
            isBlend: true,
            blendTheorySlots: subj.blendTheorySlots || theoryDoc.blendTheorySlots,
            blendLabSlots: subj.blendLabSlots || theoryDoc.blendLabSlots
          });
        }
      }
    }
  } else {
    if (subj.labComponentId) {
      await M.Subject.findByIdAndUpdate(subj.labComponentId, { theoryComponentId: null, isBlend: false }).catch(() => {});
      await M.Subject.findByIdAndUpdate(subj._id, { labComponentId: null }).catch(() => {});
    }
    if (subj.theoryComponentId) {
      await M.Subject.findByIdAndUpdate(subj.theoryComponentId, { labComponentId: null, isBlend: false }).catch(() => {});
      await M.Subject.findByIdAndUpdate(subj._id, { theoryComponentId: null }).catch(() => {});
    }
  }
}


/**
 * Access guard for subjects:
 * Allows:
 *  Sudo Admins (institution scope)
 *  Users with admin page rights for the given action on tab 'struct'
 *  Timetable Coordinators, HODs, or users with timetable page rights
 */
function requireSubjectAccess(action = 'view') {
  const adminGuard = requirePage('admin', action, { tab: 'struct' });

  return async function subjectAccessGuard(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized: Authentication required.' });
    }

    // Sudo Admin has unconditional institution-wide authority
    if (isSudo(req)) {
      req.scope = { type: 'institution', deptId: null, deptName: null };
      return next();
    }

    // Check Admin Structure rights first
    let adminPassed = false;
    await new Promise(resolve => {
      adminGuard(req, {
        status: () => ({ json: () => resolve() })
      }, () => {
        adminPassed = true;
        resolve();
      });
    });

    if (adminPassed) {
      return next();
    }

    // Check Timetable Coordinator / HOD / Timetable Page rights
    const u = req.user;
    const access = req.access || {};
    const specialsList = Array.isArray(u.specials) ? u.specials : [];

    const isTtCoord = Boolean(
      u.isTimeTableCoordinator === true ||
      access.isTimeTableCoordinator === true ||
      access.flags?.isTimeTableCoordinator === true ||
      specialsList.some(s => s && s.option === 'isTimeTableCoordinator' && s.value !== false && s.value !== 'false')
    );

    const isHod = Boolean(
      u.isHod === true ||
      access.isHod === true ||
      access.flags?.isHod === true ||
      specialsList.some(s => s && s.option === 'isHod' && s.value !== false && s.value !== 'false')
    );

    const ttGrant = access.pages?.timetable;
    const hasTtPage = Boolean(
      ttGrant &&
      (Array.isArray(ttGrant.actions) ? (ttGrant.actions.includes('*') || ttGrant.actions.includes(action)) : true)
    );

    if (isTtCoord || isHod || hasTtPage) {
      let userDeptId = ttGrant?.deptId || u.deptId || u.departmentId || null;
      let userDeptName = ttGrant?.dept || u.department || u.deptName || u.TTdeptName || null;

      // If userDeptId is missing but userDeptName is available, resolve deptId from Department
      if (!userDeptId && userDeptName) {
        try {
          const dDoc = await M.Department.findOne({
            $or: [
              { name: new RegExp(`^${userDeptName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
              { code: new RegExp(`^${userDeptName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
            ]
          }).select('_id name code').lean();
          if (dDoc) {
            userDeptId = dDoc._id;
            userDeptName = dDoc.name;
          }
        } catch (_) {}
      }

      const isInstitutionScope = ttGrant?.scope === 'institution';
      req.scope = {
        type: isInstitutionScope ? 'institution' : 'department',
        deptId: isInstitutionScope ? null : userDeptId,
        deptName: isInstitutionScope ? null : userDeptName
      };

      return next();
    }

    return res.status(403).json({
      error: 'Access denied: insufficient page rights',
      details: 'Requires Admin Structure rights or Timetable Coordinator rights',
      page: 'timetable',
      action,
      tab: 'subjects'
    });
  };
}

router.get('/', authMiddleware, validate(S['GET /']), asyncHandler(async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.deptId) filter.deptId = sanitizeToString(req.query.deptId);
    if (req.query.regulation) filter.regulation = sanitizeToString(req.query.regulation);
    const subjects = await M.Subject.find(filter)
      .populate('labComponentId', 'name courseCode code shortForm shortName subjectCode type credits slotsTarget blockLength isBlend')
      .populate('theoryComponentId', 'name courseCode code shortForm shortName subjectCode type credits slotsTarget blockLength isBlend')
      .sort({ name: 1 })
      .lean();
    res.json(subjects);
  } catch (err) {
    return next(err);
  }
}));

router.post('/', authMiddleware, requireSubjectAccess('create'), validate(S['POST /']), asyncHandler(async (req, res, next) => {
  try {
    if (req.scope && req.scope.type === 'department') {
      if (req.scope.deptId) {
        req.body.deptId = req.scope.deptId;
      } else if (req.body.deptId) {
        if (!assertInScope(req, req.body.deptId)) {
          return res.status(403).json({ error: 'Access denied: department is outside your authorized scope' });
        }
      }
    }
    const name = (req.body.name || '').trim();
    const cCode = (req.body.courseCode || req.body.code || '').trim().toUpperCase();
    const sForm = (req.body.shortForm || req.body.shortName || '').trim().toUpperCase();
    if (!name || !cCode || !sForm) {
      return res.status(400).json({ error: 'Subject Name, Course Code, and Subject Short Form are required' });
    }
    const subjectCode = `${cCode}-${sForm}`;

    // Case-insensitive uniqueness check
    const existing = await M.Subject.findOne({
      subjectCode: { $regex: new RegExp(`^${subjectCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
    });
    if (existing) {
      return res.status(400).json({
        error: `Subject Code "${subjectCode}" already exists (${existing.name}). Please use a different Course Code or Short Form.`
      });
    }

    req.body.name = name;
    req.body.courseCode = cCode;
    req.body.code = cCode;
    req.body.shortForm = sForm;
    req.body.shortName = sForm;
    req.body.subjectCode = subjectCode;

    if (req.body.deptId && (!req.body.deptName || !req.body.deptCode)) {
      try {
        const dObj = await M.Department.findById(req.body.deptId).select('name code').lean();
        if (dObj) {
          if (!req.body.deptName) req.body.deptName = dObj.name;
          if (!req.body.deptCode) req.body.deptCode = dObj.code;
        }
      } catch (_) {}
    }

    const modSettings = await getSetting('models').catch(() => null);
    const blendEnabled = Boolean(modSettings && modSettings.modelBlendSubjects === true);

    const safeData = {};
    for (const f of allowedSubjectFields) {
      if (req.body[f] !== undefined) safeData[f] = req.body[f];
    }
    if (!blendEnabled) {
      safeData.isBlend = false;
      safeData.blendTheorySlots = 0;
      safeData.blendLabSlots = 0;
      safeData.labComponentId = null;
      safeData.theoryComponentId = null;
      safeData.theoryTeacherId = null;
      safeData.labTeacherId = null;
    }
    normalizeSubjectFields(safeData);
    let subj = await M.Subject.create(safeData);
    await countService.modifyCount('subjects', 1).catch(() => {});
    if (blendEnabled) {
      try {
        await syncBlendCounterparts(subj, req.body);
        subj = await M.Subject.findById(subj._id)
          .populate('labComponentId', 'name courseCode code shortForm shortName subjectCode type credits slotsTarget blockLength isBlend')
          .populate('theoryComponentId', 'name courseCode code shortForm shortName subjectCode type credits slotsTarget blockLength isBlend');
      } catch (syncErr) {
        console.warn('[syncBlendCounterparts POST]', syncErr.message);
      }
    }
    const logModule = req.access?.pages?.timetable && !req.access?.pages?.admin ? 'timetable' : 'admin';
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Subject Added',
      `${subj.name} (${subj.courseCode || subj.code})`,
      'data',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: logModule,
        subType: 'entry-create',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights || Boolean(req.access?.pages?.timetable),
        changes: { before: null, after: subj.toObject ? subj.toObject() : subj }
      }
    );
    res.status(201).json(subj);
  } catch (err) {
    if (err.code === 11000) {
      return res.status(400).json({
        error: `Subject Code "${req.body.subjectCode || 'entered'}" is already registered. Please choose another.`
      });
    }
    return next(err);
  }
}));

router.put('/:id', authMiddleware, requireSubjectAccess('edit'), validate(S['PUT /:id']), asyncHandler(async (req, res, next) => {
  try {
    const before = await M.Subject.findById(req.params.id).lean();
    if (!before) {
      return res.status(404).json({ error: 'Subject not found' });
    }
    if (!assertInScope(req, before.deptId)) {
      return res.status(403).json({ error: 'Access denied: subject is outside your department scope' });
    }
    if (req.body.deptId) {
      if (String(req.body.deptId) !== String(before.deptId) && !assertInScope(req, req.body.deptId)) {
        return res.status(403).json({ error: 'Access denied: target department is outside your authorized scope' });
      }
      if (!req.body.deptName || !req.body.deptCode) {
        try {
          const dObj = await M.Department.findById(req.body.deptId).select('name code').lean();
          if (dObj) {
            if (!req.body.deptName) req.body.deptName = dObj.name;
            if (!req.body.deptCode) req.body.deptCode = dObj.code;
          }
        } catch (_) {}
      }
    }
    const cCode = (req.body.courseCode || req.body.code || (before ? before.courseCode : '') || '').trim().toUpperCase();
    const sForm = (req.body.shortForm !== undefined ? req.body.shortForm : (req.body.shortName !== undefined ? req.body.shortName : (before ? (before.shortForm || before.shortName) : '')) || '').trim().toUpperCase();
    if (req.body.shortForm !== undefined && !sForm) {
      return res.status(400).json({ error: 'Subject Short Form cannot be empty' });
    }
    if (cCode) {
      req.body.courseCode = cCode;
      req.body.code = cCode;
    }
    if (sForm) {
      req.body.shortForm = sForm;
      req.body.shortName = sForm;
    }
    if (cCode && sForm) {
      const targetSubjectCode = `${cCode}-${sForm}`;
      req.body.subjectCode = targetSubjectCode;

      // Case-insensitive uniqueness check excluding current subject
      const existing = await M.Subject.findOne({
        _id: { $ne: req.params.id },
        subjectCode: { $regex: new RegExp(`^${targetSubjectCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
      });
      if (existing) {
        return res.status(400).json({
          error: `Subject Code "${targetSubjectCode}" already exists (${existing.name}). Please use a different Course Code or Short Form.`
        });
      }
    }
    const modSettings = await getSetting('models').catch(() => null);
    const blendEnabled = Boolean(modSettings && modSettings.modelBlendSubjects === true);

    const safeUpdate = {};
    for (const f of allowedSubjectFields) {
      if (req.body[f] !== undefined) safeUpdate[f] = req.body[f];
    }
    if (!blendEnabled) {
      delete safeUpdate.isBlend;
      delete safeUpdate.blendTheorySlots;
      delete safeUpdate.blendLabSlots;
      delete safeUpdate.labComponentId;
      delete safeUpdate.theoryComponentId;
      delete safeUpdate.theoryTeacherId;
      delete safeUpdate.labTeacherId;
    }
    normalizeSubjectFields(safeUpdate);
    let subj = await M.Subject.findByIdAndUpdate(req.params.id, safeUpdate, { returnDocument: 'after' }).lean();
    if (subj && blendEnabled) {
      try {
        await syncBlendCounterparts(subj, req.body);
        subj = await M.Subject.findById(subj._id)
          .populate('labComponentId', 'name courseCode code shortForm shortName subjectCode type credits slotsTarget blockLength isBlend')
          .populate('theoryComponentId', 'name courseCode code shortForm shortName subjectCode type credits slotsTarget blockLength isBlend')
          .lean();
      } catch (syncErr) {
        console.warn('[syncBlendCounterparts PUT]', syncErr.message);
      }
    }
    const logModule = req.access?.pages?.timetable && !req.access?.pages?.admin ? 'timetable' : 'admin';
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Subject Updated',
      subj?.name || '',
      'data',
      'info',
      req.ip,
      req.user.sessionId,
      {
        module: logModule,
        subType: 'field-edit',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights || Boolean(req.access?.pages?.timetable),
        changes: { before, after: subj }
      }
    );
    res.json(subj);
  } catch (err) {
    if (err.code === 11000) {
      return res.status(400).json({
        error: `Subject Code "${req.body.subjectCode || 'entered'}" is already registered. Please choose another.`
      });
    }
    return next(err);
  }
}));

router.delete('/:id', authMiddleware, requireSubjectAccess('delete'), validate(S['DELETE /:id']), asyncHandler(async (req, res, next) => {
  try {
    const subj = await M.Subject.findById(req.params.id).lean();
    if (subj) {
      if (subj.labComponentId) {
        await M.Subject.findByIdAndUpdate(subj.labComponentId, { theoryComponentId: null, isBlend: false }).catch(() => {});
      }
      if (subj.theoryComponentId) {
        await M.Subject.findByIdAndUpdate(subj.theoryComponentId, { labComponentId: null, isBlend: false }).catch(() => {});
      }
      if (!assertInScope(req, subj.deptId)) {
        return res.status(403).json({ error: 'Access denied: subject is outside your department scope' });
      }
      await M.UndoLog.create({
        collectionName: 'subjects', label: `Subject: ${subj.name} (${subj.code || ''})`,
        snapshot: subj, deletedBy: req.user.name, expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
      });
      const deletedSubj = await M.Subject.findByIdAndDelete(req.params.id);
      if (deletedSubj !== null) {
        await Promise.resolve(countService.modifyCount && countService.modifyCount('subjects', -1)).catch(() => {});
      }
    }
    const logModule = req.access?.pages?.timetable && !req.access?.pages?.admin ? 'timetable' : 'admin';
    await logAction(
      req.user.trackId || req.user._id,
      req.user.name,
      req.user.role,
      'Subject Deleted',
      subj?.name || '',
      'data',
      'warning',
      req.ip,
      req.user.sessionId,
      {
        module: logModule,
        subType: 'entry-delete',
        trackId: req.user.trackId,
        actingWithAdminRights: req.user.actingWithAdminRights || Boolean(req.access?.pages?.timetable),
        changes: { before: subj, after: null }
      }
    );
    res.json({ deleted: true });
  } catch (err) { return next(err); }
}));

module.exports = router;