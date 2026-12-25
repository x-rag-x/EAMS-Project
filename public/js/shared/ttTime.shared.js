/**
 * public/js/shared/ttTime.shared.js
 *
 * Universal UMD Clock Time Engine for EAMS / Muster Timetable (Rules TIM-1, TIM-2, PER-4, PER-7, STF-14).
 * Runs identically in the browser (window.TTTime) and on the server (require).
 *
 * Configurable Authoritative Architecture:
 * - Initialized with factory Bell Timing Sets (SET_1 & SET_2, 9 periods 08:30-16:30).
 * - Whenever institutional Timing Sets are loaded or saved in Rule Book & Settings,
 *   calling `applyTimingSets(sets)` updates TIMING_SETS, ALLOWED_LABS, ALLOWED_DOUBLES,
 *   LUNCH_WINDOWS, LUNCH_AFTER_PERIOD, and year mappings in-place across the entire app.
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TTTime = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── Helper: Minutes from Midnight ──

  function toMinutes(timeStr) {
    if (typeof timeStr === 'number' && Number.isFinite(timeStr)) return Math.trunc(timeStr);
    if (!timeStr || typeof timeStr !== 'string') return 0;
    const parts = timeStr.trim().split(':');
    if (parts.length < 2) return 0;
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (Number.isNaN(h) || Number.isNaN(m)) return 0;
    return h * 60 + m;
  }

  function fromMinutes(mins) {
    const total = Math.max(0, Math.trunc(mins || 0));
    const h = Math.floor(total / 60);
    const m = total % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  // ── Factory Defaults ──

  const DEFAULT_TIMING_SETS = [
    {
      code: 'SET_1',
      name: 'Timing Set 1 (Years I & IV)',
      applicableYears: ['1', '4', 'I', 'IV'],
      morningBreakAfter: 2,
      lunchAfter: 5,
      teaBreakAfter: 7,
      isDefault: true,
      periods: [
        { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 0, number: 0, start: '10:00', end: '10:15', label: 'Morning Break', isBreak: true, type: 'break', breakType: 'Interval' },
        { periodNumber: 3, number: 3, start: '10:15', end: '11:00', label: 'Period 3', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 0, number: 0, start: '12:30', end: '13:15', label: 'Lunch Break', isBreak: true, type: 'lunch', breakType: 'Lunch' },
        { periodNumber: 6, number: 6, start: '13:15', end: '14:00', label: 'Period 6', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 0, number: 0, start: '14:45', end: '15:00', label: 'Tea Break', isBreak: true, type: 'tea', breakType: 'Tea' },
        { periodNumber: 8, number: 8, start: '15:00', end: '15:45', label: 'Period 8', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, type: 'period', breakType: 'None' }
      ]
    },
    {
      code: 'SET_2',
      name: 'Timing Set 2 (Years II & III)',
      applicableYears: ['2', '3', 'II', 'III'],
      morningBreakAfter: 3,
      lunchAfter: 6,
      teaBreakAfter: 8,
      isDefault: false,
      periods: [
        { periodNumber: 1, number: 1, start: '08:30', end: '09:15', label: 'Period 1', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 2, number: 2, start: '09:15', end: '10:00', label: 'Period 2', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 3, number: 3, start: '10:00', end: '10:45', label: 'Period 3', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 0, number: 0, start: '10:45', end: '11:00', label: 'Morning Break', isBreak: true, type: 'break', breakType: 'Interval' },
        { periodNumber: 4, number: 4, start: '11:00', end: '11:45', label: 'Period 4', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 5, number: 5, start: '11:45', end: '12:30', label: 'Period 5', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 6, number: 6, start: '12:30', end: '13:15', label: 'Period 6', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 0, number: 0, start: '13:15', end: '14:00', label: 'Lunch Break', isBreak: true, type: 'lunch', breakType: 'Lunch' },
        { periodNumber: 7, number: 7, start: '14:00', end: '14:45', label: 'Period 7', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 8, number: 8, start: '14:45', end: '15:30', label: 'Period 8', isBreak: false, type: 'period', breakType: 'None' },
        { periodNumber: 0, number: 0, start: '15:30', end: '15:45', label: 'Tea Break', isBreak: true, type: 'tea', breakType: 'Tea' },
        { periodNumber: 9, number: 9, start: '15:45', end: '16:30', label: 'Period 9', isBreak: false, type: 'period', breakType: 'None' }
      ]
    }
  ];

  // Live mutable registries (all references kept stable on export)
  const TIMING_SETS = {};
  const ALLOWED_LABS = {};
  const ALLOWED_DOUBLES = {};
  const LUNCH_WINDOWS = {};
  const LUNCH_AFTER_PERIOD = {};

  function sanitizeSetCode(rawCode, fallback = 'SET_1') {
    const clean = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    return clean || fallback;
  }

  function classifyRowBreakType(row) {
    if (!row || !row.isBreak) return 'period';
    const t = String(row.type || row.breakType || row.label || '').toLowerCase();
    if (t.includes('lunch')) return 'lunch';
    if (t.includes('tea')) return 'tea';
    return 'break';
  }

  function formatRange24FromMins(startMin, endMin) {
    return `${fromMinutes(startMin)}–${fromMinutes(endMin)}`;
  }

  /**
   * Computes normalized periods, break positions, and PER-4 / PER-7 allowed multi-period windows
   * from any raw Timing Set object.
   */
  function deriveSetMetadata(rawSet, idx = 0) {
    const rawCode = sanitizeSetCode(rawSet && rawSet.code, `SET_${idx + 1}`);
    const code = rawCode === 'SET1' ? 'SET_1' : (rawCode === 'SET2' ? 'SET_2' : rawCode);
    const rawPeriods = Array.isArray(rawSet && rawSet.periods) ? rawSet.periods : [];

    // Sort by start time preserving sequential teaching numbering 1..N
    const mapped = rawPeriods
      .filter(Boolean)
      .map((p) => {
        const isBreak = Boolean(p.isBreak || p.type === 'break' || p.type === 'lunch' || p.type === 'tea' || (p.breakType && String(p.breakType).toLowerCase() !== 'none'));
        const startMin = toMinutes(p.startMin !== undefined && p.startMin > 0 ? p.startMin : p.start);
        const endMin = toMinutes(p.endMin !== undefined && p.endMin > 0 ? p.endMin : p.end);
        const type = isBreak ? classifyRowBreakType({ ...p, isBreak: true }) : 'period';
        const breakType = isBreak
          ? (type === 'lunch' ? 'Lunch' : (type === 'tea' ? 'Tea' : 'Interval'))
          : 'None';
        return {
          _rawPeriodNum: Number(p.periodNumber || p.number || 0) || 0,
          start: fromMinutes(startMin),
          end: fromMinutes(endMin),
          startMin,
          endMin,
          isBreak,
          type,
          breakType,
          label: String(p.label || (isBreak ? (type === 'lunch' ? 'Lunch Break' : (type === 'tea' ? 'Tea Break' : 'Morning Break')) : '')).trim()
        };
      })
      .sort((a, b) => a.startMin - b.startMin || (a.isBreak === b.isBreak ? 0 : (a.isBreak ? 1 : -1)));

    let pCounter = 0;
    let morningBreakAfter = null;
    let lunchAfter = null;
    let teaBreakAfter = null;
    let morningInterval = null;
    let lunchInterval = null;
    let teaInterval = null;

    const periods = mapped.map((row) => {
      if (!row.isBreak) {
        pCounter += 1;
        const pNum = pCounter;
        return {
          periodNumber: pNum,
          number: pNum,
          start: row.start,
          end: row.end,
          startMin: row.startMin,
          endMin: row.endMin,
          label: row.label || `Period ${pNum}`,
          isBreak: false,
          type: 'period',
          breakType: 'None'
        };
      }
      if (row.type === 'lunch' && !lunchInterval) {
        lunchAfter = pCounter;
        lunchInterval = [row.startMin, row.endMin];
      } else if (row.type === 'tea' && !teaInterval) {
        teaBreakAfter = pCounter;
        teaInterval = [row.startMin, row.endMin];
      } else if (!morningInterval) {
        morningBreakAfter = pCounter;
        morningInterval = [row.startMin, row.endMin];
      }
      return {
        periodNumber: 0,
        number: 0,
        start: row.start,
        end: row.end,
        startMin: row.startMin,
        endMin: row.endMin,
        label: row.label || (row.type === 'lunch' ? 'Lunch Break' : (row.type === 'tea' ? 'Tea Break' : 'Morning Break')),
        isBreak: true,
        type: row.type,
        breakType: row.breakType
      };
    });

    const teachingPeriods = periods.filter((p) => !p.isBreak);
    const totalTeaching = teachingPeriods.length;
    const effectiveLunchAfter = Number.isFinite(lunchAfter) && lunchAfter !== null
      ? lunchAfter
      : (Number.isFinite(Number(rawSet && rawSet.lunchAfter)) ? Number(rawSet.lunchAfter) : null);

    // Derive PER-4 allowed 3-period labs & barred lunch-crossing 3-period windows
    const allowedLabs = [];
    const barredLabs = [];
    for (let i = 0; i <= totalTeaching - 3; i++) {
      const pStart = teachingPeriods[i].periodNumber;
      const pEnd = teachingPeriods[i + 2].periodNumber;
      const crossesLunch = effectiveLunchAfter !== null && pStart <= effectiveLunchAfter && pEnd > effectiveLunchAfter;
      if (crossesLunch) barredLabs.push(pStart);
      else allowedLabs.push(pStart);
    }

    // Derive PER-7 allowed 2-period doubles & disallowed lunch-crossing doubles
    const allowedDoubles = [];
    const disallowedDoubles = [];
    for (let i = 0; i <= totalTeaching - 2; i++) {
      const pStart = teachingPeriods[i].periodNumber;
      const pEnd = teachingPeriods[i + 1].periodNumber;
      const crossesLunch = effectiveLunchAfter !== null && pStart <= effectiveLunchAfter && pEnd > effectiveLunchAfter;
      if (crossesLunch) disallowedDoubles.push(pStart);
      else allowedDoubles.push(pStart);
    }

    const applicableYears = Array.isArray(rawSet && rawSet.applicableYears)
      ? rawSet.applicableYears.map((y) => String(y).trim()).filter(Boolean)
      : (code === 'SET_2' ? ['2', '3', 'II', 'III'] : ['1', '4', 'I', 'IV']);

    return {
      _id: rawSet && rawSet._id ? rawSet._id : undefined,
      code,
      name: String((rawSet && rawSet.name) || (code === 'SET_2' ? 'Timing Set 2 (Years II & III)' : 'Timing Set 1 (Years I & IV)')).trim(),
      applicableYears,
      morningBreakAfter: morningBreakAfter !== null ? morningBreakAfter : (Number(rawSet && rawSet.morningBreakAfter) || null),
      lunchAfter: effectiveLunchAfter,
      teaBreakAfter: teaBreakAfter !== null ? teaBreakAfter : (Number(rawSet && rawSet.teaBreakAfter) || null),
      isDefault: Boolean(rawSet && rawSet.isDefault),
      periods,
      breaks: {
        morning: morningInterval || (periods.find((p) => p.type === 'break') ? [periods.find((p) => p.type === 'break').startMin, periods.find((p) => p.type === 'break').endMin] : null),
        lunch: lunchInterval || (periods.find((p) => p.type === 'lunch') ? [periods.find((p) => p.type === 'lunch').startMin, periods.find((p) => p.type === 'lunch').endMin] : null),
        tea: teaInterval || (periods.find((p) => p.type === 'tea') ? [periods.find((p) => p.type === 'tea').startMin, periods.find((p) => p.type === 'tea').endMin] : null)
      },
      derived: {
        totalTeachingPeriods: totalTeaching,
        dayStart: periods.length ? periods[0].start : '08:30',
        dayEnd: periods.length ? periods[periods.length - 1].end : '16:30',
        allowedLabs,
        barredLabs,
        allowedDoubles,
        disallowedDoubles,
        morningBreak: morningInterval ? { afterPeriod: morningBreakAfter, start: fromMinutes(morningInterval[0]), end: fromMinutes(morningInterval[1]) } : null,
        lunchBreak: lunchInterval ? { afterPeriod: lunchAfter, start: fromMinutes(lunchInterval[0]), end: fromMinutes(lunchInterval[1]) } : null,
        teaBreak: teaInterval ? { afterPeriod: teaBreakAfter, start: fromMinutes(teaInterval[0]), end: fromMinutes(teaInterval[1]) } : null
      }
    };
  }

  /**
   * Mutates exported TIMING_SETS, ALLOWED_LABS, ALLOWED_DOUBLES, LUNCH_WINDOWS,
   * and LUNCH_AFTER_PERIOD in-place from a list or map of Timing Sets.
   */
  function applyTimingSets(setsInput) {
    const rawList = Array.isArray(setsInput)
      ? setsInput
      : (setsInput && typeof setsInput === 'object' ? Object.values(setsInput) : DEFAULT_TIMING_SETS);
    const list = rawList && rawList.length ? rawList : DEFAULT_TIMING_SETS;

    for (const k of Object.keys(TIMING_SETS)) delete TIMING_SETS[k];
    for (const k of Object.keys(ALLOWED_LABS)) delete ALLOWED_LABS[k];
    for (const k of Object.keys(ALLOWED_DOUBLES)) delete ALLOWED_DOUBLES[k];
    for (const k of Object.keys(LUNCH_WINDOWS)) delete LUNCH_WINDOWS[k];
    for (const k of Object.keys(LUNCH_AFTER_PERIOD)) delete LUNCH_AFTER_PERIOD[k];

    list.forEach((raw, idx) => {
      const normalized = deriveSetMetadata(raw, idx);
      const code = normalized.code;
      TIMING_SETS[code] = normalized;
      ALLOWED_LABS[code] = normalized.derived.allowedLabs.slice();
      ALLOWED_DOUBLES[code] = normalized.derived.allowedDoubles.slice();
      if (normalized.lunchAfter !== null && normalized.lunchAfter !== undefined) {
        LUNCH_AFTER_PERIOD[code] = normalized.lunchAfter;
      }
      if (normalized.breaks && normalized.breaks.lunch) {
        const [ls, le] = normalized.breaks.lunch;
        LUNCH_WINDOWS[code] = { startMin: ls, endMin: le, label: formatRange24FromMins(ls, le) };
      }
    });

    return getConfiguredTimingSets();
  }

  function resetDefaultTimingSets() {
    return applyTimingSets(DEFAULT_TIMING_SETS);
  }

  function getConfiguredTimingSets() {
    return Object.values(TIMING_SETS);
  }

  // Initialize from defaults on module load
  applyTimingSets(DEFAULT_TIMING_SETS);

  // ── Year Mapping Helpers (TIM-1) ──

  const YEAR_ALIAS_GROUPS = [
    ['1', '1ST', 'I', 'FIRST'],
    ['2', '2ND', 'II', 'SECOND'],
    ['3', '3RD', 'III', 'THIRD'],
    ['4', '4TH', 'IV', 'FOURTH']
  ];

  function canonicalYearToken(tok) {
    const up = String(tok || '').trim().toUpperCase();
    for (const grp of YEAR_ALIAS_GROUPS) {
      if (grp.includes(up)) return grp[2]; // 'I', 'II', 'III', 'IV'
    }
    return up;
  }

  function timingSetForYear(year) {
    if (year === null || year === undefined) return null;
    const tokens = String(year).trim().toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    if (!tokens.length) return null;
    const canonTokens = new Set(tokens.map(canonicalYearToken));

    // Check active configured Timing Sets first so user edits take precedence immediately
    const configured = Object.values(TIMING_SETS);
    for (const set of configured) {
      if (!set || !Array.isArray(set.applicableYears)) continue;
      for (const ay of set.applicableYears) {
        const ayCanon = canonicalYearToken(ay);
        if (tokens.includes(String(ay).trim().toUpperCase()) || canonTokens.has(ayCanon)) {
          return set.code;
        }
      }
    }

    // Legacy token fallback
    for (const tok of tokens) {
      const c = canonicalYearToken(tok);
      if (c === 'I' || c === 'IV') return TIMING_SETS.SET_1 ? 'SET_1' : (configured[0] ? configured[0].code : 'SET_1');
      if (c === 'II' || c === 'III') return TIMING_SETS.SET_2 ? 'SET_2' : (configured[1] ? configured[1].code : 'SET_2');
    }
    return null;
  }

  /**
   * TIM-1: which of the given timing sets a class follows. Its own explicit code wins, otherwise the set for its
   * year (timingSetForYear understands "II Year", "2nd", "second", "2", ...).
   */
  function selectTimingSet(classDoc, sets) {
    const pool = sets === undefined ? getConfiguredTimingSets() : sets;
    if (!classDoc || !Array.isArray(pool) || !pool.length) return null;
    const explicit = classDoc.timingSetCode || classDoc.timingSet;
    if (explicit) {
      const normEx = normalizeSetCode(explicit);
      const direct = pool.find((s) => s && (s.code === explicit || s.code === normEx || s.name === explicit));
      if (direct) return direct;
    }
    const code = timingSetForYear(classDoc.year);
    if (code) {
      const byYear = pool.find((s) => s && s.code === code);
      if (byYear) return byYear;
    }
    return null;
  }

  // ── Timing Set Resolver ──

  function normalizeSetCode(raw) {
    const firstKey = Object.keys(TIMING_SETS)[0] || 'SET_1';
    if (!raw) return firstKey;
    if (typeof raw === 'object' && raw.code) return normalizeSetCode(raw.code);
    const s = sanitizeSetCode(raw, '');
    if (!s) return firstKey;
    if (TIMING_SETS[s]) return s;
    if (s === '2' || s === 'SET_2' || s === 'SET2') return TIMING_SETS.SET_2 ? 'SET_2' : firstKey;
    if (s === '1' || s === 'SET_1' || s === 'SET1') return TIMING_SETS.SET_1 ? 'SET_1' : firstKey;
    return s;
  }

  function getTimingSet(codeOrDoc) {
    if (codeOrDoc && typeof codeOrDoc === 'object' && Array.isArray(codeOrDoc.periods)) {
      return deriveSetMetadata(codeOrDoc);
    }
    const code = normalizeSetCode(codeOrDoc);
    return TIMING_SETS[code] || TIMING_SETS.SET_1 || Object.values(TIMING_SETS)[0];
  }

  // ── Clock Interval & Overlap Logic ──

  function overlaps(a, b) {
    if (!a || !b) return false;
    const aStart = a.startMin !== undefined ? a.startMin : a[0];
    const aEnd = a.endMin !== undefined ? a.endMin : a[1];
    const bStart = b.startMin !== undefined ? b.startMin : b[0];
    const bEnd = b.endMin !== undefined ? b.endMin : b[1];
    return aStart < bEnd && bStart < aEnd;
  }

  /**
   * Converts slot or period range into half-open interval in minutes from midnight
   * using the live active configured timing set.
   */
  function getSlotInterval(slot, timingSetRef) {
    const refObj = (timingSetRef && typeof timingSetRef === 'object' && Array.isArray(timingSetRef.periods))
      ? deriveSetMetadata(timingSetRef)
      : null;
    const setCode = refObj ? refObj.code : normalizeSetCode(slot && slot.timingSetCode ? slot.timingSetCode : timingSetRef);
    const set = refObj || TIMING_SETS[setCode] || TIMING_SETS.SET_1 || Object.values(TIMING_SETS)[0];
    const periodNum = parseInt(String(slot && slot.period ? slot.period : 1).replace(/\D/g, ''), 10) || 1;
    const span = Math.max(1, parseInt(String(slot && (slot.span || slot.duration) ? (slot.span || slot.duration) : 1), 10) || 1);
    const day = String((slot && slot.day) || 'Monday').trim();

    const periods = ((set && set.periods) || []).filter((p) => !p.isBreak);
    const startP = periods.find((p) => Number(p.periodNumber || p.number) === periodNum);
    const endPeriodNum = periodNum + span - 1;
    const endP = periods.find((p) => Number(p.periodNumber || p.number) === endPeriodNum);

    const avgDur = periods.length > 0 && periods[0].endMin > periods[0].startMin
      ? (periods[0].endMin - periods[0].startMin)
      : 45;
    const firstStart = periods.length > 0 ? periods[0].startMin : 510;

    const startMin = startP ? startP.startMin : firstStart + (periodNum - 1) * (avgDur + 5);
    const endMin = endP ? endP.endMin : startMin + span * avgDur;

    return {
      day,
      period: periodNum,
      span,
      startMin,
      endMin,
      startTime: fromMinutes(startMin),
      endTime: fromMinutes(endMin),
      timingSetCode: setCode
    };
  }

  const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

  /** 'Mon', 'monday' and 'MONDAY' all give 'mon'. */
  function dayKey(day) {
    const key = String(day || '').trim().toLowerCase().slice(0, 3);
    return DAY_KEYS.includes(key) ? key : '';
  }

  /**
   * First unavailable slot a block runs into, or null (STF-12, STF-18).
   * A slot saved with its own clock time is compared by clock, so a period marked on one timing set also
   * covers the overlapping period of another set. Older slots have no time and match by period number.
   * @param {Array} slots teacher.unavailableSlots
   * @param {{ day: string, period: number, span?: number, setCode?: string }} block
   * @param {{ approvedOnly?: boolean }} [opts]
   */
  function unavailableHit(slots, block, opts) {
    if (!Array.isArray(slots) || !slots.length || !block) return null;
    const key = dayKey(block.day);
    if (!key) return null;
    const approvedOnly = Boolean(opts && opts.approvedOnly);
    const first = parseInt(String(block.period).replace(/\D/g, ''), 10) || 0;
    const last = first + Math.max(1, Number(block.span) || 1) - 1;
    let clock = null;
    for (const u of slots) {
      if (!u || dayKey(u.day) !== key) continue;
      if (u.status === 'declined' || (approvedOnly && !u.hodApproved)) continue;
      const hasClock = Number.isFinite(u.startMin) && Number.isFinite(u.endMin) && u.endMin > u.startMin;
      if (hasClock && block.setCode) {
        clock = clock || getSlotInterval({ day: block.day, period: first, span: last - first + 1 }, block.setCode);
        if (overlaps(clock, u)) return u;
      } else if (Number(u.period) >= first && Number(u.period) <= last) {
        return u;
      }
    }
    return null;
  }

  /**
   * Validates if a multi-period block is permissible under the active configured timing set.
   */
  function isAllowedBlock(arg1, arg2, arg3, arg4) {
    let timingSetRef = arg1;
    let kind = arg2;
    let startPeriod = arg3;
    let span = arg4;

    if (typeof arg1 === 'string' && ['lab', 'double', 'single'].includes(arg1.toLowerCase())) {
      kind = arg1;
      startPeriod = arg2;
      timingSetRef = arg3;
      span = arg4;
    }

    const p = parseInt(String(startPeriod).replace(/\D/g, ''), 10) || 1;
    const len = span || (kind === 'lab' ? 3 : (kind === 'double' ? 2 : 1));
    if (len === 1 || kind === 'single') return true;

    const customSet = timingSetRef && typeof timingSetRef === 'object' && Array.isArray(timingSetRef.periods)
      ? deriveSetMetadata(timingSetRef)
      : null;
    const code = customSet ? customSet.code : normalizeSetCode(timingSetRef);

    if (kind === 'lab' || len === 3) {
      const allowedStarts = customSet ? customSet.derived.allowedLabs : (ALLOWED_LABS[code] || []);
      return allowedStarts.includes(p);
    }

    if (kind === 'double' || len === 2) {
      const allowedStarts = customSet ? customSet.derived.allowedDoubles : (ALLOWED_DOUBLES[code] || []);
      return allowedStarts.includes(p);
    }

    return true;
  }

  function blockCrossesLunch(timingSetRef, startPeriod, span) {
    const customSet = timingSetRef && typeof timingSetRef === 'object' && Array.isArray(timingSetRef.periods)
      ? deriveSetMetadata(timingSetRef)
      : null;
    const code = customSet ? customSet.code : normalizeSetCode(timingSetRef);
    const first = parseInt(String(startPeriod).replace(/\D/g, ''), 10) || 1;
    const len = Math.max(1, Number(span) || 1);
    const lunchAfter = customSet ? customSet.lunchAfter : LUNCH_AFTER_PERIOD[code];
    if (lunchAfter === null || lunchAfter === undefined) return false;
    return first <= lunchAfter && first + len - 1 > lunchAfter;
  }

  function isAllowedLab(timingSetRef, startPeriod) {
    return isAllowedBlock(timingSetRef, 'lab', startPeriod, 3);
  }

  function isAllowedDouble(timingSetRef, startPeriod) {
    return isAllowedBlock(timingSetRef, 'double', startPeriod, 2);
  }

  /**
   * Verifies that faculty keeps at least one configured lunch window free each day (STF-14).
   * Uses the live active LUNCH_WINDOWS configured across active Timing Sets.
   */
  function hasFreeLunchWindow(intervalsOnDay = []) {
    if (!Array.isArray(intervalsOnDay) || intervalsOnDay.length === 0) return true;

    const seen = new Set();
    const windows = [];
    for (const w of Object.values(LUNCH_WINDOWS)) {
      if (!w || !Number.isFinite(w.startMin) || !Number.isFinite(w.endMin) || w.endMin <= w.startMin) continue;
      const key = `${w.startMin}-${w.endMin}`;
      if (!seen.has(key)) {
        seen.add(key);
        windows.push([w.startMin, w.endMin]);
      }
    }
    if (!windows.length) {
      windows.push([750, 795], [795, 840]);
    }

    for (const w of windows) {
      const blocked = intervalsOnDay.some((int) => overlaps(int, w));
      if (!blocked) return true;
    }
    return false;
  }

  /**
   * Checks whether two slots conflict in time and resource (teacher, room, or section).
   */
  function detectSlotClash(slotA, timingSetA, slotB, timingSetB) {
    if (!slotA || !slotB) return { clash: false };

    const dayA = String(slotA.day || '').trim().toLowerCase();
    const dayB = String(slotB.day || '').trim().toLowerCase();
    if (dayA !== dayB) return { clash: false };

    if (slotA.combinedGroupId && slotB.combinedGroupId && String(slotA.combinedGroupId) === String(slotB.combinedGroupId)) {
      return { clash: false };
    }
    if (slotA.combinedSessionId && slotB.combinedSessionId && String(slotA.combinedSessionId) === String(slotB.combinedSessionId)) {
      return { clash: false };
    }

    const intA = getSlotInterval(slotA, timingSetA);
    const intB = getSlotInterval(slotB, timingSetB);

    if (!overlaps(intA, intB)) {
      return { clash: false };
    }

    const teacherA = String(slotA.teacherId || slotA.teacherTrackId || slotA.teacher || '').trim();
    const teacherB = String(slotB.teacherId || slotB.teacherTrackId || slotB.teacher || '').trim();
    if (teacherA && teacherB && (teacherA === teacherB || (slotA.teacher && slotB.teacher && slotA.teacher.toLowerCase() === slotB.teacher.toLowerCase()))) {
      return {
        clash: true,
        kind: 'faculty',
        resource: 'teacher',
        resourceId: slotA.teacherId || slotB.teacherId,
        resourceName: slotA.teacher || slotB.teacher,
        message: `Faculty clash: ${slotA.teacher || 'Faculty'} is double-booked between ${intA.startTime}–${intA.endTime} and ${intB.startTime}–${intB.endTime}`,
        intervalA: intA,
        intervalB: intB
      };
    }

    const roomA = String(slotA.roomId || slotA.hallId || slotA.room || slotA.hallNo || '').trim();
    const roomB = String(slotB.roomId || slotB.hallId || slotB.room || slotB.hallNo || '').trim();
    if (roomA && roomB && (roomA === roomB || (slotA.room && slotB.room && slotA.room.toLowerCase() === slotB.room.toLowerCase()))) {
      return {
        clash: true,
        kind: 'room',
        resource: 'room',
        resourceId: slotA.roomId || slotB.roomId,
        resourceName: slotA.room || slotB.room,
        message: `Room clash: Room ${slotA.room || 'Facility'} is double-booked between ${intA.startTime}–${intA.endTime} and ${intB.startTime}–${intB.endTime}`,
        intervalA: intA,
        intervalB: intB
      };
    }

    const secA = String(slotA.classId || slotA.section || slotA.className || '').trim();
    const secB = String(slotB.classId || slotB.section || slotB.className || '').trim();
    if (secA && secB && secA === secB) {
      return {
        clash: true,
        kind: 'section',
        resource: 'class',
        resourceId: slotA.classId || slotB.classId,
        resourceName: slotA.section || slotA.className,
        message: `Section clash: Class ${slotA.section || slotA.className || ''} already has session between ${intA.startTime}–${intA.endTime}`,
        intervalA: intA,
        intervalB: intB
      };
    }

    return { clash: false };
  }

  return {
    DEFAULT_TIMING_SETS,
    toMinutes,
    fromMinutes,
    overlaps,
    TIMING_SETS,
    ALLOWED_LABS,
    ALLOWED_DOUBLES,
    LUNCH_WINDOWS,
    LUNCH_AFTER_PERIOD,
    normalizeSetCode,
    deriveSetMetadata,
    applyTimingSets,
    resetDefaultTimingSets,
    getConfiguredTimingSets,
    timingSetForYear,
    selectTimingSet,
    getTimingSet,
    getSlotInterval,
    dayKey,
    unavailableHit,
    isAllowedBlock,
    blockCrossesLunch,
    isAllowedLab,
    isAllowedDouble,
    hasFreeLunchWindow,
    detectSlotClash
  };
}));
