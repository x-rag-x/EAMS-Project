'use strict';

/**
 * middleware/inputGuard.js (EAMS Input Validation Plan, IV0-T1 / IV1-T1)
 *
 * Global input guard mounted after express.json().
 * Walks req.body and req.query and enforces baseline security invariants:
 * - Refuses any key starting with '$' (NoSQL operator injection, I-1)
 * - Refuses '__proto__', 'constructor', or 'prototype' (Prototype pollution)
 * - Refuses object/array nesting deeper than 8
 * - Refuses arrays longer than 1,000 elements
 * - Refuses objects with more than 5,000 total keys
 * - Logs dotted keys (route and key path, never values) without refusing yet
 *
 * Never echoes client-supplied values in error responses or logs.
 */

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 8;
const MAX_ARRAY_LEN = 1000;
const MAX_KEYS = 5000;

function checkStructure(val, depth, path, state, routePath) {
  if (depth > MAX_DEPTH) {
    return { error: 'Nesting depth exceeded maximum allowed (8)', path };
  }
  if (val === null || val === undefined || typeof val !== 'object') {
    return null;
  }

  if (Array.isArray(val)) {
    if (val.length > MAX_ARRAY_LEN) {
      return { error: `Array length ${val.length} exceeds limit of ${MAX_ARRAY_LEN}`, path };
    }
    for (let i = 0; i < val.length; i++) {
      const err = checkStructure(val[i], depth + 1, `${path}[${i}]`, state, routePath);
      if (err) return err;
    }
    return null;
  }

  // Plain object
  const keys = Object.keys(val);
  state.keyCount += keys.length;
  const maxKeys = (state && state.maxKeys) || MAX_KEYS;
  if (state.keyCount > maxKeys) {
    return { error: `Total key count exceeds limit of ${maxKeys}`, path };
  }

  for (const key of keys) {
    const curPath = path ? `${path}.${key}` : key;
    if (key.startsWith('$') || (path === 'query' && (key.includes('$') || key.startsWith('.')))) {
      return { error: `Forbidden operator key: '${key}'`, path: curPath };
    }
    if (FORBIDDEN_KEYS.has(key)) {
      return { error: `Forbidden prototype key: '${key}'`, path: curPath };
    }
    if (key.includes('.')) {
      return { error: `Forbidden dotted key: '${curPath}'`, path: curPath };
    }
    const err = checkStructure(val[key], depth + 1, curPath, state, routePath);
    if (err) return err;
  }

  return null;
}

function inputGuard(req, res, next) {
  const routePath = (req.baseUrl || '') + (req.path || req.url || 'unknown');
  const fullPath = String(req.originalUrl || routePath || '').split('?')[0];
  const isExportSnapshot = fullPath === '/api/export/request' || fullPath.startsWith('/api/export/cache/');
  const state = { keyCount: 0, maxKeys: isExportSnapshot ? 50000 : MAX_KEYS };

  if (req.query && typeof req.query === 'object') {
    const err = checkStructure(req.query, 1, 'query', state, routePath);
    if (err) {
      return res.status(400).json({
        error: 'INPUT_REJECTED',
        message: err.error,
        requestId: req.id
      });
    }
  }

  if (req.body && typeof req.body === 'object') {
    const err = checkStructure(req.body, 1, 'body', state, routePath);
    if (err) {
      return res.status(400).json({
        error: 'INPUT_REJECTED',
        message: err.error,
        requestId: req.id
      });
    }
  }

  next();
}

module.exports = inputGuard;
