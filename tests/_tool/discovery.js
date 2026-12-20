'use strict';

/**
 * tests/_tool/discovery.js
 * Live inventory & drift checker across:
 * - Ring 0..9 test files
 * - Mounted Express routes (app._router.stack)
 * - Models, middleware, jobs, validation schemas, services, utils, HTML portals
 */

const fs = require('fs');
const path = require('path');
const { ROOT_DIR, TESTS_DIR, RINGS } = require('./config');

function walkFiles(dir, predicate) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkFiles(full, predicate));
    } else if (!predicate || predicate(full, ent.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

function discoverTests({ rings = null, domain = null, files = null } = {}) {
  const selectedRings = rings && rings.length > 0
    ? RINGS.filter((r) => rings.includes(r.id) || rings.includes(r.name))
    : RINGS;

  const discovered = [];
  for (const ring of selectedRings) {
    const ringDir = path.join(TESTS_DIR, ring.dir);
    if (!fs.existsSync(ringDir)) continue;
    const isPlaywright = ring.runner === 'playwright';
    const found = walkFiles(ringDir, (full, name) => {
      if (isPlaywright) return name.endsWith('.spec.js');
      return name.endsWith('.test.js');
    });
    for (const full of found) {
      const rel = path.relative(ROOT_DIR, full).replace(/\\/g, '/');
      if (domain) {
        const domNorm = String(domain).toLowerCase();
        if (!rel.toLowerCase().includes(domNorm)) continue;
      }
      if (files && files.length > 0) {
        const matched = files.some((f) => rel.includes(String(f).replace(/\\/g, '/')));
        if (!matched) continue;
      }
      discovered.push({
        id: rel,
        file: full,
        relPath: rel,
        ring: ring.id,
        ringName: ring.name,
        runner: ring.runner,
        needsDb: ring.needsDb,
        timeoutMs: ring.timeoutMs,
      });
    }
  }
  return discovered;
}

function discoverCodebaseInventory({ includeRoutes = true } = {}) {
  const relList = (dir, ext = '.js') =>
    walkFiles(path.join(ROOT_DIR, dir), (_, n) => n.endsWith(ext))
      .map((f) => path.relative(ROOT_DIR, f).replace(/\\/g, '/'));

  const inventory = {
    generatedAt: new Date().toISOString(),
    models: relList('models').filter((f) => !f.endsWith('/index.js')),
    routesFiles: relList('routes'),
    middleware: relList('middleware'),
    jobs: relList('jobs'),
    validation: relList('validation'),
    services: relList('services'),
    utils: relList('utils'),
    portals: walkFiles(path.join(ROOT_DIR, 'public'), (f, n) => n.endsWith('.html') && path.dirname(f) === path.join(ROOT_DIR, 'public'))
      .map((f) => path.relative(ROOT_DIR, f).replace(/\\/g, '/')),
    tests: discoverTests().map((t) => ({ id: t.id, ring: t.ring, ringName: t.ringName, runner: t.runner })),
    mountedRoutes: [],
    drift: [],
  };

  if (includeRoutes) {
    try {
      require('../_infra/bootstrap');
      const { getApp } = require('../_infra/app');
      const { extractMountedRoutes } = require('../_infra/routePolicy.manifest');
      inventory.mountedRoutes = extractMountedRoutes(getApp()).map((r) => ({
        id: r.id,
        method: r.method,
        path: r.path,
        accessTier: r.accessTier,
        isApi: r.isApi,
        isPublic: r.isPublic,
        isDestructive: r.isDestructive,
        hasValidation: r.hasValidation,
        hasArchiveGuard: r.hasArchiveGuard,
      }));
    } catch (err) {
      inventory.drift.push({ kind: 'app-load-error', message: err.message });
    }
  }

  // Check every ring has at least one test file
  for (const ring of RINGS) {
    const count = inventory.tests.filter((t) => t.ring === ring.id).length;
    if (count === 0) {
      inventory.drift.push({ kind: 'empty-ring', ring: ring.id, message: `Ring ${ring.id} (${ring.dir}) has no test files` });
    }
  }

  inventory.counts = {
    models: inventory.models.length,
    routesFiles: inventory.routesFiles.length,
    mountedRoutes: inventory.mountedRoutes.length,
    apiRoutes: inventory.mountedRoutes.filter((r) => r.isApi).length,
    middleware: inventory.middleware.length,
    jobs: inventory.jobs.length,
    validation: inventory.validation.length,
    services: inventory.services.length,
    utils: inventory.utils.length,
    portals: inventory.portals.length,
    testFiles: inventory.tests.length,
    driftCount: inventory.drift.length,
  };

  return inventory;
}

module.exports = {
  walkFiles,
  discoverTests,
  discoverCodebaseInventory,
};
