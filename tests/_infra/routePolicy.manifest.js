'use strict';

/**
 * tests/_infra/routePolicy.manifest.js
 * Live Express route extractor and declarative policy classifier covering all mounted handlers.
 */

const PUBLIC_PATH_PATTERNS = [
  /^\/api\/health\b/,
  /^\/api\/auth\/(login|logout|refresh|forgot|reset|check|status|csrf|bootstrap|force-change-password|change-password|verify|dev-accounts|device-challenge|public)/i,
  /^\/api\/bootstrap\b/i,
  /^\/api\/public\b/i,
  /^\/api\/board\b/i,
  /^\/api\/maintenance\/(status|public)\b/i,
  /^\/api\/system\/(health|status|version|public|maintenance-status)\b/i,
  /^\/api\/timetable\/share\/public\b/i,
  /^\/api\/tt\/share\/public\b/i,
  /^\/api\/links\/resolve\b/i,
  /^\/api\/security\/(client-report|block-status|csrf)\b/i,
  /^\/api\/device\/(register|verify|status|ticket)\b/i,
  /^\/api\/settings\/public\b/i,
  /^\/api\/export\/authorize\b/i,
  /^\/api\/drive\/oauth\/callback\b/i,
  /^\/api\/qr\b/i,
];

const DESTRUCTIVE_PATH_PATTERNS = [
  /\/(delete|remove|purge|wipe|reset|restore|factory|drop|truncate|rollback|revoke-all|force-logout-all|nuke)/i,
  /^\/api\/system\/(backup|restore|maintenance|lock|unlock|restart)/i,
  /^\/api\/archive\/(execute|commit|purge|restore)/i,
  /^\/api\/bulk\/.*\/(commit|delete|purge|rollback)/i,
  /^\/api\/year\/(promote|rollover|close|archive)/i,
];

function extractMountPrefix(regexp) {
  if (!regexp || !regexp.source) return '';
  let src = regexp.source;
  if (src === '^\\/?(?=\\/|$)' || src === '^/?(?=/|$)') return '';
  src = src
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\(\?=\\\/\|\$\)$/, '')
    .replace(/\\\//g, '/')
    .replace(/\(\?:\\\/\(\[\^\\\/\]\+\?\)\)/g, '/:param');
  return src === '/' ? '' : src;
}

function walkStack(stack, prefix = '', inheritedMw = []) {
  const routes = [];
  for (const layer of stack || []) {
    if (layer.route && layer.route.path) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const methods = Object.keys(layer.route.methods || {})
        .filter((m) => layer.route.methods[m])
        .map((m) => m.toUpperCase());
      const routeMw = (layer.route.stack || []).map((s) => s.name).filter(Boolean);
      const middleware = [...inheritedMw, ...routeMw];

      for (const p of paths) {
        const raw = `${prefix}${p}`.replace(/\/+/g, '/') || '/';
        for (const method of methods) {
          routes.push({
            id: `${method} ${raw}`,
            method,
            path: raw,
            middleware,
          });
        }
      }
    } else if (layer.name === 'router' && layer.handle && layer.handle.stack) {
      const mount = extractMountPrefix(layer.regexp);
      const nextPrefix = `${prefix}${mount}`.replace(/\/+/g, '/');
      routes.push(...walkStack(layer.handle.stack, nextPrefix, inheritedMw));
    } else if (layer.name && !['query', 'expressInit', 'serveStatic', '<anonymous>'].includes(layer.name)) {
      // Track router-level middleware (e.g. authMiddleware, requireAdmin)
      if (layer.regexp && layer.regexp.fast_slash) {
        inheritedMw = [...inheritedMw, layer.name];
      }
    }
  }
  return routes;
}

function extractMountedRoutes(app) {
  const stack = app && app._router && app._router.stack ? app._router.stack : [];
  const all = walkStack(stack);
  const seen = new Set();
  const deduped = [];
  for (const r of all) {
    if (!seen.has(r.id)) {
      seen.add(r.id);
      deduped.push(classifyRoute(r));
    }
  }
  return deduped;
}

function classifyRoute(route) {
  const mw = new Set(route.middleware || []);
  const p = route.path;
  const isApi = p.startsWith('/api/');
  const hasAuthMw =
    mw.has('authMiddleware') ||
    mw.has('requireAuth') ||
    mw.has('requireAdmin') ||
    mw.has('requireSudo') ||
    mw.has('requireHod') ||
    mw.has('hodAuth') ||
    mw.has('requireController');

  const isExplicitPublic = !isApi || PUBLIC_PATH_PATTERNS.some((re) => re.test(p));
  const isPublic = isExplicitPublic && !hasAuthMw;
  const isDestructive =
    route.method === 'DELETE' || DESTRUCTIVE_PATH_PATTERNS.some((re) => re.test(p));

  const hasIdParam = /\/:(id|classId|deptId|studentId|teacherId|subjectId|roomId|batchId|workspaceId|sessionId|grievanceId|odId|leaveId|examId|claimId|archiveId)\b/i.test(p);
  const hasValidation = mw.has('validate') || mw.has('validateBody') || mw.has('validateQuery') || mw.has('validateParams');
  const hasArchiveGuard = mw.has('classArchiveGuard');

  let accessTier = 'authenticated';
  if (isPublic) accessTier = 'public';
  else if (mw.has('requireSudo') || /\/sudo\b/i.test(p)) accessTier = 'sudo';
  else if (mw.has('requireAdmin') || /^\/api\/(admin|system|logs|manage-admins|settings)\b/i.test(p)) accessTier = 'admin';
  else if (mw.has('requireController') || /^\/api\/controller\b/i.test(p)) accessTier = 'controller';
  else if (mw.has('hodAuth') || mw.has('requireHod')) accessTier = 'hod';
  else if (/^\/api\/student-portal\b/i.test(p)) accessTier = 'student';

  return {
    ...route,
    isApi,
    isPublic,
    isDestructive,
    hasIdParam,
    hasValidation,
    hasArchiveGuard,
    accessTier,
  };
}

module.exports = {
  PUBLIC_PATH_PATTERNS,
  DESTRUCTIVE_PATH_PATTERNS,
  extractMountedRoutes,
  classifyRoute,
};
