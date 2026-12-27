'use strict';

/**
 * Periods held and present per student, added up from the registers (ClassAttendance).
 * Used by services/students/standing.js only: that file has the rule, this one the arithmetic.
 *
 * A few students are read from the database each time. For many, the sums of each calendar month are kept in memory:
 * the registers of a month are done once, and a change to one of them (hooks in models/attendance.model.js) drops that
 * month at once. Writes that go past the models (a restore) are picked up after KEEP_MS.
 */
const DAY_MS = 86400000;
const KEEP_MS = 5 * 60 * 1000;
const FEW = 200;
const AT_ONCE = 3;

const kept = new Map(); // "from|to" -> { at, sums: Promise<Map> }

const startOf = ymd => new Date(`${ymd}T00:00:00+05:30`);
const nextDay = ymd => new Date(startOf(ymd).getTime() + DAY_MS);

/** Sums per id for these days, both included. `ids` null means everybody. */
async function read(Registers, { from, to, ids = null }) {
  const named = ids ? { 'periods.records.studentTrackId': { $in: ids } } : {};
  const rows = await Registers.aggregate([
    { $match: { date: { $gte: startOf(from), $lt: nextDay(to) }, ...named } },
    { $project: { _id: 0, 'periods.periodNumbers': 1, 'periods.records.studentTrackId': 1, 'periods.records.status': 1 } },
    { $unwind: '$periods' },
    { $set: { n: { $max: [1, { $size: { $ifNull: ['$periods.periodNumbers', []] } }] } } },
    { $unwind: '$periods.records' },
    ...(ids ? [{ $match: named }] : []),
    { $group: {
      _id: '$periods.records.studentTrackId',
      held: { $sum: '$n' },
      present: { $sum: { $cond: [{ $eq: ['$periods.records.status', 'P'] }, '$n', 0] } }
    } }
  ]);
  return new Map(rows.map(r => [r._id, r]));
}

/** The calendar months of these days; the first and the last can be parts. */
function monthsOf(from, to) {
  const out = [];
  for (let start = from; start <= to;) {
    const [y, m] = start.split('-').map(Number);
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    out.push({ from: start, to: end < to ? end : to });
    start = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  }
  return out;
}

function month(Registers, span) {
  const key = `${span.from}|${span.to}`;
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.sums;
  const entry = { at: Date.now(), sums: read(Registers, span) };
  kept.set(key, entry);
  entry.sums.catch(() => { if (kept.get(key) === entry) kept.delete(key); });
  return entry.sums;
}

/** `Registers` is the ClassAttendance model: it loads this file, so this file cannot load it. */
async function sumsByRef(Registers, { from, to, ids }) {
  if (ids.length <= FEW) return read(Registers, { from, to, ids });
  for (const [key, { at }] of kept) if (Date.now() - at >= KEEP_MS) kept.delete(key);
  const todo = monthsOf(from, to);
  const total = new Map();
  const worker = async () => {
    while (todo.length) {
      for (const [ref, r] of await month(Registers, todo.shift())) {
        const sum = total.get(ref);
        if (sum) { sum.held += r.held; sum.present += r.present; } else total.set(ref, { held: r.held, present: r.present });
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return total;
}

function drop(date) {
  for (const key of kept.keys()) {
    const [from, to] = key.split('|');
    if (!date || (date >= startOf(from) && date < nextDay(to))) kept.delete(key);
  }
}

/** A register of this day changed; without a day, any of them. Again a moment later: the write may be part of a transaction. */
function forget(date) {
  const day = date instanceof Date ? date : null;
  if (!kept.size && !day) return;
  drop(day);
  setTimeout(drop, 3000, day).unref();
}

module.exports = { sumsByRef, forget };
