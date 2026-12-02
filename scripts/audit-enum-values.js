#!/usr/bin/env node
'use strict';

/**
 * scripts/audit-enum-values.js (IV3-T1)
 *
 * Audits every Mongoose model registered in models/index.js against stored
 * MongoDB documents to count values that violate schema enum, min, or max rules
 * before or alongside global `mongoose.set('runValidators', true)`.
 *
 * Usage: node scripts/audit-enum-values.js [--json]
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const mongoose = require('mongoose');
const cfg = require('../config');
const M = require('../models');

function extractConstraint(schemaType) {
  const opts = schemaType.options || {};
  const rules = {};

  if (Array.isArray(schemaType.enumValues) && schemaType.enumValues.length > 0) {
    rules.enum = schemaType.enumValues;
  } else if (Array.isArray(opts.enum)) {
    rules.enum = opts.enum;
  } else if (opts.enum && Array.isArray(opts.enum.values)) {
    rules.enum = opts.enum.values;
  }

  const readBound = (b) => (Array.isArray(b) ? b[0] : b);
  if (opts.min !== undefined) rules.min = readBound(opts.min);
  if (opts.max !== undefined) rules.max = readBound(opts.max);

  return Object.keys(rules).length ? rules : null;
}

function collectModelRules(model) {
  const checks = [];
  model.schema.eachPath((pathName, schemaType) => {
    if (pathName.startsWith('_')) return;
    const c = extractConstraint(schemaType);
    if (c) {
      checks.push({ path: pathName, isArray: schemaType.instance === 'Array', ...c });
    }
    if (schemaType.schema && typeof schemaType.schema.eachPath === 'function') {
      schemaType.schema.eachPath((subPath, subType) => {
        if (subPath.startsWith('_')) return;
        const sc = extractConstraint(subType);
        if (sc) {
          checks.push({ path: `${pathName}.${subPath}`, isArray: true, ...sc });
        }
      });
    }
  });
  return checks;
}

async function run() {
  const asJson = process.argv.includes('--json');
  await mongoose.connect(cfg.MONGO_URI, {
    dbName: cfg.DB_NAME,
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000
  });

  const seenModels = new Set();
  const findings = [];
  let totalViolations = 0;

  try {
    for (const [exportName, model] of Object.entries(M)) {
      if (!model || !model.schema || typeof model.countDocuments !== 'function') continue;
      if (seenModels.has(model.modelName)) continue;
      seenModels.add(model.modelName);

      const rules = collectModelRules(model);
      for (const r of rules) {
        const clauses = [];
        if (r.enum) {
          clauses.push({
            [r.path]: { $exists: true, $ne: null, $nin: r.enum }
          });
        }
        if (typeof r.min === 'number') {
          clauses.push({ [r.path]: { $lt: r.min } });
        }
        if (typeof r.max === 'number') {
          clauses.push({ [r.path]: { $gt: r.max } });
        }
        if (!clauses.length) continue;

        const filter = clauses.length === 1 ? clauses[0] : { $or: clauses };
        const count = await model.countDocuments(filter);
        if (count > 0) {
          totalViolations += count;
          findings.push({
            model: model.modelName || exportName,
            field: r.path,
            badCount: count,
            rules: { enum: r.enum, min: r.min, max: r.max }
          });
        }
      }
    }
  } finally {
    await mongoose.disconnect();
  }

  if (asJson) {
    console.log(JSON.stringify({ totalModels: seenModels.size, totalViolations, findings }, null, 2));
  } else {
    console.log(`Audited ${seenModels.size} Mongoose models. Violations found: ${totalViolations}`);
    for (const f of findings) {
      console.log(`  - ${f.model}.${f.field}: ${f.badCount} invalid doc(s)`);
    }
  }

  process.exit(totalViolations > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('[audit-enum-values] Error:', err.message);
  process.exit(2);
});
