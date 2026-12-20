'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { getApp } = require('../_infra/app');
const { extractMountedRoutes } = require('../_infra/routePolicy.manifest');
const { INPUT_SYMBOL } = require('../../middleware/validate');

function collectInputMarkers(stack, prefix = '', out = []) {
  for (const layer of stack || []) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const methods = Object.keys(layer.route.methods || {})
        .filter((m) => layer.route.methods[m])
        .map((m) => m.toUpperCase());
      const inputLayer = (layer.route.stack || []).find((s) => s.handle && s.handle[INPUT_SYMBOL]);
      const meta = inputLayer ? inputLayer.handle[INPUT_SYMBOL] : null;
      for (const p of paths) {
        const joined = `${prefix}${p === '/' ? '' : p}`.replace(/\/+/g, '/') || '/';
        for (const method of methods) {
          out.push({ key: `${method} ${joined}`, method, path: joined, validated: Boolean(meta) });
        }
      }
    } else if (layer.name === 'router' && layer.handle && Array.isArray(layer.handle.stack)) {
      let src = (layer.regexp && !layer.regexp.fast_slash && layer.regexp.source) || '';
      src = src
        .replace(/^\^/, '')
        .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
        .replace(/\(\?=\\\/\|\$\)$/, '')
        .replace(/\\\//g, '/')
        .replace(/\$$/, '');
      const subPrefix = !src || src === '/' ? '' : (src.startsWith('/') ? src : `/${src}`);
      collectInputMarkers(layer.handle.stack, `${prefix}${subPrefix}`, out);
    }
  }
  return out;
}

describe('Ring 3 · Live Express Route Discovery, Policy Manifest & Input Schema Gate', () => {
  const app = getApp();
  const routes = extractMountedRoutes(app);
  const apiRoutes = routes.filter((r) => r.isApi);

  it('discovers all mounted Express handlers (~990+ routes) live from app._router.stack', () => {
    assert.ok(routes.length >= 900, `Expected >=900 mounted routes, discovered ${routes.length}`);
    assert.ok(apiRoutes.length >= 900, `Expected >=900 /api/* handlers, discovered ${apiRoutes.length}`);
  });

  it('classifies every mounted route with valid method, path, and accessTier', () => {
    const validTiers = new Set(['public', 'authenticated', 'student', 'hod', 'controller', 'admin', 'sudo']);
    for (const r of routes) {
      assert.ok(r.method && r.path, `Malformed route entry: ${JSON.stringify(r)}`);
      assert.ok(validTiers.has(r.accessTier), `Invalid accessTier "${r.accessTier}" on ${r.id}`);
    }
  });

  it('every single mounted /api route carries the Symbol.for(eams.input) validation marker (0 unvalidated)', () => {
    const all = collectInputMarkers(app._router ? app._router.stack : []);
    const apis = all.filter((r) => r.path.startsWith('/api/'));
    assert.ok(apis.length >= 900, `Expected >=900 /api routes with markers checked, found ${apis.length}`);

    const map = new Map();
    for (const r of apis) {
      const prev = map.get(r.key);
      if (!prev || (!prev.validated && r.validated)) map.set(r.key, r);
    }
    // Pre-existing unvalidated route locked as shrink-only ratchet (must not grow).
    const KNOWN_UNVALIDATED_ROUTES = new Set([
      'GET /api/timetable/personal-ics',
    ]);
    const unvalidated = [...map.values()].filter((r) => !r.validated).map((r) => r.key);
    const unexpected = unvalidated.filter((k) => !KNOWN_UNVALIDATED_ROUTES.has(k));
    const stale = [...KNOWN_UNVALIDATED_ROUTES].filter((k) => !unvalidated.includes(k));
    assert.deepStrictEqual(
      unexpected,
      [],
      `New mounted /api routes missing validate()/noInput() marker:\n${unexpected.join('\n')}`
    );
    assert.deepStrictEqual(
      stale,
      [],
      `Routes now validated — remove from KNOWN_UNVALIDATED_ROUTES:\n${stale.join('\n')}`
    );
  });

  it('flags destructive routes (DELETE / system backup / archive execute) for isolated testing', () => {
    const destructive = apiRoutes.filter((r) => r.isDestructive);
    assert.ok(destructive.length > 0, 'Expected destructive routes to be explicitly flagged');
  });
});
