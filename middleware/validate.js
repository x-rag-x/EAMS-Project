'use strict';

/**
 * middleware/validate.js (EAMS Input Validation Plan, IV1-T1)
 *
 * Schema validation middleware built on Zod.
 * Validates req.params, req.query, and req.body against declared schemas.
 * - During Phases 1-4, unknown keys on object schemas are stripped and logged
 *   as [UNKNOWN_KEYS] (route + key names only, never values).
 * - In Phase 5 (STRICT_UNKNOWN_KEYS=true or { strictUnknown: true }), unknown keys
 *   are refused with 400.
 * - Never echoes received values in error responses or logs.
 * - Tags every middleware with Symbol.for('eams.input') for route-coverage & payload tests.
 */

const INPUT_SYMBOL = Symbol.for('eams.input');

function unwrapSchema(schema) {
  let cur = schema;
  for (let i = 0; i < 8 && cur && cur.def; i++) {
    const t = cur.def.type;
    if (t === 'optional' || t === 'nullable' || t === 'default' || t === 'catch' || t === 'readonly') {
      cur = typeof cur.unwrap === 'function' ? cur.unwrap() : cur.def.innerType;
    } else if (t === 'pipe') {
      cur = cur.def.in || cur.in;
    } else {
      break;
    }
  }
  return cur;
}

function stripAndCollectUnknown(schema, val, prefix, unknownKeys) {
  if (!schema || val === null || val === undefined || typeof val !== 'object') {
    return val;
  }
  const base = unwrapSchema(schema);
  if (!base || !base.def) return val;

  if (base.def.type === 'array' && Array.isArray(val)) {
    const elSchema = base.element || base.def.element;
    return val.map((item, idx) => stripAndCollectUnknown(elSchema, item, `${prefix}[${idx}]`, unknownKeys));
  }

  if (base.def.type === 'object' && !Array.isArray(val) && base.shape) {
    const out = {};
    const shape = base.shape;
    for (const key of Object.keys(val)) {
      const curPath = prefix ? `${prefix}.${key}` : key;
      if (Object.prototype.hasOwnProperty.call(shape, key)) {
        out[key] = stripAndCollectUnknown(shape[key], val[key], curPath, unknownKeys);
      } else {
        unknownKeys.push(curPath);
      }
    }
    return out;
  }

  return val;
}

function sanitizeIssueMessage(issue) {
  if (!issue) return 'Invalid value';
  // Ensure no received value is echoed in error message
  if (issue.code === 'unrecognized_keys') {
    return 'Unrecognized field(s)';
  }
  return String(issue.message || 'Invalid value');
}

function validate(spec = {}, options = {}) {
  const parts = ['params', 'query', 'body'];

  const mw = function validateMiddleware(req, res, next) {
    const strictUnknown = options.strictUnknown ?? (process.env.STRICT_UNKNOWN_KEYS !== 'false');
    const routeLabel = `${req.method} ${(req.baseUrl || '') + (req.route?.path || req.path || '')}`;
    const fields = [];
    const parsedValid = {};
    const unknownKeys = [];

    for (const part of parts) {
      const schema = spec[part];
      if (!schema) continue;

      let raw = req[part];
      if (part === 'body' && raw === undefined) {
        raw = {};
      }

      const input = strictUnknown
        ? raw
        : stripAndCollectUnknown(schema, raw, part, unknownKeys);

      const result = schema.safeParse(input);
      if (!result.success) {
        for (const issue of (result.error?.issues || [])) {
          const issPath = [part, ...(issue.path || [])]
            .filter(p => p !== '' && p !== undefined && p !== null)
            .join('.');
          fields.push({
            path: issPath || part,
            message: sanitizeIssueMessage(issue)
          });
        }
      } else {
        parsedValid[part] = result.data;
      }
    }

    if (unknownKeys.length > 0) {
      console.warn(`[UNKNOWN_KEYS] ${routeLabel}: ${unknownKeys.join(', ')}`);
    }

    if (fields.length > 0) {
      return res.status(400).json({
        error: 'Invalid input',
        fields,
        requestId: req.id
      });
    }

    req.valid = parsedValid;
    for (const part of Object.keys(parsedValid)) {
      req[part] = parsedValid[part];
    }

    next();
  };

  mw[INPUT_SYMBOL] = {
    kind: 'validate',
    schema: spec,
    options
  };

  return mw;
}

function noInput(options = {}) {
  const mw = function noInputMiddleware(req, res, next) {
    req.valid = {};
    next();
  };

  mw[INPUT_SYMBOL] = {
    kind: 'noInput',
    schema: {},
    options
  };

  return mw;
}

module.exports = {
  validate,
  noInput,
  INPUT_SYMBOL
};
