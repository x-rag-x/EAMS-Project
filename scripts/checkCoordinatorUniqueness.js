/**
 * scripts/checkCoordinatorUniqueness.js
 *
 * Dry-run audit tool to detect any academic department with duplicate active ttCoordinators.
 * Ensures data integrity prior to enforcing the compound partial unique index:
 *   { deptId: 1, role: 1 }, { unique: true, partialFilterExpression: { role: 'ttCoordinator', active: true } }
 *
 * Usage:
 *   node scripts/checkCoordinatorUniqueness.js
 */

const mongoose = require('mongoose');
const M = require('../models');
const cfg = require('../config');

async function run() {
  const uriArg = process.argv.find(a => a.startsWith('--uri='));
  const mongoUri = (uriArg ? uriArg.slice(6) : null) || cfg.MONGO_URI || process.env.MONGO_URI || 'mongodb://localhost:27017/eams';

  console.log('====================================================');
  console.log('  Audit: Department Active ttCoordinator Uniqueness');
  console.log('====================================================\n');

  try {
    // Same database as the server (config/db.js uses cfg.DB_NAME); without it Mongo falls back to "test".
    await mongoose.connect(mongoUri, cfg.DB_NAME ? { dbName: cfg.DB_NAME } : {});
    console.log('✓ Connected to MongoDB.\n');

    const activeCoordinators = await M.RoleAssignment.find({
      role: 'ttCoordinator',
      active: true
    }).lean();

    console.log(`Found ${activeCoordinators.length} active ttCoordinator assignment(s).`);

    const byDept = new Map();
    for (const r of activeCoordinators) {
      const dKey = String(r.deptId || 'unassigned');
      if (!byDept.has(dKey)) byDept.set(dKey, []);
      byDept.get(dKey).push(r);
    }

    const duplicates = [];
    for (const [deptId, assignments] of byDept.entries()) {
      if (assignments.length > 1) {
        duplicates.push({ deptId, assignments });
      }
    }

    if (duplicates.length === 0) {
      console.log('✓ All departments have at most ONE active ttCoordinator.');
      console.log('✓ The unique compound partial index build will succeed safely.');
    } else {
      console.warn(`\n⚠ WARNING: Found ${duplicates.length} department(s) with multiple active coordinators:`);
      for (const d of duplicates) {
        const dept = await M.Department.findById(d.deptId).lean();
        const deptName = dept ? `${dept.name} (${dept.code})` : `Dept ID: ${d.deptId}`;
        console.warn(`\n - Department: ${deptName}`);
        d.assignments.forEach((a, idx) => {
          console.warn(`   ${idx + 1}. Teacher: ${a.teacherName} (TrackId: ${a.teacherTrackId}) | From: ${a.from}`);
        });
      }
      process.exitCode = 1;
    }

  } catch (err) {
    console.error('Audit failed:', err);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
    console.log('\n✓ Disconnected from MongoDB.');
  }
}

if (require.main === module) {
  run();
}

module.exports = { run };
