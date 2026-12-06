const M = require('../../models');
const { isSudoAdmin, isSuperAdmin, isSubAdmin: isSubAdminRbac, isSudo } = require('../../utils/access');
const { requirePage } = require('../../middleware/pageAccess');

/**
 * Checks whether user has full sudo / system admin privileges for bulk operations
 */
function isSudoCaller(u) {
  if (!u) return false;
  if (u.isSudoAdmin === true) return true;
  if (u.accessRole === 'sudoAdmin') return true;
  if (u.access && u.access.flags && u.access.flags.isSudo) return true;
  if (u.role === 'sudo') return true;
  // Do NOT promote institution-scope Super Admins to Sudo (B13), while preserving explicit superadmin legacy flag
  if (u.accessRole === 'superAdmin' || (u.isSuperAdmin === true && u.adminFlag !== 'superadmin')) return false;
  if (u.role === 'admin' && u.adminFlag === 'superadmin') return true;
  return Boolean(isSudoAdmin(u));
}

/**
 * Super Admin for bulk purposes: a Super Admin who is not a Sudo Admin.
 * Reads every import and can chat; never approves, verifies or finalizes.
 */
function isSuperCaller(u) {
  if (!u || isSudoCaller(u)) return false;
  if (u.isSuperAdmin === true) return true;
  return Boolean(isSuperAdmin(u));
}

/**
 * Sub-admin check helper
 */
function isSubAdmin(u) {
  if (!u) return false;
  if (u.role === 'admin' && u.adminFlag === 'subadmin') return true;
  if (u.isSubAdmin === true) return true;
  if (typeof isSubAdminRbac === 'function' && isSubAdminRbac(u)) return true;
  return false;
}

function sameId(a, b) {
  return a != null && b != null && String(a) === String(b);
}

function isOwner(u, b) {
  return Boolean(u && b && b.uploadedBy && sameId(b.uploadedBy.userId, u._id));
}

/** The caller's share entry on a batch, or null. */
function shareOf(u, b) {
  if (!u || !b || !Array.isArray(b.shares)) return null;
  return b.shares.find(s => s && sameId(s.userId, u._id)) || null;
}

/**
 * Evaluates view permission for a batch
 */
function canView(u, b) {
  if (!u || !b) return false;
  if (isSudoCaller(u)) return true;
  if (isSuperCaller(u)) return true;
  if (isOwner(u, b)) return true;
  if (shareOf(u, b)) return true;

  // D2: Department sub-admins can view chats in their department (read-only)
  if (isSubAdmin(u) && u.deptId && b.uploadedBy?.deptId && String(b.uploadedBy.deptId) === String(u.deptId)) {
    return true;
  }
  return false;
}

/**
 * The caller's role on one batch: 'sudo' | 'super' | 'owner' | 'verifier' | 'chat' | 'viewer' | null.
 * 'viewer' is the read-only department sub-admin.
 */
function batchRole(u, b) {
  if (!u || !b) return null;
  if (isSudoCaller(u)) return 'sudo';
  if (isOwner(u, b)) return 'owner';
  const share = shareOf(u, b);
  if (share) return share.perm === 'verify' ? 'verifier' : 'chat';
  if (isSuperCaller(u)) return 'super';
  if (canView(u, b)) return 'viewer';
  return null;
}

/**
 * Role tag for chat messages: 'advisor' | 'verifier' | 'chat' | 'sudo' | 'super' | 'viewer'.
 * Rendered as Class advisor / Helping verify / In the chat / Sudo Admin / Super Admin.
 */
function chatRole(u, b) {
  const r = batchRole(u, b);
  if (r === 'owner') return 'advisor';
  return r || 'viewer';
}

/** Teacher ids of the people in a batch's chat (owner and shares). Sudo/Super Admins see every chat. */
function participantIds(b) {
  const ids = [];
  if (b && b.uploadedBy && b.uploadedBy.userId) ids.push(String(b.uploadedBy.userId));
  for (const sh of (b && b.shares) || []) if (sh && sh.userId) ids.push(String(sh.userId));
  return Array.from(new Set(ids));
}

/**
 * Row ranges the caller may approve on a batch.
 * Verifier: their assignment ranges. Owner: every eligible row (the owner may approve any row).
 * Everyone else: none.
 * @returns {Array<{fromRow:number,toRow:number}>|'all'}
 */
