/**
 * utils/attendanceMigration.js
 * Merges existing duplicate ClassAttendance documents having the same classId and date,
 * normalizes session dates to UTC midnight, drops legacy non-unique index { classId: 1, date: 1 },
 * and ensures the unique index { classId: 1, date: 1 } is applied on the collection.
 */

const M = require('../models');

const startOfUtcDay = (date) => {
  const d = new Date(date);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};

/** Each register's class and date only: read from the index once it exists, so a start never loads the registers. */
async function listRegisterDays() {
  const indexes = await M.ClassAttendance.collection.indexes();
  const query = M.ClassAttendance.find({}, { _id: 0, classId: 1, date: 1 });
  if (indexes.some(idx => idx.name === 'classId_1_date_1')) query.hint('classId_1_date_1');
  return query.lean();
}

async function mergeDuplicateClassAttendance() {
  try {
    if (!M.ClassAttendance || !M.ClassAttendance.collection) return;

    // Group by classId and normalized UTC midnight date
    const groups = new Map();
    for (const { classId, date } of await listRegisterDays()) {
      const normalizedDate = startOfUtcDay(date);
      const key = `${String(classId)}_${normalizedDate.getTime()}`;
      if (!groups.has(key)) groups.set(key, { classId, normalizedDate, dates: [] });
      groups.get(key).dates.push(new Date(date));
    }

    let mergedCount = 0;
    let deletedCount = 0;

    for (const { classId, normalizedDate, dates } of groups.values()) {
      if (dates.length > 1) {
        // Merge duplicates into the earliest created document
        const [primaryDoc, ...duplicateDocs] = await M.ClassAttendance.find({ classId, date: { $in: dates } })
          .sort({ createdAt: 1, _id: 1 }).lean();
        const duplicateIds = duplicateDocs.map(d => d._id);
        const mergedPeriods = [...(primaryDoc.periods || [])];

        for (const dup of duplicateDocs) {
          if (!Array.isArray(dup.periods)) continue;

          for (const p of dup.periods) {
            const pNum = p.periodNumber || (Array.isArray(p.periodNumbers) ? p.periodNumbers[0] : null);
            const exists = mergedPeriods.some(existing => {
              const existingNum = existing.periodNumber || (Array.isArray(existing.periodNumbers) ? existing.periodNumbers[0] : null);
              const sameSubj = existing.subjectTrackId === p.subjectTrackId;
              const sameNum = pNum !== null && existingNum !== null && Number(existingNum) === Number(pNum);
              return sameSubj && sameNum;
            });

            if (!exists) {
              mergedPeriods.push(p);
            }
          }
        }

        // Keep the periods first, then remove the duplicates: one of them may hold the date the unique index wants
        await M.ClassAttendance.updateOne({ _id: primaryDoc._id }, { $set: { periods: mergedPeriods, updatedAt: new Date() } });
        await M.ClassAttendance.deleteMany({ _id: { $in: duplicateIds } });
        await M.ClassAttendance.updateOne({ _id: primaryDoc._id }, { $set: { date: normalizedDate } });
        mergedCount++;
        deletedCount += duplicateIds.length;
        console.log(`[Attendance Migration]: Merged ${duplicateIds.length + 1} duplicate documents for class ${classId} on ${normalizedDate.toISOString()}`);
      } else if (dates[0].getTime() !== normalizedDate.getTime()) {
        // Normalize single doc's date to UTC midnight if needed
        await M.ClassAttendance.updateOne({ classId, date: dates[0] }, { $set: { date: normalizedDate } });
      }
    }

    if (mergedCount > 0) {
      console.log(`[Attendance Migration]: Successfully merged ${mergedCount} duplicate groups (deleted ${deletedCount} duplicate docs).`);
    }

    // Ensure unique index on { classId: 1, date: 1 }
    await ensureUniqueIndex();
  } catch (err) {
    console.error('[Attendance Migration Error]:', err.message);
  }
}

async function ensureUniqueIndex() {
  try {
    const indexes = await M.ClassAttendance.collection.indexes();
    const existingIndex = indexes.find(idx => idx.name === 'classId_1_date_1');

    if (existingIndex && !existingIndex.unique) {
      console.log('[Attendance Migration]: Dropping non-unique classId_1_date_1 index...');
      await M.ClassAttendance.collection.dropIndex('classId_1_date_1');
    }

    // Create unique index if it doesn't already exist as unique
    if (!existingIndex || !existingIndex.unique) {
      console.log('[Attendance Migration]: Creating unique index on { classId: 1, date: 1 }...');
      await M.ClassAttendance.collection.createIndex(
        { classId: 1, date: 1 },
        { unique: true, name: 'classId_1_date_1' }
      );
      console.log('[Attendance Migration]: Unique index created successfully.');
    }
  } catch (idxErr) {
    console.warn('[Attendance Migration Index Warning]:', idxErr.message);
  }
}

module.exports = { mergeDuplicateClassAttendance, ensureUniqueIndex };
