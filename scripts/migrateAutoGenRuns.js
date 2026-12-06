/**
 * scripts/migrateAutoGenRuns.js
 * Task 10: Migrates legacy v1 AutoGenRun documents (with topVersions / pending|running without v2 bootId)
 * into read-only v2 classResults[].options shape (`legacy: true`).
 *
 * SAFETY: Runs in DRY-RUN mode by default. Pass explicit `--apply` flag to persist changes.
 * Never automatically modifies eams_db without user approval.
 */
'use strict';

function extractClassGridsFromTopVersions(doc) {
  const topVersions = Array.isArray(doc.topVersions) ? doc.topVersions.slice(0, 3) : [];
  if (!topVersions.length) return [];

  const byClass = new Map();
  const fallbackCid = doc.targetClassId ? String(doc.targetClassId) : null;

  for (let vIdx = 0; vIdx < topVersions.length; vIdx++) {
    const tv = topVersions[vIdx] || {};
    const optNum = vIdx + 1; // up to 3 legacy versions
    const scorecard = tv.scorecard || {};
    const hardCount = Number(scorecard.hardViolations || 0);
    const unplacedArr = Array.isArray(scorecard.unplaced) ? scorecard.unplaced : [];
    const unplacedCount = Number(scorecard.unplacedCount || unplacedArr.length || 0);
    const score = Number(tv.score || 0);

    let classEntries = [];
    if (Array.isArray(tv.grid)) {
      if (fallbackCid) classEntries = [[fallbackCid, tv.grid]];
    } else if (tv.grid && typeof tv.grid === 'object') {
      classEntries = Object.entries(tv.grid);
    } else if (fallbackCid) {
      classEntries = [[fallbackCid, []]];
    }

    for (const [cidRaw, slots] of classEntries) {
      const cid = String(cidRaw);
      if (!byClass.has(cid)) {
        byClass.set(cid, {
          classId: cidRaw,
          className: '',
          batch: String(doc.batch || ''),
          chosenOption: null,
          seed: String(tv.seed || doc.seed || ''),
          options: []
        });
      }
      byClass.get(cid).options.push({
        option: optNum,
        legacy: true,
        state: unplacedCount > 0 ? 'partial' : 'valid',
        identicalToOption1: false,
        diversityPct: 0,
        hardViolationCount: hardCount,
        unplacedCount,
        prefScore: score,
        changesCount: 0,
        warnings: [],
        unplaced: unplacedArr,
        diffSummary: null,
        grid: Array.isArray(slots) ? slots : []
      });
    }
  }

  return Array.from(byClass.values());
}

/**
 * Computes MongoDB update spec ($set / $unset) for one legacy AutoGenRun doc, or returns null if not legacy.
 */
function buildLegacyRunMigrationPlan(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const hasTopVersions = Array.isArray(doc.topVersions) && doc.topVersions.length > 0;
  const hasLegacyPending = ['pending', 'running'].includes(String(doc.status || '')) && !doc.bootId;
  const alreadyMigrated = Boolean(doc.legacy) && !hasTopVersions && !hasLegacyPending;
  const isV2Run = Boolean(doc.bootId || doc.telemetry) && !hasTopVersions && !doc.legacy;
  if (alreadyMigrated || isV2Run) return null;

  const $set = {
    legacy: true
  };
  if (doc.mode && !doc.legacyMode) {
    $set.legacyMode = String(doc.mode);
  }
  if (hasLegacyPending) {
    $set.status = 'failed';
    $set.activeKey = null;
    $set.runnerSlot = null;
  }
  if (hasTopVersions) {
    $set.classResults = extractClassGridsFromTopVersions(doc);
  } else if (!Array.isArray(doc.classResults)) {
    $set.classResults = [];
  }

  return {
    filter: { _id: doc._id },
    update: {
      $set,
      $unset: { topVersions: '' }
    }
  };
}

/**
 * Scans AutoGenRun collection (or compatible stub) and runs dry-run or --apply updates.
 */
async function migrateRunsInCollection(collection, { apply = false } = {}) {
  if (!collection || typeof collection.find !== 'function') {
    throw new Error('A valid MongoDB AutoGenRun collection is required.');
  }
  const cursor = collection.find({});
  const docs = typeof cursor.toArray === 'function' ? await cursor.toArray() : await cursor;

  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    scanned: docs.length,
    candidates: 0,
    migrated: 0,
    skipped: 0,
    sampleIds: []
  };

  for (const doc of docs) {
    const plan = buildLegacyRunMigrationPlan(doc);
    if (!plan) {
      summary.skipped++;
      continue;
    }
    summary.candidates++;
    if (summary.sampleIds.length < 15) {
      summary.sampleIds.push(String(doc.trackId || doc._id));
    }
    if (apply) {
      const res = await collection.updateOne(plan.filter, plan.update);
      if (!res || res.modifiedCount === undefined || res.modifiedCount > 0 || res.matchedCount > 0) {
        summary.migrated++;
      }
    }
  }

  return summary;
}

async function main(argv = process.argv.slice(2)) {
  const apply = argv.includes('--apply');
  const dns = require('node:dns');
  const path = require('node:path');
  require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
  dns.setDefaultResultOrder('ipv4first');
  if (process.env.FORCE_DNS === 'true') {
    const servers = process.env.DNS_SERVERS
      ? process.env.DNS_SERVERS.split(',').map(s => s.trim()).filter(Boolean)
      : ['8.8.8.8', '8.8.4.4'];
    try {
      dns.setServers(servers);
    } catch (_) {}
  }
  const mongoose = require('mongoose');
  const config = require('../config');
  const M = require('../models');

  if (!config.MONGO_URI) {
    throw new Error('MONGO_URI is not configured in environment.');
  }

  await mongoose.connect(config.MONGO_URI, { dbName: config.DB_NAME });
  try {
    const summary = await migrateRunsInCollection(M.AutoGenRun.collection, { apply });
    console.log(JSON.stringify(summary, null, 2));
    if (!apply) {
      console.log('Dry run complete (zero database writes). Re-run with --apply after explicit approval to persist.');
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[migrateAutoGenRuns] Failed:', err.message);
    process.exit(1);
  });
}

module.exports = {
  extractClassGridsFromTopVersions,
  buildLegacyRunMigrationPlan,
  migrateRunsInCollection,
  main
};
