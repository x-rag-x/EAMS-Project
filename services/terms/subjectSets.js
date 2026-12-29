'use strict';

/**
 * The subject set of a semester: one per department, batch and semester. A set carries the term once its semester has
 * dates; older ones are tagged when the dates are entered, or by the migration.
 */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { toNumber, toRoman } = require('../../utils/semester');

const setsOf = ({ batch, semester }) => ({ batch: normalizeYearRange(batch), semester: toRoman(semester) });

/** The term a new subject set is for, or null when its semester has no dates yet. */
async function termOfSet({ batch, semester }) {
  const term = await M.Term.findOne({ batch: normalizeYearRange(batch), semester: toNumber(semester) }).select('trackId').lean();
  return term ? term.trackId : null;
}

/** Departments with more than one set for this batch and semester. Somebody has to decide which one is right. */
async function duplicateSets(term) {
  const rows = await M.SemesterSubjectSet.aggregate([
    { $match: setsOf(term) },
    { $group: { _id: '$deptId', name: { $first: '$deptName' }, sets: { $push: '$trackId' } } },
    { $match: { 'sets.1': { $exists: true } } }
  ]);
  return rows.map(r => ({ deptId: r._id, name: r.name || '', sets: r.sets }));
}

/** Tags the sets of a term. Departments with two sets are left alone. Returns how many were tagged. */
async function linkSets(term) {
  const twice = await duplicateSets(term);
  const done = await M.SemesterSubjectSet.updateMany(
    { ...setsOf(term), termId: { $ne: term.trackId }, deptId: { $nin: twice.map(d => d.deptId) } }, { $set: { termId: term.trackId } }
  );
  return done.modifiedCount;
}

module.exports = { termOfSet, duplicateSets, linkSets };
