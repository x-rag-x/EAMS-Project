/**
 * public/js/shared/ttEffectiveDate.shared.js
 * Pure UMD validator & calendar helper for Effective Date (Rules PUB-2, PUB-8, FEAT-8).
 * Works in Node.js (server routes & submitChecks) and browser (Submit dialog picker).
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TTEffectiveDate = factory();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;

  function toIstDateKey(d) {
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '';
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      });
      const parts = fmt.formatToParts(d);
      const get = (t) => parts.find(p => p.type === t)?.value || '';
      const key = `${get('year')}-${get('month')}-${get('day')}`;
      if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return key;
    } catch (_) {}
    return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  }

  function parseDateKey(input) {
    if (!input) return '';
    if (input instanceof Date) return toIstDateKey(input);
    const s = String(input).trim();
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return '';
    return toIstDateKey(d);
  }

  function dayKeyToUtcMs(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(key || ''))) return NaN;
    const [y, m, d] = key.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  }

  function normalizeRomanYear(raw) {
    if (raw === undefined || raw === null) return '';
    const s = String(raw).trim().toUpperCase();
    if (!s) return '';
    if (s === '1' || s === 'I' || s === 'FIRST' || s.startsWith('1ST') || s === 'YEAR I') return 'I';
    if (s === '2' || s === 'II' || s === 'SECOND' || s.startsWith('2ND') || s === 'YEAR II') return 'II';
    if (s === '3' || s === 'III' || s === 'THIRD' || s.startsWith('3RD') || s === 'YEAR III') return 'III';
    if (s === '4' || s === 'IV' || s === 'FOURTH' || s.startsWith('4TH') || s === 'YEAR IV') return 'IV';
    return s;
  }

  function addDaysToKey(key, days) {
    const ms = dayKeyToUtcMs(key);
    if (Number.isNaN(ms)) return '';
    return new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
  }

  function formatHumanReason(dayType, comment) {
    const c = comment ? ` (${comment})` : '';
    const dt = String(dayType || '').toLowerCase();
    if (dt === 'holiday') return `Holiday${c}`;
    if (dt === 'leave') return `Leave / Non-working day${c}`;
    if (dt === 'vacation') return `Vacation${c}`;
    if (dt === 'exam') return `Exam day${c}`;
    if (dt === 'assessment') return `Assessment day${c}`;
    return `Not a working day (${dt || 'closed'})${c}`;
  }

  function evaluateCalendarForDate(dateKey, calendarRows = [], options = {}) {
    const years = Array.isArray(options.classYears)
      ? [...new Set(options.classYears.map(normalizeRomanYear).filter(Boolean))]
      : [];

    const matchingRows = (Array.isArray(calendarRows) ? calendarRows : []).filter(row => {
      if (!row) return false;
      const rk = parseDateKey(row.dateKey || row.date);
      return rk === dateKey;
    });

    const blockingFindings = [];
    let sawExplicitWorking = false;

    for (const row of matchingRows) {
      if (Array.isArray(row.details) && row.details.length > 0) {
        const relevantDetails = years.length > 0
          ? row.details.filter(d => !d?.year || years.includes(normalizeRomanYear(d.year)))
          : row.details;

        for (const d of relevantDetails) {
          if (!d) continue;
          const dt = String(d.dayType || 'working').toLowerCase().trim();
          if (dt === 'working' || dt === 'half-day') {
            sawExplicitWorking = true;
          } else {
            blockingFindings.push({
              dayType: dt,
              year: d.year || '',
              comments: d.comments || '',
              reason: formatHumanReason(dt, d.comments)
            });
          }
        }
      } else if (row.dayType) {
        const rowYear = normalizeRomanYear(row.year);
        if (years.length === 0 || !rowYear || years.includes(rowYear)) {
          const dt = String(row.dayType).toLowerCase().trim();
          if (dt === 'working' || dt === 'half-day') {
            sawExplicitWorking = true;
          } else {
            blockingFindings.push({
              dayType: dt,
              year: rowYear,
              comments: row.comments || '',
              reason: formatHumanReason(dt, row.comments)
            });
          }
        }
      }
    }

    if (blockingFindings.length > 0) {
      return {
        ok: false,
        dayType: blockingFindings[0].dayType,
        reason: blockingFindings[0].reason
      };
    }

    // Check explicit Exams list if passed
    const exams = Array.isArray(options.exams) ? options.exams : [];
    for (const ex of exams) {
      if (!ex) continue;
      const dates = Array.isArray(ex.Dates) ? ex.Dates : (Array.isArray(ex.dates) ? ex.dates : (ex.date ? [ex.date] : []));
      const hitsDate = dates.some(dt => parseDateKey(dt) === dateKey);
      if (!hitsDate) continue;
      const exYear = normalizeRomanYear(ex.year || ex.Year);
      if (years.length === 0 || !exYear || years.includes(exYear)) {
        const title = ex.ExamName || ex.title || ex.name || 'Scheduled exam';
        return {
          ok: false,
          dayType: 'exam',
          reason: `Exam day (${title})`
        };
      }
    }

    const ms = dayKeyToUtcMs(dateKey);
    const dow = Number.isNaN(ms) ? -1 : new Date(ms).getUTCDay();
    if (dow === 0 && !sawExplicitWorking) {
      return {
        ok: false,
        dayType: 'leave',
        reason: 'Sunday is a non-working day'
      };
    }

    return { ok: true, dayType: sawExplicitWorking ? 'working' : 'working', reason: '' };
  }

  /**
   * Pure validator for PUB-2 & PUB-8.
   *
   * @param {string|Date} dateInput - Candidate effective date
   * @param {string|Date} [now=new Date()] - Current timestamp / reference "now"
   * @param {Array<Object>} [calendarRows=[]] - CalendarDay rows
   * @param {Object} [options={}] - { classYears?: string[], exams?: object[], minLeadDays?: number }
   * @returns {{ ok: boolean, reason: string, code?: string, dateKey?: string, earliestDateKey?: string, dayType?: string }}
   */
  /**
   * Testing shortcut: with NODE_ENV=development there is no waiting date, so any
   * date from today on is accepted (closed days included). Browsers have no
   * `process`; they use the dates the server sends.
   */
  function skipsDateWait() {
    /* global process */
    return typeof process !== 'undefined' && Boolean(process.env) && process.env.NODE_ENV === 'development';
  }

  /**
   * Development maintenance-window range: from a few minutes ago until the end of
   * the effective day, and never less than 24 hours from now.
   */
  function devWindowRange(effKey, now = new Date()) {
    const endOfDay = new Date(`${effKey}T23:59:00+05:30`);
    const inADay = new Date(now.getTime() + DAY_MS);
    return {
      allowedFrom: new Date(now.getTime() - 10 * 60 * 1000),
      allowedUntil: endOfDay > inADay ? endOfDay : inADay
    };
  }

  function validateEffectiveDate(dateInput, now = new Date(), calendarRows = [], options = {}) {
    const allowAnyDate = Boolean(options.allowAnyDate) || skipsDateWait();
    const minLeadDays = Number.isFinite(Number(options.minLeadDays))
      ? Number(options.minLeadDays)
      : (allowAnyDate ? 0 : 7);
    const nowKey = parseDateKey(now || new Date()) || toIstDateKey(new Date());
    const earliestDateKey = addDaysToKey(nowKey, minLeadDays);

    if (!dateInput || (typeof dateInput === 'string' && !dateInput.trim())) {
      return {
        ok: false,
        code: 'PUB-2',
        reason: `Effective date is required (earliest ${earliestDateKey})`,
        dateKey: '',
        earliestDateKey
      };
    }

    const dateKey = parseDateKey(dateInput);
    if (!dateKey) {
      return {
        ok: false,
        code: 'PUB-8',
        reason: 'Invalid effective date format',
        dateKey: '',
        earliestDateKey
      };
    }

    if (allowAnyDate) {
      return {
        ok: true,
        reason: '',
        dayType: 'working',
        dateKey,
        earliestDateKey: nowKey
      };
    }

    const targetMs = dayKeyToUtcMs(dateKey);
    const nowMs = dayKeyToUtcMs(nowKey);
    const diffDays = Math.round((targetMs - nowMs) / DAY_MS);

    if (diffDays < minLeadDays) {
      return {
        ok: false,
        code: 'PUB-8',
        reason: `Effective date must be at least ${minLeadDays} days after today (earliest ${earliestDateKey})`,
        dateKey,
        earliestDateKey
      };
    }

    const cal = evaluateCalendarForDate(dateKey, calendarRows, options);
    if (!cal.ok) {
      return {
        ok: false,
        code: 'PUB-8',
        reason: cal.reason,
        dayType: cal.dayType,
        dateKey,
        earliestDateKey
      };
    }

    return {
      ok: true,
      reason: '',
      dayType: cal.dayType || 'working',
      dateKey,
      earliestDateKey
    };
  }

  function earliestEffectiveDateKey(now = new Date(), calendarRows = [], options = {}) {
    const allowAnyDate = Boolean(options.allowAnyDate) || skipsDateWait();
    const minLeadDays = Number.isFinite(Number(options.minLeadDays))
      ? Number(options.minLeadDays)
      : (allowAnyDate ? 0 : 7);
    const nowKey = parseDateKey(now || new Date()) || toIstDateKey(new Date());
    if (allowAnyDate) return nowKey;
    for (let offset = minLeadDays; offset < minLeadDays + 60; offset++) {
      const candidate = addDaysToKey(nowKey, offset);
      const v = validateEffectiveDate(candidate, nowKey, calendarRows, options);
      if (v.ok) return candidate;
    }
    return addDaysToKey(nowKey, minLeadDays);
  }

  function buildCalendarDateMap(now = new Date(), daysAhead = 45, calendarRows = [], options = {}) {
    const nowKey = parseDateKey(now || new Date()) || toIstDateKey(new Date());
    const result = {};
    for (let i = 0; i <= daysAhead; i++) {
      const k = addDaysToKey(nowKey, i);
      const check = validateEffectiveDate(k, nowKey, calendarRows, options);
      result[k] = {
        dateKey: k,
        ok: check.ok,
        reason: check.reason || '',
        dayType: check.dayType || ''
      };
    }
    return result;
  }

  return {
    parseDateKey,
    normalizeRomanYear,
    addDaysToKey,
    skipsDateWait,
    devWindowRange,
    validateEffectiveDate,
    earliestEffectiveDateKey,
    buildCalendarDateMap
  };
});
