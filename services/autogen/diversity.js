/**
 * services/autogen/diversity.js
 * Option diversity comparison, Option 1 + Option 2 selection with D5 fallback ladder,
 * and batch-consistent option pairing across all target classes.
 */
'use strict';

function slotCellSignature(s) {
  if (!s) return '';
  return [
    String(s.subjectId || s.subject || ''),
    String(s.part || ''),
    String(s.kind || 'single'),
    String(s.span || 1),
    String(s.teacherId || ''),
    String(s.hallId || s.roomId || '')
  ].join('|');
}

function buildMovableCellMap(grid) {
  const map = new Map();
  const list = Array.isArray(grid) ? grid : [];
  for (const s of list) {
    if (!s || !s.day || !s.period || s.pinned || s.isPinned) continue;
    const span = Math.max(1, Number(s.span || 1) || 1);
    const sig = slotCellSignature(s);
    for (let k = 0; k < span; k++) {
      map.set(`${s.day}:${Number(s.period) + k}`, `${sig}@${k}`);
    }
  }
  return map;
}

/**
 * Computes percentage of differing placed movable periods between two grids (0..100).
 */
function computeGridDiversityPct(gridA, gridB) {
  const mapA = buildMovableCellMap(gridA);
  const mapB = buildMovableCellMap(gridB);
  const allKeys = new Set([...mapA.keys(), ...mapB.keys()]);
  if (allKeys.size === 0) return 0;

  let diff = 0;
  for (const k of allKeys) {
    if (mapA.get(k) !== mapB.get(k)) diff++;
  }
  return Math.round((diff / allKeys.size) * 1000) / 10;
}

/**
 * Computes change summary between base draft grid and generated candidate grid.
 */
function summarizeGridDiff(baseGrid, candidateGrid) {
  const baseMap = buildMovableCellMap(baseGrid);
  const candMap = buildMovableCellMap(candidateGrid);
  const keys = new Set([...baseMap.keys(), ...candMap.keys()]);
  let changed = 0;
  let added = 0;
  let removed = 0;
  let modified = 0;
  for (const k of keys) {
    const a = baseMap.get(k);
    const b = candMap.get(k);
    if (a === b) continue;
    changed++;
    if (!a && b) added++;
    else if (a && !b) removed++;
    else modified++;
  }
  return { changesCount: changed, diffSummary: { added, removed, modified, totalKeys: candMap.size } };
}

function candidateRankTuple(c) {
  // Lower hardViolations, lower unplacedCount, lower postAuditIssues, higher prefScore
  return [
    Number(c.hardViolationCount ?? 999),
    Number(c.unplacedCount ?? 999),
    Number(c.postAuditIssues ?? 0),
    -(Number(c.prefScore ?? 0))
  ];
}

function compareCandidates(a, b) {
  const ra = candidateRankTuple(a);
  const rb = candidateRankTuple(b);
  for (let i = 0; i < ra.length; i++) {
    if (ra[i] !== rb[i]) return ra[i] - rb[i];
  }
  return 0;
}

/**
 * Picks compatible Option 1 and Option 2 sets across all target classes with D5 fallback ladder:
 * 1. Valid candidate meeting minDiversityPct across classes
 * 2. Valid highest-diversity non-identical candidate (< minDiversityPct)
 * 3. Identical copy of Option 1 marked identicalToOption1: true, state: 'identical'
 */
function pickTwoOptionsPerClass(candidates, classIds, minDiversityPct = 20, baseGridsByClass = {}) {
  const cids = (classIds || []).map(String);
  const list = Array.isArray(candidates) && candidates.length
    ? [...candidates].sort(compareCandidates)
    : [{
      grids: Object.fromEntries(cids.map(c => [c, []])),
      hardViolationCount: 0,
      unplacedCount: 0,
      prefScore: 0,
      evaluations: {},
      unplacedByClass: {}
    }];

  const opt1Cand = list[0];

  // Score every subsequent candidate for average & minimum per-class diversity vs opt1Cand
  const scoredAlts = [];
  for (let i = 1; i < list.length; i++) {
    const cand = list[i];
    const perClassDiv = {};
    let minDiv = Infinity;
    let sumDiv = 0;
    for (const cid of cids) {
      const d = computeGridDiversityPct(opt1Cand.grids[cid], cand.grids[cid]);
      perClassDiv[cid] = d;
      if (d < minDiv) minDiv = d;
      sumDiv += d;
    }
    const avgDiv = cids.length ? (sumDiv / cids.length) : 0;
    if (avgDiv <= 0) continue; // Identical to Option 1
    scoredAlts.push({ cand, perClassDiv, minDiv, avgDiv });
  }

  // Filter feasible/quality tier matching opt1Cand's violation quality (prefer 0 hard violations)
  const sameHardTier = scoredAlts.filter(x =>
    Number(x.cand.hardViolationCount ?? 0) <= Number(opt1Cand.hardViolationCount ?? 0)
    && Number(x.cand.unplacedCount ?? 0) <= Number(opt1Cand.unplacedCount ?? 0)
  );
  const pool = sameHardTier.length ? sameHardTier : scoredAlts;

  const meetsTarget = pool.filter(x => x.minDiv >= minDiversityPct);
  meetsTarget.sort((a, b) => compareCandidates(a.cand, b.cand) || (b.avgDiv - a.avgDiv));

  let opt2Wrap = meetsTarget[0] || null;
  if (!opt2Wrap && pool.length) {
    // Fallback rung 2: best non-identical candidate with highest minDiv/avgDiv
    pool.sort((a, b) => (b.minDiv - a.minDiv) || (b.avgDiv - a.avgDiv) || compareCandidates(a.cand, b.cand));
    opt2Wrap = pool[0];
  }

  const buildOptionObj = (cand, optionNum, cid, divPct, forceIdentical = false) => {
    const grid = cand.grids[cid] || [];
    const evalRes = (cand.evaluations && cand.evaluations[cid]) || { hardBlocks: [], warnings: [], preferences: [] };
    const unplacedList = (cand.unplacedByClass && cand.unplacedByClass[cid]) || [];
    const hardCount = Array.isArray(evalRes.hardBlocks) ? evalRes.hardBlocks.length : Number(cand.hardViolationCount || 0);
    const baseGrid = baseGridsByClass[cid] || [];
    const diffMeta = summarizeGridDiff(baseGrid, grid);

    let state = 'valid';
    if (forceIdentical) state = 'identical';
    else if (hardCount > 0 || unplacedList.length > 0) state = 'partial';

    return {
      option: optionNum,
      state,
      identicalToOption1: Boolean(forceIdentical),
      diversityPct: forceIdentical ? 0 : divPct,
      hardViolationCount: hardCount,
      unplacedCount: unplacedList.length,
      prefScore: Number(cand.prefScore || 0),
      changesCount: diffMeta.changesCount,
      warnings: evalRes.warnings || [],
      violations: evalRes.hardBlocks || [],
      unplaced: unplacedList,
      diffSummary: diffMeta.diffSummary,
      grid
    };
  };

  return cids.map(cid => {
    const opt1 = buildOptionObj(opt1Cand, 1, cid, 0, false);
    const opt2 = opt2Wrap
      ? buildOptionObj(opt2Wrap.cand, 2, cid, opt2Wrap.perClassDiv[cid] || 0, false)
      : buildOptionObj(opt1Cand, 2, cid, 0, true);
    return {
      classId: cid,
      options: [opt1, opt2]
    };
  });
}

module.exports = {
  slotCellSignature,
  computeGridDiversityPct,
  summarizeGridDiff,
  pickTwoOptionsPerClass
};
