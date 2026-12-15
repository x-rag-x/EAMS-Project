/**
 * public/js/shared/ttNotice.shared.js
 * Phase 10 Task 10.4 (Rule PUB-19): Shared timetable notice helper and DOM banner component.
 * Displays "New timetable from <date>" from 7 days before the effective date (or view run if later)
 * until 2 days after the effective date, on timetable, teacher, and student pages.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TimetableNotice = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function addDaysToKey(dateKey, deltaDays) {
    if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return '';
    const parts = dateKey.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + (Number(deltaDays) || 0)));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function formatDisplayDate(dateKey) {
    if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return String(dateKey || '');
    const parts = dateKey.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    if (isNaN(dt.getTime())) return dateKey;
    return dt.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    });
  }

  /**
   * Returns true iff todayKey falls within [effectiveDateKey - 7d .. effectiveDateKey + 2d] inclusive (PUB-19).
   */
  function isWithinNoticeWindow(effectiveDateKey, todayKey) {
    if (!effectiveDateKey || !todayKey) return false;
    const startKey = addDaysToKey(effectiveDateKey, -7);
    const endKey = addDaysToKey(effectiveDateKey, 2);
    if (!startKey || !endKey) return false;
    return todayKey >= startKey && todayKey <= endKey;
  }

  function formatNoticeText(notice) {
    if (!notice) return '';
    const effKey = String(notice.effectiveDateKey || '').trim();
    if (!effKey) return String(notice.message || '').trim();
    const classPrefix = Array.isArray(notice.classNames) && notice.classNames.length
      ? notice.classNames.join(', ') + ': '
      : (notice.className ? notice.className + ': ' : '');
    return classPrefix + 'New timetable from ' + effKey + ' (' + formatDisplayDate(effKey) + ')';
  }

  function normalizeNotices(input) {
    const rawList = Array.isArray(input) ? input : (input ? [input] : []);
    const byKey = new Map();
    for (let i = 0; i < rawList.length; i++) {
      const n = rawList[i];
      if (!n || n.show === false) continue;
      const effKey = String(n.effectiveDateKey || '').trim();
      const trackKey = String(n.trackId || effKey || i);
      const mapKey = trackKey + '::' + effKey;
      if (!byKey.has(mapKey)) {
        byKey.set(mapKey, {
          trackId: n.trackId || null,
          effectiveDateKey: effKey,
          classNames: n.className ? [n.className] : (Array.isArray(n.classNames) ? n.classNames.slice() : []),
          status: n.status || 'committed',
          message: n.message || (effKey ? 'New timetable from ' + effKey : '')
        });
      } else if (n.className) {
        const entry = byKey.get(mapKey);
        if (entry.classNames.indexOf(n.className) === -1) entry.classNames.push(n.className);
      }
    }
    return Array.from(byKey.values());
  }

  /**
   * Idempotently renders or clears the PUB-19 notice banner inside `containerEl`.
   * Uses safe DOM APIs (textContent) only.
   */
  function render(containerEl, noticesOrNotice, options) {
    if (!containerEl || typeof document === 'undefined') return null;
    const opts = options || {};
    const bannerId = opts.id || 'tt-pub19-notice-banner';
    const existing = containerEl.querySelector('#' + bannerId);
    const items = normalizeNotices(noticesOrNotice);

    if (!items.length) {
      if (existing) existing.remove();
      return null;
    }

    const banner = existing || document.createElement('div');
    banner.id = bannerId;
    banner.className = 'tt-change-notice';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    banner.style.cssText = 'display:flex;align-items:center;gap:10px;padding:10px 14px;margin:0 0 12px 0;border-radius:10px;border:1px solid var(--br,#d1e7dd);background:var(--gP,#eef7f0);color:var(--gD,#1b5e20);font-size:13px;font-weight:600;line-height:1.4;';
    while (banner.firstChild) banner.removeChild(banner.firstChild);

    const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const allEffective = items.every(function (n) { return n.effectiveDateKey && n.effectiveDateKey <= todayKey; });
    const badge = document.createElement('span');
    badge.textContent = allEffective ? 'Active Schedule' : 'Upcoming Schedule';
    badge.style.cssText = 'display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:var(--gD,#1b5e20);color:#fff;font-size:11px;font-weight:700;letter-spacing:0.2px;flex-shrink:0;';
    banner.appendChild(badge);

    const msgWrap = document.createElement('div');
    msgWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;';
    for (let i = 0; i < items.length; i++) {
      const span = document.createElement('span');
      span.textContent = formatNoticeText(items[i]);
      msgWrap.appendChild(span);
    }
    banner.appendChild(msgWrap);

    if (!existing) {
      if (opts.prepend !== false && containerEl.firstChild) {
        containerEl.insertBefore(banner, containerEl.firstChild);
      } else {
        containerEl.appendChild(banner);
      }
    }
    return banner;
  }

  return {
    addDaysToKey,
    formatDisplayDate,
    isWithinNoticeWindow,
    formatNoticeText,
    normalizeNotices,
    render
  };
});
