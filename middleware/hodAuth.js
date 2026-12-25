const M = require('../models');
const { isSudoAdmin } = require('../utils/access');
const controllerRights = require('../services/controllerRights');

/** What this person may do here (v3.11 plan 9). Read before the route runs, so requireCan() can answer at once. */
async function withRights(req, next, sudo) {
  req.controllerRights = await controllerRights.forContext(req.controllerContext, sudo);
  return next();
}

async function controllerAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthorized: Authentication required' });
  }

  try {
    const flags = req.access?.flags || {};

    // Check for Principal authorization via flags or user specials
    const isPrincipal = flags.isPrincipal || req.user.isPrincipal === true ||
      (Array.isArray(req.user.specials) && req.user.specials.some(s => s && s.option === 'isPrincipal' && s.value !== false && s.value !== 'false'));

    if (isPrincipal) {
      req.controllerContext = {
        role: 'principal',
        scope: 'college',
        name: req.user.fullName || req.user.firstName || req.user.username || 'Principal',
        trackId: req.user.trackId,
        email: req.user.email || '',
        adminFlag: 'principal'
      };
      return await withRights(req, next, flags.isSudo || isSudoAdmin(req.user));
    }

    // Check for Sudo Admin authorization (institution-wide, treated as principal scope)
    const isSudoUser = flags.isSudo || isSudoAdmin(req.user);
    if (isSudoUser) {
      req.controllerContext = {
        role: 'principal',
        scope: 'college',
        name: req.user.fullName || req.user.firstName || req.user.username || 'Administrator',
        trackId: req.user.trackId,
        email: req.user.email || '',
        adminFlag: req.user.isPrincipal ? 'principal' : 'superadmin'
      };
      return await withRights(req, next, true);
    }

    // Check for HOD role via scope (including Acting HOD), flags, role, or teacher specials
    const specials = Array.isArray(req.user.specials) ? req.user.specials : [];
    const isActingHod = Boolean(req.scope?.isActingHod && req.scope?.primaryDeptCode);
    const isHodUserRole = isActingHod ||
      flags.isHod === true ||
      req.user.role === 'hod' ||
      req.user.isHod === true ||
      (req.user.role === 'teacher' && req.user.isHod) ||
      specials.some(s => s && s.option === 'isHod' && s.value !== false && s.value !== 'false');

    if (isHodUserRole) {
      let deptDoc = null;
      // S3: Derive department from req.scope first so Acting HOD resolves to their acting department
      if (isActingHod && req.scope.primaryDeptCode) {
        deptDoc = await M.Department.findOne({ code: String(req.scope.primaryDeptCode).toUpperCase() }).lean();
      }
      if (!deptDoc) {
        deptDoc = await M.Department.findOne({ hodId: req.user._id }).lean();
      }
      if (!deptDoc && req.scope?.primaryDeptCode) {
        deptDoc = await M.Department.findOne({ code: String(req.scope.primaryDeptCode).toUpperCase() }).lean();
      }
      if (!deptDoc) {
        const hodSpec = specials.find(s => s && s.option === 'isHod');
        if (hodSpec && hodSpec.key) {
          deptDoc = await M.Department.findOne({
            $or: [
              { name: hodSpec.key },
              { code: String(hodSpec.key).toUpperCase() }
            ]
          }).lean();
        }
      }
      if (!deptDoc && req.user.deptId) {
        deptDoc = await M.Department.findById(req.user.deptId).lean();
      }
      if (!deptDoc && req.user.deptCode) {
        deptDoc = await M.Department.findOne({ code: req.user.deptCode.toUpperCase() }).lean();
      }
      if (!deptDoc && (req.user.department || req.user.dept)) {
        const dStr = req.user.department || req.user.dept;
        deptDoc = await M.Department.findOne({
          $or: [
            { name: dStr },
            { code: String(dStr).toUpperCase() }
          ]
        }).lean();
      }

      // Without a department every "if (deptId)" filter downstream would widen to the whole college, so stop here.
      if (!deptDoc && (isActingHod || !req.user.deptId)) {
        return res.status(403).json({
          error: 'Access denied: your HOD role has no department assigned. Ask an administrator to set it.'
        });
      }

      const resolvedDeptCode = deptDoc ? deptDoc.code : (req.user.deptCode || req.user.dept || '');
      const resolvedDeptName = deptDoc ? deptDoc.name : (req.user.department || req.user.dept || 'Department');

      req.controllerContext = {
        role: 'hod',
        scope: 'department',
        deptId: deptDoc ? deptDoc._id : (isActingHod ? null : req.user.deptId),
        deptCode: resolvedDeptCode ? String(resolvedDeptCode).toUpperCase() : '',
        deptName: resolvedDeptName,
        deptTrackId: deptDoc ? deptDoc.trackId : '',
        isActing: isActingHod,
        acting: req.scope?.acting || false,
        name: req.user.fullName || req.user.firstName || req.user.username || 'HOD',
        trackId: req.user.trackId,
        email: req.user.email || ''
      };
      return await withRights(req, next, false);
    }

    return res.status(403).json({
      error: 'Access denied: Controller Portal requires active HOD or Principal privileges.'
    });
  } catch (err) {
    console.error('[ControllerAuth Error]:', err);
    return res.status(500).json({ error: 'Controller authorization evaluation failed' });
  }
}

module.exports = { controllerAuth };