function myRowRanges(u, b) {
  // The owner may approve any row of their import (a Sudo Admin verifying their own import included).
  if (isOwner(u, b)) return 'all';
  const role = batchRole(u, b);
  if (role !== 'verifier') return [];
  return (b.assignments || [])
    .filter(a => a && sameId(a.userId, u._id))
    .map(a => ({ fromRow: Number(a.fromRow), toRow: Number(a.toRow) }))
    .sort((x, y) => x.fromRow - y.fromRow);
}

/** True when the caller may approve the given sheet row on this batch. */
function canVerifyRow(u, b, rowNumber) {
  const ranges = myRowRanges(u, b);
  if (ranges === 'all') return true;
  const n = Number(rowNumber);
  return ranges.some(r => n >= r.fromRow && n <= r.toRow);
}

/** Name of whoever holds a row (for "Assigned to …" messages). Owner when unassigned. */
function rowHolderName(b, rowNumber) {
  const n = Number(rowNumber);
  const a = (b.assignments || []).find(x => n >= Number(x.fromRow) && n <= Number(x.toRow));
  if (a) {
    const s = (b.shares || []).find(x => sameId(x.userId, a.userId));
    if (s && s.name) return s.name;
  }
  return (b.uploadedBy && b.uploadedBy.name) || 'the class advisor';
}

/**
 * List filter query builder for sidebar / batch query
 */
function listFilter(u) {
  if (!u) return { _id: null };
  if (isSudoCaller(u)) return {};
  if (isSuperCaller(u)) return {};
  const or = [
    { 'uploadedBy.userId': u._id },
    { 'shares.userId': u._id }
  ];
  if (isSubAdmin(u) && u.deptId) {
    or.push({ 'uploadedBy.deptId': u.deptId });
  }
  return { $or: or };
}

/**
 * Classes the caller advises, from Class.advisorTeacherId / secondaryAdvisorTeacherId
 * and active RoleAssignment classAdvisor / secondaryClassAdvisor rows.
 * Cached on req for the life of one request.
 * @returns {Promise<null|{deptId, deptName, classIds: string[], classes: Array}>}
 */
async function advisorScope(u, req) {
  if (req && Object.prototype.hasOwnProperty.call(req, '_bulkAdvisorScope')) return req._bulkAdvisorScope;

  let scope = null;
  if (u && u._id && u.role === 'teacher') {
    const [direct, assigned] = await Promise.all([
      M.Class.find({
        $or: [{ advisorTeacherId: u._id }, { secondaryAdvisorTeacherId: u._id }]
      }).select('name batch deptId deptName deptCode advisorTeacherId secondaryAdvisorTeacherId').lean(),
      M.RoleAssignment.find({
        teacherId: u._id,
        active: true,
        role: { $in: ['classAdvisor', 'secondaryClassAdvisor'] },
        scopeType: 'class'
      }).select('role scopeId').lean()
    ]);

    const kindById = new Map();
    const docs = new Map();
    for (const c of direct) {
      docs.set(String(c._id), c);
      kindById.set(String(c._id), sameId(c.advisorTeacherId, u._id) ? 'primary' : 'secondary');
    }
    const extraIds = [];
    for (const ra of assigned) {
      if (!ra.scopeId) continue;
      const id = String(ra.scopeId);
      const kind = ra.role === 'classAdvisor' ? 'primary' : 'secondary';
      if (kind === 'primary' || !kindById.has(id)) kindById.set(id, kind);
      if (!docs.has(id)) extraIds.push(ra.scopeId);
    }
    if (extraIds.length) {
      const more = await M.Class.find({ _id: { $in: extraIds } })
        .select('name batch deptId deptName deptCode').lean();
      for (const c of more) docs.set(String(c._id), c);
    }

    const classes = Array.from(docs.values()).map(c => ({
      classId: String(c._id),
      name: c.name || '',
      batch: c.batch || '',
      deptId: c.deptId ? String(c.deptId) : null,
      deptName: c.deptName || '',
      deptCode: c.deptCode || '',
      advisorKind: kindById.get(String(c._id)) || 'secondary',
      importBatchId: null
    })).sort((a, b) => a.name.localeCompare(b.name));

    if (classes.length) {
      const ownDept = u.deptId ? String(u.deptId) : null;
      const home = classes.find(c => c.deptId === ownDept) || classes[0];
      scope = {
        deptId: home.deptId,
        deptName: home.deptName,
        classIds: classes.map(c => c.classId),
        classes
      };
    }
  }

  if (req) req._bulkAdvisorScope = scope;
  return scope;
}

