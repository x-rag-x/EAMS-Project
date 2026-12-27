'use strict';

/**
 * scripts/migrations/audit-unique-constraints-dryrun.js
 *
 * DRY-RUN ONLY by default (never mutates records or connects unless MONGO_URI is explicitly provided).
 * Reports existing duplicates/orphans before applying new unique indexes for:
 *   - BUG-080: Student.registerNo and Student.trackId duplicates
 *   - BUG-084: Subject.code / Subject.subjectCode duplicates and subjects with missing deptId
 *   - BUG-085: Room.hallNo duplicates across blocks/floors
 *
 * Usage:
 *   MONGO_URI="<uri>" node scripts/migrations/audit-unique-constraints-dryrun.js
 */

require('dotenv').config();
const mongoose = require('mongoose');
const M = require('../../models');

async function findDuplicateStudents() {
  const [regDups, trackDups] = await Promise.all([
    M.Student.aggregate([
      { $match: { registerNo: { $type: 'string', $gt: '' } } },
      { $group: { _id: '$registerNo', count: { $sum: 1 }, ids: { $push: '$_id' }, names: { $push: '$fullName' } } },
      { $match: { count: { $gt: 1 } } }
    ]),
    M.Student.aggregate([
      { $match: { trackId: { $type: 'string', $gt: '' } } },
      { $group: { _id: '$trackId', count: { $sum: 1 }, ids: { $push: '$_id' }, names: { $push: '$fullName' } } },
      { $match: { count: { $gt: 1 } } }
    ])
  ]);
  return { regDups, trackDups };
}

async function findSubjectIssues() {
  const [depts, subjects] = await Promise.all([
    M.Department.find({}).select('_id code name').lean(),
    M.Subject.find({}).select('_id name code courseCode subjectCode deptId deptName').lean()
  ]);
  const deptIds = new Set(depts.map(d => String(d._id)));
  const byCode = new Map();
  const orphanDepts = [];
  for (const s of subjects) {
    const key = String(s.courseCode || s.code || '').trim().toUpperCase();
    if (key) {
      if (!byCode.has(key)) byCode.set(key, []);
      byCode.get(key).push({ id: String(s._id), name: s.name, subjectCode: s.subjectCode });
    }
    if (!s.deptId || !deptIds.has(String(s.deptId))) {
      orphanDepts.push({ id: String(s._id), code: s.code, name: s.name, deptId: s.deptId || null, deptName: s.deptName || '' });
    }
  }
  const codeDups = [...byCode.entries()].filter(([, list]) => list.length > 1);
  return { codeDups, orphanDepts };
}

async function findDuplicateHalls() {
  return M.Room.aggregate([
    { $match: { hallNo: { $type: 'string', $gt: '' } } },
    {
      $group: {
        _id: { $toUpper: { $trim: { input: '$hallNo' } } },
        count: { $sum: 1 },
        rooms: { $push: { id: '$_id', hallNo: '$hallNo', buildingName: '$buildingName', floor: '$floor' } }
      }
    },
    { $match: { count: { $gt: 1 } } }
  ]);
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('Set MONGO_URI to run this read-only dry-run audit.');
    process.exit(1);
  }
  await mongoose.connect(uri);
  try {
    const students = await findDuplicateStudents();
    const subjects = await findSubjectIssues();
    const halls = await findDuplicateHalls();
    console.log(JSON.stringify({
      mode: 'dry-run (read-only)',
      studentDuplicateRegisterNos: students.regDups,
      studentDuplicateTrackIds: students.trackDups,
      subjectDuplicateCodes: subjects.codeDups,
      subjectOrphanDepartments: subjects.orphanDepts,
      roomDuplicateHallNos: halls
    }, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch(err => { console.error(err); process.exit(1); });
}

module.exports = { findDuplicateStudents, findSubjectIssues, findDuplicateHalls };
