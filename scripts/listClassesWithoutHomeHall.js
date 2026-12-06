/**
 * scripts/listClassesWithoutHomeHall.js (plan task 2.7, rulebook HALL-6)
 *
 * Theory sessions are held in a class's home hall (Class.roomId). This lists the classes that have
 * none yet, so the admin can give each one. Read only.
 *
 *   node scripts/listClassesWithoutHomeHall.js
 */
'use strict';

/** Pure part: which of these classes have no home hall. */
function findClassesWithoutHomeHall(classes) {
  return (classes || []).filter(c => c && !c.roomId).map(c => ({
    id: c._id,
    name: c.name,
    dept: c.deptName || c.deptCode || '',
    batch: c.batch || ''
  }));
}

async function run() {
  const mongoose = require('mongoose');
  const M = require('../models');
  const cfg = require('../config');
  try {
    // Same database as the server (config/db.js uses cfg.DB_NAME)
    await mongoose.connect(cfg.MONGO_URI, cfg.DB_NAME ? { dbName: cfg.DB_NAME } : {});
    const classes = await M.Class.find().select('name deptName deptCode batch roomId').lean();
    const rows = findClassesWithoutHomeHall(classes);
    console.log(`${rows.length} of ${classes.length} class(es) have no home hall:`);
    rows.forEach(r => console.log(`  - ${r.name}${r.dept ? ' (' + r.dept + ')' : ''}${r.batch ? ' · ' + r.batch : ''}`));
  } catch (err) {
    console.error('Failed:', err.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) run();

module.exports = { findClassesWithoutHomeHall, run };
