'use strict';

/**
 * utils/sessionBlocks.js
 * Class sessions are stored one row per period, also for a lab that runs over several periods (each row carries the
 * span of the whole lab). blockRows() gives the rows that belong to the same class block as `row`.
 */
function blockRows(rows, row) {
  const span = Math.max(1, Number(row.span) || 1);
  if (span === 1) return [row];
  const subjectOf = (r) => String(r.subjectId || r.subjectName || '');
  const teacherOf = (r) => String((r.scheduledTeacher && r.scheduledTeacher.trackId) || '');
  const byPeriod = new Map(rows
    .filter(r => String(r.classId) === String(row.classId) && r.date === row.date && Math.max(1, Number(r.span) || 1) === span &&
      subjectOf(r) === subjectOf(row) && teacherOf(r) === teacherOf(row))
    .map(r => [Number(r.periodNumber), r]));
  const at = Number(row.periodNumber);
  let first = at;
  while (byPeriod.has(first - 1)) first -= 1;
  // Two labs of the same subject one after the other stay two blocks
  const start = first + Math.floor((at - first) / span) * span;
  return Array.from({ length: span }, (_, i) => (start + i === at ? row : byPeriod.get(start + i))).filter(Boolean);
}

module.exports = { blockRows };