/**
 * Narrows an advisor scope to departments where a Sudo Admin turned on
 * "Class advisors can use Bulk imports" (Department.bulkAdvisorAccess.enabled).
 * @returns {Promise<null|object>} same shape as advisorScope, or null when nothing is enabled
 */
async function enabledAdvisorScope(u, req) {
  if (req && Object.prototype.hasOwnProperty.call(req, '_bulkEnabledAdvisorScope')) return req._bulkEnabledAdvisorScope;
  const scope = await advisorScope(u, req);
  let out = null;
  if (scope) {
    const deptIds = Array.from(new Set(scope.classes.map(c => c.deptId).filter(Boolean)));
    const enabled = deptIds.length
      ? await M.Department.find({ _id: { $in: deptIds }, 'bulkAdvisorAccess.enabled': true }).select('_id').lean()
      : [];
    const on = new Set(enabled.map(d => String(d._id)));
    const classes = scope.classes.filter(c => c.deptId && on.has(c.deptId));
    if (classes.length) {
      const home = classes.find(c => c.deptId === scope.deptId) || classes[0];
      out = { deptId: home.deptId, deptName: home.deptName, classIds: classes.map(c => c.classId), classes };
    }
  }
  if (req) req._bulkEnabledAdvisorScope = out;
  return out;
}

/**
 * Route gate for /api/bulk/*. Replaces requirePage('bulk', action) on bulk routes.
 *  - Sudo Admins and holders of a 'bulk' page grant: exactly as requirePage today.
 *  - Class advisors in a department with bulkAdvisorAccess on: 'view' and 'create'
 *    (route handlers then limit them to student imports for their own classes).
 *  - Anyone an import is shared with: 'view' and 'create' (loadBatch then limits them to that import).
 *  - Anyone else: requirePage's standard 403 and audit log.
 * Sets req.bulkAccess = 'sudo' | 'grant' | 'advisor' | 'helper'.
 */
function requireBulk(action = 'view') {
  const { checkBulkPortalGuard } = require('../../middleware/portalGuard');
  const pageGate = requirePage('bulk', action);
  const limited = action === 'view' || action === 'create';

  return async function bulkAccessGuard(req, res, next) {
    return checkBulkPortalGuard(req, res, async () => {
      try {
        if (!req.user) return res.status(401).json({ error: 'Unauthorized: Authentication required.' });

        const grant = req.access && req.access.pages && req.access.pages.bulk;
        const grantAllows = Boolean(grant && Array.isArray(grant.actions) && grant.actions.includes(action));
        if (isSudo(req) || isSudoCaller(req.user) || grantAllows) {
          req.bulkAccess = isSudo(req) || isSudoCaller(req.user) ? 'sudo' : 'grant';
          return pageGate(req, res, next);
        }

        if (limited) {
          const scope = await enabledAdvisorScope(req.user, req);
          if (scope) {
            req.bulkAccess = 'advisor';
            return next();
          }
          const shared = await M.BulkImportBatch.exists({ 'shares.userId': req.user._id });
          if (shared) {
            req.bulkAccess = 'helper';
            return next();
          }
        }

        // Falls through to the standard denial (403 + rate-limited audit log).
        return pageGate(req, res, next);
      } catch (err) {
        console.error('[BulkAccess requireBulk Error]:', err.message);
        return res.status(500).json({ error: 'Could not check bulk import access. Please retry.' });
      }
    });
  };
}

/**
 * Express middleware to load a batch by :id with visibility and permission checks.
 * Rules:
 *  'view' / 'participant' - anyone who can view (chat, catch-up, reading)
 *  'verifier'             - the owner, or a share with perm 'verify'
 *  'owner'                - the owner only
 *  'sudo'                 - Sudo Admin only
 *  'ownerOrSudo'          - the owner or a Sudo Admin
 */
