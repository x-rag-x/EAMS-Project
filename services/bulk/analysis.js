/**
 * services/bulk/analysis.js
 * "What's in the file" for the approval report. Computed from the ready and skipped rows.
 */

function regRange(regNos) {
  const list = regNos.filter(Boolean).map(String);
  if (!list.length) return { from: '', to: '', gaps: 0, inOrder: true };
  const numeric = list.every(r => /^\d+$/.test(r)) && list.every(r => r.length === list[0].length);
  if (!numeric) {
    const sorted = list.slice().sort();
    return { from: sorted[0], to: sorted[sorted.length - 1], gaps: null, inOrder: list.join() === sorted.join() };
  }
  const nums = list.map(r => BigInt(r));
  const sorted = nums.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let gaps = 0;
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i] - sorted[i - 1];
    if (d > 1n) gaps += Number(d - 1n);
  }
  const inOrder = nums.every((n, i) => i === 0 || n >= nums[i - 1]);
  const width = list[0].length;
  return {
    from: sorted[0].toString().padStart(width, '0'),
    to: sorted[sorted.length - 1].toString().padStart(width, '0'),
    gaps,
    inOrder
  };
}

function computeAnalysis(batch) {
  const ready = (batch.eligibleRows || []).filter(r => r && !r.returned).map(r => r.data || {});
  const skipped = (batch.skippedRows || []).filter(r => r && !r.movedToReady);
  if (batch.type !== 'student') return { rows: ready.length };

  const gender = { male: 0, female: 0, other: 0 };
  const residency = { day: 0, hostel: 0 };
  const admission = { regular: 0, management: 0, lateral: 0 };
  const domains = new Map();
  const emails = new Set();
  for (const d of ready) {
    const g = String(d.gender || '').toLowerCase();
    if (g === 'male') gender.male++;
    else if (g === 'female') gender.female++;
    else gender.other++;
    if (/host/i.test(d.residency || '')) residency.hostel++;
    else residency.day++;
    const cat = d.admissionCategory || (/lateral/i.test(d.admissionType || '') ? 'lateral' : 'regular');
    admission[cat] = (admission[cat] || 0) + 1;
    const e = String(d.email || '').toLowerCase();
    if (e) {
      emails.add(e);
      const dom = e.split('@')[1] || '';
      domains.set(dom, (domains.get(dom) || 0) + 1);
    }
  }
  let topDomain = '';
  let topCount = 0;
  for (const [dom, c] of domains) {
    if (c > topCount) { topDomain = dom; topCount = c; }
  }

  const inFile = skipped.filter(r => (r.issues || []).some(i => /in file/i.test(i))).length;
  const inMuster = skipped.filter(r => (r.issues || []).some(i => /already exists|already taken/i.test(i))).length;

  return {
    rows: ready.length,
    gender,
    residency,
    admission,
    regRange: regRange(ready.map(d => d.registerNo)),
    emails: { total: ready.filter(d => d.email).length, domain: topDomain, onDomain: topCount, unique: emails.size },
    duplicates: { inFile, inMuster }
  };
}

module.exports = { computeAnalysis, regRange };
