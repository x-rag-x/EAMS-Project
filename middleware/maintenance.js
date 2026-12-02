const { getSetting } = require('../utils/settingsCache');
const { isSudoAdmin, isSuperAdmin } = require('../utils/access');

// Check active maintenance mode and restrict access for affected user roles
async function checkMaintenance(req, res, next) {
  if (req.access?.exempt?.maintenance || isSudoAdmin(req.user) || isSuperAdmin(req.user)) {
    return next();
  }
  const v = await getSetting('maintenance');
  if (v?.active) {
    const affected = v.affectedRoles?.length ? v.affectedRoles : ['teacher', 'student'];
    if (affected.includes(req.user?.role)) {
      return res.status(503).json({
        error: v.message || 'System is under maintenance.',
        maintenance: true,
        message: v.message || 'System is under maintenance.',
        affectedRoles: affected,
        endTime: v.endTime || null,
        startedAt: v.startedAt || null,
      });
    }
  }
  next();
}

/**
 * While a backup restore runs with "pause sign-ins and edits" on, every non-Sudo-Admin write gets 503.
 * Reads keep working. Called from authMiddleware once the user is known.
 * @returns {boolean} true when the request was answered (blocked)
 */
function blockWritesDuringRestore(req, res) {
  const restoreLock = require('../services/restoreLock');
  if (!restoreLock.isActive()) return false;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return false;
  if (req.access?.flags?.isSudo || isSudoAdmin(req.user)) return false;
  res.status(503).json({ error: restoreLock.MESSAGE, maintenance: true, restoring: true });
  return true;
}

module.exports = { checkMaintenance, blockWritesDuringRestore };