function loadBatch(rule = 'view') {
  return async (req, res, next) => {
    try {
      const b = await M.BulkImportBatch.findById(req.params.id, { fileBufferBase64: 0 });
      if (!b || !canView(req.user, b)) {
        return res.status(404).json({ error: 'Batch not found' });
      }

      if (rule === 'sudo' && !isSudoCaller(req.user)) {
        return res.status(403).json({ error: 'Requires sudo administrator privileges' });
      }

      if (rule === 'ownerOrSudo' && !isOwner(req.user, b) && !isSudoCaller(req.user)) {
        return res.status(403).json({ error: 'Permission denied: owner or sudo only' });
      }

      if (rule === 'owner' && !isOwner(req.user, b)) {
        return res.status(403).json({ error: 'Only the class advisor who started this import can do this.' });
      }

      if (rule === 'verifier') {
        const role = batchRole(req.user, b);
        if (!isOwner(req.user, b) && role !== 'verifier') {
          const why = (role === 'sudo' || role === 'super')
            ? 'Sudo Admins review every change at final approval.'
            : 'You can read and chat in this import, but not approve rows.';
          return res.status(403).json({ error: why });
        }
      }

      if (rule === 'participant' && batchRole(req.user, b) === 'viewer') {
        return res.status(403).json({ error: 'You can read this import, but you are not in its chat.' });
      }

      req.batch = b;
      next();
    } catch (err) {
      console.error('[BulkAccess loadBatch Error]:', err.message);
      return res.status(500).json({ error: 'Error loading import batch: ' + err.message });
    }
  };
}

/**
 * Sanitizes batch representation for client output
 * Strips fileBufferBase64, internal fileRef, and plaintext passwords from eligible rows
 */
function toClient(batch, user, opts = {}) {
  if (!batch) return null;
  const doc = batch.toObject ? batch.toObject() : JSON.parse(JSON.stringify(batch));
  delete doc.fileBufferBase64;
  delete doc.fileRef;

  if (Array.isArray(doc.eligibleRows)) {
    // Summary for the cards, computed before any preview slicing.
    const all = doc.eligibleRows.filter(Boolean);
    const active = all.filter(r => !r.returned);
    doc.summary = {
      active: active.length,
      returned: all.length - active.length,
      edits: active.reduce((n, r) => n + ((r.edits || []).length), 0),
      fixed: all.filter(r => r.fromReview && r.fromReview.fix).map(r => ({
        rowNumber: r.rowNumber,
        name: (r.data && (r.data.fullName || r.data.name)) || '',
        field: r.fromReview.fix.field,
        from: r.fromReview.fix.from,
        to: r.fromReview.fix.to
      })),
      mail: {
        sent: active.filter(r => r.mailStatus === 'sent' || (r.emailSent && r.mailStatus !== 'queued' && r.mailStatus !== 'failed')).length,
        queued: active.filter(r => r.isVerified && r.mailStatus === 'queued').length,
        failed: active.filter(r => r.isVerified && r.mailStatus === 'failed').length
      }
    };
    const totalEligible = doc.eligibleRows.length;
    if (opts.previewLimit && totalEligible > opts.previewLimit) {
      doc.eligibleRows = doc.eligibleRows.slice(0, opts.previewLimit);
      doc.hasMoreRows = true;
      doc.totalEligibleRows = totalEligible;
    }
    doc.eligibleRows = doc.eligibleRows.map(row => {
      if (!row) return row;
      const rowCopy = { ...row, data: { ...(row.data || {}) } };
      delete rowCopy.data.password;
      delete rowCopy.pendingSecret;
      delete rowCopy.fromReview; // holds the raw sheet row (may include a password column)
      return rowCopy;
    });
  }

  if (Array.isArray(doc.skippedRows)) {
    doc.skippedRows = doc.skippedRows.map(row => {
      if (!row) return row;
      const rowCopy = { ...row, data: { ...(row.data || {}) } };
      delete rowCopy.data.password;
      delete rowCopy.fixedData; // the ready row a fix would create (includes the password)
      return rowCopy;
    });
  }

  const role = batchRole(user, batch);
  const ranges = myRowRanges(user, batch);
  const owner = role === 'owner';
  const sudo = role === 'sudo';

  doc.myRole = role;
  // A Sudo Admin's own import skips both approval steps (older imports have no stored flow).
  if (sudo && isOwner(user, batch)) doc.flow = 'direct';
  // 'all' for the owner, ranges for a verifier, [] for everyone else
  doc.myRows = ranges;

  doc.can = {
    edit: owner || sudo,
    approveInitial: sudo,
    approveFinal: sudo,
    retry: owner || sudo,
    comment: role !== null && role !== 'viewer',
    verify: isOwner(user, batch) || role === 'verifier',
    share: isOwner(user, batch),
    archive: true
  };

  return doc;
}

module.exports = {
  isSudoCaller,
  isSuperCaller,
  isSubAdmin,
  isOwner,
  shareOf,
  canView,
  batchRole,
  chatRole,
  participantIds,
  myRowRanges,
  canVerifyRow,
  rowHolderName,
  listFilter,
  advisorScope,
  enabledAdvisorScope,
  requireBulk,
  loadBatch,
  toClient
};
