/**
 * scripts/migrateClassTimingSets.js
 *
 * Migration script scanning all Class records:
 * - Maps Year I & IV classes -> SET_1
 * - Maps Year II & III classes -> SET_2
 * - Supports --apply flag (dry-run by default)
 * - Outputs an unmapped report for any anomalous or unresolvable year values
 *
 * Usage:
 *   node scripts/migrateClassTimingSets.js          # Dry run (audit only)
 *   node scripts/migrateClassTimingSets.js --apply  # Execute live DB updates
 */

const mongoose = require('mongoose');
const M = require('../models');
const cfg = require('../config');

const { timingSetCodeForYear } = require('../utils/timingSet');

// Kept under this name for callers of the script; the mapping itself lives in utils/timingSet.js.
const resolveTimingSetCode = timingSetCodeForYear;

async function run() {
  const isApply = process.argv.includes('--apply');
  const uriArg = process.argv.find(a => a.startsWith('--uri='));
  const mongoUri = (uriArg ? uriArg.slice(6) : null) || cfg.MONGO_URI || process.env.MONGO_URI || 'mongodb://localhost:27017/eams';

  console.log('====================================================');
  console.log('  EAMS Class Timing Set Migration (Phase 2 · 2.1)');
  console.log(`  Mode: ${isApply ? '🚀 APPLY (Live DB Updates)' : '🔍 DRY RUN (Audit Only — pass --apply to write)'}`);
  console.log('====================================================\n');

  try {
    // Same database as the server (config/db.js uses cfg.DB_NAME); without it Mongo falls back to "test".
    await mongoose.connect(mongoUri, cfg.DB_NAME ? { dbName: cfg.DB_NAME } : {});
    console.log('✓ Connected to MongoDB.\n');

    const classes = await M.Class.find().lean();
    console.log(`Found ${classes.length} class record(s) in database.\n`);

    let set1Count = 0;
    let set2Count = 0;
    let alreadyCorrectCount = 0;
    let unmappedList = [];
    const updates = [];

    for (const cls of classes) {
      const targetCode = resolveTimingSetCode(cls.year);

      if (!targetCode) {
        unmappedList.push({
          id: cls._id,
          name: cls.name,
          year: cls.year,
          deptName: cls.deptName || cls.deptCode,
          existingCode: cls.timingSetCode || null
        });
        continue;
      }

      if (cls.timingSetCode === targetCode) {
        alreadyCorrectCount++;
        continue;
      }

      if (targetCode === 'SET_1') set1Count++;
      if (targetCode === 'SET_2') set2Count++;

      updates.push({
        updateOne: {
          filter: { _id: cls._id },
          update: { $set: { timingSetCode: targetCode } }
        }
      });
    }

    console.log('--- Migration Summary ---');
    console.log(`Total classes evaluated:     ${classes.length}`);
    console.log(`Already set correctly:       ${alreadyCorrectCount}`);
    console.log(`Mapped to SET_1 (Years I/IV): ${set1Count}`);
    console.log(`Mapped to SET_2 (Years II/III): ${set2Count}`);
    console.log(`Unmapped / Anomalous:        ${unmappedList.length}`);

    if (unmappedList.length > 0) {
      console.log('\n--- Unmapped Report ---');
      unmappedList.forEach(u => {
        console.log(` - Class: "${u.name}" (ID: ${u.id}) | Dept: ${u.deptName} | Year Value: "${u.year}" | Current Code: ${u.existingCode}`);
      });
    }

    if (isApply && updates.length > 0) {
      console.log(`\nApplying updates to ${updates.length} class(es)...`);
      const bulkResult = await M.Class.bulkWrite(updates);
      console.log(`✓ Successfully updated ${bulkResult.modifiedCount} class record(s).`);
    } else if (!isApply && updates.length > 0) {
      console.log(`\n[DRY RUN] ${updates.length} class(es) would be updated. Run with --apply to commit.`);
    } else {
      console.log('\nNo updates needed.');
    }

  } catch (err) {
    console.error('Migration failed:', err);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
    console.log('\n✓ Disconnected from MongoDB.');
  }
}

if (require.main === module) {
  run();
}

module.exports = {
  resolveTimingSetCode,
  run
};
