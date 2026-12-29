'use strict';

/**
 * Which class, subject and teacher rows count. A row is ended when its semester is over or the teacher left the class,
 * and stays as history. Lists of today use CURRENT. Access to registers uses withOpenTerms(): a semester can still be
 * corrected for 15 days, and its teachers need its registers for that.
 */
const M = require('../../models');
const { isDbConnected } = require('../../utils/dbQuery');

const CURRENT = Object.freeze({ endedAt: null });

/** The filter with the rows of semesters that are still being corrected added to the current ones. */
async function withOpenTerms(filter) {
  const open = isDbConnected() ? await M.Term.find({ status: 'correcting' }).distinct('trackId') : [];
  return { $and: [filter, open.length ? { $or: [CURRENT, { termId: { $in: open } }] } : CURRENT] };
}

module.exports = { CURRENT, withOpenTerms };
