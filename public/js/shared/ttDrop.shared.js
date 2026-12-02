/**
 * public/js/shared/ttDrop.shared.js
 *
 * The small decisions behind drag and drop by block (plan task 4.1; FEAT-21, PER-1, PER-3, PER-4, PER-7).
 * Pure functions, so the page and the tests run the same code:
 *   - what a block is (its span and kind) and how it moves whole to a new cell
 *   - where a block may start, by timing set (never across lunch, never past P9)
 *   - what to do with the findings of a drop: refuse, ask first (warnings only), or apply
 * Runs in the browser (window.TTDrop) and in Node (require).
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ttTime.shared'));
  } else {
    root.TTDrop = factory(root.TTTime);
  }
}(typeof self !== 'undefined' ? self : this, function (TTTime) {
  'use strict';

  const LAST_PERIOD = 9;

  function periodNumber(p) {
    return parseInt(String(p === undefined || p === null ? '1' : p).replace(/\D/g, ''), 10) || 1;
  }

  /** Periods the block occupies: 1 single, 2 double, 3 lab. */
  function blockSpan(entry) {
    const e = entry || {};
    const n = Number(e.span || (e.kind === 'lab' || e.isLab ? 3 : (e.kind === 'double' ? 2 : (e.duration || 1))));
    return n > 0 ? n : 1;
  }

  function blockKind(entry, span) {
    const e = entry || {};
    const n = span || blockSpan(e);
    return e.kind || (n === 3 ? 'lab' : (n === 2 ? 'double' : 'single'));
  }

  /** The same block at a new cell. A double or a lab keeps its whole length (FEAT-21). */
  function movedBlock(entry, day, period, overrides) {
    const span = blockSpan(entry);
    return { ...entry, ...(overrides || {}), day, period, span, kind: blockKind(entry, span), duration: span };
  }

  /**
   * Why a block may not start at this period, or null when it may.
   * @param {'single'|'double'|'lab'} kind
   * @param {number|string} period  the period the block would start at
   * @param {number} span
   * @param {string|object} setCode  'SET_1' or 'SET_2'
   */
  function dropWindowReason(kind, period, span, setCode) {
    const p = periodNumber(period);
    const n = span || (kind === 'lab' ? 3 : (kind === 'double' ? 2 : 1));
    if (p + n - 1 > LAST_PERIOD) return `Cannot place ${kind} block: exceeds matrix period 9 limit.`;
    if (TTTime && typeof TTTime.isAllowedBlock === 'function' && !TTTime.isAllowedBlock(kind, p, setCode, n)) {
      return `Cannot place ${kind} at P${p}: block crosses lunch break (Rule ${kind === 'lab' ? 'PER-4' : 'PER-7'}).`;
    }
    return null;
  }

  /**
   * What to do with the findings of a drop. An old-style finding has no level and always blocks.
   * @returns {{action:'reject', reason:string}|{action:'ask', warnings:Array}|{action:'apply'}}
   */
  function decideDrop(findings) {
    const list = Array.isArray(findings) ? findings : [];
    const hard = list.filter(f => f && (f.level === 'Hard' || !f.level));
    if (hard.length) return { action: 'reject', reason: hard[0].message || 'Drop violates timetable rules.' };
    const warnings = list.filter(f => f && f.level === 'Warning');
    if (warnings.length) return { action: 'ask', warnings };
    return { action: 'apply' };
  }

  return { LAST_PERIOD, periodNumber, blockSpan, blockKind, movedBlock, dropWindowReason, decideDrop };
}));
