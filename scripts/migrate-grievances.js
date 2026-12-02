/**
 * scripts/migrate-grievances.js (muster-features Grievances, card G1.3)
 *
 * Moves existing tickets to the new model, in filing order:
 *   - Pending -> new, In Progress -> progress, Resolved -> resolved (closed once 3 days old),
 *     Cancelled -> declined (reason "other"); old category labels -> the new list
 *   - a ticket number, and the department from the ticket's text or the filer's record
 *   - the old resolution note becomes one staff reply
 *   - open tickets get due times counted from when they were filed
 * Idempotent: a ticket that already has a number and new values is left alone.
 *
 * Usage:
 *   node -r ./scripts/dns-fix.js scripts/migrate-grievances.js            # dry run, prints counts
 *   node -r ./scripts/dns-fix.js scripts/migrate-grievances.js --apply    # write
 */
'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { normStatus, normCategory, STATUSES, CATEGORIES, OPEN_STATUSES } = require('../services/grievances/constants');
const { computeDue, DEFAULTS } = require('../services/grievances/due');
const { nextTicketNo } = require('../services/grievances/ticketNo');
const { getSettings } = require('../utils/settingsCache');
const { getInstitutionTimezone } = require('../utils/institutionTime');

const DAY = 86400000;
const needsWork = row => !row.ticketNo || !STATUSES.includes(row.status) || !CATEGORIES.includes(row.category);

async function departmentOf(row) {
  if (row.deptId) return null;
  const ref = String(row.teacherDept || '').trim();
  if (ref) {
    const or = [{ name: ref }, { code: ref }];
    if (mongoose.Types.ObjectId.isValid(ref)) or.push({ _id: ref });
    const dept = await M.Department.findOne({ $or: or }).select('_id').lean();
    if (dept) return dept._id;
  }
  if (!row.teacherId) return null;
  const filer = await M.Teacher.findById(row.teacherId).select('deptId').lean();
  return (filer && filer.deptId) || null;
}

function changesFor(row, { cfg, tz, now }) {
  let status = normStatus(row.status);
  const set = { category: normCategory(row.category) };
  const filedAt = row.createdAt || now;

  if (status === 'resolved') {
    const resolvedAt = row.resolvedAt || row.updatedAt || filedAt;
    const closesAt = new Date(new Date(resolvedAt).getTime() + (cfg.autoCloseDays || DEFAULTS.autoCloseDays) * DAY);
    set.resolvedAt = resolvedAt;
    if (closesAt <= now) {
      status = 'closed';
      set.closedAt = closesAt;
    } else {
      set['confirm.autoCloseAt'] = closesAt;
    }
  }
  if (status === 'declined' && !(row.decline && row.decline.reason)) {
    set['decline.reason'] = 'other';
    set['decline.at'] = row.cancelledAt || row.updatedAt || filedAt;
  }
  if (OPEN_STATUSES.includes(status) && !(row.due && row.due.resolveBy)) {
    set.due = computeDue(row.priority || 'Normal', filedAt, cfg, tz);
  }
  set.status = status;
  return set;
}

/** Runs over every ticket; with apply=false nothing is written. Returns counts. */
async function migrate({ apply = false, now = new Date() } = {}) {
  const counts = { seen: 0, toMigrate: 0, migrated: 0, alreadyDone: 0, replies: 0, noDepartment: 0, byStatus: {} };
  const cfg = (await getSettings(['grievances'])).grievances || DEFAULTS;
  const tz = await getInstitutionTimezone();
  const rows = await M.Grievance.find({}).sort({ createdAt: 1 }).lean();

  for (const row of rows) {
    counts.seen++;
    if (!needsWork(row)) { counts.alreadyDone++; continue; }
    counts.toMigrate++;

    const set = changesFor(row, { cfg, tz, now });
    const deptId = await departmentOf(row);
    if (deptId) set.deptId = deptId;
    else if (!row.deptId) counts.noDepartment++;
    counts.byStatus[set.status] = (counts.byStatus[set.status] || 0) + 1;

    const note = String(row.resolutionNote || '').trim();
    const addReply = Boolean(note) && !(await M.GrievanceMessage.findOne({ grievanceId: row._id, kind: 'reply' }).lean());
    if (addReply) counts.replies++;
    if (!apply) continue;

    if (!row.ticketNo) set.ticketNo = await nextTicketNo();
    if (addReply) {
      const at = row.resolvedAt || row.cancelledAt || row.updatedAt || row.createdAt || now;
      await M.GrievanceMessage.create({
        grievanceId: row._id,
        kind: 'reply',
        authorModel: 'Teacher',
        authorName: row.resolvedBy || 'Admin',
        authorRoleKey: 'adm',
        body: note,
        createdAt: at
      });
      if (!row.firstReplyAt) set.firstReplyAt = at;
    }
    await M.Grievance.updateOne({ _id: row._id }, { $set: set });
    counts.migrated++;
  }
  return counts;
}

async function main() {
  const cfg = require('../config');
  const apply = process.argv.includes('--apply');
  // A dry run must not even create collections or indexes.
  await mongoose.connect(cfg.MONGO_URI, { dbName: cfg.DB_NAME, autoIndex: apply, autoCreate: apply });
  try {
    const counts = await migrate({ apply });
    console.log(apply ? 'Migration applied.' : 'Dry run: nothing was written. Pass --apply to write.');
    console.log(JSON.stringify(counts, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

module.exports = { migrate };

if (require.main === module) {
  main().catch(err => {
    console.error('Migration failed:', err.name);
    process.exitCode = 1;
  });
}
