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

const toMins = (hm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hm || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** True when a session row represents a lab slot (by slotType or subject naming convention). */
function isLabSession(row) {
  if (!row) return false;
  if (String(row.slotType || '').toLowerCase() === 'lab') return true;
  return /\blab\b|-l$/i.test(String(row.subjectName || row.subjectCode || '').trim());
}

/** Earliest start and latest end across a block's rows. */
function blockTimeRange(rows) {
  let start = '', startM = null, end = '', endM = null;
  for (const r of rows || []) {
    const sm = toMins(r.start);
    if (sm !== null && (startM === null || sm < startM)) { startM = sm; start = r.start; }
    const em = toMins(r.end);
    if (em !== null && (endM === null || em > endM)) { endM = em; end = r.end; }
  }
  return {
    start: start || (rows && rows[0] && rows[0].start) || '',
    end: end || (rows && rows[rows.length - 1] && rows[rows.length - 1].end) || ''
  };
}

/** Human period label for a block (e.g. "P1" or "P1–P2"). */
function blockPeriodLabel(rows) {
  const nums = [...new Set((rows || []).map(r => Number(r.periodNumber)).filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  if (!nums.length) return '';
  return nums.length === 1 ? `P${nums[0]}` : `P${nums[0]}–P${nums[nums.length - 1]}`;
}

/**
 * Partition a list of ClassSession rows into logical class blocks (using blockRows for multi-period spans).
 * Every input row appears in exactly one block, ordered by date, classId, and first periodNumber.
 */
function groupSessionBlocks(rows) {
  const list = Array.isArray(rows) ? rows.slice() : [];
  list.sort((a, b) => {
    const da = String(a.date || ''), db = String(b.date || '');
    if (da !== db) return da.localeCompare(db);
    const ca = String(a.classId || ''), cb = String(b.classId || '');
    if (ca !== cb) return ca.localeCompare(cb);
    return Number(a.periodNumber || 0) - Number(b.periodNumber || 0);
  });

  const byClassDate = new Map();
  for (const r of list) {
    const key = `${r.date || ''}|${r.classId || ''}`;
    if (!byClassDate.has(key)) byClassDate.set(key, []);
    byClassDate.get(key).push(r);
  }

  const seen = new Set();
  const blocks = [];
  for (const r of list) {
    if (seen.has(r)) continue;
    const scopeKey = `${r.date || ''}|${r.classId || ''}`;
    const members = blockRows(byClassDate.get(scopeKey) || [r], r).filter(m => !seen.has(m));
    members.sort((a, b) => Number(a.periodNumber || 0) - Number(b.periodNumber || 0));
    members.forEach(m => seen.add(m));
    const first = members[0];
    const last = members[members.length - 1];
    const fromPeriod = Number(first.periodNumber || 0);
    const toPeriod = Number(last.periodNumber || fromPeriod);
    const { start, end } = blockTimeRange(members);
    blocks.push({
      key: `${r.date || ''}|${r.classId || ''}|${fromPeriod}-${toPeriod}`,
      rows: members,
      primary: first,
      fromPeriod,
      toPeriod,
      periodNumbers: members.map(m => Number(m.periodNumber || 0)),
      span: members.length,
      start,
      end,
      isLab: members.some(isLabSession)
    });
  }
  return blocks;
}

module.exports = { blockRows, groupSessionBlocks, blockTimeRange, blockPeriodLabel, isLabSession };
