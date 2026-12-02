/**
 * middleware/denySudoAndPrincipal.js
 * Shared middleware enforcing ROLE-2 / D19:
 * Sudo Admin and Principal are read-only in timetable workspaces and may not trigger mutations or AutoGen.
 */
'use strict';

const ttAccess = require('../services/ttAccess');

function denySudoAndPrincipal(req, res, next) {
  const u = req.user;
  if (!u) return res.status(401).json({ error: 'Authentication required', code: 'VIEW-1' });
  if (u.role === 'student' || u.kind === 'student') {
    return res.status(403).json({ error: 'Students do not have timetable workspace access (Rule VIEW-2)', code: 'VIEW-2' });
  }
  if (ttAccess.isRealSudoUser(u) || ttAccess.isPrincipalUser(u)) {
    return res.status(403).json({ error: 'Sudo Admin and Principal are read-only in workspaces', code: 'ROLE-2' });
  }
  return next();
}

module.exports = denySudoAndPrincipal;
