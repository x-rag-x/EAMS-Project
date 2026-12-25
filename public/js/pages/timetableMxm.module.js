/* public/js/pages/timetableMxm.module.js
 * Manage × Matrix (MxM) frontend module — exact layout, CSS, and workflows from dev/plan/ongoing/MxM.
 * Uses vanilla ES6+ JS, Muster apiCall/dbToast, and strict esc() XSS escaping.
 */
(function (global) {
  'use strict';

  const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DEFAULT_PERIOD_TIMES = [
    ['08:30', '09:15'], ['09:15', '10:00'], ['10:00', '10:45'],
    ['11:00', '11:45'], ['11:45', '12:30'], ['12:30', '13:15'],
    ['14:00', '14:45'], ['14:45', '15:30'], ['15:45', '16:30']
  ];

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  const S = {
    mountEl: null,
    overlayEl: null,
    onEnvSync: null,
    loading: true,
    loadingKind: 'board',
    lastOverviewScreen: '',
    _restoringUrl: false,
    screen: 'picker', // 'picker' | 'board' | 'month' | 'week' | 'day'
    env: 'production',
    month: '',
    today: '',
    overview: null,
    activeDeptId: '',
    activeClassId: '',
    activeFacultyId: '',
    facultySearch: '',
    activeRoomId: '',
    roomSearch: '',
    roomTypeFilter: 'ALL',
    selectedDate: '',
    boardData: null,
    boardFilterYear: 'ALL',
    boardSearch: '',
    boardOnlyEdited: false,
    monthData: null,
    weekData: null,
    dayData: null,
    facultyMonthData: null,
    facultyWeekData: null,
    facultyDayData: null,
    roomMonthData: null,
    roomWeekData: null,
    roomDayData: null,
    showVersionDrawer: false,
    compareVer: null,
    popover: null, // { type: 'board-cell'|'reset-day', x, y, payload }
    ctxMenu: null, // { x, y, date, slot, canEdit }
    clipboard: null, // { subject, teacher, hall, kind }
    modal: null    // { type: 'prepare'|'reset'|'slot-edit'|'sub'|'hall'|'swap', ... }
  };

  function pad2(n) { return String(n).padStart(2, '0'); }

  function formatMonthLabel(ym) {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return 'Current Month';
    const [y, m] = ym.split('-').map(Number);
    return `${MONTH_NAMES[m - 1] || ''} ${y}`;
  }

  function shiftMonth(ym, delta) {
    const [y, m] = (ym || S.today.slice(0, 7)).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}`;
  }

  function shiftDate(ymd, deltaDays) {
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return dt.toISOString().slice(0, 10);
  }

  function formatPrettyDate(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '';
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dow = DAY_SHORT[dt.getUTCDay()];
    return `${dow} ${d} ${MONTH_NAMES[m - 1].slice(0, 3)}`;
  }

  function formatFullDateTitle(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '';
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return `${DAY_FULL[dt.getUTCDay()]}, ${d} ${MONTH_NAMES[m - 1]}`;
  }

  function formatTimeShort(dtVal) {
    if (!dtVal) return 'just now';
    const d = new Date(dtVal);
    if (isNaN(d.getTime())) return 'just now';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  // Date and time of a saved change; '' when nothing was saved, so the live page never claims a save
  function formatStamp(dtVal) {
    const d = dtVal ? new Date(dtVal) : null;
    if (!d || isNaN(d.getTime())) return '';
    return `${d.getDate()} ${MONTH_NAMES[d.getMonth()].slice(0, 3)}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function toast(msg, type) {
    if (typeof global.dbToast === 'function') {
      global.dbToast(msg, type || 'info');
    }
  }

  async function runBtnWork(btn, busyText, doneText, fn) {
    if (!btn) return fn();
    if (btn._mxmRevertTimer) {
      clearTimeout(btn._mxmRevertTimer);
      btn._mxmRevertTimer = null;
    }
    if (!btn._mxmIdleState) {
      btn._mxmIdleState = {
        html: btn.innerHTML,
        disabled: btn.disabled,
        title: btn.getAttribute('title')
      };
    }
    const idle = btn._mxmIdleState;
    btn.disabled = true;
    btn.textContent = busyText;
    try {
      const res = await fn();
      btn.textContent = doneText;
      btn._mxmIdleState = null;
      return res;
    } catch (err) {
      btn.textContent = 'Failed — Retry';
      btn.disabled = false;
      btn.title = (err && err.message) ? err.message : 'Action failed';
      btn._mxmRevertTimer = setTimeout(() => {
        btn._mxmRevertTimer = null;
        btn._mxmIdleState = null;
        if (btn.isConnected) {
          btn.innerHTML = idle.html;
          btn.disabled = idle.disabled;
          if (idle.title === null) btn.removeAttribute('title');
          else btn.setAttribute('title', idle.title);
        }
      }, 5000);
      throw err;
    }
  }

  function syncMxmGliders() {
    if (!S.mountEl) return;
    S.mountEl.querySelectorAll('.tt-hub-pills.has-glider').forEach(rail => {
      const glider = rail.querySelector('.tt-hub-pill-glider');
      const activeBtn = rail.querySelector('.tt-hub-filter-btn.is-active, .on');
      if (!glider || !activeBtn) return;
      const x = activeBtn.offsetLeft;
      const w = activeBtn.offsetWidth;
      if (!w) return;
      glider.classList.add('no-anim');
      rail.style.setProperty('--tt-glider-x', x + 'px');
      rail.style.setProperty('--tt-glider-w', w + 'px');
      glider.style.opacity = '1';
      void glider.offsetWidth;
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => glider.classList.remove('no-anim'));
      } else {
        glider.classList.remove('no-anim');
      }
    });
  }

  function svgIcon(name, size = 16) {
    const w = Number(size) || 16;
    const paths = {
      check: '<path d="M5 12.5l4.5 4.5L19 7.5"></path>',
      chevR: '<path d="M9 6l6 6-6 6"></path>',
      chevL: '<path d="M15 6l-6 6 6 6"></path>',
      info: '<circle cx="12" cy="12" r="9"></circle><path d="M12 11v5M12 8v.5"></path>',
      user: '<circle cx="12" cy="8" r="4"></circle><path d="M5 20a7 7 0 0 1 14 0"></path>',
      reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"></path><path d="M3 3v5h5"></path>',
      eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"></path><circle cx="12" cy="12" r="2.5"></circle>',
      clock: '<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path>',
      close: '<path d="M18 6L6 18M6 6l12 12"></path>',
      edit: '<path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"></path>',
      swap: '<path d="M7 16V4M7 4L3 8M7 4l4 4M17 8v12m0 0l4-4m-4 4l-4-4"></path>',
      hall: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-5h6v5"></path>',
      cancel: '<circle cx="12" cy="12" r="9"></circle><path d="M5.6 5.6l12.8 12.8"></path>',
      plus: '<path d="M12 5v14M5 12h14"></path>',
      sparkles: '<path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8L12 3z"></path>',
      warn: '<path d="M12 3L2 20h20L12 3z"></path><path d="M12 9v5M12 17.5v.5"></path>',
      lock: '<rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path>',
      flag: '<path d="M5 21V4m0 0h11l-2 4 2 4H5"></path>',
      copy: '<rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>',
      paste: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1"></rect>'
    };
    return `<svg width="${w}" height="${w}" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ''}</svg>`;
  }

  function slugifyText(v) {
    if (global.TTAddress && typeof global.TTAddress.slugify === 'function') {
      return global.TTAddress.slugify(v);
    }
    return String(v || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  }

  function getDeptSlug(deptId) {
    const depts = S.overview?.departments || [];
    const d = depts.find(x => String(x._id) === String(deptId))
      || (S.boardData?.department && String(S.boardData.department._id) === String(deptId) ? S.boardData.department : null)
      || (S.monthData?.department && String(S.monthData.department._id) === String(deptId) ? S.monthData.department : null)
      || (S.weekData?.department && String(S.weekData.department._id) === String(deptId) ? S.weekData.department : null)
      || (S.dayData?.department && String(S.dayData.department._id) === String(deptId) ? S.dayData.department : null);
    return d ? slugifyText(d.code || d.name) : '';
  }

  function getClassSlug(classId) {
    const classes = S.overview?.classes || [];
    const c = classes.find(x => String(x._id) === String(classId))
      || (S.monthData?.classInfo && String(S.monthData.classInfo._id) === String(classId) ? S.monthData.classInfo : null)
      || (S.weekData?.classInfo && String(S.weekData.classInfo._id) === String(classId) ? S.weekData.classInfo : null)
      || (S.dayData?.classInfo && String(S.dayData.classInfo._id) === String(classId) ? S.dayData.classInfo : null);
    return c ? slugifyText(c.name) : '';
  }

  function resolveDeptBySlug(slug) {
    const want = slugifyText(slug);
    if (!want) return null;
    return (S.overview?.departments || []).find(d => slugifyText(d.code) === want || slugifyText(d.name) === want) || null;
  }

  function resolveClassBySlug(slug, deptId) {
    const want = slugifyText(slug);
    if (!want) return null;
    const list = S.overview?.classes || [];
    return list.find(c => (!deptId || String(c.deptId) === String(deptId)) && slugifyText(c.name) === want)
      || list.find(c => slugifyText(c.name) === want)
      || null;
  }

  function getFacultySlug(teacherId) {
    const list = S.overview?.facultyCards || S.overview?.teachers || [];
    const f = list.find(x => String(x._id) === String(teacherId))
      || (S.facultyMonthData?.facultyInfo && String(S.facultyMonthData.facultyInfo._id) === String(teacherId) ? S.facultyMonthData.facultyInfo : null)
      || (S.facultyWeekData?.facultyInfo && String(S.facultyWeekData.facultyInfo._id) === String(teacherId) ? S.facultyWeekData.facultyInfo : null)
      || (S.facultyDayData?.facultyInfo && String(S.facultyDayData.facultyInfo._id) === String(teacherId) ? S.facultyDayData.facultyInfo : null);
    return f ? slugifyText(f.trackId || f.displayName || f.name) : '';
  }

  function resolveFacultyBySlug(slug, deptId) {
    const want = slugifyText(slug);
    if (!want) return null;
    const list = S.overview?.facultyCards || S.overview?.teachers || [];
    return list.find(f => (!deptId || String(f.deptId) === String(deptId)) && (slugifyText(f.trackId) === want || slugifyText(f.displayName || f.name) === want || slugifyText(f.name) === want))
      || list.find(f => slugifyText(f.trackId) === want || slugifyText(f.displayName || f.name) === want || slugifyText(f.name) === want)
      || null;
  }

  function getRoomSlug(roomId) {
    const list = S.overview?.roomCards || S.overview?.rooms || [];
    const r = list.find(x => String(x._id) === String(roomId))
      || (S.roomMonthData?.roomInfo && String(S.roomMonthData.roomInfo._id) === String(roomId) ? S.roomMonthData.roomInfo : null)
      || (S.roomWeekData?.roomInfo && String(S.roomWeekData.roomInfo._id) === String(roomId) ? S.roomWeekData.roomInfo : null)
      || (S.roomDayData?.roomInfo && String(S.roomDayData.roomInfo._id) === String(roomId) ? S.roomDayData.roomInfo : null);
    return r ? slugifyText(r.hallNo || r.name) : '';
  }

  function resolveRoomBySlug(slug) {
    const want = slugifyText(slug);
    if (!want) return null;
    const list = S.overview?.roomCards || S.overview?.rooms || [];
    return list.find(r => slugifyText(r.hallNo) === want || slugifyText(r.name) === want) || null;
  }

  function buildCurrentUrl() {
    if (!global.MusterRoute || !S.overview) return null;
    const parts = {
      portal: 'timetable',
      tab: 'manage-matrix',
      query: {}
    };
    parts.query.env = 'prod';
    const dSlug = getDeptSlug(S.activeDeptId);
    if (dSlug) parts.mxmDept = dSlug;

    if (S.screen === 'room-month' || S.screen === 'room-week' || S.screen === 'room-day') {
      const rSlug = getRoomSlug(S.activeRoomId);
      if (dSlug && rSlug) {
        parts.mxmRoom = rSlug;
        if ((S.screen === 'room-week' || S.screen === 'room-day') && /^\d{4}-\d{2}-\d{2}$/.test(String(S.selectedDate || ''))) {
          parts.mxmMode = S.screen;
          parts.mxmDate = S.selectedDate;
        } else if (/^\d{4}-\d{2}$/.test(String(S.month || ''))) {
          parts.mxmMonth = S.month;
        }
      }
    } else if (S.screen === 'room-picker') {
      if (dSlug && /^\d{4}-\d{2}$/.test(String(S.month || ''))) {
        parts.mxmMonth = S.month;
      }
      parts.query.view = 'rooms';
    } else if (S.screen === 'faculty-month' || S.screen === 'faculty-week' || S.screen === 'faculty-day') {
      const fSlug = getFacultySlug(S.activeFacultyId);
      if (dSlug && fSlug) {
        parts.mxmFaculty = fSlug;
        if ((S.screen === 'faculty-week' || S.screen === 'faculty-day') && /^\d{4}-\d{2}-\d{2}$/.test(String(S.selectedDate || ''))) {
          parts.mxmMode = S.screen;
          parts.mxmDate = S.selectedDate;
        } else if (/^\d{4}-\d{2}$/.test(String(S.month || ''))) {
          parts.mxmMonth = S.month;
        }
      }
    } else if (S.screen === 'faculty-radar') {
      if (dSlug && /^\d{4}-\d{2}$/.test(String(S.month || ''))) {
        parts.mxmMonth = S.month;
      }
      parts.query.view = 'faculty-radar';
    } else if (S.screen === 'faculty-picker') {
      if (dSlug && /^\d{4}-\d{2}$/.test(String(S.month || ''))) {
        parts.mxmMonth = S.month;
      }
      parts.query.view = 'faculty';
    } else if (S.screen === 'month' || S.screen === 'week' || S.screen === 'day') {
      const cSlug = getClassSlug(S.activeClassId);
      if (dSlug && cSlug) {
        parts.mxmCls = cSlug;
        if ((S.screen === 'week' || S.screen === 'day') && /^\d{4}-\d{2}-\d{2}$/.test(String(S.selectedDate || ''))) {
          parts.mxmMode = S.screen;
          parts.mxmDate = S.selectedDate;
        } else if (/^\d{4}-\d{2}$/.test(String(S.month || ''))) {
          parts.mxmMonth = S.month;
        }
      }
    } else if (S.screen === 'board') {
      if (dSlug && /^\d{4}-\d{2}$/.test(String(S.month || ''))) {
        parts.mxmMonth = S.month;
      }
      parts.query.view = 'board';
    } else if (S.screen === 'picker') {
      if (dSlug && /^\d{4}-\d{2}$/.test(String(S.month || ''))) {
        parts.mxmMonth = S.month;
      }
      parts.query.view = 'cards';
    }
    return global.MusterRoute.build(parts);
  }

  function syncMxmUrl(forceReplace = false) {
    if (typeof window === 'undefined' || !window.history || !window.history.pushState) return;
    if (global.MusterRoute && global.MusterRoute.portalOf(window.location.pathname) !== 'timetable') return;
    const nextUrl = buildCurrentUrl();
    if (!nextUrl) return;
    const curUrl = window.location.pathname + window.location.search;
    if (nextUrl === curUrl) return;
    const useReplace = forceReplace || S._restoringUrl;
    window.history[useReplace ? 'replaceState' : 'pushState']({ mxm: true }, '', nextUrl);
  }

  function fmtYear(raw) {
    const s = String(raw || '').trim();
    const m = s.match(/\b(IV|III|II|I)\b/i);
    if (m) return m[1].toUpperCase();
    const n = s.match(/\b([1-4])\b/);
    return n ? (['I', 'II', 'III', 'IV'][Number(n[1]) - 1] || s) : s;
  }

  function renderOverviewHeader() {
    const activeDeptId = S.activeDeptId || S.overview?.activeDeptId || S.overview?.departments?.[0]?._id || '';
    const isFacultyDomain = S.screen.startsWith('faculty-');
    const isRoomDomain = S.screen.startsWith('room-');
    const activeDomain = isRoomDomain ? 'rooms' : (isFacultyDomain ? 'faculty' : 'classes');
    const classSub = S.screen === 'board' ? 'board' : 'picker';
    const facultySub = S.screen === 'faculty-radar' ? 'faculty-radar' : 'faculty-picker';
    const showClassSub = activeDomain === 'classes' && (S.screen === 'picker' || S.screen === 'board');
    const showFacultySub = activeDomain === 'faculty' && (S.screen === 'faculty-picker' || S.screen === 'faculty-radar');

    const subText = activeDomain === 'rooms'
      ? 'Inspect lecture hall & laboratory occupancy, exam allocations, and hall changes across the month.'
      : (activeDomain === 'faculty'
        ? 'View each faculty member’s monthly schedule, substitution duties, and approved leaves.'
        : (S.screen === 'board'
          ? 'Every class and date for the department on one board. Click any square to adjust that day alone.'
          : 'Pick a class to open its month. Every day can be adjusted on its own, without touching the weekly timetable.'));

    return `
      <div style="display:flex;flex-direction:column;gap:12px">
        <div>
          <h1 style="margin:0;font-size:28px;font-weight:700;letter-spacing:-.01em">Manage &times; Matrix</h1>
          <p style="margin:4px 0 0;color:var(--mut)">${esc(subText)}</p>
        </div>
        ${(activeDeptId || showClassSub || showFacultySub) ? `
          <div class="mt-mxm-ext-bar" style="display:flex;align-items:center;justify-content:flex-start;gap:12px;flex-wrap:wrap">
            ${activeDeptId ? `
              <div class="sg" role="tablist" aria-label="Manage Matrix domain" style="width:296px;max-width:100%;flex:none">
                <button type="button" role="tab" aria-selected="${activeDomain === 'classes'}" class="${activeDomain === 'classes' ? 'on' : ''}" data-mxm-go="picker">Classes</button>
                <button type="button" role="tab" aria-selected="${activeDomain === 'faculty'}" class="${activeDomain === 'faculty' ? 'on' : ''}" data-mxm-go="faculty-picker">Faculty</button>
                <button type="button" role="tab" aria-selected="${activeDomain === 'rooms'}" class="${activeDomain === 'rooms' ? 'on' : ''}" data-mxm-go="room-picker">Rooms</button>
              </div>
            ` : '<div></div>'}
            ${showClassSub ? `
              <div class="sg" role="tablist" aria-label="Manage Matrix sub-view" style="flex:none">
                <button type="button" role="tab" aria-selected="${classSub === 'picker'}" class="${classSub === 'picker' ? 'on' : ''}" data-mxm-go="picker">Class Cards</button>
                <button type="button" role="tab" aria-selected="${classSub === 'board'}" class="${classSub === 'board' ? 'on' : ''}" data-mxm-open-board="${esc(activeDeptId)}">Month Board</button>
              </div>
            ` : (showFacultySub ? `
              <div class="sg" role="tablist" aria-label="Manage Matrix sub-view" style="flex:none">
                <button type="button" role="tab" aria-selected="${facultySub === 'faculty-picker'}" class="${facultySub === 'faculty-picker' ? 'on' : ''}" data-mxm-go="faculty-picker">Faculty Cards</button>
                <button type="button" role="tab" aria-selected="${facultySub === 'faculty-radar'}" class="${facultySub === 'faculty-radar' ? 'on' : ''}" data-mxm-go="faculty-radar">Sub &amp; Leave Radar</button>
              </div>
            ` : '')}
          </div>
        ` : ''}
      </div>
    `;
  }

  function getClassBatchLabel(cls) {
    const raw = String(cls?.batch || '').trim();
    if (raw) return raw;
    const m = String(cls?.name || '').match(/^(\d{2}-\d{2})\b/);
    return m ? m[1] : 'Other';
  }

  function renderHeroWave() {
    return `
      <svg class="mt-hero-wave" viewBox="0 0 320 34" aria-hidden="true">
        <path d="M0 24 C 55 8, 105 32, 165 18 C 225 4, 270 28, 320 12" stroke="#ff6b4a" stroke-width="2.4" fill="none" opacity="0.85"></path>
      </svg>
    `;
  }

  function renderPickerSkeleton() {
    const deptCards = Array.from({ length: 2 }, () => `
      <div style="border:1.5px solid var(--line);border-radius:16px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;background:#faf9fe">
        <div style="display:flex;align-items:center;gap:10px">
          <span class="sk" style="display:block;width:44px;height:14px;border-radius:5px"></span>
          <span class="sk" style="display:block;flex:1;height:16px;border-radius:6px"></span>
          <span class="sk" style="display:block;width:96px;height:22px;border-radius:999px"></span>
        </div>
        <div style="display:flex;gap:14px">
          <span class="sk" style="display:block;width:68px;height:12px;border-radius:5px"></span>
          <span class="sk" style="display:block;width:130px;height:12px;border-radius:5px"></span>
        </div>
        <span class="sk" style="display:block;width:100%;height:6px;border-radius:4px"></span>
      </div>
    `).join('');
    const classCards = Array.from({ length: 6 }, () => `
      <div style="border:1.5px solid var(--line);border-radius:18px;padding:16px 18px;display:flex;gap:14px;align-items:center">
        <div style="flex:1;display:flex;flex-direction:column;gap:8px;min-width:0">
          <span class="sk" style="display:block;width:135px;height:22px;border-radius:7px"></span>
          <span class="sk" style="display:block;width:170px;height:12px;border-radius:5px"></span>
          <span class="sk" style="display:block;width:190px;height:12px;border-radius:5px;margin-top:4px"></span>
          <span class="sk" style="display:block;width:128px;height:32px;border-radius:999px;margin-top:4px"></span>
        </div>
        <span class="sk" style="display:block;width:88px;height:66px;border-radius:10px;flex:none"></span>
      </div>
    `).join('');
    return `
      <div class="mt">
        <div class="ldb" style="margin:-8px 0 16px"></div>
        <div style="display:flex;flex-direction:column;gap:12px">
          <div style="display:flex;flex-direction:column;gap:8px">
            <span class="sk" style="display:block;width:230px;height:30px;border-radius:9px"></span>
            <span class="sk" style="display:block;width:440px;max-width:100%;height:14px;border-radius:6px"></span>
          </div>
          <div style="display:flex;align-items:center;justify-content:flex-start;gap:12px;flex-wrap:wrap">
            <span class="sk" style="display:block;width:296px;height:44px;border-radius:12px;flex:none"></span>
            <span class="sk" style="display:block;width:236px;height:44px;border-radius:999px;flex:none"></span>
          </div>
        </div>
        <div style="height:18px"></div>
        <div class="mt-stepper">
          <span class="sk" style="display:block;width:110px;height:24px;border-radius:999px"></span>
          <span class="sk" style="display:block;width:32px;height:2px;border-radius:2px"></span>
          <span class="sk" style="display:block;width:78px;height:24px;border-radius:999px"></span>
          <span class="sk" style="display:block;width:32px;height:2px;border-radius:2px"></span>
          <span class="sk" style="display:block;width:82px;height:24px;border-radius:999px"></span>
          <span style="flex:1"></span>
          <span class="sk" style="display:block;width:225px;height:32px;border-radius:999px"></span>
        </div>
        <div class="mt-pick-grid">
          <section class="card" style="padding:18px 22px;display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;align-items:center;justify-content:space-between">
              <span class="sk" style="display:block;width:118px;height:20px;border-radius:7px"></span>
              <span class="sk" style="display:block;width:78px;height:13px;border-radius:5px"></span>
            </div>
            <div class="mt-dept-list">${deptCards}</div>
            <div style="padding-top:10px;border-top:1px solid var(--line)">
              <span class="sk" style="display:block;width:540px;max-width:100%;height:14px;border-radius:6px"></span>
            </div>
          </section>
          <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:16px">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
              <span class="sk" style="display:block;width:240px;height:20px;border-radius:7px"></span>
              <span style="flex:1"></span>
              ${Array.from({ length: 4 }, () => '<span class="sk" style="display:block;width:62px;height:14px;border-radius:6px"></span>').join('')}
            </div>
            <div style="display:flex;align-items:center;gap:10px;padding-bottom:6px;border-bottom:1px solid var(--line)">
              <span class="sk" style="display:block;width:104px;height:24px;border-radius:999px"></span>
              <span class="sk" style="display:block;width:120px;height:14px;border-radius:6px"></span>
            </div>
            <div class="mt-class-cards">${classCards}</div>
          </section>
        </div>
      </div>
    `;
  }

  function renderBoardSkeleton() {
    const headDates = Array.from({ length: 24 }, () => `
      <div style="display:flex;flex-direction:column;align-items:center;gap:4px">
        <span class="sk" style="display:block;width:16px;height:11px;border-radius:4px"></span>
        <span class="sk" style="display:block;width:12px;height:9px;border-radius:4px"></span>
      </div>
    `).join('');
    const matrixRows = Array.from({ length: 5 }, () => `
      <div style="display:grid;grid-template-columns:130px repeat(24,minmax(24px,1fr));gap:6px;align-items:center">
        <span class="sk" style="display:block;width:108px;height:16px;border-radius:6px"></span>
        ${Array.from({ length: 24 }, () => '<span class="sk" style="display:block;width:24px;height:24px;border-radius:7px;margin:0 auto"></span>').join('')}
      </div>
    `).join('');
    return `
      <div class="mt">
        <div class="ldb" style="margin:-8px 0 16px"></div>
        <div style="display:flex;flex-direction:column;gap:12px">
          <div style="display:flex;flex-direction:column;gap:8px">
            <span class="sk" style="display:block;width:230px;height:30px;border-radius:9px"></span>
            <span class="sk" style="display:block;width:460px;max-width:100%;height:14px;border-radius:6px"></span>
          </div>
          <div style="display:flex;align-items:center;justify-content:flex-start;gap:12px;flex-wrap:wrap">
            <span class="sk" style="display:block;width:296px;height:44px;border-radius:12px;flex:none"></span>
            <span class="sk" style="display:block;width:236px;height:44px;border-radius:999px;flex:none"></span>
          </div>
        </div>
        <div style="height:18px"></div>
        <section style="border-radius:26px;background:linear-gradient(120deg,#14122b 0%,#1d1b3a 62%,#3b3770 100%);padding:26px 32px;display:flex;gap:28px;align-items:center;flex-wrap:wrap">
          <div style="flex:1;min-width:260px;display:flex;flex-direction:column;gap:12px">
            <span class="sk dk" style="display:block;width:230px;height:12px;border-radius:6px"></span>
            <span class="sk dk" style="display:block;width:290px;height:34px;border-radius:10px"></span>
            <span class="sk dk" style="display:block;width:320px;max-width:100%;height:12px;border-radius:6px"></span>
            <div style="display:flex;gap:10px;margin-top:6px;flex-wrap:wrap">
              <span class="sk dk" style="display:block;width:225px;height:34px;border-radius:999px"></span>
              <span class="sk dk" style="display:block;width:165px;height:34px;border-radius:999px"></span>
            </div>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${Array.from({ length: 5 }, () => `
              <div class="gl" style="min-width:96px;display:flex;flex-direction:column;gap:8px">
                <span class="sk dk" style="display:block;width:40px;height:26px;border-radius:6px"></span>
                <span class="sk dk" style="display:block;width:64px;height:10px;border-radius:5px"></span>
              </div>
            `).join('')}
          </div>
        </section>
        <section class="card mt-board-wrap" style="margin-top:18px">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="flex:1;min-width:220px;display:flex;flex-direction:column;gap:6px">
              <span class="sk" style="display:block;width:165px;height:22px;border-radius:7px"></span>
              <span class="sk" style="display:block;width:270px;height:12px;border-radius:5px"></span>
            </div>
            <span class="sk" style="display:block;width:320px;height:42px;border-radius:12px"></span>
            <span class="sk" style="display:block;width:170px;height:38px;border-radius:12px"></span>
            <span class="sk" style="display:block;width:98px;height:34px;border-radius:999px"></span>
            <span class="sk" style="display:block;width:40px;height:40px;border-radius:12px"></span>
            <span class="sk" style="display:block;width:40px;height:40px;border-radius:12px"></span>
            <span class="sk" style="display:block;width:72px;height:34px;border-radius:999px"></span>
          </div>
          <div style="display:flex;flex-direction:column;gap:12px;overflow:hidden;padding-top:4px">
            <div style="display:grid;grid-template-columns:130px repeat(24,minmax(24px,1fr));gap:6px;align-items:center">
              <span class="sk" style="display:block;width:60px;height:12px;border-radius:5px"></span>
              ${headDates}
            </div>
            <span class="sk" style="display:block;width:130px;height:12px;border-radius:5px"></span>
            ${matrixRows}
          </div>
        </section>
      </div>
    `;
  }

  function renderWeekSkeleton() {
    const periodHeaders = Array.from({ length: 9 }, () => `
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:4px 0 8px">
        <span class="sk" style="display:block;width:28px;height:14px;border-radius:5px"></span>
        <span class="sk" style="display:block;width:40px;height:10px;border-radius:4px"></span>
      </div>
    `).join('');
    const dayRows = Array.from({ length: 6 }, () => `
      <div style="display:flex;flex-direction:column;justify-content:center;gap:6px;padding-right:6px">
        <span class="sk" style="display:block;width:64px;height:15px;border-radius:6px"></span>
        <span class="sk" style="display:block;width:74px;height:20px;border-radius:999px"></span>
      </div>
      ${Array.from({ length: 9 }, () => '<div class="sk" style="min-height:66px;border-radius:12px"></div>').join('')}
    `).join('');
    const sideChanges = Array.from({ length: 4 }, () => '<span class="sk" style="display:block;width:100%;height:56px;border-radius:14px"></span>').join('');
    return `
      <div class="mt">
        <div class="ldb" style="margin:-8px 0 16px"></div>
        <div class="mt-compact-top">
          <div style="flex:1;min-width:240px;display:flex;flex-direction:column;gap:8px">
            <span class="sk" style="display:block;width:210px;height:12px;border-radius:6px"></span>
            <span class="sk" style="display:block;width:260px;height:26px;border-radius:8px"></span>
            <span class="sk" style="display:block;width:240px;height:12px;border-radius:6px"></span>
          </div>
          <span class="sk" style="display:block;width:200px;height:44px;border-radius:12px"></span>
          <span class="sk" style="display:block;width:40px;height:40px;border-radius:12px"></span>
          <span class="sk" style="display:block;width:40px;height:40px;border-radius:12px"></span>
          <span class="sk" style="display:block;width:138px;height:34px;border-radius:999px"></span>
        </div>
        <div class="mt-week-layout">
          <section class="card" style="padding:18px 20px;overflow-x:auto">
            <div class="mt-week-grid" style="--mxm-pcols:9">
              <div style="display:flex;align-items:center;padding-bottom:8px"><span class="sk" style="display:block;width:36px;height:12px;border-radius:4px"></span></div>
              ${periodHeaders}
              ${dayRows}
            </div>
          </section>
          <aside class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
            <div style="display:flex;align-items:center;justify-content:space-between">
              <span class="sk" style="display:block;width:105px;height:22px;border-radius:8px"></span>
              <span class="sk" style="display:block;width:84px;height:24px;border-radius:999px"></span>
            </div>
            <span class="sk" style="display:block;width:100%;height:30px;border-radius:8px"></span>
            ${sideChanges}
            <span class="sk" style="display:block;width:100%;height:54px;border-radius:12px"></span>
            <span class="sk" style="display:block;width:100%;height:42px;border-radius:999px"></span>
          </aside>
        </div>
      </div>
    `;
  }

  function renderDaySkeleton() {
    const rows = Array.from({ length: 9 }, (_, idx) => {
      const breakBar = idx === 5
        ? `<div style="display:flex;align-items:center;gap:10px;padding:4px 0"><span class="sk" style="display:block;width:78px;height:12px;border-radius:6px"></span><span class="sk" style="flex:1;display:block;height:2px;border-radius:2px"></span></div>`
        : '';
      return `
        ${breakBar}
        <div class="mt-day-row">
          <div class="mt-day-time" style="gap:6px">
            <span class="sk" style="display:block;width:44px;height:13px;border-radius:5px"></span>
            <span class="sk" style="display:block;width:40px;height:11px;border-radius:4px"></span>
          </div>
          <div class="sk" style="min-height:70px;border-radius:16px"></div>
        </div>
      `;
    }).join('');
    const drawer = S.showVersionDrawer ? `
      <aside class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
        <div style="display:flex;align-items:center;justify-content:space-between">
          <span class="sk" style="display:block;width:150px;height:22px;border-radius:8px"></span>
          <span class="sk" style="display:block;width:36px;height:36px;border-radius:12px"></span>
        </div>
        ${Array.from({ length: 3 }, () => '<span class="sk" style="display:block;width:100%;height:88px;border-radius:14px"></span>').join('')}
        <span class="sk" style="display:block;width:100%;height:62px;border-radius:14px"></span>
        <span class="sk" style="display:block;width:85%;height:14px;border-radius:6px;margin-top:auto"></span>
      </aside>
    ` : '';
    return `
      <div class="mt">
        <div class="ldb" style="margin:-8px 0 16px"></div>
        <div class="mt-compact-top">
          <div style="flex:1;min-width:240px;display:flex;flex-direction:column;gap:8px">
            <span class="sk" style="display:block;width:210px;height:12px;border-radius:6px"></span>
            <span class="sk" style="display:block;width:250px;height:26px;border-radius:8px"></span>
            <span class="sk" style="display:block;width:290px;height:12px;border-radius:6px"></span>
          </div>
          <span class="sk" style="display:block;width:200px;height:44px;border-radius:12px"></span>
          <span class="sk" style="display:block;width:150px;height:34px;border-radius:999px"></span>
          <span class="sk" style="display:block;width:138px;height:34px;border-radius:999px"></span>
        </div>
        <div class="mt-day-layout ${S.showVersionDrawer ? 'with-drawer' : ''}">
          <section class="card" style="padding:22px 24px;display:flex;flex-direction:column;gap:12px">
            ${rows}
          </section>
          ${drawer}
        </div>
      </div>
    `;
  }

  function renderSkeleton() {
    if (S.loadingKind === 'picker') return renderPickerSkeleton();
    if (S.loadingKind === 'board') return renderBoardSkeleton();
    if (S.loadingKind === 'week') return renderWeekSkeleton();
    if (S.loadingKind === 'day') return renderDaySkeleton();
    const dayBlocks = Array.from({ length: 35 }, (_, idx) => {
      const hidden = idx === 0 || idx >= 32;
      return `<div class="sk" style="min-height:92px;border-radius:16px;${hidden ? 'visibility:hidden;' : ''}"></div>`;
    }).join('');
    const sideSlots = Array.from({ length: 5 }, () => '<span class="sk" style="display:block;width:100%;height:54px;border-radius:14px"></span>').join('');
    return `
      <div class="mt">
        <div class="ldb" style="margin:-8px 0 16px"></div>
        <div style="display:flex;flex-direction:column;gap:12px">
          <div style="display:flex;flex-direction:column;gap:8px">
            <span class="sk" style="display:block;width:230px;height:30px;border-radius:9px"></span>
            <span class="sk" style="display:block;width:460px;max-width:100%;height:14px;border-radius:6px"></span>
          </div>
          <div style="display:flex;align-items:center;justify-content:flex-start;gap:12px;flex-wrap:wrap">
            <span class="sk" style="display:block;width:296px;height:44px;border-radius:12px;flex:none"></span>
            <span class="sk" style="display:block;width:236px;height:44px;border-radius:999px;flex:none"></span>
          </div>
        </div>
        <div style="height:18px"></div>
        <section style="border-radius:26px;background:linear-gradient(120deg,#14122b 0%,#1d1b3a 62%,#3b3770 100%);padding:26px 32px;display:flex;gap:28px;align-items:center;flex-wrap:wrap">
          <div style="flex:1;min-width:260px;display:flex;flex-direction:column;gap:12px">
            <span class="sk dk" style="display:block;width:240px;height:12px;border-radius:6px"></span>
            <span class="sk dk" style="display:block;width:200px;height:34px;border-radius:10px"></span>
            <span class="sk dk" style="display:block;width:320px;max-width:100%;height:12px;border-radius:6px"></span>
            <div style="display:flex;gap:10px;margin-top:6px">
              <span class="sk dk" style="display:block;width:225px;height:34px;border-radius:999px"></span>
            </div>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            ${Array.from({ length: 5 }, () => `
              <div class="gl" style="min-width:96px;display:flex;flex-direction:column;gap:8px">
                <span class="sk dk" style="display:block;width:40px;height:26px;border-radius:6px"></span>
                <span class="sk dk" style="display:block;width:60px;height:10px;border-radius:5px"></span>
              </div>
            `).join('')}
          </div>
        </section>
        <div class="mt-month-layout">
          <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <span class="sk" style="display:block;width:190px;height:24px;border-radius:8px"></span>
              <span style="flex:1"></span>
              <span class="sk" style="display:block;width:40px;height:40px;border-radius:12px"></span>
              <span class="sk" style="display:block;width:40px;height:40px;border-radius:12px"></span>
              <span class="sk" style="display:block;width:72px;height:34px;border-radius:999px"></span>
              <span class="sk" style="display:block;width:200px;height:44px;border-radius:12px"></span>
              <span class="sk" style="display:block;width:112px;height:34px;border-radius:999px"></span>
            </div>
            <div style="display:flex;gap:14px;flex-wrap:wrap">
              ${Array.from({ length: 5 }, () => '<span class="sk" style="display:block;width:72px;height:14px;border-radius:6px"></span>').join('')}
            </div>
            <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:10px">
              ${Array.from({ length: 7 }, () => '<div style="display:flex;justify-content:center;padding:4px 0"><span class="sk" style="display:block;width:30px;height:12px;border-radius:6px"></span></div>').join('')}
              ${dayBlocks}
            </div>
          </section>
          <aside class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
              <div style="display:flex;flex-direction:column;gap:8px">
                <span class="sk" style="display:block;width:96px;height:11px;border-radius:5px"></span>
                <span class="sk" style="display:block;width:165px;height:24px;border-radius:8px"></span>
                <span class="sk" style="display:block;width:195px;height:12px;border-radius:6px"></span>
              </div>
              <span class="sk" style="display:block;width:64px;height:24px;border-radius:999px"></span>
            </div>
            <div class="mt-pbar">
              ${Array.from({ length: 9 }, () => '<span class="sk" style="display:block;height:6px;border-radius:3px"></span>').join('')}
            </div>
            ${sideSlots}
            <span class="sk" style="display:block;width:75%;height:12px;border-radius:5px"></span>
            <div style="display:flex;gap:10px;margin-top:auto">
              <span class="sk" style="display:block;flex:1;height:44px;border-radius:999px"></span>
              <span class="sk" style="display:block;width:110px;height:44px;border-radius:999px"></span>
            </div>
            <span class="sk" style="display:block;width:160px;height:12px;border-radius:5px"></span>
          </aside>
        </div>
      </div>
    `;
  }

  function renderMiniHeatmap(heatmap = []) {
    if (!heatmap.length) return '';
    const firstDow = heatmap[0].dow; // 0=Sun..6=Sat -> Mon-first offset (Mon=0..Sun=6)
    const offset = firstDow === 0 ? 6 : firstDow - 1;
    const cells = [];
    for (let i = 0; i < offset; i++) {
      cells.push('<i></i>');
    }
    for (const d of heatmap) {
      let bg = '#dfddf3';
      let extra = '';
      if (d.onLeave) {
        bg = '#fef3c7';
        extra = 'box-shadow:inset 0 -3px 0 #d97706;';
      } else {
        if (d.type === 'leave') bg = '#e7e6f1';
        else if (d.type === 'exam') bg = '#1d1b3a';
        else if (d.type === 'half') bg = '#b4b0e0';
        if (d.hasSub || d.edited) extra = 'box-shadow:inset 0 -3px 0 #ff6b4a;';
      }
      cells.push(`<i style="background:${bg};${extra}"></i>`);
    }
    return `<div class="mt-mini-heat" aria-hidden="true">${cells.join('')}</div>`;
  }

  function renderPicker() {
    const ov = S.overview || {};
    const depts = ov.departments || [];
    const classes = ov.classes || [];
    const activeDept = depts.find(d => String(d._id) === String(S.activeDeptId)) || depts[0] || null;
    const deptClasses = activeDept
      ? classes.filter(c => String(c.deptId) === String(activeDept._id))
      : [];
    const batchGroups = new Map();
    for (const cls of deptClasses) {
      const bKey = getClassBatchLabel(cls);
      if (!batchGroups.has(bKey)) batchGroups.set(bKey, []);
      batchGroups.get(bKey).push(cls);
    }
    const maxEdited = Math.max(12, ...depts.map(d => d.editedDaysCount || 0));
    const monthLabel = formatMonthLabel(S.month);
    const monthNameOnly = monthLabel.split(' ')[0];
    const selectedClassFallback = S.activeClassId || (deptClasses[0] ? deptClasses[0]._id : '');

    return `
      <div class="mt">
        ${renderOverviewHeader()}

        <div style="height:18px"></div>

        <div class="mt-stepper">
          <span class="mt-step done"><span class="mt-step-dot">${svgIcon('check', 13)}</span>Department</span>
          <span class="mt-step-line done"></span>
          <span class="mt-step act"><span class="mt-step-dot">2</span>Class</span>
          <span class="mt-step-line"></span>
          <span class="mt-step"><span class="mt-step-dot">3</span>Month</span>
          <span style="flex:1"></span>
          ${activeDept && activeDept.canEdit ? `<span class="bt">${svgIcon('check', 14)}As TTC of ${esc(activeDept.code)}, you open here directly</span>` : ''}
        </div>

        <div class="mt-pick-grid">
          <section class="card" style="padding:18px 22px;display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;align-items:center;gap:12px">
              <h2 style="margin:0;font-size:17px;font-weight:700;flex:1">Departments</h2>
              <span style="font-size:12px;color:var(--mut)">${depts.length} with classes</span>
            </div>
            <div class="mt-dept-list">
              ${depts.length ? depts.map(d => {
                const sel = activeDept && String(d._id) === String(activeDept._id);
                const pct = Math.min(100, Math.round(((d.editedDaysCount || 0) / maxEdited) * 100));
                return `
                  <button type="button" class="mt-dept-card ${sel ? 'sel' : ''}" data-mxm-pick-dept="${esc(d._id)}">
                    <div style="display:flex;align-items:center;gap:10px;width:100%">
                      <b class="mono" style="font-size:13px;width:44px;color:var(--gK);flex:none">${esc(d.code)}</b>
                      <b style="font-size:14px;flex:1;line-height:1.3">${esc(d.name)}</b>
                      ${d.isUserDept ? '<span class="tag s" style="background:#1d1b3a;color:#fff;flex:none">Your department</span>' : ''}
                    </div>
                    <div style="display:flex;gap:14px;font-size:12.5px;color:var(--mut);flex-wrap:wrap">
                      <span><b style="color:var(--ink)">${Number(d.classCount || 0)}</b> classes</span>
                      <span><b style="color:${d.editedDaysCount ? '#b3361b' : 'var(--ink)'}">${Number(d.editedDaysCount || 0)}</b> days edited in ${esc(monthNameOnly)}</span>
                    </div>
                    <div style="height:6px;border-radius:4px;background:#e8e7f2;width:100%">
                      <div style="width:${pct}%;height:100%;border-radius:4px;background:#ff6b4a"></div>
                    </div>
                  </button>
                `;
              }).join('') : '<div style="color:var(--mut);font-size:13px;padding:12px 0">No active departments with classes found.</div>'}
            </div>
            <div class="mt-dept-note">
              ${svgIcon('info', 15)}
              <span>Only programme departments that you have access will be listed.</span>
            </div>
          </section>

          <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:16px">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
              <h2 style="margin:0;font-size:17px;font-weight:700;flex:1">${esc(activeDept ? activeDept.name : 'Department')} &middot; classes</h2>
              <span class="lk"><i style="background:#dfddf3"></i>Working</span>
              <span class="lk"><i style="background:#e7e6f1"></i>Leave</span>
              <span class="lk"><i style="background:#1d1b3a"></i>Exam</span>
              <span class="lk"><i style="background:#fff;box-shadow:inset 0 -3px 0 #ff6b4a;border:1px solid #dedcf0"></i>Edited</span>
            </div>
            <div class="mt-batch-groups">
              ${batchGroups.size ? [...batchGroups.entries()].map(([batchKey, batchClasses]) => `
                <div class="mt-batch-group">
                  <div class="mt-batch-head">
                    <span class="mt-batch-meta"> ${esc(batchKey)} &middot; Year ${esc(fmtYear(batchClasses[0]?.year))} &middot; ${batchClasses.length} class${batchClasses.length === 1 ? '' : 'es'}</span>
                  </div>
                  <div class="mt-class-cards">
                    ${batchClasses.map(c => {
                      const isSel = String(c._id) === String(selectedClassFallback);
                      return `
                        <div class="mt-class-card ${isSel ? 'sel' : ''}" data-mxm-open-class="${esc(c._id)}" role="button" tabindex="0">
                          <div style="flex:1;line-height:1.4;min-width:0">
                            <b style="font-size:20px;letter-spacing:-.01em;display:block">${esc(c.name)}</b>
                            <div style="font-size:12.5px;color:var(--mut)">Year ${esc(fmtYear(c.year))} &middot; Sem ${esc(c.sem)} &middot; ${esc(c.timingSetLabel)}</div>
                            <div style="font-size:12px;margin-top:10px;white-space:nowrap">
                              <b style="color:${c.editedDaysCount ? '#b3361b' : 'var(--ink)'}">${Number(c.editedDaysCount || 0)}</b> edited days &middot;
                              <b>${Number(c.subsCount || 0)}</b> subs &middot; ${Number(c.examDaysCount || 0)} exam day${c.examDaysCount === 1 ? '' : 's'}
                            </div>
                            <div style="margin-top:10px">
                              ${isSel
                                ? `<button type="button" class="btn pri sm" data-mxm-open-class="${esc(c._id)}">Open ${esc(monthNameOnly)} ${svgIcon('chevR', 14)}</button>`
                                : `<span style="font-size:12.5px;color:var(--gK);font-weight:700">Open ${esc(monthNameOnly)}</span>`
                              }
                            </div>
                          </div>
                          ${renderMiniHeatmap(c.heatmap)}
                        </div>
                      `;
                    }).join('')}
                  </div>
                </div>
              `).join('') : '<div style="color:var(--mut);font-size:13px;padding:12px 0">No classes in this department.</div>'}
            </div>
          </section>
        </div>
      </div>
    `;
  }

  function renderFacultyPicker() {
    const ov = S.overview || {};
    const depts = ov.departments || [];
    const facultyAll = ov.facultyCards || ov.teachers || [];
    const activeDept = depts.find(d => String(d._id) === String(S.activeDeptId)) || depts[0] || null;
    const deptFaculty = activeDept
      ? facultyAll.filter(f => String(f.deptId || '') === String(activeDept._id))
      : facultyAll;
    const q = String(S.facultySearch || '').trim().toLowerCase();
    const filtered = q
      ? deptFaculty.filter(f =>
          String(f.displayName || f.name || '').toLowerCase().includes(q)
          || String(f.name || '').toLowerCase().includes(q)
          || String(f.designation || '').toLowerCase().includes(q)
          || (f.classesList || []).some(c => String(c).toLowerCase().includes(q)))
      : deptFaculty;

    const monthLabel = formatMonthLabel(S.month);
    const monthNameOnly = monthLabel.split(' ')[0] || 'Month';
    const maxEdited = Math.max(12, ...depts.map(d => d.editedDaysCount || 0));

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <div class="mt-picker-layout">
          <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <h2 style="margin:0;font-size:17px;font-weight:700">Departments</h2>
              <div style="display:flex;align-items:center;gap:4px">
                <button type="button" class="ib" data-mxm-shift-month="-1" aria-label="Previous month" style="width:32px;height:32px">${svgIcon('chevL', 14)}</button>
                <span class="tag lav">${esc(monthLabel)}</span>
                <button type="button" class="ib" data-mxm-shift-month="1" aria-label="Next month" style="width:32px;height:32px">${svgIcon('chevR', 14)}</button>
              </div>
            </div>
            <div class="mt-dept-list">
              ${depts.length ? depts.map(d => {
                const sel = activeDept && String(d._id) === String(activeDept._id);
                const pct = Math.min(100, Math.round(((d.editedDaysCount || 0) / maxEdited) * 100));
                const deptFacCount = facultyAll.filter(f => String(f.deptId || '') === String(d._id)).length;
                return `
                  <button type="button" class="mt-dept-card ${sel ? 'sel' : ''}" data-mxm-pick-dept="${esc(d._id)}">
                    <div style="display:flex;align-items:center;gap:10px;width:100%">
                      <b class="mono" style="font-size:13px;width:44px;color:var(--gK);flex:none">${esc(d.code)}</b>
                      <b style="font-size:14px;flex:1;line-height:1.3">${esc(d.name)}</b>
                      ${d.isUserDept ? '<span class="tag s" style="background:#1d1b3a;color:#fff;flex:none">Your department</span>' : ''}
                    </div>
                    <div style="display:flex;gap:14px;font-size:12.5px;color:var(--mut);flex-wrap:wrap">
                      <span><b style="color:var(--ink)">${deptFacCount}</b> faculty</span>
                      <span><b style="color:${d.editedDaysCount ? '#b3361b' : 'var(--ink)'}">${Number(d.editedDaysCount || 0)}</b> days edited in ${esc(monthNameOnly)}</span>
                    </div>
                    <div style="height:6px;border-radius:4px;background:#e8e7f2;width:100%">
                      <div style="width:${pct}%;height:100%;border-radius:4px;background:#ff6b4a"></div>
                    </div>
                  </button>
                `;
              }).join('') : '<div style="color:var(--mut);font-size:13px;padding:12px 0">No active departments found.</div>'}
            </div>
          </section>

          <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:16px">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
              <h2 style="margin:0;font-size:17px;font-weight:700;flex:1">${esc(activeDept ? activeDept.name : 'Department')} &middot; faculty (${filtered.length})</h2>
              <span class="lk"><i style="background:#dfddf3"></i>Working</span>
              <span class="lk"><i style="background:#fef3c7;box-shadow:inset 0 -3px 0 #d97706;border:1px solid #fde68a"></i>On Leave</span>
              <span class="lk"><i style="background:#fff;box-shadow:inset 0 -3px 0 #ff6b4a;border:1px solid #dedcf0"></i>Sub / Edited</span>
              <input type="search" id="mxm-faculty-search" class="fv" style="max-width:220px;height:34px" placeholder="Search faculty or class…" value="${esc(S.facultySearch || '')}">
            </div>
            <div class="mt-class-cards">
              ${filtered.length ? filtered.map(f => {
                const isSel = String(f._id) === String(S.activeFacultyId);
                const labelName = f.displayName || f.name || 'Faculty';
                return `
                  <div class="mt-class-card ${isSel ? 'sel' : ''}" data-mxm-open-faculty="${esc(f._id)}" role="button" tabindex="0">
                    <div style="flex:1;line-height:1.4;min-width:0">
                      <b style="font-size:18px;letter-spacing:-.01em;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(labelName)}</b>
                      <div style="font-size:12px;color:var(--mut);margin-top:2px">${esc(f.designation || 'Faculty')}${f.classesList?.length ? ` &middot; ${f.classesList.length} class${f.classesList.length === 1 ? '' : 'es'}` : ''}</div>
                      <div style="font-size:12px;margin-top:10px;white-space:nowrap">
                        <b style="color:var(--ink)">${Number(f.weeklySlots || 0)}</b>p/wk &middot;
                        <b style="color:${f.subsCount ? '#b3361b' : 'var(--ink)'}">${Number(f.subsCount || 0)}</b> sub${f.subsCount === 1 ? '' : 's'} &middot;
                        <b style="color:${f.leaveDaysCount ? '#b45309' : 'var(--ink)'}">${Number(f.leaveDaysCount || 0)}</b> leave${f.leaveDaysCount === 1 ? '' : 's'}
                      </div>
                      <div style="margin-top:10px">
                        <span style="font-size:12.5px;color:var(--gK);font-weight:700">Open ${esc(monthNameOnly)} ${svgIcon('chevR', 13)}</span>
                      </div>
                    </div>
                    ${renderMiniHeatmap(f.heatmap || [])}
                  </div>
                `;
              }).join('') : '<div style="color:var(--mut);font-size:13px;padding:12px 0">No matching faculty members in this department.</div>'}
            </div>
          </section>
        </div>
      </div>
    `;
  }

  function renderFacultyMonth() {
    const m = S.facultyMonthData;
    if (!m) return renderSkeleton();
    const k = m.kpis || {};
    const days = m.days || [];
    const fi = m.facultyInfo || {};
    const facName = fi.displayName || fi.name || 'Faculty';
    const monthLabel = formatMonthLabel(S.month);
    const selDay = days.find(d => d.date === S.selectedDate) || days.find(d => d.date === m.today) || days[0];
    if (selDay && !S.selectedDate) S.selectedDate = selDay.date;

    const firstDow = days.length ? new Date(`${days[0].date}T00:00:00Z`).getUTCDay() : 1;
    const offset = firstDow === 0 ? 6 : firstDow - 1;
    const leadBlanks = Array.from({ length: offset }, () => '<div></div>').join('');
    const slots = selDay ? (selDay.slots || []) : [];

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <section class="mt-hero">
          <div class="mt-hero-left">
            <div class="mt-hero-eyebrow">
              <button type="button" class="crumb-btn" data-mxm-go="faculty-picker">Faculty Cards</button>
              <span>&rsaquo;</span>
              <span>${esc(m.department?.name || fi.deptCode || 'Department')}</span>
              <span>&rsaquo;</span>
              <span style="color:#fff;font-weight:600">${esc(facName)}</span>
            </div>
            <h1 class="mt-hero-title">${esc(facName)}</h1>
            <p class="mt-hero-sub">${esc(monthLabel)} &middot; ${esc(fi.designation || 'Faculty')}${fi.deptCode ? ` &middot; ${esc(fi.deptCode)}` : ''}</p>
          </div>
          <div class="mt-hero-kpis">
            <div class="gl"><strong>${Number(k.workingCount || 0)}</strong><span>Working</span></div>
            <div class="gl"><strong>${Number(k.totalTeachingSlots || 0)}</strong><span>Periods</span></div>
            <div class="gl coral"><strong>${Number(k.subsCount || 0)}</strong><span>Subs</span></div>
            <div class="gl" style="border-color:rgba(253,230,138,.45)"><strong>${Number(k.teacherLeaveDays || 0)}</strong><span>On Leave</span></div>
            <div class="gl"><strong>${Number(k.examCount || 0)}</strong><span>Exam</span></div>
          </div>
          ${renderHeroWave()}
        </section>

        <div class="mt-month-layout">
          <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:180px;flex-wrap:wrap">
                <h2 style="margin:0;font-size:19px;font-weight:700">${esc(monthLabel)}</h2>
                <span class="tag" style="background:#dcfce7;color:#166534;font-size:11px">Production</span>
              </div>
              <button type="button" class="ib" data-mxm-shift-month="-1" aria-label="Previous month">${svgIcon('chevL', 16)}</button>
              <button type="button" class="ib" data-mxm-shift-month="1" aria-label="Next month">${svgIcon('chevR', 16)}</button>
              <button type="button" class="btn sm lt" data-mxm-go-today="1">Today</button>
              <div class="sg tt-hub-pills has-glider" style="width:200px">
                <span class="tt-hub-pill-glider" aria-hidden="true"></span>
                <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-fscreen="faculty-month">Month</button>
                <button type="button" class="tt-hub-filter-btn" data-mxm-fscreen="faculty-week">Week</button>
                <button type="button" class="tt-hub-filter-btn" data-mxm-fscreen="faculty-day">Day</button>
              </div>
            </div>

            <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center">
              <span class="lk"><i style="background:#eeedf8;border:1px solid #d3d0ee"></i>Working</span>
              <span class="lk"><i style="background:#fffbeb;box-shadow:inset 0 -3px 0 #d97706;border:1px solid #fde68a"></i>Faculty Leave</span>
              <span class="lk"><i style="background:#ffe8e2;box-shadow:inset 0 -3px 0 #ff6b4a;border:1px solid #ffd0c4"></i>Substitution</span>
              <span class="lk"><i style="background:#1d1b3a"></i>Exam</span>
              <span class="lk"><i style="background:repeating-linear-gradient(135deg,#f1f0f7 0 4px,#fbfbfe 4px 8px);border:1px solid #dedce9"></i>Holiday</span>
            </div>

            <div class="mt-cal-grid">
              <div class="mt-cal-wd">Mon</div>
              <div class="mt-cal-wd">Tue</div>
              <div class="mt-cal-wd">Wed</div>
              <div class="mt-cal-wd">Thu</div>
              <div class="mt-cal-wd">Fri</div>
              <div class="mt-cal-wd wknd">Sat</div>
              <div class="mt-cal-wd wknd">Sun</div>
              ${leadBlanks}
              ${days.map((d, idx) => {
                const dayNum = Number(d.date.slice(8, 10));
                const cls = ['dy'];
                if (d.dayType === 'leave') cls.push('l');
                else if (d.dayType === 'exam') cls.push('x');
                else if (d.dayType === 'half') cls.push('h');
                if (d.teacherOnLeave) cls.push('lv');
                else if (d.editCount > 0 || d.subCount > 0) cls.push('ed');
                if (d.date === S.selectedDate) cls.push('sel');
                if (d.date === m.today) cls.push('td');

                const topLbl = d.teacherOnLeave ? 'ON LEAVE' : (d.dayType === 'leave' ? 'HOLIDAY' : (d.dayType === 'exam' ? 'EXAM' : (d.dayType === 'half' ? 'HALF DAY' : 'WORKING')));
                const subTxt = d.dayType === 'leave'
                  ? (d.holidayReason || 'Holiday')
                  : `${d.slots ? d.slots.length : 0} class${(d.slots && d.slots.length === 1) ? '' : 'es'}`;
                const badges = [];
                if (d.teacherOnLeave) badges.push(`<span class="lv-pill">${esc(d.leaveSlot || 'Leave')}</span>`);
                if (d.subCount > 0) badges.push(`<span class="sub-pill">${d.subCount} sub${d.subCount > 1 ? 's' : ''}</span>`);
                else if (d.cancelledCount > 0) badges.push(`<span class="sub-pill">${d.cancelledCount} cancel</span>`);
                return `
                  <button type="button" class="${cls.join(' ')}" style="--i:${idx}" data-mxm-fselect-day="${esc(d.date)}">
                    <span class="dn">${dayNum}</span>
                    <span class="dl">${topLbl}</span>
                    <span style="font-size:11px;opacity:0.85">${esc(subTxt)}</span>
                    ${badges.length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:auto">${badges.join('')}</div>` : ''}
                  </button>
                `;
              }).join('')}
            </div>
          </section>

          <aside class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
              <div>
                <div style="font-size:10.5px;font-weight:700;letter-spacing:0.08em;color:var(--mut)">SELECTED DAY</div>
                <h3 style="margin:2px 0 0;font-size:20px;font-weight:700">${esc(selDay ? formatPrettyDate(selDay.date) : '')}</h3>
              </div>
              ${selDay?.teacherOnLeave ? '<span class="tag" style="background:#fef3c7;color:#b45309">On Leave</span>' : (selDay ? `<span class="tag lav">${esc(selDay.dayType)}</span>` : '')}
            </div>

            ${selDay?.teacherOnLeave ? `
              <div style="padding:10px 12px;border-radius:12px;background:#fffbeb;border:1px solid #fde68a;font-size:12px;color:#92400e">
                <b>Approved Leave (${esc(selDay.leaveInfo?.slot || selDay.leaveSlot || 'Full Day')})</b>
                ${selDay.leaveInfo?.leaveType ? ` &middot; ${esc(selDay.leaveInfo.leaveType)}` : ''}
                ${selDay.leaveInfo?.reason ? `<div style="margin-top:3px;opacity:0.85">${esc(selDay.leaveInfo.reason)}</div>` : ''}
              </div>
            ` : ''}

            <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto">
              ${selDay && selDay.dayType === 'leave'
                ? `<div class="cl l" style="min-height:84px"><b>${esc(selDay.holidayReason || 'Holiday')}</b><span>No classes on this day</span></div>`
                : (slots.length ? slots.map(sl => {
                    const isSubIn = sl.state === 'sub_in';
                    const isSubOut = sl.state === 'sub_out';
                    const isCancel = sl.status === 'cancelled';
                    const isLv = sl.status === 'leave';
                    const rowBg = isCancel
                      ? 'background:repeating-linear-gradient(135deg,#fff0eb 0 6px,#fff 6px 12px);border:1.5px dashed #ff6b4a;'
                      : isLv
                        ? 'background:#fffbeb;border:1px solid #fde68a;box-shadow:inset 4px 0 0 #d97706;'
                        : (isSubIn || isSubOut)
                          ? 'background:#fff5f2;border:1px solid #ffd0c4;box-shadow:inset 4px 0 0 #ff6b4a;'
                          : 'background:#f6f5fb;border:1px solid var(--line);';
                    const badge = isSubIn
                      ? '<span class="tag dark">Sub In</span>'
                      : isSubOut
                        ? '<span class="tag peach">Sub Out</span>'
                        : isLv
                          ? '<span class="tag" style="background:#fef3c7;color:#b45309">Leave</span>'
                          : isCancel
                            ? '<span class="tag peach">Cancelled</span>'
                            : '';
                    return `
                      <div style="border-radius:14px;padding:10px 12px;display:flex;align-items:center;gap:10px;${rowBg}">
                        <span class="mono" style="font-size:11.5px;opacity:0.75;width:44px;flex:none">${esc(sl.start || `P${sl.period}`)}</span>
                        <div style="flex:1;min-width:0">
                          <b style="font-size:13px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(sl.subject)}</b>
                          <div style="font-size:11.5px;opacity:0.85">${esc(sl.className || '')} &middot; ${esc(sl.hall || 'TBA')}</div>
                          ${sl.note ? `<div style="font-size:11px;color:#b45309;margin-top:2px">${esc(sl.note)}</div>` : ''}
                        </div>
                        ${badge}
                      </div>
                    `;
                  }).join('') : '<div style="font-size:12.5px;color:var(--mut);padding:12px 0">No teaching periods scheduled on this day.</div>')
              }
            </div>

            <div style="display:flex;gap:10px;margin-top:auto">
              <button type="button" class="btn pri" style="flex:1" data-mxm-fopen-day-date="${esc(selDay ? selDay.date : '')}">${svgIcon('eye', 15)} Open day</button>
              <button type="button" class="btn lt" data-mxm-fscreen="faculty-week">Open week</button>
            </div>
          </aside>
        </div>
      </div>
    `;
  }

  function renderFacultyWeek() {
    const w = S.facultyWeekData;
    if (!w) return renderSkeleton();
    const days = w.days || [];
    const fi = w.facultyInfo || {};
    const facName = fi.displayName || fi.name || 'Faculty';
    const first = days[0]?.date || w.weekDates?.[0] || S.selectedDate;
    const last = days[days.length - 1]?.date || w.weekDates?.[5] || first;
    const rangeLabel = `${Number(first.slice(8, 10))} – ${Number(last.slice(8, 10))} ${formatMonthLabel(first.slice(0, 7))}`;
    const maxP = 9;

    const colorMap = new Map();
    let ci = 0;
    days.forEach(d => (d.slots || []).forEach(sl => {
      const k = mxmBaseSubjectKey(sl.subject);
      if (k && !colorMap.has(k)) colorMap.set(k, ci++);
    }));

    const pHeaders = Array.from({ length: maxP }, (_, idx) => {
      const p = idx + 1;
      const dt = DEFAULT_PERIOD_TIMES[idx] || ['', ''];
      return `<div class="ph" style="grid-column:${p + 1};grid-row:1;"><b>Period ${p}</b><span>${esc(mxmFormat12h(dt[0]))} &ndash; ${esc(mxmFormat12h(dt[1]))}</span></div>`;
    }).join('');

    const dayRows = days.map((d, dIdx) => {
      const gridRow = dIdx + 2;
      const dayNum = Number(d.date.slice(8, 10));
      const dowLabel = DAY_SHORT[new Date(`${d.date}T00:00:00Z`).getUTCDay()];
      const statusTag = d.teacherOnLeave
        ? `<span class="tag" style="background:#fef3c7;color:#b45309">On Leave</span>`
        : (d.dayType === 'leave' ? `<span class="tag peach">Holiday</span>`
          : (d.subCount ? `<span class="tag dark">${d.subCount} sub</span>` : `<span class="tag lav">${(d.slots || []).length} cls</span>`));
      const dayHead = `<button type="button" class="dd" style="grid-column:1;grid-row:${gridRow};" data-mxm-fopen-day-date="${esc(d.date)}"><b>${dayNum} ${esc(dowLabel)}</b>${statusTag}</button>`;
      if (d.dayType === 'leave') {
        return dayHead + `<div class="cl l" style="grid-column:2/${maxP + 2};grid-row:${gridRow};flex-direction:row;align-items:center;justify-content:center;gap:8px;"><b>${esc(d.holidayReason || 'Holiday')}</b></div>`;
      }
      const covered = new Set();
      let cells = '';
      for (let p = 1; p <= maxP; p++) {
        if (covered.has(p)) continue;
        const sl = (d.slots || []).find(s => Number(s.period) === p);
        if (!sl) {
          cells += `<div class="cl f" style="grid-column:${p + 1};grid-row:${gridRow};justify-content:center;">&mdash;</div>`;
          continue;
        }
        const span = Math.min(Math.max(1, Number(sl.span || 1)), maxP - p + 1);
        for (let k = p; k < p + span; k++) covered.add(k);
        const sCol = p + 1;
        const eCol = sCol + span;
        const bk = mxmBaseSubjectKey(sl.subject);
        const pal = MXM_WM_PALETTE[(colorMap.get(bk) || 0) % MXM_WM_PALETTE.length];
        if (sl.status === 'cancelled') {
          cells += `<div class="cl c" style="grid-column:${sCol}/${eCol};grid-row:${gridRow};" ${slotTipAttr(sl.subject, d.date, p, span, defaultPeriodTime, sl.className, 'Cancelled for this date')}><b>${esc(sl.subject)}</b><span>${esc(sl.className)} &middot; Cancelled</span></div>`;
        } else {
          const extraTag = sl.state === 'sub_in'
            ? '<span class="sb">SUB IN</span>'
            : (sl.state === 'sub_out'
              ? '<span class="sb" style="background:#b45309">SUB OUT</span>'
              : (sl.status === 'leave' ? '<span class="sb" style="background:#d97706">LEAVE</span>' : ''));
          const tipState = { sub_in: 'Covering as a substitute', sub_out: 'Given to a substitute' }[sl.state] || (sl.status === 'leave' ? 'On leave' : '');
          cells += `
            <button type="button" class="cl t ${sl.isLab ? 'lab' : ''}" data-mxm-fopen-day-date="${esc(d.date)}" ${slotTipAttr(sl.subject, d.date, p, span, defaultPeriodTime, [sl.className, sl.hall || 'No hall'].filter(Boolean).join(' · '), tipState)} style="grid-column:${sCol}/${eCol};grid-row:${gridRow};--t:${sl.status === 'leave' ? '#fffbeb' : pal.t};--b:${sl.status === 'leave' ? '#d97706' : pal.b};text-align:left">
              <div class="cd">${esc(sl.subject)}${extraTag}</div>
              <div class="tc">${esc(sl.className || '')}</div>
              <div class="hl">${esc(sl.hall || 'TBA')}</div>
            </button>
          `;
        }
      }
      return dayHead + cells;
    }).join('');

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <div class="mt-compact-top">
          <div style="flex:1;min-width:240px">
            <div style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--mut)">
              <button type="button" data-mxm-go="faculty-picker">Faculty Cards</button>
              <span>&rsaquo;</span>
              <button type="button" data-mxm-fscreen="faculty-month">${esc(facName)}</button>
            </div>
            <h1 style="margin:2px 0 0;font-size:24px;font-weight:700">${esc(facName)} &middot; ${esc(rangeLabel)}</h1>
          </div>
          <div class="sg tt-hub-pills has-glider" style="width:200px">
            <span class="tt-hub-pill-glider" aria-hidden="true"></span>
            <button type="button" class="tt-hub-filter-btn" data-mxm-fscreen="faculty-month">Month</button>
            <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-fscreen="faculty-week">Week</button>
            <button type="button" class="tt-hub-filter-btn" data-mxm-fscreen="faculty-day">Day</button>
          </div>
          <button type="button" class="ib" data-mxm-shift-week="-7" aria-label="Previous week">${svgIcon('chevL', 16)}</button>
          <button type="button" class="ib" data-mxm-shift-week="7" aria-label="Next week">${svgIcon('chevR', 16)}</button>
        </div>
        <section class="card" style="padding:18px 20px;overflow-x:auto">
          <div class="mt-week-grid" style="--mxm-pcols:${maxP};--mxm-days:${Math.max(1, days.length)}">
            <div class="mt-week-corner" style="grid-column:1;grid-row:1;"><b>Day /<br>Period</b></div>
            ${pHeaders}
            ${dayRows}
          </div>
        </section>
      </div>
    `;
  }

  function renderFacultyDay() {
    const resp = S.facultyDayData;
    if (!resp || !resp.day) return renderSkeleton();
    const day = resp.day;
    const fi = resp.facultyInfo || {};
    const facName = fi.displayName || fi.name || 'Faculty';
    const slots = day.slots || [];

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <div class="mt-compact-top">
          <div style="flex:1;min-width:240px">
            <div style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--mut)">
              <button type="button" data-mxm-go="faculty-picker">Faculty Cards</button>
              <span>&rsaquo;</span>
              <button type="button" data-mxm-fscreen="faculty-month">${esc(facName)}</button>
            </div>
            <h1 style="margin:2px 0 0;font-size:24px;font-weight:700">${esc(formatFullDateTitle(day.date))}</h1>
            <div style="font-size:12.5px;color:var(--mut);margin-top:2px">${esc(facName)} &middot; ${esc(fi.designation || 'Faculty')}</div>
          </div>
          <div class="sg tt-hub-pills has-glider" style="width:200px">
            <span class="tt-hub-pill-glider" aria-hidden="true"></span>
            <button type="button" class="tt-hub-filter-btn" data-mxm-fscreen="faculty-month">Month</button>
            <button type="button" class="tt-hub-filter-btn" data-mxm-fscreen="faculty-week">Week</button>
            <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-fscreen="faculty-day">Day</button>
          </div>
          <button type="button" class="ib" data-mxm-shift-day="-1" aria-label="Previous day">${svgIcon('chevL', 16)}</button>
          <button type="button" class="ib" data-mxm-shift-day="1" aria-label="Next day">${svgIcon('chevR', 16)}</button>
        </div>

        <section class="card" style="padding:22px 24px;display:flex;flex-direction:column;gap:12px">
          ${day.teacherOnLeave ? `
            <div style="padding:12px 14px;border-radius:12px;background:#fffbeb;border:1px solid #fde68a;color:#92400e;font-size:13px">
              <b>Approved Teacher Leave (${esc(day.leaveInfo?.slot || day.leaveSlot || 'Full Day')})</b>
              ${day.leaveInfo?.leaveType ? ` &middot; ${esc(day.leaveInfo.leaveType)}` : ''}
              ${day.leaveInfo?.reason ? ` &mdash; ${esc(day.leaveInfo.reason)}` : ''}
            </div>
          ` : ''}
          ${day.dayType === 'leave'
            ? `<div class="mt-day-slot" style="background:repeating-linear-gradient(135deg,#f1f0f7 0 8px,#fbfbfe 8px 16px)"><div><b>${esc(day.holidayReason || 'Holiday')}</b><div style="font-size:12.5px;color:var(--mut)">No classes scheduled</div></div></div>`
            : (slots.length ? slots.map(sl => {
                const cls = ['mt-day-slot'];
                if (sl.status === 'cancelled') cls.push('cancelled');
                else if (sl.status === 'exam') cls.push('exam');
                else if (sl.state === 'sub_in' || sl.state === 'sub_out' || sl.status === 'leave') cls.push('edited');
                return `
                  <div class="mt-day-row">
                    <div class="mt-day-time mono">
                      <b style="color:var(--ink)">${esc(mxmFormat12h(sl.start) || `P${sl.period}`)}</b>
                      <span>${esc(mxmFormat12h(sl.end) || '')}</span>
                    </div>
                    <div class="${cls.join(' ')}">
                      <div style="flex:1;min-width:0">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                          <span class="mono" style="font-size:11.5px;opacity:0.7">P${Number(sl.period)}${sl.span > 1 ? `–P${Number(sl.period) + sl.span - 1}` : ''}</span>
                          <b style="font-size:15px">${esc(sl.subject)}</b>
                          ${sl.state === 'sub_in' ? '<span class="tag dark">Substitute In</span>' : ''}
                          ${sl.state === 'sub_out' ? '<span class="tag peach">Substituted Out</span>' : ''}
                          ${sl.status === 'leave' ? '<span class="tag" style="background:#fef3c7;color:#b45309">On Leave</span>' : ''}
                          ${sl.status === 'cancelled' ? '<span class="tag peach">Cancelled</span>' : ''}
                        </div>
                        <div style="font-size:12.5px;margin-top:3px;opacity:0.85">
                          ${esc(sl.className || '')}${sl.hall ? ` &middot; ${esc(sl.hall)}` : ''}${sl.timingSetCode ? ` &middot; ${esc(sl.timingSetCode.replace('_', ' '))}` : ''}
                        </div>
                        ${sl.note ? `<div style="font-size:12px;color:#b45309;margin-top:4px">${esc(sl.note)}</div>` : ''}
                      </div>
                    </div>
                  </div>
                `;
              }).join('') : '<div style="padding:24px;text-align:center;color:var(--mut)">No teaching periods scheduled on this day.</div>')
          }
        </section>
      </div>
    `;
  }

  function renderFacultyRadar() {
    const ov = S.overview || {};
    const depts = ov.departments || [];
    const facultyAll = ov.facultyCards || [];
    const activeDept = depts.find(d => String(d._id) === String(S.activeDeptId)) || depts[0] || null;
    const deptFaculty = activeDept
      ? facultyAll.filter(f => String(f.deptId || '') === String(activeDept._id))
      : facultyAll;
    const radarRows = deptFaculty
      .filter(f => (f.leaveDaysCount || 0) > 0 || (f.subsCount || 0) > 0 || (f.editedDaysCount || 0) > 0)
      .sort((a, b) => (b.leaveDaysCount + b.subsCount) - (a.leaveDaysCount + a.subsCount));
    const displayRows = radarRows.length ? radarRows : deptFaculty;
    const dates = (displayRows[0]?.heatmap || []).map(h => h.date);
    const monthLabel = formatMonthLabel(S.month);
    const totalLeaves = deptFaculty.reduce((s, f) => s + Number(f.leaveDaysCount || 0), 0);
    const totalSubs = deptFaculty.reduce((s, f) => s + Number(f.subsCount || 0), 0);

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:16px">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <div style="flex:1;min-width:220px">
              <h2 style="margin:0;font-size:18px;font-weight:700">${esc(activeDept ? activeDept.name : 'Department')} &middot; Sub &amp; Leave Radar (${esc(monthLabel)})</h2>
              <div style="font-size:12.5px;color:var(--mut);margin-top:2px">
                ${totalLeaves} approved leave day(s) &middot; ${totalSubs} substitution(s) across ${deptFaculty.length} faculty
              </div>
            </div>
            <button type="button" class="ib" data-mxm-shift-month="-1" aria-label="Previous month">${svgIcon('chevL', 16)}</button>
            <button type="button" class="ib" data-mxm-shift-month="1" aria-label="Next month">${svgIcon('chevR', 16)}</button>
            <button type="button" class="btn sm lt" data-mxm-go-today="1">Today</button>
          </div>
          <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center">
            <span class="lk"><i style="background:#fef3c7;box-shadow:inset 0 -3px 0 #d97706;border:1px solid #fde68a"></i>Faculty on Leave</span>
            <span class="lk"><i style="background:#ffe8e2;box-shadow:inset 0 -3px 0 #ff6b4a;border:1px solid #ffd0c4"></i>Substitution / Edit</span>
            <span class="lk"><i style="background:#eeedf8;border:1px solid #d3d0ee"></i>Regular</span>
          </div>
          ${dates.length ? `
            <div class="mt-board-table-wrap">
              <table class="mt-board-table">
                <thead>
                  <tr>
                    <th style="min-width:190px;text-align:left">Faculty</th>
                    ${dates.map(ds => {
                      const dow = DAY_SHORT[new Date(`${ds}T00:00:00Z`).getUTCDay()];
                      return `<th><div>${Number(ds.slice(8, 10))}</div><div style="font-size:9.5px;opacity:0.7">${esc(dow.slice(0, 2))}</div></th>`;
                    }).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${displayRows.map(f => `
                    <tr>
                      <td style="text-align:left;font-weight:600;white-space:nowrap">
                        <button type="button" data-mxm-open-faculty="${esc(f._id)}" style="font-weight:700;color:var(--ink);text-align:left">${esc(f.displayName || f.name)}</button>
                        <div style="font-size:11px;color:var(--mut)">${Number(f.leaveDaysCount || 0)} leave &middot; ${Number(f.subsCount || 0)} sub</div>
                      </td>
                      ${(f.heatmap || []).map(cell => {
                        const cls = ['mt-board-sq'];
                        if (cell.type === 'leave') cls.push('l');
                        else if (cell.type === 'exam') cls.push('x');
                        else if (cell.type === 'half') cls.push('h');
                        if (cell.onLeave) cls.push('att');
                        else if (cell.hasSub || cell.edited) cls.push('ed');
                        const tip = `${f.displayName || f.name} · ${cell.date}${cell.onLeave ? ' (On Leave)' : (cell.hasSub ? ' (Substitution)' : '')}`;
                        return `<td><button type="button" class="${cls.join(' ')}" data-tip="${esc(tip)}" data-mxm-radar-fac="${esc(f._id)}" data-mxm-radar-date="${esc(cell.date)}" style="${cell.onLeave ? 'background:#fef3c7;border-color:#d97706;color:#b45309;' : ''}"></button></td>`;
                      }).join('')}
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : '<div style="color:var(--mut);font-size:13px;padding:16px 0">No calendar data for this month.</div>'}
        </section>
      </div>
    `;
  }

  function renderRoomPicker() {
    const ov = S.overview || {};
    const rooms = ov.roomCards || [];
    const monthLabel = formatMonthLabel(S.month);
    const monthNameOnly = monthLabel.split(' ')[0] || 'Month';
    const q = String(S.roomSearch || '').trim().toLowerCase();
    const tFilter = S.roomTypeFilter || 'ALL';

    const filtered = rooms.filter(r => {
      const isLab = String(r.type || '').toLowerCase().includes('lab') || String(r.hallNo || '').toLowerCase().includes('lab');
      if (tFilter === 'LAB' && !isLab) return false;
      if (tFilter === 'HALL' && isLab) return false;
      if (!q) return true;
      return String(r.hallNo || '').toLowerCase().includes(q)
        || String(r.name || '').toLowerCase().includes(q)
        || (r.classesList || []).some(c => String(c).toLowerCase().includes(q));
    });

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:16px">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <h2 style="margin:0;font-size:18px;font-weight:700;flex:1">Room Utilization Cards (${filtered.length})</h2>
            <div class="sg" style="width:240px">
              <button type="button" class="${tFilter === 'ALL' ? 'on' : ''}" data-mxm-room-type="ALL">All</button>
              <button type="button" class="${tFilter === 'HALL' ? 'on' : ''}" data-mxm-room-type="HALL">Halls</button>
              <button type="button" class="${tFilter === 'LAB' ? 'on' : ''}" data-mxm-room-type="LAB">Labs</button>
            </div>
            <input type="search" id="mxm-room-search" class="fv" style="max-width:220px;height:34px" placeholder="Search room or class…" value="${esc(S.roomSearch || '')}">
          </div>
          <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center">
            <span class="lk"><i style="background:#dfddf3"></i>Regular</span>
            <span class="lk"><i style="background:#1d1b3a"></i>Exam Hall</span>
            <span class="lk"><i style="background:#fff;box-shadow:inset 0 -3px 0 #ff6b4a;border:1px solid #dedcf0"></i>Hall Change</span>
            <span class="lk"><i style="background:#e7e6f1"></i>Holiday</span>
          </div>
          <div class="mt-class-cards">
            ${filtered.length ? filtered.map(r => {
              const isSel = String(r._id) === String(S.activeRoomId);
              return `
                <div class="mt-class-card ${isSel ? 'sel' : ''}" data-mxm-open-room="${esc(r._id)}" role="button" tabindex="0">
                  <div style="flex:1;line-height:1.4;min-width:0">
                    <b style="font-size:20px;letter-spacing:-.01em;display:block">${esc(r.hallNo)}</b>
                    <div style="font-size:12px;color:var(--mut)">${esc(r.type)} &middot; ${Number(r.capacity || 60)} seats</div>
                    <div style="font-size:12px;margin-top:10px;white-space:nowrap">
                      <b style="color:var(--ink)">${Number(r.weeklySlots || 0)}</b>p/wk &middot;
                      <b style="color:${r.examDaysCount ? '#1d1b3a' : 'var(--ink)'}">${Number(r.examDaysCount || 0)}</b> exam &middot;
                      <b style="color:${r.hallChangesCount ? '#b3361b' : 'var(--ink)'}">${Number(r.hallChangesCount || 0)}</b> move${r.hallChangesCount === 1 ? '' : 's'}
                    </div>
                    <div style="margin-top:10px">
                      <span style="font-size:12.5px;color:var(--gK);font-weight:700">Open ${esc(monthNameOnly)} ${svgIcon('chevR', 13)}</span>
                    </div>
                  </div>
                  ${renderMiniHeatmap(r.heatmap || [])}
                </div>
              `;
            }).join('') : '<div style="color:var(--mut);font-size:13px;padding:12px 0">No matching rooms found.</div>'}
          </div>
        </section>
      </div>
    `;
  }

  function renderRoomMonth() {
    const m = S.roomMonthData;
    if (!m) return renderSkeleton();
    const k = m.kpis || {};
    const days = m.days || [];
    const ri = m.roomInfo || {};
    const roomName = ri.hallNo || ri.name || 'Room';
    const monthLabel = formatMonthLabel(S.month);
    const selDay = days.find(d => d.date === S.selectedDate) || days.find(d => d.date === m.today) || days[0];
    if (selDay && !S.selectedDate) S.selectedDate = selDay.date;

    const firstDow = days.length ? new Date(`${days[0].date}T00:00:00Z`).getUTCDay() : 1;
    const offset = firstDow === 0 ? 6 : firstDow - 1;
    const leadBlanks = Array.from({ length: offset }, () => '<div></div>').join('');
    const slots = selDay ? (selDay.slots || []) : [];

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <section class="mt-hero">
          <div class="mt-hero-left">
            <div class="mt-hero-eyebrow">
              <button type="button" class="crumb-btn" data-mxm-go="room-picker">Rooms</button>
              <span>&rsaquo;</span>
              <span style="color:#fff;font-weight:600">${esc(roomName)}</span>
            </div>
            <h1 class="mt-hero-title">${esc(roomName)}</h1>
            <p class="mt-hero-sub">${esc(monthLabel)} &middot; ${esc(ri.type || 'Lecture Hall')} &middot; ${Number(ri.capacity || 60)} seats</p>
          </div>
          <div class="mt-hero-kpis">
            <div class="gl"><strong>${Number(k.workingCount || 0)}</strong><span>Working</span></div>
            <div class="gl"><strong>${Number(k.totalOccupied || 0)}</strong><span>Occupied</span></div>
            <div class="gl"><strong>${Number(k.examCount || 0)}</strong><span>Exam Days</span></div>
            <div class="gl coral"><strong>${Number(k.hallChanges || 0)}</strong><span>Hall Moves</span></div>
          </div>
          ${renderHeroWave()}
        </section>

        <div class="mt-month-layout">
          <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2 style="margin:0;font-size:19px;font-weight:700;flex:1">${esc(monthLabel)}</h2>
              <button type="button" class="ib" data-mxm-shift-month="-1" aria-label="Previous month">${svgIcon('chevL', 16)}</button>
              <button type="button" class="ib" data-mxm-shift-month="1" aria-label="Next month">${svgIcon('chevR', 16)}</button>
              <button type="button" class="btn sm lt" data-mxm-go-today="1">Today</button>
              <div class="sg tt-hub-pills has-glider" style="width:200px">
                <span class="tt-hub-pill-glider" aria-hidden="true"></span>
                <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-rscreen="room-month">Month</button>
                <button type="button" class="tt-hub-filter-btn" data-mxm-rscreen="room-week">Week</button>
                <button type="button" class="tt-hub-filter-btn" data-mxm-rscreen="room-day">Day</button>
              </div>
            </div>
            <div class="mt-cal-grid">
              <div class="mt-cal-wd">Mon</div>
              <div class="mt-cal-wd">Tue</div>
              <div class="mt-cal-wd">Wed</div>
              <div class="mt-cal-wd">Thu</div>
              <div class="mt-cal-wd">Fri</div>
              <div class="mt-cal-wd wknd">Sat</div>
              <div class="mt-cal-wd wknd">Sun</div>
              ${leadBlanks}
              ${days.map((d, idx) => {
                const dayNum = Number(d.date.slice(8, 10));
                const cls = ['dy'];
                if (d.dayType === 'leave') cls.push('l');
                else if (d.dayType === 'exam') cls.push('x');
                else if (d.dayType === 'half') cls.push('h');
                if (d.hallChangeCount > 0) cls.push('ed');
                if (d.date === S.selectedDate) cls.push('sel');
                if (d.date === m.today) cls.push('td');
                const lbl = d.dayType === 'leave' ? 'HOLIDAY' : (d.dayType === 'exam' ? 'EXAM' : (d.dayType === 'half' ? 'HALF DAY' : 'ACTIVE'));
                const subTxt = d.dayType === 'leave' ? (d.holidayReason || 'Holiday') : `${d.occupiedPeriods || 0}/9 occupied`;
                return `
                  <button type="button" class="${cls.join(' ')}" style="--i:${idx}" data-mxm-rselect-day="${esc(d.date)}">
                    <span class="dn">${dayNum}</span>
                    <span class="dl">${lbl}</span>
                    <span style="font-size:11px;opacity:0.85">${esc(subTxt)}</span>
                    ${d.hallChangeCount > 0 ? `<span class="sub-pill">${d.hallChangeCount} move</span>` : ''}
                  </button>
                `;
              }).join('')}
            </div>
          </section>

          <aside class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
              <div>
                <div style="font-size:10.5px;font-weight:700;letter-spacing:0.08em;color:var(--mut)">SELECTED DAY</div>
                <h3 style="margin:2px 0 0;font-size:20px;font-weight:700">${esc(selDay ? formatPrettyDate(selDay.date) : '')}</h3>
              </div>
              ${selDay ? `<span class="tag lav">${selDay.occupiedPeriods || 0}/9 periods</span>` : ''}
            </div>
            ${selDay && selDay.freePeriods?.length ? `
              <div style="font-size:12px;color:var(--mut)">Free slots: <b style="color:var(--ink)">${selDay.freePeriods.map(p => `P${p}`).join(', ')}</b></div>
            ` : ''}
            <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto">
              ${selDay && selDay.dayType === 'leave'
                ? `<div class="cl l" style="min-height:84px"><b>${esc(selDay.holidayReason || 'Holiday')}</b><span>Room unscheduled</span></div>`
                : (slots.length ? slots.map(sl => `
                    <div style="border-radius:14px;padding:10px 12px;display:flex;align-items:center;gap:10px;${sl.state === 'exam' ? 'background:#1d1b3a;color:#fff;' : (sl.state === 'hall_moved' ? 'background:#fff5f2;border:1px solid #ffd0c4;' : 'background:#f6f5fb;border:1px solid var(--line);')}">
                      <span class="mono" style="font-size:11.5px;opacity:0.75;width:44px;flex:none">${esc(sl.start || `P${sl.period}`)}</span>
                      <div style="flex:1;min-width:0">
                        <b style="font-size:13px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(sl.subject)}</b>
                        <div style="font-size:11.5px;opacity:0.85">${esc(sl.className || '')}${sl.teacher ? ` &middot; ${esc(sl.teacher)}` : ''}</div>
                        ${sl.note ? `<div style="font-size:11px;color:#b3361b;margin-top:2px">${esc(sl.note)}</div>` : ''}
                      </div>
                    </div>
                  `).join('') : '<div style="font-size:12.5px;color:var(--mut);padding:12px 0">Room is completely free on this day.</div>')
              }
            </div>
            <div style="display:flex;gap:10px;margin-top:auto">
              <button type="button" class="btn pri" style="flex:1" data-mxm-ropen-day-date="${esc(selDay ? selDay.date : '')}">${svgIcon('eye', 15)} Open day</button>
              <button type="button" class="btn lt" data-mxm-rscreen="room-week">Open week</button>
            </div>
          </aside>
        </div>
      </div>
    `;
  }

  function renderRoomWeek() {
    const w = S.roomWeekData;
    if (!w) return renderSkeleton();
    const days = w.days || [];
    const ri = w.roomInfo || {};
    const roomName = ri.hallNo || ri.name || 'Room';
    const first = days[0]?.date || w.weekDates?.[0] || S.selectedDate;
    const last = days[days.length - 1]?.date || w.weekDates?.[5] || first;
    const rangeLabel = `${Number(first.slice(8, 10))} – ${Number(last.slice(8, 10))} ${formatMonthLabel(first.slice(0, 7))}`;
    const maxP = 9;
    const colorMap = new Map();
    let ci = 0;
    days.forEach(d => (d.slots || []).forEach(sl => {
      const k = mxmBaseSubjectKey(sl.subject);
      if (k && !colorMap.has(k)) colorMap.set(k, ci++);
    }));
    const pHeaders = Array.from({ length: maxP }, (_, idx) => {
      const p = idx + 1;
      const dt = DEFAULT_PERIOD_TIMES[idx] || ['', ''];
      return `<div class="ph" style="grid-column:${p + 1};grid-row:1;"><b>Period ${p}</b><span>${esc(mxmFormat12h(dt[0]))} &ndash; ${esc(mxmFormat12h(dt[1]))}</span></div>`;
    }).join('');
    const dayRows = days.map((d, dIdx) => {
      const gridRow = dIdx + 2;
      const dayNum = Number(d.date.slice(8, 10));
      const dowLabel = DAY_SHORT[new Date(`${d.date}T00:00:00Z`).getUTCDay()];
      const statusTag = d.dayType === 'leave'
        ? `<span class="tag peach">Holiday</span>`
        : `<span class="tag lav">${d.occupiedPeriods || 0}/9 used</span>`;
      const dayHead = `<button type="button" class="dd" style="grid-column:1;grid-row:${gridRow};" data-mxm-ropen-day-date="${esc(d.date)}"><b>${dayNum} ${esc(dowLabel)}</b>${statusTag}</button>`;
      if (d.dayType === 'leave') {
        return dayHead + `<div class="cl l" style="grid-column:2/${maxP + 2};grid-row:${gridRow};flex-direction:row;align-items:center;justify-content:center"><b>${esc(d.holidayReason || 'Holiday')}</b></div>`;
      }
      const covered = new Set();
      let cells = '';
      for (let p = 1; p <= maxP; p++) {
        if (covered.has(p)) continue;
        const sl = (d.slots || []).find(s => Number(s.period) === p);
        if (!sl) {
          cells += `<div class="cl f" style="grid-column:${p + 1};grid-row:${gridRow};justify-content:center">Free</div>`;
          continue;
        }
        const span = Math.min(Math.max(1, Number(sl.span || 1)), maxP - p + 1);
        for (let k = p; k < p + span; k++) covered.add(k);
        const pal = MXM_WM_PALETTE[(colorMap.get(mxmBaseSubjectKey(sl.subject)) || 0) % MXM_WM_PALETTE.length];
        if (sl.state === 'exam') {
          cells += `<div class="cl x" style="grid-column:${p + 1}/${p + 1 + span};grid-row:${gridRow}" ${slotTipAttr(sl.subject, d.date, p, span, defaultPeriodTime, sl.className, 'Exam')}><b>${esc(sl.subject)}</b><span>${esc(sl.className)}</span></div>`;
        } else {
          cells += `
            <button type="button" class="cl t ${sl.isLab ? 'lab' : ''}" data-mxm-ropen-day-date="${esc(d.date)}" ${slotTipAttr(sl.subject, d.date, p, span, defaultPeriodTime, [sl.className, sl.teacher || 'No teacher'].filter(Boolean).join(' · '))} style="grid-column:${p + 1}/${p + 1 + span};grid-row:${gridRow};--t:${pal.t};--b:${pal.b};text-align:left">
              <div class="cd">${esc(sl.subject)}</div>
              <div class="tc">${esc(sl.className || '')}</div>
              <div class="hl">${esc(sl.teacher || 'TBA')}</div>
            </button>
          `;
        }
      }
      return dayHead + cells;
    }).join('');
    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <div class="mt-compact-top">
          <div style="flex:1;min-width:240px">
            <div style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--mut)">
              <button type="button" data-mxm-go="room-picker">Rooms</button>
              <span>&rsaquo;</span>
              <button type="button" data-mxm-rscreen="room-month">${esc(roomName)}</button>
            </div>
            <h1 style="margin:2px 0 0;font-size:24px;font-weight:700">${esc(roomName)} &middot; ${esc(rangeLabel)}</h1>
          </div>
          <div class="sg tt-hub-pills has-glider" style="width:200px">
            <span class="tt-hub-pill-glider" aria-hidden="true"></span>
            <button type="button" class="tt-hub-filter-btn" data-mxm-rscreen="room-month">Month</button>
            <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-rscreen="room-week">Week</button>
            <button type="button" class="tt-hub-filter-btn" data-mxm-rscreen="room-day">Day</button>
          </div>
          <button type="button" class="ib" data-mxm-shift-week="-7" aria-label="Previous week">${svgIcon('chevL', 16)}</button>
          <button type="button" class="ib" data-mxm-shift-week="7" aria-label="Next week">${svgIcon('chevR', 16)}</button>
        </div>
        <section class="card" style="padding:18px 20px;overflow-x:auto">
          <div class="mt-week-grid" style="--mxm-pcols:${maxP};--mxm-days:${Math.max(1, days.length)}">
            <div class="mt-week-corner" style="grid-column:1;grid-row:1"><b>Day /<br>Period</b></div>
            ${pHeaders}${dayRows}
          </div>
        </section>
      </div>
    `;
  }

  function renderRoomDay() {
    const resp = S.roomDayData;
    if (!resp || !resp.day) return renderSkeleton();
    const day = resp.day;
    const ri = resp.roomInfo || {};
    const roomName = ri.hallNo || ri.name || 'Room';
    const slots = day.slots || [];
    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <div class="mt-compact-top">
          <div style="flex:1;min-width:240px">
            <div style="display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--mut)">
              <button type="button" data-mxm-go="room-picker">Rooms</button>
              <span>&rsaquo;</span>
              <button type="button" data-mxm-rscreen="room-month">${esc(roomName)}</button>
            </div>
            <h1 style="margin:2px 0 0;font-size:24px;font-weight:700">${esc(formatFullDateTitle(day.date))}</h1>
            <div style="font-size:12.5px;color:var(--mut);margin-top:2px">${esc(roomName)} &middot; ${day.occupiedPeriods || 0}/9 occupied &middot; Free: ${day.freePeriods?.length ? day.freePeriods.map(p => `P${p}`).join(', ') : 'None'}</div>
          </div>
          <div class="sg tt-hub-pills has-glider" style="width:200px">
            <span class="tt-hub-pill-glider" aria-hidden="true"></span>
            <button type="button" class="tt-hub-filter-btn" data-mxm-rscreen="room-month">Month</button>
            <button type="button" class="tt-hub-filter-btn" data-mxm-rscreen="room-week">Week</button>
            <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-rscreen="room-day">Day</button>
          </div>
          <button type="button" class="ib" data-mxm-shift-day="-1" aria-label="Previous day">${svgIcon('chevL', 16)}</button>
          <button type="button" class="ib" data-mxm-shift-day="1" aria-label="Next day">${svgIcon('chevR', 16)}</button>
        </div>
        <section class="card" style="padding:22px 24px;display:flex;flex-direction:column;gap:12px">
          ${day.dayType === 'leave'
            ? `<div class="mt-day-slot" style="background:repeating-linear-gradient(135deg,#f1f0f7 0 8px,#fbfbfe 8px 16px)"><div><b>${esc(day.holidayReason || 'Holiday')}</b><div style="font-size:12.5px;color:var(--mut)">Room unscheduled</div></div></div>`
            : (slots.length ? slots.map(sl => `
                <div class="mt-day-row">
                  <div class="mt-day-time mono"><b style="color:var(--ink)">${esc(mxmFormat12h(sl.start) || `P${sl.period}`)}</b><span>${esc(mxmFormat12h(sl.end) || '')}</span></div>
                  <div class="mt-day-slot ${sl.state === 'exam' ? 'exam' : (sl.state === 'hall_moved' ? 'edited' : '')}">
                    <div style="flex:1;min-width:0">
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <span class="mono" style="font-size:11.5px;opacity:0.7">P${Number(sl.period)}${sl.span > 1 ? `–P${Number(sl.period) + sl.span - 1}` : ''}</span>
                        <b style="font-size:15px">${esc(sl.subject)}</b>
                        ${sl.state === 'exam' ? '<span class="tag lav">Exam</span>' : ''}
                        ${sl.state === 'hall_moved' ? '<span class="tag peach">Hall Move</span>' : ''}
                      </div>
                      <div style="font-size:12.5px;margin-top:3px;opacity:0.85">${esc(sl.className || '')}${sl.teacher ? ` &middot; ${esc(sl.teacher)}` : ''}</div>
                      ${sl.note ? `<div style="font-size:12px;color:#b3361b;margin-top:4px">${esc(sl.note)}</div>` : ''}
                    </div>
                  </div>
                </div>
              `).join('') : '<div style="padding:24px;text-align:center;color:var(--mut)">Room is completely free on this day.</div>')
          }
        </section>
      </div>
    `;
  }

  function renderMonthNotWeaved(label) {
    return `
      <div style="border:1.5px dashed #d3d0ee;border-radius:18px;padding:36px 24px;text-align:center;background:#faf9fe;display:flex;flex-direction:column;align-items:center;gap:10px;">
        <div style="width:46px;height:46px;border-radius:14px;background:#efecfc;color:#4a4491;display:grid;place-items:center;">${svgIcon('warn', 22)}</div>
        <b style="font-size:16px;color:var(--ink);">Month not weaved</b>
        <p style="margin:0;max-width:460px;font-size:13px;color:var(--mut);line-height:1.5;">
          ${esc(label)} is not saved in <b>Manage &rarr; College Days</b> yet. Months are not weaved by default &mdash; save or finalize the month in Manage first.
        </p>
      </div>
    `;
  }

  function renderBoard() {
    const b = S.boardData;
    if (!b) return renderSkeleton();
    const ov = S.overview || {};
    const user = ov.user || {};
    const dept = b.department || {};
    const k = b.kpis || {};
    const dates = b.dates || [];
    const monthLabel = formatMonthLabel(S.month);
    const showDeptSwitch = (ov.departments || []).length > 1;

    // Filter rows
    const years = ['ALL', 'I', 'II', 'III', 'IV'];
    const filteredRows = (b.rows || []).filter(r => {
      if (S.boardFilterYear !== 'ALL' && String(r.year) !== S.boardFilterYear) return false;
      if (S.boardSearch && !r.className.toLowerCase().includes(S.boardSearch.toLowerCase())) return false;
      if (S.boardOnlyEdited && !(r.editedCount > 0)) return false;
      return true;
    });

    // Group by year
    const grouped = new Map();
    for (const r of filteredRows) {
      const y = r.year || 'I';
      if (!grouped.has(y)) grouped.set(y, []);
      grouped.get(y).push(r);
    }

    const needsCards = (b.needsYou || []).slice(0, 6);

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <section class="mt-hero">
          <div class="mt-hero-left">
            <div class="mt-hero-eyebrow">
              ${svgIcon('user', 14)}
              <span>${esc(user.name || 'User')} &middot; ${esc(String(user.roleLabel || 'coordinator').toLowerCase())}</span>
              ${showDeptSwitch ? `<span>&middot;</span><button type="button" class="crumb-btn" data-mxm-go="picker">All departments</button>` : ''}
            </div>
            <h1 class="mt-hero-title">${esc(dept.name || 'Department')}</h1>
            <p class="mt-hero-sub">All ${Number(k.classesCount || 0)} classes for ${esc(monthLabel)}, with every day on one board</p>
            <div class="mt-hero-controls">
              <span class="mt-hero-pill">${dept.canEdit ? `${svgIcon('reset', 14)} Reset uses ${esc(b.draftLabel)}` : `${svgIcon('eye', 14)} ${esc(b.draftLabel)} &middot; View only`}</span>
              ${dept.canEdit && b.monthSavedInManage !== false ? `<button type="button" class="mt-hero-pill" data-mxm-open-prepare="1">${svgIcon('sparkles', 14)} Prepare ${esc(monthLabel.split(' ')[0])}</button>` : ''}
            </div>
          </div>
          <div class="mt-hero-kpis">
            <div class="gl"><strong>${Number(k.classesCount || 0)}</strong><span>Classes</span></div>
            <div class="gl coral"><strong>${Number(k.editedDaysCount || 0)}</strong><span>Edited days</span></div>
            <div class="gl"><strong>${Number(k.substitutionsCount || 0)}</strong><span>Substitutions</span></div>
            <div class="gl"><strong>${Number(k.examDaysCount || 0)}</strong><span>Exam days</span></div>
            <div class="gl coral"><strong>${Number(k.needsYouCount || 0)}</strong><span>Need you</span></div>
          </div>
          ${renderHeroWave()}
        </section>

        ${needsCards.length ? `
          <section class="mt-needs-section">
            <div style="display:flex;align-items:center;gap:8px">
              <h2 style="margin:0;font-size:17px;font-weight:700">Needs you</h2>
              <span class="tag peach">${Number(k.needsYouCount || needsCards.length)}</span>
            </div>
            <div class="mt-needs-grid">
              ${needsCards.map((item, idx) => `
                <div class="mt-needs-card" style="--i:${idx}">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                    <b style="font-size:14px">${esc(item.className)} &middot; ${esc(formatPrettyDate(item.date))}</b>
                    <span class="tag peach">${esc(item.badge)}</span>
                  </div>
                  <div style="font-size:12.5px;color:var(--mut);line-height:1.45;flex:1">${esc(item.message)}</div>
                  <div style="display:flex;gap:8px;align-items:center">
                    ${item.kind === 'no_teacher'
                      ? `<button type="button" class="btn pri sm" data-mxm-open-day-class="${esc(item.classId)}" data-mxm-open-day-date="${esc(item.date)}">Find substitute</button>`
                      : item.kind === 'template_changed'
                        ? `<button type="button" class="btn pri sm" data-mxm-open-day-class="${esc(item.classId)}" data-mxm-open-day-date="${esc(item.date)}">Compare</button>
                           <button type="button" class="btn lt sm" data-mxm-keep-mine="${esc(item.classId)}" data-mxm-date="${esc(item.date)}" data-mxm-period="${Number(item.period || 1)}">Keep mine</button>`
                        : `<button type="button" class="btn pri sm" data-mxm-open-day-class="${esc(item.classId)}" data-mxm-open-day-date="${esc(item.date)}">Review</button>`
                    }
                    <span style="margin-left:auto;font-size:11.5px;color:var(--mut)">#${idx + 1}</span>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        <section class="card mt-board-wrap">
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="flex:1;min-width:220px">
              <h2 style="margin:0;font-size:19px;font-weight:700">${esc(monthLabel)}</h2>
              <p style="margin:2px 0 0;font-size:12.5px;color:var(--mut)">Click a class to open its month. Click a square to open that day.</p>
            </div>
            <div class="sg" style="flex:none">
              ${years.map(yr => `
                <button type="button" class="${S.boardFilterYear === yr ? 'on' : ''}" data-mxm-board-year="${esc(yr)}">${yr === 'ALL' ? 'All years' : `Year ${esc(yr)}`}</button>
              `).join('')}
            </div>
            <input type="text" class="fv" id="mxm-board-search" value="${esc(S.boardSearch)}" placeholder="Find a class" style="width:170px;height:38px">
            <button type="button" class="btn sm ${S.boardOnlyEdited ? 'pri' : 'lt'}" data-mxm-board-edited="1">Only edited</button>
            <button type="button" class="ib" data-mxm-shift-month="-1" aria-label="Previous month">${svgIcon('chevL', 16)}</button>
            <button type="button" class="ib" data-mxm-shift-month="1" aria-label="Next month">${svgIcon('chevR', 16)}</button>
            <button type="button" class="btn sm lt" data-mxm-go-today="1">Today</button>
          </div>

          ${b.monthSavedInManage === false ? renderMonthNotWeaved(monthLabel) : `<div class="mt-board-table-wrap">
            <table class="mt-board-table">
              <thead>
                <tr>
                  <th style="text-align:left;padding-left:6px">Class</th>
                  ${dates.map(d => `
                    <th class="${d.date === b.today ? 'is-today' : ''}">
                      <div>${d.dayNum}</div>
                      <div style="font-size:9.5px;opacity:0.8">${esc(d.dowLetter)}</div>
                    </th>
                  `).join('')}
                </tr>
              </thead>
              <tbody>
                ${[...grouped.entries()].map(([yr, yrRows]) => `
                  <tr class="mt-board-group-row">
                    <td colspan="${dates.length + 1}">Year ${esc(yr)} &middot; ${yrRows.length} class${yrRows.length === 1 ? '' : 'es'}</td>
                  </tr>
                  ${yrRows.map(r => `
                    <tr>
                      <td class="mt-board-cls-cell">
                        <button type="button" style="font-weight:700;display:inline-flex;align-items:center;gap:6px" data-mxm-open-class="${esc(r.classId)}">
                          <span>${esc(r.className)}</span>
                          ${r.editedCount ? `<span class="tag peach" style="height:20px;padding:0 7px;font-size:10.5px">${r.editedCount}</span>` : ''}
                        </button>
                      </td>
                      ${r.days.map(sq => {
                        const clsList = ['mt-board-sq'];
                        if (sq.dayType === 'leave') clsList.push('l');
                        else if (sq.dayType === 'half') clsList.push('h');
                        else if (sq.dayType === 'exam') clsList.push('x');
                        if (sq.edited) clsList.push('ed');
                        if (sq.needsAttention) clsList.push('att');
                        return `
                          <td class="${sq.date === b.today ? 'is-today-col' : ''}" style="text-align:center">
                            <button type="button" class="${clsList.join(' ')}" data-tip="${esc(r.className)} · ${esc(sq.date)} (${esc(sq.summary)})" aria-label="${esc(r.className)} · ${esc(sq.date)} (${esc(sq.summary)})"
                              data-mxm-board-cell="${esc(r.classId)}" data-mxm-date="${esc(sq.date)}" data-mxm-att="${sq.needsAttention ? '1' : '0'}" data-mxm-summary="${esc(sq.summary)}">
                              ${sq.needsAttention ? '!' : ''}
                            </button>
                          </td>
                        `;
                      }).join('')}
                    </tr>
                  `).join('')}
                `).join('')}
                ${!grouped.size ? `<tr><td colspan="${dates.length + 1}" style="padding:24px;text-align:center;color:var(--mut)">No classes match this filter.</td></tr>` : ''}
              </tbody>
            </table>
          </div>`}
        </section>
      </div>
    `;
  }

  function renderMonth() {
    const m = S.monthData;
    if (!m) return renderSkeleton();
    const k = m.kpis || {};
    const days = m.days || [];
    const monthLabel = formatMonthLabel(S.month);
    const selDay = days.find(d => d.date === S.selectedDate) || days.find(d => d.date === m.today) || days[0];
    if (selDay && !S.selectedDate) S.selectedDate = selDay.date;

    // Mon-first leading empty cells
    const firstDow = days.length ? new Date(`${days[0].date}T00:00:00Z`).getUTCDay() : 1;
    const offset = firstDow === 0 ? 6 : firstDow - 1;
    const leadBlanks = Array.from({ length: offset }, () => '<div></div>').join('');

    const slots = selDay ? (selDay.slots || []) : [];
    const periodBarItems = Array.from({ length: 9 }, (_, i) => {
      const p = i + 1;
      const sl = slots.find(s => Number(s.period) === p);
      if (!sl || (!sl.now?.subject && sl.state === 'same')) return '<i></i>';
      if (['edited', 'sub', 'cancelled', 'added'].includes(sl.state)) return '<i class="ed"></i>';
      return '<i class="on"></i>';
    }).join('');

    const visibleSlots = slots.filter(s => s.now?.subject || s.base?.subject || s.state === 'cancelled' || s.state === 'exam');

    return `
      <div class="mt">
        ${renderOverviewHeader()}
        <div style="height:18px"></div>
        <section class="mt-hero">
          <div class="mt-hero-left">
            <div class="mt-hero-eyebrow">
              <button type="button" class="crumb-btn" data-mxm-go="picker">Departments</button>
              <span>&rsaquo;</span>
              <button type="button" class="crumb-btn" data-mxm-open-board="${esc(m.department?._id || S.activeDeptId)}">${esc(m.department?.name || 'Department')}</button>
              <span>&rsaquo;</span>
              <span style="color:#fff;font-weight:600">${esc(m.classInfo.name)}</span>
            </div>
            <h1 class="mt-hero-title">${esc(m.classInfo.name)}</h1>
            <p class="mt-hero-sub">${esc(monthLabel)} &middot; Year ${esc(m.classInfo.year)} &middot; Sem ${esc(m.classInfo.sem)} &middot; ${esc(m.classInfo.timingSetLabel)}</p>
            <div class="mt-hero-controls">
              <span class="mt-hero-pill">${m.canEdit ? `${svgIcon('reset', 14)} Reset uses ${esc(m.draftLabel)}` : `${svgIcon('eye', 14)} ${esc(m.draftLabel)} &middot; View only`}</span>
            </div>
          </div>
          <div class="mt-hero-kpis">
            <div class="gl"><strong>${Number(k.workingCount || 0)}</strong><span>Working</span></div>
            <div class="gl"><strong>${Number(k.halfDayCount || 0)}</strong><span>Half day</span></div>
            <div class="gl"><strong>${Number(k.examCount || 0)}</strong><span>Exam</span></div>
            <div class="gl"><strong>${Number(k.leaveCount || 0)}</strong><span>Leave</span></div>
            <div class="gl coral"><strong>${Number(k.editedDaysCount || 0)}</strong><span>Edited days</span></div>
          </div>
          ${renderHeroWave()}
        </section>

        <div class="mt-month-layout">
          <section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:180px;flex-wrap:wrap;">
                <h2 style="margin:0;font-size:19px;font-weight:700">${esc(monthLabel)}</h2>
                ${m.monthSavedInManage === false
                  ? '<span class="tag peach" style="font-size:11px;">Not Weaved</span>'
                  : m.mxmMonthStatus === 'published'
                    ? '<span class="tag" style="background:#dcfce7;color:#166534;font-size:11px;">Published</span>'
                    : m.mxmMonthStatus === 'draft'
                      ? '<span class="tag" style="background:#fef3c7;color:#b45309;font-size:11px;">Not published</span>'
                      : '<span class="tag" style="background:#f3f4f6;color:#4b5563;font-size:11px;">Not Saved</span>'
                }
              </div>
              <button type="button" class="ib" data-mxm-shift-month="-1" aria-label="Previous month">${svgIcon('chevL', 16)}</button>
              <button type="button" class="ib" data-mxm-shift-month="1" aria-label="Next month">${svgIcon('chevR', 16)}</button>
              <button type="button" class="btn sm lt" data-mxm-go-today="1">Today</button>
              <div class="sg tt-hub-pills has-glider" style="width:200px">
                <span class="tt-hub-pill-glider" aria-hidden="true"></span>
                <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-screen="month">Month</button>
                <button type="button" class="tt-hub-filter-btn" data-mxm-screen="week">Week</button>
                <button type="button" class="tt-hub-filter-btn" data-mxm-screen="day">Day</button>
              </div>
              ${m.canEdit && m.monthSavedInManage !== false && m.mxmMonthStatus !== 'not_filled' ? `<button type="button" class="btn sm dgl" data-mxm-open-reset="month">Reset month</button>` : ''}
            </div>

            ${m.monthSavedInManage === false ? renderMonthNotWeaved(monthLabel) : `
              ${m.mxmMonthStatus === 'not_filled' ? '' : `
                <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center">
                  <span class="lk"><i style="background:#eeedf8;border:1px solid #d3d0ee"></i>Working</span>
                  <span class="lk"><i style="background:linear-gradient(180deg,#e4e2f5 52%,#fff 52%);border:1px solid #d3d0ee"></i>Half day</span>
                  <span class="lk"><i style="background:#1d1b3a"></i>Exam</span>
                  <span class="lk"><i style="background:repeating-linear-gradient(135deg,#f1f0f7 0 4px,#fbfbfe 4px 8px);border:1px solid #dedce9"></i>Leave</span>
                  <span class="lk"><i style="background:#fff;box-shadow:inset 0 -3px 0 #ff6b4a;border:1px solid #dedcf0"></i>Edited</span>
                </div>
              `}

              <div class="mt-cal-grid">
                <div class="mt-cal-wd">Mon</div>
                <div class="mt-cal-wd">Tue</div>
                <div class="mt-cal-wd">Wed</div>
                <div class="mt-cal-wd">Thu</div>
                <div class="mt-cal-wd">Fri</div>
                <div class="mt-cal-wd wknd">Sat</div>
                <div class="mt-cal-wd wknd">Sun</div>
                ${leadBlanks}
                ${days.map((d, idx) => {
                  const dayNum = Number(d.date.slice(8, 10));
                  if (d.isUnfilled || m.mxmMonthStatus === 'not_filled') {
                    return `
                      <div class="dy" style="--i:${idx};background:#f9fafb;border-color:#e5e7eb;color:#9ca3af;cursor:default;">
                        <span class="dn">${dayNum}</span>
                        <span style="font-size:13px;font-weight:600;margin-top:4px;">&mdash;</span>
                      </div>
                    `;
                  }
                  const cls = ['dy'];
                  if (d.dayType === 'leave') cls.push('l');
                  else if (d.dayType === 'exam') cls.push('x');
                  else if (d.dayType === 'half') cls.push('h');
                  if (d.editCount > 0) cls.push('ed');
                  if (d.date === S.selectedDate) cls.push('sel');
                  if (d.date === m.today) cls.push('td');
                  const label = d.dayType === 'leave'
                    ? 'LEAVE'
                    : (d.dayType === 'exam' ? 'EXAM' : (d.dayType === 'half' ? 'HALF DAY' : 'WORKING'));
                  const sub = d.dayType === 'leave'
                    ? 'No timetable'
                    : (d.dayType === 'exam' ? (d.examLabel || 'Exam') : (d.dayType === 'half' ? `P1–P${d.lunchAfter}, to lunch` : `${d.activePeriods} periods`));
                  return `
                    <button type="button" class="${cls.join(' ')}" style="--i:${idx}" data-mxm-select-day="${esc(d.date)}">
                      <span class="dn">${dayNum}</span>
                      <span class="dl">${label}</span>
                      <span style="font-size:11px;opacity:0.85">${esc(sub)}</span>
                      ${d.editCount > 0 ? `<span class="ch2">${d.subCount && d.editCount === d.subCount ? `${d.subCount} sub` : `${d.editCount} edit${d.editCount > 1 ? 's' : ''}`}</span>` : ''}
                      ${d.notes && d.dayType !== 'leave' && !d.editCount ? `<span style="font-size:10.5px;font-weight:600;margin-top:auto">${esc(d.notes)}</span>` : ''}
                    </button>
                  `;
                }).join('')}
              </div>

              ${m.canEdit ? `
                <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:8px;border-top:1px solid var(--line);">
                  <button type="button" class="btn sm lt" data-mxm-month-action="autofill">${svgIcon('sparkles', 14)} Auto-Fill</button>
                  <button type="button" class="btn sm lt" data-mxm-month-action="save_draft">${svgIcon('edit', 14)} Save without publishing</button>
                  <button type="button" class="btn sm pri" data-mxm-month-action="publish">${svgIcon('check', 14)} Save &amp; Publish</button>
                  <span style="margin-left:auto;font-size:11.5px;color:var(--mut);">
                    ${m.mxmMonthStatus === 'published'
                      ? 'Published &mdash; visible to respective students &amp; class advisor'
                      : 'Manage College Days ready &middot; Auto-Fill &amp; Save &amp; Publish to make visible to students &amp; advisor'}
                  </span>
                </div>
              ` : ''}
            `}
          </section>

          <aside class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:12px">
            ${m.monthSavedInManage === false ? `
              <div>
                <div style="font-size:10.5px;font-weight:700;letter-spacing:0.08em;color:var(--mut)">MONTH NOT WEAVED</div>
                <h3 style="margin:2px 0 0;font-size:20px;font-weight:700">${esc(monthLabel)}</h3>
              </div>
              <div style="font-size:12.5px;color:var(--mut);line-height:1.5;">
                No calendar days are saved in <b>Manage &rarr; College Days</b> for ${esc(monthLabel)}. Save the month there to weave this schedule.
              </div>
            ` : m.mxmMonthStatus === 'not_filled' ? `
              <div>
                <div style="font-size:10.5px;font-weight:700;letter-spacing:0.08em;color:var(--mut)">NOT FILLED YET</div>
                <h3 style="margin:2px 0 0;font-size:20px;font-weight:700">${esc(monthLabel)}</h3>
              </div>
              <div style="font-size:12.5px;color:var(--mut);line-height:1.5;">
                ${m.canEdit
                  ? `Manage College Days is ready for <b>${esc(monthLabel)}</b>. Click <b>Auto-Fill</b> to fill default timetable details, then <b>Save without publishing</b> or <b>Save &amp; Publish</b>.`
                  : `The department timetable coordinator has not filled <b>${esc(monthLabel)}</b> yet.`}
              </div>
              ${m.canEdit ? `<button type="button" class="btn pri" data-mxm-month-action="autofill">${svgIcon('sparkles', 15)} Auto-Fill Month</button>` : ''}
            ` : `
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
              <div>
                <div style="font-size:10.5px;font-weight:700;letter-spacing:0.08em;color:var(--mut)">SELECTED DAY</div>
                <h3 style="margin:2px 0 0;font-size:20px;font-weight:700">${esc(selDay ? formatPrettyDate(selDay.date) : '')}</h3>
                <div style="font-size:12px;color:var(--mut);margin-top:2px">
                  ${esc(m.draftLabel)}${selDay && selDay.editCount ? ` plus ${selDay.editCount} edit${selDay.editCount > 1 ? 's' : ''}` : ''}
                </div>
              </div>
              ${selDay && selDay.editCount ? '<span class="tag peach">Edited</span>' : (selDay ? `<span class="tag lav">${esc(selDay.dayType)}</span>` : '')}
            </div>

            <div class="mt-pbar">${periodBarItems}</div>

            ${renderSaturdayModeControl(selDay, m.canEdit)}

            <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto">
              ${selDay && selDay.dayType === 'leave'
                ? `<div class="cl l" style="min-height:84px"><b>Leave</b><span>No timetable on this day</span></div>`
                : (visibleSlots.length ? visibleSlots.map(sl => {
                    const tp = (m.classInfo && selDay.timingSet?.periods || []).find(p => Number(p.periodNumber) === Number(sl.period));
                    const startHm = tp?.start || (DEFAULT_PERIOD_TIMES[sl.period - 1] && DEFAULT_PERIOD_TIMES[sl.period - 1][0]) || `P${sl.period}`;
                    const isEdited = sl.state === 'edited' || sl.state === 'sub' || sl.state === 'added';
                    const isCancelled = sl.state === 'cancelled';
                    const isExam = sl.state === 'exam';
                    const rowBg = isCancelled
                      ? 'background:repeating-linear-gradient(135deg,#fff0eb 0 6px,#fff 6px 12px);border:1.5px dashed #ff6b4a;'
                      : isEdited
                        ? 'background:#fff5f2;border:1px solid #ffd0c4;box-shadow:inset 4px 0 0 #ff6b4a;'
                        : isExam
                          ? 'background:#1d1b3a;color:#fff;border:1px solid #1d1b3a;'
                          : 'background:#f6f5fb;border:1px solid var(--line);';
                    const tagHtml = isCancelled
                      ? '<span class="tag peach">Cancelled</span>'
                      : sl.state === 'sub'
                        ? '<span class="tag dark">Sub</span>'
                        : isEdited && sl.now?.hall !== sl.base?.hall
                          ? '<span class="tag peach">Hall</span>'
                          : isEdited
                            ? '<span class="tag peach">Edited</span>'
                            : '';
                    return `
                      <div style="border-radius:14px;padding:10px 12px;display:flex;align-items:center;gap:10px;${rowBg}">
                        <span class="mono" style="font-size:11.5px;opacity:0.75;width:44px;flex:none">${esc(startHm)}</span>
                        <div style="flex:1;min-width:0">
                          <b style="font-size:13px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(sl.now?.subject || sl.base?.subject || `Period ${sl.period}`)}</b>
                          <div style="font-size:11.5px;opacity:0.8">
                            ${isCancelled
                              ? `${esc(sl.now?.teacher || '')} &middot; cancelled`
                              : sl.state === 'sub'
                                ? `${esc(sl.sub?.toName || sl.now?.teacher)} (was ${esc(sl.sub?.fromName || sl.base?.teacher)})`
                                : `${esc(sl.now?.teacher || 'TBA')} &middot; ${esc(sl.now?.hall || 'TBA')}${sl.now?.hall !== sl.base?.hall && sl.base?.hall ? ` (was ${esc(sl.base.hall)})` : ''}`
                            }
                          </div>
                        </div>
                        ${tagHtml}
                      </div>
                    `;
                  }).join('') : '<div style="font-size:12.5px;color:var(--mut);padding:12px 0">No periods scheduled on this day.</div>')
              }
            </div>

            ${selDay && selDay.dayType !== 'leave' ? `<div style="font-size:11.5px;color:var(--mut)">P${Number(selDay.lunchAfter || 5) + 1} to P${Number(selDay.maxPeriod || 9)} may be free or post-lunch</div>` : ''}

            <div style="display:flex;gap:10px;margin-top:auto">
              <button type="button" class="btn pri" style="flex:1" data-mxm-open-day-date="${esc(selDay ? selDay.date : '')}">${svgIcon('eye', 15)} Open day</button>
              ${m.canEdit && selDay ? `<button type="button" class="btn lt" data-mxm-reset-day-pop="${esc(selDay.date)}">${svgIcon('reset', 15)} Reset day</button>` : ''}
            </div>

            <div class="tkd" style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--mut)">
              ${svgIcon('check', 14)}
              <span>${selDay?.updatedAt ? `Updated ${esc(formatStamp(selDay.updatedAt))}` : 'Follows the weekly timetable'}</span>
            </div>
            `}
          </aside>
        </div>
      </div>
    `;
  }

  const MXM_WM_PALETTE = [
    { t: '#efecfc', b: '#7c73d1', lt: '#e5e1fa' },
    { t: '#edf0f6', b: '#7a8ab0', lt: '#e2e7f1' },
    { t: '#e6f5f2', b: '#3fa79a', lt: '#d9eee9' },
    { t: '#fdedf2', b: '#d96b8f', lt: '#fae0e8' },
    { t: '#e8f3fc', b: '#5a99d6', lt: '#dcebf9' },
    { t: '#fcf2df', b: '#d6a449', lt: '#f8e9cb' },
    { t: '#e9f7ed', b: '#49a868', lt: '#dcf2e2' },
    { t: '#fdf0e6', b: '#df854b', lt: '#fae4d4' },
    { t: '#eaeeff', b: '#6978d8', lt: '#dfe5fc' },
    { t: '#e5f7fa', b: '#3ba3b8', lt: '#d6f0f5' },
    { t: '#f8ecfc', b: '#b862cc', lt: '#f2dff8' },
    { t: '#f1f8e4', b: '#7ea838', lt: '#e7f2d3' },
    { t: '#fdeaeb', b: '#d96a6a', lt: '#fadcdc' },
    { t: '#f7f3eb', b: '#b08b4f', lt: '#efe8da' }
  ];

  function mxmBaseSubjectKey(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/\s*\(lab\)\s*$/i, '')
      .replace(/\s+lab\s*$/i, '')
      .replace(/-l$/i, '')
      .trim();
  }

  function mxmFormat12h(hhmm) {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return String(hhmm || '');
    const h = parseInt(m[1], 10);
    const ap = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 || 12;
    return `${h12}:${m[2]} ${ap}`;
  }

  // Hover text of a week slot (js/shared/slotTip.shared.js shows it): title, day, time, then the details
  function slotTipAttr(title, date, period, span, timeOf, ...details) {
    const last = period + span - 1;
    const from = mxmFormat12h(timeOf(period)[0]);
    const to = mxmFormat12h(timeOf(last)[1]);
    const lines = [
      title,
      `${formatPrettyDate(date)} · ${span > 1 ? `Periods ${period}–${last}` : `Period ${period}`}`,
      from && to ? `${from} – ${to}` : '',
      ...details
    ].filter(Boolean).join('\n');
    return `data-slot-tip="${esc(lines)}"`;
  }

  const defaultPeriodTime = (p) => DEFAULT_PERIOD_TIMES[p - 1] || ['', ''];

  // What the hover text says about a class slot, by its state
  function weekSlotDetails(sl) {
    const now = sl.now || {};
    const base = sl.base || {};
    const place = (s) => [s.teacher || 'No teacher', s.hall || 'No hall'].join(' · ');
    if (sl.state === 'exam') return [sl.exam?.title || now.subject || 'Exam', sl.exam?.hall || now.hall, 'Exam, no class in this period'];
    if (sl.state === 'cancelled') return [now.subject || base.subject || 'Class', place(base.subject ? base : now), 'Cancelled for this date'];
    if (!now.subject) return ['Free period'];
    if (sl.state === 'sub') {
      return [now.subject, `${sl.sub?.toName || now.teacher} for ${sl.sub?.fromName || base.teacher}`, now.hall, 'Substitute for this date'];
    }
    if (sl.state === 'added') return [now.subject, place(now), 'Added for this date'];
    if (sl.state === 'edited') {
      const was = ['subject', 'teacher', 'hall'].filter(k => base[k] && base[k] !== now[k]).map(k => base[k]).join(' · ');
      return [now.subject, place(now), was ? `Changed for this date, was ${was}` : 'Changed for this date'];
    }
    return [now.subject, place(now)];
  }

  function renderWeek() {
    const w = S.weekData;
    if (!w) return renderSkeleton();
    const days = w.days || [];
    const first = days[0]?.date || S.selectedDate;
    const last = days[days.length - 1]?.date || first;
    const rangeLabel = `${Number(first.slice(8, 10))} – ${Number(last.slice(8, 10))} ${formatMonthLabel(first.slice(0, 7)).split(' ')[0]}`;
    const changes = w.changes || [];
    const maxP = 9;
    // "+" invites an edit, so people who only view see the word instead
    const freeMark = w.canEdit ? '+' : '<span style="font-size:11.5px;color:var(--mut)">Free</span>';

    const periodStartEnd = (pNum) => {
      const tp = (w.timingSet?.periods || []).find(x => !x.isBreak && Number(x.periodNumber) === pNum);
      if (tp) return [tp.start, tp.end];
      return DEFAULT_PERIOD_TIMES[pNum - 1] || ['', ''];
    };

    const parseMin = (hhmm) => {
      const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
      return m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) : null;
    };
    const breakCols = [];
    let prevEndMin = null;
    for (let p = 1; p <= maxP; p++) {
      const [st, en] = periodStartEnd(p);
      const sMin = parseMin(st);
      const eMin = parseMin(en);
      if (p > 1 && prevEndMin !== null && sMin !== null && sMin > prevEndMin) {
        breakCols.push(p + 1);
      }
      prevEndMin = eMin;
    }

    const subjKeys = [];
    const seenSubj = new Set();
    days.forEach(d => (d.slots || []).forEach(sl => {
      const nm = sl.now?.subject || sl.base?.subject;
      const k = mxmBaseSubjectKey(nm);
      if (k && !seenSubj.has(k)) {
        seenSubj.add(k);
        subjKeys.push(k);
      }
    }));
    subjKeys.sort();
    const colorMap = new Map(subjKeys.map((k, idx) => [k, idx]));

    const totalRows = days.length + 1;
    const breakLinesHtml = breakCols.map(col =>
      `<div class="mt-week-break" style="grid-column:${col};grid-row:1/${totalRows + 1};"></div>`
    ).join('');

    const periodHeaders = [];
    for (let p = 1; p <= maxP; p++) {
      const [st, en] = periodStartEnd(p);
      periodHeaders.push(`
        <div class="ph" style="grid-column:${p + 1};grid-row:1;">
          <b>Period ${p}</b>
          <span>${esc(mxmFormat12h(st))} – ${esc(mxmFormat12h(en))}</span>
        </div>
      `);
    }

    const dayRows = days.map((d, dIdx) => {
      const gridRow = dIdx + 2;
      const dayNum = Number(d.date.slice(8, 10));
      const dow = DAY_SHORT[new Date(`${d.date}T00:00:00Z`).getUTCDay()];
      const pill = d.monthNotWeaved
        ? '<span class="tag peach">Not weaved</span>'
        : d.dayType === 'leave'
          ? '<span class="tag peach">Leave</span>'
          : d.dayType === 'exam'
            ? '<span class="tag dark">Exam</span>'
            : d.editCount > 0
              ? `<span class="tag peach">${d.subCount && d.subCount === d.editCount ? `${d.subCount} sub` : `${d.editCount} edit${d.editCount > 1 ? 's' : ''}`}</span>`
              : d.saturdayFollows
                ? `<span class="tag lav">Follows ${esc(d.saturdayFollows.slice(0, 3))}</span>`
                : `<span class="tag lav">${d.activePeriods} periods</span>`;
      const dayHead = `
        <button type="button" class="dd" style="grid-column:1;grid-row:${gridRow};" data-mxm-open-day-date="${esc(d.date)}">
          <b>${dayNum} ${esc(dow)}</b>
          ${pill}
        </button>
      `;

      if (d.monthNotWeaved) {
        return `
          ${dayHead}
          <div class="cl l" style="grid-column:2/${maxP + 2};grid-row:${gridRow};flex-direction:row;align-items:center;justify-content:center;gap:8px;">
            <b>Month not weaved</b>
            <span style="font-size:11.5px">Save ${esc(formatMonthLabel(d.month || d.date.slice(0, 7)))} in Manage &rarr; College Days</span>
          </div>
        `;
      }

      if (d.dayType === 'leave') {
        return `
          ${dayHead}
          <div class="cl l" style="grid-column:2/${maxP + 2};grid-row:${gridRow};flex-direction:row;align-items:center;justify-content:center;gap:8px;">
            <b>Leave</b>
            <span style="font-size:11.5px">No timetable on this day</span>
            <span style="font-size:10.5px;opacity:0.75">&middot; Set in College Days</span>
          </div>
        `;
      }

      const cells = [];
      for (let p = 1; p <= maxP; p++) {
        const sl = (d.slots || []).find(s => Number(s.period) === p);
        if (!sl || sl.isSpanContinuation) {
          if (!sl) {
            cells.push(`<button type="button" class="cl f" style="grid-column:${p + 1};grid-row:${gridRow};justify-content:center;" data-mxm-slot-ctx="1" data-mxm-date="${esc(d.date)}" data-mxm-period="${p}" ${slotTipAttr('Free period', d.date, p, 1, periodStartEnd)}>${freeMark}</button>`);
          }
          continue;
        }

        const safeSpan = Math.min(Math.max(1, Number(sl.span || 1)), maxP - p + 1);
        const startCol = p + 1;
        const endCol = startCol + safeSpan;
        let cellCls = 'cl ';
        let bodyHtml = '';
        let palStyle = '';

        if (sl.state === 'exam') {
          cellCls += 'x';
          bodyHtml = `<span style="font-size:9.5px;letter-spacing:0.06em;opacity:0.75">EXAM &middot; FROM EXAM TAB</span><b>${esc(sl.exam?.title || sl.now?.subject || 'Exam')}</b><span style="font-size:11px;opacity:0.8">${esc(sl.exam?.hall || sl.now?.hall || '')}</span>`;
        } else if (sl.state === 'cancelled') {
          cellCls += 'c';
          bodyHtml = `<b>${esc(sl.now?.subject || sl.base?.subject || '')}</b><span style="font-size:10.5px">Cancelled</span>`;
        } else if (sl.state === 'sub') {
          cellCls += 'e';
          bodyHtml = `<div class="cd">${esc(sl.now?.subject || '')}<span class="sb">SUB</span></div><div class="tc">${esc(sl.sub?.toName || sl.now?.teacher)} for ${esc(sl.sub?.fromName || sl.base?.teacher)}</div><div class="hl">${esc(sl.now?.hall || '—')}</div>`;
        } else if (sl.state === 'edited' || sl.state === 'added') {
          cellCls += 'e';
          bodyHtml = `<div class="cd">${esc(sl.now?.subject || 'Slot')}</div><div class="tc">${esc(sl.now?.teacher || '—')}</div><div class="hl">${esc(sl.now?.hall || '—')}</div>`;
        } else if (!sl.now?.subject) {
          cellCls += 'f';
          bodyHtml = freeMark;
        } else {
          const isLab = Boolean(sl.now?.isLab || sl.kind === 'lab');
          const baseK = mxmBaseSubjectKey(sl.now.subject);
          const palIdx = colorMap.has(baseK) ? colorMap.get(baseK) : 0;
          const pal = MXM_WM_PALETTE[palIdx % MXM_WM_PALETTE.length];
          const bg = isLab ? pal.lt : pal.t;
          palStyle = `--t:${bg};--b:${pal.b};`;
          cellCls += isLab ? 't lab' : 't';
          const tagHtml = !isLab && safeSpan === 2
            ? '<i>Double</i>'
            : (!isLab && safeSpan > 2 ? `<i>${safeSpan}P</i>` : '');
          bodyHtml = `<div class="cd">${esc(sl.now.subject)}</div><div class="tc">${esc(sl.now.teacher || '—')}</div><div class="hl">${esc(sl.now.hall || '—')}${tagHtml}</div>`;
        }

        const justify = (!sl.now?.subject && sl.state !== 'exam' && sl.state !== 'cancelled') ? 'justify-content:center;' : '';
        const [tipTitle, ...tipDetails] = weekSlotDetails(sl);
        cells.push(`
          <button type="button" class="${cellCls}" style="grid-column:${startCol}/${endCol};grid-row:${gridRow};${palStyle}${justify}" data-mxm-slot-ctx="1" data-mxm-date="${esc(d.date)}" data-mxm-period="${p}" ${slotTipAttr(tipTitle, d.date, p, safeSpan, periodStartEnd, ...tipDetails)}>
            ${bodyHtml}
          </button>
        `);
      }

      return dayHead + cells.join('');
    }).join('');

    const latestUpdated = days.map(d => d.updatedAt).filter(Boolean).sort().pop();
    return `
      <div class="mt">
        <div class="mt-compact-top">
          <div style="flex:1;min-width:240px">
            <div style="font-size:12px;color:var(--mut);display:flex;gap:6px;align-items:center">
              <button type="button" data-mxm-go="picker">Departments</button>
              <span>&rsaquo;</span>
              <button type="button" data-mxm-open-board="${esc(w.department?._id || S.activeDeptId)}">${esc(w.department?.name || 'Dept')}</button>
              <span>&rsaquo;</span>
              <button type="button" data-mxm-screen="month">${esc(w.classInfo.name)}</button>
            </div>
            <h1 style="margin:2px 0 0;font-size:24px;font-weight:700">${esc(w.classInfo.name)} &middot; ${esc(rangeLabel)}</h1>
            <div style="font-size:12px;color:var(--mut);margin-top:2px">${svgIcon(w.canEdit ? 'check' : 'eye', 13)} ${[esc(w.draftLabel), latestUpdated ? `Updated ${esc(formatStamp(latestUpdated))}` : '', w.canEdit ? '' : 'View only'].filter(Boolean).join(' &middot; ')}</div>
          </div>
          <div class="sg tt-hub-pills has-glider" style="width:200px">
            <span class="tt-hub-pill-glider" aria-hidden="true"></span>
            <button type="button" class="tt-hub-filter-btn" data-mxm-screen="month">Month</button>
            <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-screen="week">Week</button>
            <button type="button" class="tt-hub-filter-btn" data-mxm-screen="day">Day</button>
          </div>
          <button type="button" class="ib" data-mxm-shift-week="-7" aria-label="Previous week">${svgIcon('chevL', 16)}</button>
          <button type="button" class="ib" data-mxm-shift-week="7" aria-label="Next week">${svgIcon('chevR', 16)}</button>
          <button type="button" class="btn sm lt" data-mxm-open-versions="1">${svgIcon('clock', 14)} Version history</button>
        </div>

        <div class="mt-week-layout">
          <section class="card" style="padding:18px 20px;overflow-x:auto">
            ${w.monthSavedInManage === false
              ? renderMonthNotWeaved(formatMonthLabel(first.slice(0, 7)))
              : `<div class="mt-week-grid" style="--mxm-pcols:${maxP};--mxm-days:${Math.max(1, days.length)}">
                   ${breakLinesHtml}
                   <div class="mt-week-corner" style="grid-column:1;grid-row:1;"><b>Day /<br>Time</b></div>
                   ${periodHeaders.join('')}
                   ${dayRows}
                 </div>`
            }
          </section>

          <aside class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
            <div style="display:flex;align-items:center;justify-content:space-between">
              <h2 style="margin:0;font-size:18px;font-weight:700">This week</h2>
              <span class="tag peach">${changes.length} change${changes.length === 1 ? '' : 's'}</span>
            </div>
            <p style="margin:0;font-size:12.5px;color:var(--mut);line-height:1.45">Changes here apply to these dates only. The weekly timetable stays as it is.</p>

            <div style="display:flex;flex-direction:column;gap:8px;max-height:380px;overflow-y:auto">
              ${changes.length ? changes.map(ch => `
                <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:14px;background:#f7f6fc;border:1px solid var(--line)">
                  <div style="flex:1;min-width:0">
                    <b style="font-size:12.5px;display:block">${esc(formatPrettyDate(ch.date))} &middot; ${esc(ch.periodRange || `P${ch.period}`)} ${esc(ch.subject)}</b>
                    <span style="font-size:11.5px;color:var(--mut)">${esc(ch.detail)}</span>
                  </div>
                  ${ch.kind === 'exam'
                    ? '<span class="tag dark">Exam tab</span>'
                    : (w.canEdit ? `<button type="button" class="btn xs lt" data-mxm-reset-slot="${esc(ch.date)}" data-mxm-period="${Number(ch.period)}">Reset</button>` : '')
                  }
                </div>
              `).join('') : '<div style="font-size:12.5px;color:var(--mut);padding:8px 0">No changes this week. Every day follows the weekly timetable.</div>'}
            </div>

            <div class="nt">
              ${svgIcon('info', 16)}
              <div>${w.canEdit
                ? 'Right-click (or click) any slot in the grid to substitute, change hall, swap, cancel, or reset just that period.'
                : 'Click any slot to open its day and history. Only the department timetable coordinator can make changes.'}</div>
            </div>

            ${w.canEdit ? `<button type="button" class="btn lt" style="width:100%" data-mxm-open-reset="week">${svgIcon('reset', 15)} Reset this week</button>` : ''}
          </aside>
        </div>
      </div>
    `;
  }

  function renderSaturdayModeControl(day, canEdit) {
    if (!day || !day.isSaturday || day.dayType === 'leave') return '';
    const hasSep = Boolean(day.hasSeparateSatTT);
    const mode = day.saturdayMode || (hasSep ? 'Mode 1' : 'Mode 2');
    const order = day.saturdayDayOrder || day.saturdayFollows || 'Monday';
    const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    return `
      <div style="border-radius:12px;padding:10px 12px;background:#f6f5fb;border:1px solid var(--line);display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <b style="font-size:12px;color:var(--ink);">Saturday Mode</b>
          <span class="tag ${mode === 'Mode 1' ? 'lav' : 'peach'}" style="font-size:10.5px;">
            ${mode === 'Mode 1' ? 'Mode 1 · Separate Sat TT' : `Mode 2 · Follows ${esc(order.slice(0, 3))}`}
          </span>
        </div>
        ${canEdit ? `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${hasSep ? `
              <div class="sg" style="width:auto;min-width:190px;flex:1;">
                <button type="button" class="${mode === 'Mode 1' ? 'on' : ''}" data-mxm-sat-mode="Mode 1" data-mxm-sat-date="${esc(day.date)}">Mode 1 · Sat TT</button>
                <button type="button" class="${mode === 'Mode 2' ? 'on' : ''}" data-mxm-sat-mode="Mode 2" data-mxm-sat-date="${esc(day.date)}">Mode 2 · Day Order</button>
              </div>
            ` : `
              <span style="font-size:11.5px;color:var(--mut);">No separate Sat TT found &middot; Mode 2 (Day Order)</span>
            `}
            ${mode === 'Mode 2' ? `
              <select class="btn sm lt" style="padding:4px 8px;height:32px;font-size:12px;min-width:130px;" data-mxm-sat-order="1" data-mxm-sat-date="${esc(day.date)}" aria-label="Select Saturday day order">
                ${weekdays.map(w => `<option value="${w}" ${order === w ? 'selected' : ''}>${w} order</option>`).join('')}
              </select>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderDay() {
    const dResp = S.dayData;
    if (!dResp || !dResp.day) return renderSkeleton();
    const day = dResp.day;
    const versions = dResp.versions || [];
    const lunchAfter = Number(day.lunchAfter || 5);
    const curVer = versions[0];
    const cmpVer = S.compareVer || versions[1] || curVer;

    return `
      <div class="mt">
        <div class="mt-compact-top">
          <div style="flex:1;min-width:240px">
            <div style="font-size:12px;color:var(--mut);display:flex;gap:6px;align-items:center">
              <button type="button" data-mxm-go="picker">Departments</button>
              <span>&rsaquo;</span>
              <button type="button" data-mxm-open-board="${esc(dResp.department?._id || S.activeDeptId)}">${esc(dResp.department?.name || 'Dept')}</button>
              <span>&rsaquo;</span>
              <button type="button" data-mxm-screen="month">${esc(dResp.classInfo.name)}</button>
            </div>
            <h1 style="margin:2px 0 0;font-size:24px;font-weight:700">${esc(formatFullDateTitle(day.date))}</h1>
            <div style="font-size:12.5px;color:var(--mut);margin-top:2px">
              ${esc(day.source?.label || '')}${day.editCount ? ` plus ${day.editCount} edit${day.editCount > 1 ? 's' : ''}` : ''} &middot; ${esc(dResp.classInfo.timingSetLabel)}
            </div>
          </div>
          <div class="sg tt-hub-pills has-glider" style="width:200px">
            <span class="tt-hub-pill-glider" aria-hidden="true"></span>
            <button type="button" class="tt-hub-filter-btn" data-mxm-screen="month">Month</button>
            <button type="button" class="tt-hub-filter-btn" data-mxm-screen="week">Week</button>
            <button type="button" class="tt-hub-filter-btn on is-active" data-mxm-screen="day">Day</button>
          </div>
          <button type="button" class="ib" data-mxm-shift-day="-1" aria-label="Previous day">${svgIcon('chevL', 16)}</button>
          <button type="button" class="ib" data-mxm-shift-day="1" aria-label="Next day">${svgIcon('chevR', 16)}</button>
          ${dResp.canEdit && dResp.monthSavedInManage !== false ? `<button type="button" class="btn sm lt" id="mxm-day-reset-btn" data-mxm-reset-day-pop="${esc(day.date)}">${svgIcon('reset', 14)} Reset day</button>` : ''}
          <button type="button" class="btn sm ${S.showVersionDrawer ? 'pri' : 'lt'}" data-mxm-toggle-versions="1">${svgIcon('clock', 14)} Version history</button>
        </div>

        <div class="mt-day-layout ${S.showVersionDrawer ? 'with-drawer' : ''}">
          <section class="card" style="padding:22px 24px;display:flex;flex-direction:column;gap:12px">
            ${dResp.monthSavedInManage === false || day.monthNotWeaved
              ? renderMonthNotWeaved(formatMonthLabel(day.month || day.date.slice(0, 7)))
              : `
            ${renderSaturdayModeControl(day, dResp.canEdit)}
            ${day.dayType === 'leave'
              ? `<div class="mt-day-slot" style="background:repeating-linear-gradient(135deg,#f1f0f7 0 8px,#fbfbfe 8px 16px)">
                   <div><b>Leave day</b><div style="font-size:12.5px;color:var(--mut)">No timetable on this date (${esc(day.calendarComment || 'College calendar')})</div></div>
                 </div>`
              : (day.slots || []).map(sl => {
                  const tp = (day.timingSet?.periods || []).find(x => !x.isBreak && Number(x.periodNumber) === Number(sl.period));
                  const st = tp?.start || (DEFAULT_PERIOD_TIMES[sl.period - 1] && DEFAULT_PERIOD_TIMES[sl.period - 1][0]) || '';
                  const en = tp?.end || (DEFAULT_PERIOD_TIMES[sl.period - 1] && DEFAULT_PERIOD_TIMES[sl.period - 1][1]) || '';
                  const breakBar = sl.period === lunchAfter + 1
                    ? `<div style="display:flex;align-items:center;gap:10px;padding:4px 0;font-size:11px;font-weight:700;letter-spacing:0.06em;color:var(--mut)"><span style="width:78px;text-align:right">BREAK</span><span style="flex:1;height:1px;background:var(--line)"></span><span>Lunch break after P${lunchAfter}</span><span style="flex:1;height:1px;background:var(--line)"></span></div>`
                    : '';

                  let cardCls = 'mt-day-slot';
                  if (sl.state === 'exam') cardCls += ' exam';
                  else if (sl.state === 'cancelled') cardCls += ' cancelled';
                  else if (['edited', 'sub', 'added'].includes(sl.state)) cardCls += ' edited';
                  else if (!sl.now?.subject) cardCls += ' free';

                  const isChanged = ['edited', 'sub', 'added'].includes(sl.state);
                  const actionControls = dResp.canEdit && sl.state !== 'exam'
                    ? (sl.state === 'cancelled'
                        ? `<button type="button" class="btn xs lt" data-mxm-undo-cancel="${sl.period}">${svgIcon('reset', 13)} Undo</button>`
                        : !sl.now?.subject
                          ? `<button type="button" class="btn xs lt" data-mxm-add-slot="${sl.period}">${svgIcon('plus', 13)} Add a slot</button>`
                          : `
                            <div class="mt-day-actions">
                              <button type="button" class="mt-day-act-btn" title="Edit slot" data-mxm-act="edit_slot" data-mxm-period="${sl.period}">${svgIcon('edit', 14)}</button>
                              <button type="button" class="mt-day-act-btn" title="Substitute teacher" data-mxm-act="substitute" data-mxm-period="${sl.period}">${svgIcon('user', 14)}</button>
                              <button type="button" class="mt-day-act-btn" title="Change hall" data-mxm-act="change_hall" data-mxm-period="${sl.period}">${svgIcon('hall', 14)}</button>
                              <button type="button" class="mt-day-act-btn" title="Cancel period" data-mxm-act="cancel" data-mxm-period="${sl.period}">${svgIcon('cancel', 14)}</button>
                              ${isChanged ? `<button type="button" class="btn xs lt" data-mxm-reset-slot="${esc(day.date)}" data-mxm-period="${sl.period}">${svgIcon('reset', 13)} Reset</button>` : ''}
                            </div>
                          `)
                    : '';

                  return `
                    ${breakBar}
                    <div class="mt-day-row">
                      <div class="mt-day-time mono">
                        <b style="color:var(--ink)">${esc(st)}</b>
                        <span>${esc(en)}</span>
                      </div>
                      <div class="${cardCls}">
                        <div style="flex:1;min-width:0">
                          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                            <span class="mono" style="font-size:11.5px;opacity:0.7">P${sl.period}</span>
                            <b style="font-size:15px">${esc(sl.now?.subject || (sl.state === 'cancelled' ? sl.base?.subject : 'Free period'))}</b>
                            ${sl.state === 'sub' ? '<span class="tag dark">Substitute</span>' : ''}
                            ${sl.state === 'edited' && sl.now?.hall !== sl.base?.hall ? '<span class="tag peach">Hall changed</span>' : ''}
                            ${sl.state === 'cancelled' ? '<span class="tag peach">Cancelled</span>' : ''}
                            ${sl.state === 'exam' ? '<span class="tag lav">Exam overlay</span>' : ''}
                            ${sl.templateChangedUnderneath ? '<span class="tag peach">Weekly timetable changed</span>' : ''}
                          </div>
                          <div style="font-size:12.5px;margin-top:3px;opacity:0.85">
                            ${sl.state === 'cancelled'
                              ? `Cancelled by ${esc(sl.updatedBy || 'Coordinator')}`
                              : sl.state === 'sub'
                                ? `${esc(sl.sub?.toName)} for ${esc(sl.sub?.fromName)} &middot; ${esc(sl.now?.hall || 'TBA')}`
                                : sl.now?.subject
                                  ? `${esc(sl.now?.teacher || 'TBA')} &middot; ${esc(sl.now?.hall || 'TBA')}`
                                  : (dResp.canEdit ? 'Available period — add an activity or extra class' : 'No class in this period')
                            }
                          </div>
                          ${isChanged ? `
                            <div style="font-size:11.5px;color:var(--mut);margin-top:6px">
                              Weekly timetable: ${esc(sl.base?.subject || 'Free')} &middot; ${esc(sl.base?.teacher || '—')} &middot; ${esc(sl.base?.hall || '—')}
                              &nbsp;&nbsp;Now: <b style="color:var(--ink)">${esc(sl.now?.subject || 'Free')} &middot; ${esc(sl.now?.teacher || '—')} &middot; ${esc(sl.now?.hall || '—')}</b>
                            </div>
                          ` : ''}
                        </div>
                        ${actionControls}
                      </div>
                    </div>
                  `;
                }).join('')
            }
            `}
          </section>

          ${S.showVersionDrawer ? `
            <aside class="card dr" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px">
              <div style="display:flex;align-items:center;justify-content:space-between">
                <h2 style="margin:0;font-size:18px;font-weight:700">Version history</h2>
                <button type="button" class="ib" data-mxm-toggle-versions="1" aria-label="Close version history">${svgIcon('close', 16)}</button>
              </div>
              <div style="display:flex;flex-direction:column;gap:10px;max-height:380px;overflow-y:auto">
                ${versions.length ? versions.map((v, i) => `
                  <div style="border-radius:14px;padding:12px 14px;border:1px solid ${i === 0 ? '#1d1b3a' : 'var(--line)'};background:${i === 0 ? '#f4f3fb' : '#fff'}">
                    <div style="display:flex;align-items:center;gap:8px">
                      <b style="font-size:13px">Version ${v.versionNumber}</b>
                      ${i === 0 ? '<span class="tag dark">Current</span>' : ''}
                      <span class="mono" style="margin-left:auto;font-size:11px;color:var(--mut)">${esc(formatTimeShort(v.createdAt))}</span>
                    </div>
                    <div style="font-size:12.5px;margin-top:4px">${esc(v.summary || 'Snapshot')}</div>
                    <div style="font-size:11.5px;color:var(--mut);margin-top:2px">${esc(v.authorName || 'System')} &middot; ${esc(v.authorRole || '')}</div>
                    <div style="display:flex;gap:8px;margin-top:8px">
                      <button type="button" class="btn xs lt" data-mxm-cmp-ver="${v.versionNumber}">Compare</button>
                      ${i > 0 && dResp.canEdit ? `<button type="button" class="btn xs pri" data-mxm-restore-ver="${v.versionNumber}">Restore</button>` : ''}
                    </div>
                  </div>
                `).join('') : '<div style="font-size:12.5px;color:var(--mut)">No versions recorded yet.</div>'}
              </div>
              ${curVer && cmpVer ? `
                <div style="border-radius:14px;padding:12px 14px;background:#fff5f2;border:1px solid #ffd0c4">
                  <div style="font-size:10.5px;font-weight:700;letter-spacing:0.06em;color:var(--amD)">VERSION ${curVer.versionNumber} VS ${cmpVer.versionNumber}</div>
                  <div style="font-size:12.5px;margin-top:4px">${esc(computeVersionDiffText(curVer, cmpVer))}</div>
                </div>
              ` : ''}
              <div style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--mut);margin-top:auto">
                ${svgIcon('check', 14)}
                <span>${dResp.canEdit ? 'Every change is kept here, and you can go back to any version.' : 'Every change to this day is listed here.'}</span>
              </div>
            </aside>
          ` : ''}
        </div>
      </div>
    `;
  }

  function renderOverlay() {
    if (!S.overlayEl) {
      S.overlayEl = document.createElement('div');
      S.overlayEl.className = 'mt-overlay';
      document.body.appendChild(S.overlayEl);
    }

    const parts = [];

    if (S.popover) {
      const p = S.popover;
      const left = Math.min(window.innerWidth - 360, Math.max(16, p.x));
      const top = Math.min(window.innerHeight - 220, Math.max(16, p.y));
      if (p.type === 'board-cell') {
        parts.push(`
          <div class="mt-popover" style="left:${left}px;top:${top}px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
              <b style="font-size:14px">${esc(p.payload.className)} &middot; ${esc(formatPrettyDate(p.payload.date))}</b>
              <span class="tag peach">${p.payload.needsAtt ? 'Needs you' : 'Day'}</span>
            </div>
            <div style="font-size:12.5px;color:var(--mut);line-height:1.45">${esc(p.payload.summary)}</div>
            <div style="display:flex;gap:8px">
              <button type="button" class="btn pri sm" data-mxm-open-day-class="${esc(p.payload.classId)}" data-mxm-open-day-date="${esc(p.payload.date)}">Open day</button>
              <button type="button" class="btn lt sm" data-mxm-close-pop="1">Close</button>
            </div>
          </div>
        `);
      } else if (p.type === 'reset-day') {
        parts.push(`
          <div class="mt-popover" style="left:${left}px;top:${top}px">
            <b style="font-size:14px;display:flex;align-items:center;gap:8px">${svgIcon('reset', 15)} Reset ${esc(formatPrettyDate(p.payload.date))}?</b>
            <div style="font-size:12.5px;color:var(--mut);line-height:1.45">Day edits will be removed and this date will follow the weekly timetable again. A new version snapshot is saved so you can restore later.</div>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button type="button" class="btn lt sm" data-mxm-close-pop="1">Cancel</button>
              <button type="button" class="btn pri sm" data-mxm-confirm-reset-day="${esc(p.payload.date)}">Reset day</button>
            </div>
          </div>
        `);
      }
    }

    if (S.ctxMenu) {
      const m = S.ctxMenu;
      const left = Math.min(window.innerWidth - 260, Math.max(16, m.x));
      const top = Math.min(window.innerHeight - 340, Math.max(16, m.y));
      const sl = m.slot;
      const canAct = m.canEdit && sl?.state !== 'exam';
      parts.push(`
        <div class="mt-ctx-menu" style="left:${left}px;top:${top}px" role="menu">
          ${canAct ? `
            <button type="button" class="mi" data-mxm-ctx-act="edit_slot">${svgIcon('edit', 15)} Edit slot <em>Enter</em></button>
            <button type="button" class="mi" data-mxm-ctx-act="substitute">${svgIcon('user', 15)} Substitute teacher</button>
            <button type="button" class="mi" data-mxm-ctx-act="change_hall">${svgIcon('hall', 15)} Change hall</button>
            <button type="button" class="mi" data-mxm-ctx-act="swap">${svgIcon('swap', 15)} Swap with another period</button>
            ${sl?.state === 'cancelled'
              ? `<button type="button" class="mi" data-mxm-ctx-act="undo_cancel">${svgIcon('reset', 15)} Restore cancelled period</button>`
              : `<button type="button" class="mi danger" data-mxm-ctx-act="cancel">${svgIcon('cancel', 15)} Cancel this period</button>`
            }
            <button type="button" class="mi" data-mxm-ctx-act="copy">${svgIcon('copy', 15)} Copy <em>Ctrl C</em></button>
            ${S.clipboard ? `<button type="button" class="mi" data-mxm-ctx-act="paste">${svgIcon('paste', 15)} Paste (${esc(S.clipboard.subject || 'Slot')})</button>` : ''}
            <div style="height:1px;background:var(--line);margin:4px 6px"></div>
            <button type="button" class="mi" data-mxm-ctx-act="reset_slot">${svgIcon('reset', 15)} Reset to weekly timetable</button>
          ` : '<div style="padding:8px 12px;font-size:12px;color:var(--mut)">' + (m.canEdit ? 'Exam period, set in the Exam tab' : 'View only') + '</div>'}
          <button type="button" class="mi" data-mxm-ctx-act="open_day">${svgIcon('clock', 15)} Slot &amp; day history</button>
        </div>
      `);
    }

    if (S.modal) {
      const mod = S.modal;
      const ov = S.overview || {};
      const teachers = ov.teachers || [];
      const subjects = ov.subjects || [];
      const rooms = ov.rooms || [];

      if (mod.type === 'prepare') {
        const monthLabel = formatMonthLabel(S.month);
        const rows = mod.rows || [];
        const doneCount = rows.filter(r => r.status === 'done').length;
        const pct = rows.length ? Math.round((doneCount / rows.length) * 100) : (mod.running ? 35 : 0);
        parts.push(`
          <div class="mt-backdrop">
            <div class="mod" role="dialog" aria-modal="true">
              <div class="mh">
                <div style="flex:1">
                  <h2>Preparing ${esc(monthLabel)}</h2>
                  <p>Copying the timetable into every class and date</p>
                </div>
                <button type="button" class="ib" data-mxm-close-modal="1">${svgIcon('close', 16)}</button>
              </div>
              <div class="mb">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <span class="tag lav">From ${esc(S.boardData?.draftLabel || 'Production')}</span>
                  <span style="font-size:12.5px;color:var(--mut)">${rows.length} classes</span>
                </div>
                <div class="pg"><i style="width:${pct}%;background:#ff6b4a"></i></div>
                <div style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;color:var(--ink)">
                  <div style="display:flex;gap:8px;align-items:center">${svgIcon('check', 15)}<span>Working days get a copy of each class&rsquo;s weekly timetable.</span></div>
                  <div style="display:flex;gap:8px;align-items:center">${svgIcon('lock', 15)}<span>Leave days stay empty. Half days stop at lunch.</span></div>
                  <div style="display:flex;gap:8px;align-items:center">${svgIcon('flag', 15)}<span>Exams from the Exam tab are laid over the periods they cover.</span></div>
                  <div style="display:flex;gap:8px;align-items:center">${svgIcon('edit', 15)}<span>Days you have already edited are never touched.</span></div>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;font-size:12.5px;font-weight:700">
                  <span>Classes</span>
                  <span style="color:var(--mut)">${doneCount} of ${rows.length} done</span>
                </div>
                <div style="display:flex;flex-direction:column;gap:8px;max-height:220px;overflow-y:auto">
                  ${rows.map((r, k) => `
                    <div class="prow" style="--k:${k}">
                      <b style="width:100px">${esc(r.className)}</b>
                      <div class="pg"><i style="width:${r.pct || 0}%"></i></div>
                      <span class="mono" style="width:62px;text-align:right;font-size:11.5px;color:var(--mut)">${esc(r.status === 'done' ? 'Done' : (r.pct ? `${r.pct}%` : 'Waiting'))}</span>
                    </div>
                  `).join('')}
                </div>
              </div>
              <div class="mf">
                <span style="margin-right:auto;font-size:12px;color:var(--mut)">${mod.done ? 'All classes prepared.' : 'Preparing month instances…'}</span>
                <button type="button" class="btn lt" data-mxm-close-modal="1">${mod.done ? 'Close' : 'Stop'}</button>
                ${!mod.done && !mod.running ? `<button type="button" class="btn pri" data-mxm-run-prepare="1">Start prepare</button>` : ''}
              </div>
            </div>
          </div>
        `);
      } else if (mod.type === 'reset') {
        const clsName = mod.className || '';
        const monthLabel = formatMonthLabel(S.month);
        parts.push(`
          <div class="mt-backdrop">
            <div class="mod" role="dialog" aria-modal="true">
              <div class="mh">
                <div style="flex:1">
                  <h2>Reset to the weekly timetable?</h2>
                  <p>${esc(clsName)} &middot; ${esc(monthLabel)} &middot; Live timetable</p>
                </div>
                <button type="button" class="ib" data-mxm-close-modal="1">${svgIcon('close', 16)}</button>
              </div>
              <div class="mb">
                <div>
                  <label class="fl">What to reset</label>
                  <div class="sg">
                    <button type="button" class="${mod.scope === 'day' ? 'on' : ''}" data-mxm-reset-scope="day">This day</button>
                    <button type="button" class="${mod.scope === 'week' ? 'on' : ''}" data-mxm-reset-scope="week">This week</button>
                    <button type="button" class="${mod.scope === 'month' ? 'on' : ''}" data-mxm-reset-scope="month">Whole month</button>
                  </div>
                </div>
                <div class="nt warn">
                  ${svgIcon('warn', 16)}
                  <div>Edited days in this ${esc(mod.scope)} go back to the weekly timetable. Any active substitutions in scope are cancelled and affected teachers are notified.</div>
                </div>
                <div style="font-size:12.5px;color:var(--mut)">Exams and leave days are not touched. A reset snapshot is saved in Version history.</div>
                ${mod.scope === 'month' ? `
                  <div>
                    <label class="fl" for="mxm-reset-confirm-input">Type the class name (<b>${esc(clsName)}</b>) to confirm</label>
                    <input type="text" id="mxm-reset-confirm-input" class="fv" value="${esc(mod.confirmName || '')}" placeholder="${esc(clsName)}">
                  </div>
                ` : ''}
              </div>
              <div class="mf">
                <button type="button" class="btn lt" data-mxm-close-modal="1">Cancel</button>
                <button type="button" class="btn pri" data-mxm-confirm-reset-modal="1">Reset ${esc(mod.scope)}</button>
              </div>
            </div>
          </div>
        `);
      } else if (mod.type === 'slot-edit' || mod.type === 'sub' || mod.type === 'hall' || mod.type === 'swap') {
        const titleMap = {
          'slot-edit': `Edit P${mod.period} · ${formatPrettyDate(mod.date)}`,
          sub: `Substitute teacher · P${mod.period}`,
          hall: `Change hall · P${mod.period}`,
          swap: `Swap P${mod.period} with another period`
        };
        parts.push(`
          <div class="mt-backdrop">
            <div class="mod" role="dialog" aria-modal="true">
              <div class="mh">
                <div style="flex:1">
                  <h2>${esc(titleMap[mod.type])}</h2>
                  <p>Changes apply to ${esc(formatPrettyDate(mod.date))} only. The weekly timetable stays as it is.</p>
                </div>
                <button type="button" class="ib" data-mxm-close-modal="1">${svgIcon('close', 16)}</button>
              </div>
              <form id="mxm-slot-form" class="mb">
                ${mod.type === 'slot-edit' ? `
                  <div>
                    <label class="fl" for="mxm-f-subject">Subject / Event</label>
                    <select id="mxm-f-subject" class="fv" required>
                      <option value="">Choose subject</option>
                      ${mod.subject && !subjects.some(s => (s.shortName || s.name) === mod.subject) ? `<option value="${esc(mod.subject)}" selected>${esc(mod.subject)}</option>` : ''}
                      ${subjects.map(s => {
                        const val = s.shortName || s.name;
                        return `<option value="${esc(val)}" data-badge="${esc(s.code || '')}" ${mod.subject === val ? 'selected' : ''}>${esc(s.code ? `${s.code} · ${s.name}` : s.name)}</option>`;
                      }).join('')}
                    </select>
                  </div>
                  <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
                    <div>
                      <label class="fl" for="mxm-f-teacher">Teacher</label>
                      <select id="mxm-f-teacher" class="fv">
                        <option value="">Choose faculty</option>
                        ${mod.teacher && !teachers.some(t => t.name === mod.teacher) ? `<option value="${esc(mod.teacher)}" selected>${esc(mod.teacher)}</option>` : ''}
                        ${teachers.map(t => `<option value="${esc(t.name)}" data-id="${esc(t._id)}" data-track-id="${esc(t.trackId || '')}" data-badge="${esc(t.deptCode || '')}" ${mod.teacher === t.name ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
                      </select>
                    </div>
                    <div>
                      <label class="fl" for="mxm-f-hall">Hall / Room</label>
                      <select id="mxm-f-hall" class="fv">
                        <option value="">Choose hall</option>
                        ${mod.hall && !rooms.some(r => r.hallNo === mod.hall) ? `<option value="${esc(mod.hall)}" selected>${esc(mod.hall)}</option>` : ''}
                        ${rooms.map(r => `<option value="${esc(r.hallNo)}" data-badge="${esc(r.type || '')}" ${mod.hall === r.hallNo ? 'selected' : ''}>${esc(r.hallNo)} · ${esc(r.name || r.hallNo)}</option>`).join('')}
                      </select>
                    </div>
                  </div>
                ` : ''}
                ${mod.type === 'sub' ? `
                  <div>
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                      <label class="fl" for="mxm-f-teacher" style="margin:0;">Substitute teacher</label>
                      <button type="button" class="btn sm" id="mxm-btn-auto-suggest" data-mxm-auto-suggest="1" data-date="${esc(mod.date || '')}" data-period="${esc(mod.period || '')}" data-class-id="${esc(mod.classId || S.selectedClassId || '')}" style="background:var(--gLt,#dcfce7);color:var(--gD,#14532d);border:1px solid var(--gK,#15803d);font-weight:600;padding:4px 10px;border-radius:8px;cursor:pointer;font-size:11.5px;">Auto-Suggest Best</button>
                    </div>
                    <div id="mxm-auto-suggest-box" style="display:none;margin-bottom:8px;padding:8px 10px;border-radius:10px;background:var(--gP,#f3f8f4);border:1px solid var(--br,#cfe0d1);font-size:12px;"></div>
                    <select id="mxm-f-teacher" class="fv" required>
                      <option value="">Choose substitute faculty</option>
                      ${teachers.map(t => `<option value="${esc(t.name)}" data-id="${esc(t._id)}" data-track-id="${esc(t.trackId || '')}" data-badge="${esc(t.deptCode || '')}" ${mod.teacher === t.name ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
                    </select>
                  </div>
                  <div>
                    <label class="fl" for="mxm-f-reason">Reason (optional)</label>
                    <input type="text" id="mxm-f-reason" class="fv" value="${esc(mod.reason || '')}" placeholder="e.g. Faculty on leave">
                  </div>
                ` : ''}
                ${mod.type === 'hall' ? `
                  <div>
                    <label class="fl" for="mxm-f-hall">New hall / room</label>
                    <select id="mxm-f-hall" class="fv" required>
                      <option value="">Choose hall / room</option>
                      ${mod.hall && !rooms.some(r => r.hallNo === mod.hall) ? `<option value="${esc(mod.hall)}" selected>${esc(mod.hall)}</option>` : ''}
                      ${rooms.map(r => `<option value="${esc(r.hallNo)}" data-badge="${esc(r.type || '')}" ${mod.hall === r.hallNo ? 'selected' : ''}>${esc(r.hallNo)} · ${esc(r.name || r.hallNo)}</option>`).join('')}
                    </select>
                  </div>
                ` : ''}
                ${mod.type === 'swap' ? `
                  <div>
                    <label class="fl" for="mxm-f-target">Target period on ${esc(formatPrettyDate(mod.date))}</label>
                    <select id="mxm-f-target" class="fv">
                      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].filter(p => p !== Number(mod.period)).map(p => `<option value="${p}">Period P${p}</option>`).join('')}
                    </select>
                  </div>
                ` : ''}
              </form>
              <div class="mf">
                <button type="button" class="btn lt" data-mxm-close-modal="1">Cancel</button>
                <button type="submit" form="mxm-slot-form" class="btn pri">Save change</button>
              </div>
            </div>
          </div>
        `);
      }
    }

    S.overlayEl.innerHTML = parts.join('');
    bindOverlayEvents();
  }

  function render() {
    if (!S.mountEl) return;
    let html = '';
    if (S.loading) html = renderSkeleton();
    else if (S.screen === 'picker') html = renderPicker();
    else if (S.screen === 'faculty-picker') html = renderFacultyPicker();
    else if (S.screen === 'faculty-radar') html = renderFacultyRadar();
    else if (S.screen === 'room-picker') html = renderRoomPicker();
    else if (S.screen === 'board') html = renderBoard();
    else if (S.screen === 'month') html = renderMonth();
    else if (S.screen === 'week') html = renderWeek();
    else if (S.screen === 'day') html = renderDay();
    else if (S.screen === 'faculty-month') html = renderFacultyMonth();
    else if (S.screen === 'faculty-week') html = renderFacultyWeek();
    else if (S.screen === 'faculty-day') html = renderFacultyDay();
    else if (S.screen === 'room-month') html = renderRoomMonth();
    else if (S.screen === 'room-week') html = renderRoomWeek();
    else if (S.screen === 'room-day') html = renderRoomDay();
    else html = renderPicker();

    S.mountEl.innerHTML = html;
    bindContentEvents();
    renderOverlay();
  }

  async function apiGet(url) {
    const res = await global.apiCall('GET', url);
    return res && res.data ? res.data : res;
  }

  async function apiPost(url, body) {
    const res = await global.apiCall('POST', url, body);
    return res && res.data ? res.data : res;
  }

  const MIN_SKEL_MS = 450;

  function showSkeletonIfNeeded(kind = 'month') {
    const prevKind = S.loadingKind;
    S.loadingKind = kind;
    S.loading = true;
    const alreadySkel = S.mountEl && S.mountEl.querySelector('.ldb') && prevKind === kind;
    if (!alreadySkel) {
      render();
    }
    return Date.now();
  }

  async function finishSkeletonDelay(startedAt) {
    const reduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || !startedAt) return;
    const elapsed = Date.now() - startedAt;
    if (elapsed < MIN_SKEL_MS) {
      await new Promise(resolve => setTimeout(resolve, MIN_SKEL_MS - elapsed));
    }
  }

  async function loadOverview(keepScreen = false, nextScreen = '', initialRoute = null) {
    const routeHint = initialRoute || {};
    let fallbackKind = S.lastOverviewScreen || S.screen || 'picker';
    if (routeHint.mxmMode === 'week' || routeHint.mxmMode === 'day' || routeHint.mxmMode === 'month') {
      fallbackKind = routeHint.mxmMode;
    } else if (routeHint.mxmMode === 'board') {
      fallbackKind = 'board';
    } else if (routeHint.mxmMode === 'cards' || routeHint.mxmMode === 'faculty-cards') {
      fallbackKind = 'picker';
    } else if (routeHint.mxmCls || routeHint.mxmFaculty) {
      fallbackKind = 'month';
    } else if (routeHint.mxmDept) {
      fallbackKind = 'picker';
    }
    const initialKind = nextScreen || (keepScreen && S.screen ? S.screen : fallbackKind);
    const skelStart = showSkeletonIfNeeded(initialKind);
    try {
      const q = new URLSearchParams({ env: S.env });
      if (S.month) q.set('month', S.month);
      if (S.activeDeptId) q.set('deptId', S.activeDeptId);
      const data = await apiGet(`/mxm/overview?${q.toString()}`);
      S.overview = data;
      S.today = data.today || S.today;
      S.env = 'production';
      if (typeof S.onEnvSync === 'function') S.onEnvSync('production');
      if (!S.month) S.month = data.month;
      if (!S.activeDeptId) S.activeDeptId = data.activeDeptId || '';
      if (!keepScreen) {
        if (initialRoute && (initialRoute.mxmDept || initialRoute.mxmMode === 'cards' || initialRoute.mxmMode === 'faculty-cards' || initialRoute.mxmMode === 'faculty-radar' || initialRoute.mxmMode === 'room-cards' || initialRoute.mxmMode === 'board')) {
          await applyParsedRoute(initialRoute, skelStart, true);
          return;
        }
        if (data.user?.autoLandingDeptId) {
          S.activeDeptId = data.user.autoLandingDeptId;
        }
        S.lastOverviewScreen = 'picker';
        S.screen = 'picker';
      }
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load Manage × Matrix', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(!keepScreen || Boolean(initialRoute));
    }
  }

  async function applyParsedRoute(parsed, inheritedSkelStart = 0, isBoot = false) {
    if (!parsed || parsed.portal !== 'timetable' || parsed.tab !== 'manage-matrix') return;
    if (!S.overview) {
      await loadOverview(false, '', parsed);
      return;
    }
    const prevRestoring = S._restoringUrl;
    S._restoringUrl = true;
    try {
      S.env = 'production';
      if (typeof S.onEnvSync === 'function') S.onEnvSync('production');

      if (parsed.mxmDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.mxmDate)) {
        S.selectedDate = parsed.mxmDate;
        S.month = parsed.mxmDate.slice(0, 7);
      } else if (parsed.mxmMonth && /^\d{4}-\d{2}$/.test(parsed.mxmMonth)) {
        S.month = parsed.mxmMonth;
      }

      let targetDept = null;
      if (parsed.mxmDept) {
        targetDept = resolveDeptBySlug(parsed.mxmDept);
        if (!targetDept) {
          toast('Department not found or access denied', 'warn');
        } else {
          S.activeDeptId = String(targetDept._id);
        }
      }

      if (parsed.mxmCls) {
        const targetCls = resolveClassBySlug(parsed.mxmCls, S.activeDeptId);
        if (!targetCls) {
          toast('Class not found or access denied', 'warn');
        } else {
          S.activeClassId = String(targetCls._id);
          if (targetCls.deptId) S.activeDeptId = String(targetCls.deptId);
          if (parsed.mxmMode === 'day') {
            await loadClassDay(targetCls._id, parsed.mxmDate || S.selectedDate, { replaceUrl: true, inheritedSkelStart });
            return;
          }
          if (parsed.mxmMode === 'week') {
            await loadClassWeek(targetCls._id, parsed.mxmDate || S.selectedDate, { replaceUrl: true, inheritedSkelStart });
            return;
          }
          await loadClassMonth(targetCls._id, { replaceUrl: true, inheritedSkelStart });
          return;
        }
      }

      if (parsed.mxmRoom) {
        const targetRm = resolveRoomBySlug(parsed.mxmRoom);
        if (!targetRm) {
          toast('Room not found', 'warn');
        } else {
          S.activeRoomId = String(targetRm._id);
          S.lastOverviewScreen = 'room-picker';
          if (parsed.mxmMode === 'room-day') {
            await loadRoomDay(targetRm._id, parsed.mxmDate || S.selectedDate, { replaceUrl: true, inheritedSkelStart });
            return;
          }
          if (parsed.mxmMode === 'room-week') {
            await loadRoomWeek(targetRm._id, parsed.mxmDate || S.selectedDate, { replaceUrl: true, inheritedSkelStart });
            return;
          }
          await loadRoomMonth(targetRm._id, { replaceUrl: true, inheritedSkelStart });
          return;
        }
      }

      if (parsed.mxmMode === 'room-cards' || (parsed.query && parsed.query.view === 'rooms')) {
        S.lastOverviewScreen = 'room-picker';
        S.screen = 'room-picker';
        await finishSkeletonDelay(inheritedSkelStart);
        S.loading = false;
        render();
        syncMxmUrl(true);
        return;
      }

      if (parsed.mxmMode === 'faculty-radar' || (parsed.query && parsed.query.view === 'faculty-radar')) {
        S.lastOverviewScreen = 'faculty-radar';
        S.screen = 'faculty-radar';
        await finishSkeletonDelay(inheritedSkelStart);
        S.loading = false;
        render();
        syncMxmUrl(true);
        return;
      }

      if (parsed.mxmFaculty) {
        const targetFac = resolveFacultyBySlug(parsed.mxmFaculty, S.activeDeptId);
        if (!targetFac) {
          toast('Faculty member not found or access denied', 'warn');
        } else {
          S.activeFacultyId = String(targetFac._id);
          if (targetFac.deptId) S.activeDeptId = String(targetFac.deptId);
          S.lastOverviewScreen = 'faculty-picker';
          if (parsed.mxmMode === 'faculty-day') {
            await loadFacultyDay(targetFac._id, parsed.mxmDate || S.selectedDate, { replaceUrl: true, inheritedSkelStart });
            return;
          }
          if (parsed.mxmMode === 'faculty-week') {
            await loadFacultyWeek(targetFac._id, parsed.mxmDate || S.selectedDate, { replaceUrl: true, inheritedSkelStart });
            return;
          }
          await loadFacultyMonth(targetFac._id, { replaceUrl: true, inheritedSkelStart });
          return;
        }
      }

      if (parsed.mxmMode === 'faculty-cards' || (parsed.query && parsed.query.view === 'faculty')) {
        S.lastOverviewScreen = 'faculty-picker';
        S.screen = 'faculty-picker';
        await finishSkeletonDelay(inheritedSkelStart);
        S.loading = false;
        render();
        syncMxmUrl(true);
        return;
      }

      if (parsed.mxmMode === 'cards' || (parsed.query && parsed.query.view === 'cards')) {
        S.lastOverviewScreen = 'picker';
        S.screen = 'picker';
        await finishSkeletonDelay(inheritedSkelStart);
        S.loading = false;
        render();
        syncMxmUrl(true);
        return;
      }

      if ((parsed.mxmMode === 'board' || (parsed.query && parsed.query.view === 'board')) && (targetDept || S.overview?.user?.autoLandingDeptId)) {
        const deptId = targetDept ? String(targetDept._id) : S.overview.user.autoLandingDeptId;
        S.activeDeptId = deptId;
        S.lastOverviewScreen = 'board';
        await loadBoard(deptId, !isBoot, inheritedSkelStart, { replaceUrl: true });
        return;
      }

      if (targetDept) {
        S.activeDeptId = String(targetDept._id);
      } else if (!S.activeDeptId && S.overview?.user?.autoLandingDeptId) {
        S.activeDeptId = S.overview.user.autoLandingDeptId;
      }

      S.lastOverviewScreen = 'picker';
      S.screen = 'picker';
      await finishSkeletonDelay(inheritedSkelStart);
      S.loading = false;
      render();
      syncMxmUrl(true);
    } finally {
      S._restoringUrl = prevRestoring;
    }
  }

  async function loadBoard(deptId, setLoader = true, inheritedSkelStart = 0, urlOpts = {}) {
    const skelStart = setLoader ? showSkeletonIfNeeded('board') : inheritedSkelStart;
    try {
      S.activeDeptId = deptId || S.activeDeptId;
      const q = new URLSearchParams({ env: S.env, month: S.month });
      S.boardData = await apiGet(`/mxm/department/${encodeURIComponent(S.activeDeptId)}/board?${q.toString()}`);
      S.screen = 'board';
      S.lastOverviewScreen = 'board';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load department board', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadClassMonth(classId, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('month');
    try {
      S.activeClassId = classId || S.activeClassId;
      const q = new URLSearchParams({ env: S.env, month: S.month });
      S.monthData = await apiGet(`/mxm/class/${encodeURIComponent(S.activeClassId)}/month?${q.toString()}`);
      if (S.monthData?.department?._id) {
        S.activeDeptId = String(S.monthData.department._id);
      }
      if (!S.selectedDate || !S.selectedDate.startsWith(S.month)) {
        const todayMatch = (S.monthData.days || []).find(d => d.date === S.monthData.today);
        const firstWork = (S.monthData.days || []).find(d => d.dayType !== 'leave');
        S.selectedDate = (todayMatch || firstWork || S.monthData.days?.[0])?.date || '';
      }
      S.screen = 'month';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load class month', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadClassWeek(classId, dateStr, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('week');
    try {
      S.activeClassId = classId || S.activeClassId;
      S.selectedDate = dateStr || S.selectedDate || S.today;
      if (S.selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(S.selectedDate)) {
        S.month = S.selectedDate.slice(0, 7);
      }
      const q = new URLSearchParams({ env: S.env, date: S.selectedDate });
      S.weekData = await apiGet(`/mxm/class/${encodeURIComponent(S.activeClassId)}/week?${q.toString()}`);
      if (S.weekData?.department?._id) {
        S.activeDeptId = String(S.weekData.department._id);
      }
      S.screen = 'week';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load week matrix', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadClassDay(classId, dateStr, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('day');
    try {
      S.activeClassId = classId || S.activeClassId;
      S.selectedDate = dateStr || S.selectedDate || S.today;
      if (S.selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(S.selectedDate)) {
        S.month = S.selectedDate.slice(0, 7);
      }
      const q = new URLSearchParams({ env: S.env });
      S.dayData = await apiGet(`/mxm/class/${encodeURIComponent(S.activeClassId)}/day/${encodeURIComponent(S.selectedDate)}?${q.toString()}`);
      if (S.dayData?.department?._id) {
        S.activeDeptId = String(S.dayData.department._id);
      }
      S.compareVer = null;
      S.screen = 'day';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load day matrix', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadFacultyMonth(teacherId, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('month');
    try {
      S.activeFacultyId = teacherId || S.activeFacultyId;
      S.lastOverviewScreen = 'faculty-picker';
      const q = new URLSearchParams({ env: S.env, month: S.month });
      S.facultyMonthData = await apiGet(`/mxm/faculty/${encodeURIComponent(S.activeFacultyId)}/month?${q.toString()}`);
      if (S.facultyMonthData?.department?._id) {
        S.activeDeptId = String(S.facultyMonthData.department._id);
      }
      if (!S.selectedDate || !S.selectedDate.startsWith(S.month)) {
        const todayMatch = (S.facultyMonthData.days || []).find(d => d.date === S.facultyMonthData.today);
        const firstWork = (S.facultyMonthData.days || []).find(d => d.dayType !== 'leave');
        S.selectedDate = (todayMatch || firstWork || S.facultyMonthData.days?.[0])?.date || '';
      }
      S.screen = 'faculty-month';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load faculty month', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadFacultyWeek(teacherId, dateStr, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('week');
    try {
      S.activeFacultyId = teacherId || S.activeFacultyId;
      S.lastOverviewScreen = 'faculty-picker';
      S.selectedDate = dateStr || S.selectedDate || S.today;
      if (S.selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(S.selectedDate)) {
        S.month = S.selectedDate.slice(0, 7);
      }
      const q = new URLSearchParams({ env: S.env, date: S.selectedDate });
      S.facultyWeekData = await apiGet(`/mxm/faculty/${encodeURIComponent(S.activeFacultyId)}/week?${q.toString()}`);
      if (S.facultyWeekData?.department?._id) {
        S.activeDeptId = String(S.facultyWeekData.department._id);
      }
      S.screen = 'faculty-week';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load faculty week', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadFacultyDay(teacherId, dateStr, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('day');
    try {
      S.activeFacultyId = teacherId || S.activeFacultyId;
      S.lastOverviewScreen = 'faculty-picker';
      S.selectedDate = dateStr || S.selectedDate || S.today;
      if (S.selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(S.selectedDate)) {
        S.month = S.selectedDate.slice(0, 7);
      }
      const q = new URLSearchParams({ env: S.env, date: S.selectedDate });
      S.facultyDayData = await apiGet(`/mxm/faculty/${encodeURIComponent(S.activeFacultyId)}/day?${q.toString()}`);
      if (S.facultyDayData?.department?._id) {
        S.activeDeptId = String(S.facultyDayData.department._id);
      }
      S.screen = 'faculty-day';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load faculty day', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadRoomMonth(roomId, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('month');
    try {
      S.activeRoomId = roomId || S.activeRoomId;
      S.lastOverviewScreen = 'room-picker';
      const q = new URLSearchParams({ env: S.env, month: S.month });
      S.roomMonthData = await apiGet(`/mxm/room/${encodeURIComponent(S.activeRoomId)}/month?${q.toString()}`);
      if (!S.selectedDate || !S.selectedDate.startsWith(S.month)) {
        const todayMatch = (S.roomMonthData.days || []).find(d => d.date === S.roomMonthData.today);
        const firstWork = (S.roomMonthData.days || []).find(d => d.dayType !== 'leave');
        S.selectedDate = (todayMatch || firstWork || S.roomMonthData.days?.[0])?.date || '';
      }
      S.screen = 'room-month';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load room month', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadRoomWeek(roomId, dateStr, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('week');
    try {
      S.activeRoomId = roomId || S.activeRoomId;
      S.lastOverviewScreen = 'room-picker';
      S.selectedDate = dateStr || S.selectedDate || S.today;
      if (S.selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(S.selectedDate)) {
        S.month = S.selectedDate.slice(0, 7);
      }
      const q = new URLSearchParams({ env: S.env, date: S.selectedDate });
      S.roomWeekData = await apiGet(`/mxm/room/${encodeURIComponent(S.activeRoomId)}/week?${q.toString()}`);
      S.screen = 'room-week';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load room week', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function loadRoomDay(roomId, dateStr, urlOpts = {}) {
    const skelStart = urlOpts.inheritedSkelStart || showSkeletonIfNeeded('day');
    try {
      S.activeRoomId = roomId || S.activeRoomId;
      S.lastOverviewScreen = 'room-picker';
      S.selectedDate = dateStr || S.selectedDate || S.today;
      if (S.selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(S.selectedDate)) {
        S.month = S.selectedDate.slice(0, 7);
      }
      const q = new URLSearchParams({ env: S.env, date: S.selectedDate });
      S.roomDayData = await apiGet(`/mxm/room/${encodeURIComponent(S.activeRoomId)}/day?${q.toString()}`);
      S.screen = 'room-day';
      await finishSkeletonDelay(skelStart);
    } catch (err) {
      toast(err.message || 'Failed to load room day', 'error');
    } finally {
      S.loading = false;
      render();
      syncMxmUrl(Boolean(urlOpts.replaceUrl));
    }
  }

  async function runDayAction(classId, dateStr, payload, opts) {
    const o = opts || {};
    const exec = async () => {
      const data = await apiPost(`/mxm/class/${encodeURIComponent(classId)}/day/${encodeURIComponent(dateStr)}/action`, {
        env: S.env,
        ...payload
      });
      if (S.screen === 'day') {
        S.dayData = data;
      } else if (S.screen === 'month') {
        await loadClassMonth(classId);
        return data;
      } else if (S.screen === 'week') {
        await loadClassWeek(classId, S.selectedDate);
        return data;
      } else if (S.screen === 'board') {
        await loadBoard(S.activeDeptId, false);
        return data;
      }
      render();
      return data;
    };
    try {
      if (o.btn && typeof global.withBtn === 'function') {
        return await global.withBtn(o.btn, {
          busy: o.busy || 'Saving…',
          done: o.done || 'Saved',
          onDone: o.onDone
        }, exec);
      }
      const res = await exec();
      if (!o.silent) toast('Day change saved.', 'success');
      return res;
    } catch (err) {
      if (typeof global.dbToast === 'function') {
        global.dbToast('Couldn’t save the timetable day change', 'error', err);
      }
      if (o.rethrow) throw err;
    }
  }

  function findSlotForAction(dateStr, period) {
    if (S.screen === 'day' && S.dayData?.day) {
      return (S.dayData.day.slots || []).find(s => Number(s.period) === Number(period)) || null;
    }
    if (S.screen === 'week' && S.weekData?.days) {
      const d = S.weekData.days.find(x => x.date === dateStr);
      return d ? (d.slots || []).find(s => Number(s.period) === Number(period)) || null : null;
    }
    return null;
  }

  function openSlotModal(type, dateStr, period) {
    const sl = findSlotForAction(dateStr, period);
    S.modal = {
      type,
      date: dateStr,
      period: Number(period),
      subject: sl?.now?.subject || sl?.base?.subject || '',
      teacher: type === 'sub' ? '' : (sl?.now?.teacher || sl?.base?.teacher || ''),
      hall: sl?.now?.hall || sl?.base?.hall || '',
      reason: ''
    };
    S.ctxMenu = null;
    renderOverlay();
  }

  function openPrepareModal() {
    const deptClasses = (S.overview?.classes || []).filter(c => String(c.deptId) === String(S.activeDeptId));
    S.modal = {
      type: 'prepare',
      running: false,
      done: false,
      rows: deptClasses.map(c => ({ classId: c._id, className: c.name, pct: 0, status: 'waiting' }))
    };
    renderOverlay();
  }

  function bindContentEvents() {
    if (!S.mountEl) return;
    syncMxmGliders();

    S.mountEl.querySelectorAll('[data-mxm-pick-dept]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.activeDeptId = btn.dataset.mxmPickDept;
        render();
        syncMxmUrl(false);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-open-board]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (S.screen === 'board' && String(S.activeDeptId) === String(btn.dataset.mxmOpenBoard)) return;
        loadBoard(btn.dataset.mxmOpenBoard);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-go]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.mxmGo;
        if (target === S.screen) return;
        S.popover = null;
        S.ctxMenu = null;
        S.lastOverviewScreen = target;
        loadOverview(true, target).then(() => {
          S.screen = target;
          render();
          syncMxmUrl(false);
        });
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-open-class]').forEach(el => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('button') && e.target.closest('button') !== el && !el.matches('button')) return;
        loadClassMonth(el.dataset.mxmOpenClass);
      });
      if (!el.matches('button')) {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            loadClassMonth(el.dataset.mxmOpenClass);
          }
        });
      }
    });

    S.mountEl.querySelectorAll('[data-mxm-board-year]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.boardFilterYear = btn.dataset.mxmBoardYear;
        render();
      });
    });

    const bSearch = S.mountEl.querySelector('#mxm-board-search');
    if (bSearch) {
      bSearch.addEventListener('input', () => {
        const pos = bSearch.selectionStart;
        S.boardSearch = bSearch.value;
        render();
        const nextEl = S.mountEl.querySelector('#mxm-board-search');
        if (nextEl) {
          nextEl.focus();
          if (typeof pos === 'number') nextEl.setSelectionRange(pos, pos);
        }
      });
    }

    S.mountEl.querySelectorAll('[data-mxm-board-edited]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.boardOnlyEdited = !S.boardOnlyEdited;
        render();
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-board-cell]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const rect = btn.getBoundingClientRect();
        const rowCls = (S.boardData?.rows || []).find(r => String(r.classId) === String(btn.dataset.mxmBoardCell));
        S.popover = {
          type: 'board-cell',
          x: rect.left,
          y: rect.bottom + 8,
          payload: {
            classId: btn.dataset.mxmBoardCell,
            className: rowCls?.className || '',
            date: btn.dataset.mxmDate,
            needsAtt: btn.dataset.mxmAtt === '1',
            summary: btn.dataset.mxmSummary || ''
          }
        };
        renderOverlay();
        e.stopPropagation();
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-keep-mine]').forEach(btn => {
      btn.addEventListener('click', () => {
        runDayAction(btn.dataset.mxmKeepMine, btn.dataset.mxmDate, {
          action: 'keep_mine',
          period: Number(btn.dataset.mxmPeriod)
        });
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-month-action]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.mxmMonthAction;
        if (!action || !S.activeClassId) return;
        const busyLabel = action === 'publish'
          ? 'Saving & Publishing...'
          : (action === 'save_draft' ? 'Saving...' : 'Auto Filling the Month...');
        const doneLabel = action === 'publish'
          ? 'Published'
          : (action === 'save_draft' ? 'Saved' : 'Ready');
        try {
          const data = await runBtnWork(btn, busyLabel, doneLabel, () =>
            apiPost(`/mxm/class/${encodeURIComponent(S.activeClassId)}/month-action`, {
              env: S.env,
              month: S.month,
              action
            })
          );
          S.monthData = data;
          setTimeout(() => { render(); }, 550);
        } catch (_) {}
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-open-faculty]').forEach(el => {
      el.addEventListener('click', () => {
        loadFacultyMonth(el.dataset.mxmOpenFaculty);
      });
      if (!el.matches('button')) {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            loadFacultyMonth(el.dataset.mxmOpenFaculty);
          }
        });
      }
    });

    const fSearch = S.mountEl.querySelector('#mxm-faculty-search');
    if (fSearch) {
      fSearch.addEventListener('input', () => {
        const pos = fSearch.selectionStart;
        S.facultySearch = fSearch.value;
        render();
        const nextEl = S.mountEl.querySelector('#mxm-faculty-search');
        if (nextEl) {
          nextEl.focus();
          if (typeof pos === 'number') nextEl.setSelectionRange(pos, pos);
        }
      });
    }

    S.mountEl.querySelectorAll('[data-mxm-fselect-day]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.selectedDate = btn.dataset.mxmFselectDay;
        render();
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-fscreen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.mxmFscreen;
        if (target === 'faculty-month') loadFacultyMonth(S.activeFacultyId);
        else if (target === 'faculty-week') loadFacultyWeek(S.activeFacultyId, S.selectedDate);
        else if (target === 'faculty-day') loadFacultyDay(S.activeFacultyId, S.selectedDate);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-fopen-day-date]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dt = btn.dataset.mxmFopenDayDate || S.selectedDate;
        loadFacultyDay(S.activeFacultyId, dt);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-radar-fac]').forEach(btn => {
      btn.addEventListener('click', () => {
        const fid = btn.dataset.mxmRadarFac;
        const dt = btn.dataset.mxmRadarDate || S.selectedDate;
        if (fid) loadFacultyDay(fid, dt);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-open-room]').forEach(el => {
      el.addEventListener('click', () => {
        loadRoomMonth(el.dataset.mxmOpenRoom);
      });
      if (!el.matches('button')) {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            loadRoomMonth(el.dataset.mxmOpenRoom);
          }
        });
      }
    });

    S.mountEl.querySelectorAll('[data-mxm-room-type]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.roomTypeFilter = btn.dataset.mxmRoomType || 'ALL';
        render();
      });
    });

    const rSearch = S.mountEl.querySelector('#mxm-room-search');
    if (rSearch) {
      rSearch.addEventListener('input', () => {
        const pos = rSearch.selectionStart;
        S.roomSearch = rSearch.value;
        render();
        const nextEl = S.mountEl.querySelector('#mxm-room-search');
        if (nextEl) {
          nextEl.focus();
          if (typeof pos === 'number') nextEl.setSelectionRange(pos, pos);
        }
      });
    }

    S.mountEl.querySelectorAll('[data-mxm-rselect-day]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.selectedDate = btn.dataset.mxmRselectDay;
        render();
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-rscreen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.mxmRscreen;
        if (target === 'room-month') loadRoomMonth(S.activeRoomId);
        else if (target === 'room-week') loadRoomWeek(S.activeRoomId, S.selectedDate);
        else if (target === 'room-day') loadRoomDay(S.activeRoomId, S.selectedDate);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-ropen-day-date]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dt = btn.dataset.mxmRopenDayDate || S.selectedDate;
        loadRoomDay(S.activeRoomId, dt);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-shift-month]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.month = shiftMonth(S.month, Number(btn.dataset.mxmShiftMonth));
        if (S.screen === 'board') loadBoard(S.activeDeptId);
        else if (S.screen === 'month') loadClassMonth(S.activeClassId);
        else if (S.screen === 'faculty-month') loadFacultyMonth(S.activeFacultyId);
        else if (S.screen === 'room-month') loadRoomMonth(S.activeRoomId);
        else loadOverview(true);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-shift-week]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextDate = shiftDate(S.selectedDate || S.today, Number(btn.dataset.mxmShiftWeek));
        if (S.screen === 'faculty-week') loadFacultyWeek(S.activeFacultyId, nextDate);
        else if (S.screen === 'room-week') loadRoomWeek(S.activeRoomId, nextDate);
        else loadClassWeek(S.activeClassId, nextDate);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-shift-day]').forEach(btn => {
      btn.addEventListener('click', () => {
        const curDate = (S.screen === 'faculty-day'
          ? S.facultyDayData?.day?.date
          : (S.screen === 'room-day' ? S.roomDayData?.day?.date : S.dayData?.day?.date)) || S.selectedDate || S.today;
        const nextDate = shiftDate(curDate, Number(btn.dataset.mxmShiftDay));
        if (S.screen === 'faculty-day') loadFacultyDay(S.activeFacultyId, nextDate);
        else if (S.screen === 'room-day') loadRoomDay(S.activeRoomId, nextDate);
        else loadClassDay(S.activeClassId, nextDate);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-go-today]').forEach(btn => {
      btn.addEventListener('click', () => {
        const today = S.today || new Date().toISOString().slice(0, 10);
        S.month = today.slice(0, 7);
        S.selectedDate = today;
        if (S.screen === 'board') loadBoard(S.activeDeptId);
        else if (S.screen === 'faculty-month') loadFacultyMonth(S.activeFacultyId);
        else if (S.screen === 'room-month') loadRoomMonth(S.activeRoomId);
        else if (S.screen === 'faculty-radar') loadOverview(true);
        else loadClassMonth(S.activeClassId);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-select-day]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dt = btn.dataset.mxmSelectDay;
        S.selectedDate = dt;
        loadClassDay(S.activeClassId, dt);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-screen]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.mxmScreen;
        if (target === 'month') loadClassMonth(S.activeClassId);
        else if (target === 'week') loadClassWeek(S.activeClassId, S.selectedDate);
        else if (target === 'day') loadClassDay(S.activeClassId, S.selectedDate);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-open-day-date]').forEach(btn => {
      btn.addEventListener('click', () => {
        const cid = btn.dataset.mxmOpenDayClass || S.activeClassId;
        const dt = btn.dataset.mxmOpenDayDate || S.selectedDate;
        S.popover = null;
        loadClassDay(cid, dt);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-open-versions]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.showVersionDrawer = true;
        loadClassDay(S.activeClassId, S.selectedDate);
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-toggle-versions]').forEach(btn => {
      btn.addEventListener('click', () => {
        S.showVersionDrawer = !S.showVersionDrawer;
        render();
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-open-prepare]').forEach(btn => {
      btn.addEventListener('click', openPrepareModal);
    });

    S.mountEl.querySelectorAll('[data-mxm-open-reset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const clsName = S.monthData?.classInfo?.name || S.weekData?.classInfo?.name || S.dayData?.classInfo?.name || '';
        S.modal = {
          type: 'reset',
          scope: btn.dataset.mxmOpenReset || 'month',
          className: clsName,
          confirmName: ''
        };
        renderOverlay();
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-reset-day-pop]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const rect = btn.getBoundingClientRect();
        S.popover = {
          type: 'reset-day',
          x: rect.left - 120,
          y: rect.bottom + 8,
          payload: { date: btn.dataset.mxmResetDayPop }
        };
        renderOverlay();
        e.stopPropagation();
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-slot-ctx]').forEach(btn => {
      const openCtx = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const dateStr = btn.dataset.mxmDate;
        const p = Number(btn.dataset.mxmPeriod);
        const sl = findSlotForAction(dateStr, p);
        const rect = btn.getBoundingClientRect();
        S.ctxMenu = {
          x: e.clientX || rect.left + 12,
          y: e.clientY || rect.bottom + 4,
          date: dateStr,
          period: p,
          slot: sl,
          canEdit: Boolean(S.weekData?.canEdit)
        };
        renderOverlay();
      };
      btn.addEventListener('contextmenu', openCtx);
      btn.addEventListener('click', openCtx);
    });

    S.mountEl.querySelectorAll('[data-mxm-sat-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mxmSatMode;
        const dt = btn.dataset.mxmSatDate || S.selectedDate;
        const dayObj = S.screen === 'day'
          ? S.dayData?.day
          : (S.monthData?.days || []).find(d => d.date === dt);
        const order = dayObj?.saturdayDayOrder || dayObj?.saturdayFollows || 'Monday';
        runDayAction(S.activeClassId, dt, {
          action: 'set_saturday_mode',
          saturdayMode: mode,
          ...(mode === 'Mode 2' ? { saturdayDayOrder: order } : {})
        });
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-sat-order]').forEach(sel => {
      sel.addEventListener('change', () => {
        const dt = sel.dataset.mxmSatDate || S.selectedDate;
        runDayAction(S.activeClassId, dt, {
          action: 'set_saturday_mode',
          saturdayMode: 'Mode 2',
          saturdayDayOrder: sel.value
        });
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.mxmAct;
        const p = Number(btn.dataset.mxmPeriod);
        const dt = S.dayData?.day?.date || S.selectedDate;
        if (act === 'cancel') {
          runDayAction(S.activeClassId, dt, { action: 'cancel', period: p });
        } else if (act === 'edit_slot') {
          openSlotModal('slot-edit', dt, p);
        } else if (act === 'substitute') {
          openSlotModal('sub', dt, p);
        } else if (act === 'change_hall') {
          openSlotModal('hall', dt, p);
        }
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-add-slot]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dt = S.dayData?.day?.date || S.selectedDate;
        openSlotModal('slot-edit', dt, Number(btn.dataset.mxmAddSlot));
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-undo-cancel]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dt = S.dayData?.day?.date || S.selectedDate;
        runDayAction(S.activeClassId, dt, { action: 'undo_cancel', period: Number(btn.dataset.mxmUndoCancel) });
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-reset-slot]').forEach(btn => {
      btn.addEventListener('click', () => {
        runDayAction(S.activeClassId, btn.dataset.mxmResetSlot, {
          action: 'reset_slot',
          period: Number(btn.dataset.mxmPeriod)
        });
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-cmp-ver]').forEach(btn => {
      btn.addEventListener('click', () => {
        const vNum = Number(btn.dataset.mxmCmpVer);
        S.compareVer = (S.dayData?.versions || []).find(v => v.versionNumber === vNum) || null;
        render();
      });
    });

    S.mountEl.querySelectorAll('[data-mxm-restore-ver]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const vNum = Number(btn.dataset.mxmRestoreVer);
        const dt = S.dayData?.day?.date || S.selectedDate;
        try {
          S.dayData = await runBtnWork(btn, 'Restoring...', 'Ready', () =>
            apiPost(`/mxm/class/${encodeURIComponent(S.activeClassId)}/day/${encodeURIComponent(dt)}/restore`, {
              env: S.env,
              versionNumber: vNum
            })
          );
          setTimeout(() => { render(); }, 500);
        } catch (_) {}
      });
    });
  }

  function bindOverlayEvents() {
    if (!S.overlayEl) return;

    S.overlayEl.querySelectorAll('[data-mxm-close-pop]').forEach(btn => {
      btn.addEventListener('click', () => { S.popover = null; renderOverlay(); });
    });

    S.overlayEl.querySelectorAll('[data-mxm-open-day-date]').forEach(btn => {
      btn.addEventListener('click', () => {
        const cid = btn.dataset.mxmOpenDayClass || S.activeClassId;
        const dt = btn.dataset.mxmOpenDayDate;
        S.popover = null;
        renderOverlay();
        loadClassDay(cid, dt);
      });
    });

    S.overlayEl.querySelectorAll('[data-mxm-confirm-reset-day]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dt = btn.dataset.mxmConfirmResetDay;
        S.popover = null;
        renderOverlay();
        runDayAction(S.activeClassId, dt, { action: 'reset_day' });
      });
    });

    S.overlayEl.querySelectorAll('[data-mxm-ctx-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.mxmCtxAct;
        const m = S.ctxMenu;
        S.ctxMenu = null;
        renderOverlay();
        if (!m) return;
        if (act === 'open_day') {
          S.showVersionDrawer = true;
          loadClassDay(S.activeClassId, m.date);
        } else if (act === 'copy') {
          const sl = m.slot;
          S.clipboard = {
            subject: sl?.now?.subject || sl?.base?.subject || '',
            teacher: sl?.now?.teacher || sl?.base?.teacher || '',
            hall: sl?.now?.hall || sl?.base?.hall || '',
            kind: sl?.now?.kind || 'single'
          };
          toast(`Copied ${S.clipboard.subject || 'slot'}`, 'success');
        } else if (act === 'paste' && S.clipboard) {
          runDayAction(S.activeClassId, m.date, {
            action: 'edit_slot',
            period: m.period,
            subject: S.clipboard.subject,
            teacher: S.clipboard.teacher,
            hall: S.clipboard.hall,
            kind: S.clipboard.kind
          });
        } else if (act === 'cancel' || act === 'undo_cancel' || act === 'reset_slot') {
          runDayAction(S.activeClassId, m.date, { action: act, period: m.period });
        } else if (act === 'edit_slot') {
          openSlotModal('slot-edit', m.date, m.period);
        } else if (act === 'substitute') {
          openSlotModal('sub', m.date, m.period);
        } else if (act === 'change_hall') {
          openSlotModal('hall', m.date, m.period);
        } else if (act === 'swap') {
          openSlotModal('swap', m.date, m.period);
        }
      });
    });

    S.overlayEl.querySelectorAll('[data-mxm-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => { S.modal = null; renderOverlay(); });
    });

    S.overlayEl.querySelectorAll('[data-mxm-run-prepare]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!S.modal) return;
        try {
          const data = await runBtnWork(btn, 'Preparing...', 'Ready', () =>
            apiPost(`/mxm/department/${encodeURIComponent(S.activeDeptId)}/prepare-month`, {
              month: S.month,
              env: S.env
            })
          );
          S.modal.rows = data.classes || [];
          S.modal.running = false;
          S.modal.done = true;
          renderOverlay();
          if (S.screen === 'board') loadBoard(S.activeDeptId, false);
        } catch (_) {
          if (S.modal) S.modal.running = false;
        }
      });
    });

    S.overlayEl.querySelectorAll('[data-mxm-reset-scope]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!S.modal) return;
        S.modal.scope = btn.dataset.mxmResetScope;
        renderOverlay();
      });
    });

    const resetInput = S.overlayEl.querySelector('#mxm-reset-confirm-input');
    if (resetInput) {
      resetInput.addEventListener('input', () => {
        if (S.modal) S.modal.confirmName = resetInput.value;
      });
    }

    S.overlayEl.querySelectorAll('[data-mxm-confirm-reset-modal]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!S.modal) return;
        try {
          await runBtnWork(btn, 'Resetting...', 'Ready', () =>
            apiPost(`/mxm/class/${encodeURIComponent(S.activeClassId)}/reset`, {
              env: S.env,
              scope: S.modal.scope,
              date: S.selectedDate || S.today,
              month: S.month,
              confirmName: S.modal.confirmName || ''
            })
          );
          S.modal = null;
          renderOverlay();
          if (S.screen === 'week') loadClassWeek(S.activeClassId, S.selectedDate);
          else if (S.screen === 'month') loadClassMonth(S.activeClassId);
          else if (S.screen === 'day') loadClassDay(S.activeClassId, S.selectedDate);
        } catch (_) {}
      });
    });

    const slotForm = S.overlayEl.querySelector('#mxm-slot-form');
    if (slotForm) {
      if (global.SearchableDropdown && typeof global.SearchableDropdown.attach === 'function') {
        const subSel = slotForm.querySelector('#mxm-f-subject');
        const tchSel = slotForm.querySelector('#mxm-f-teacher');
        const hallSel = slotForm.querySelector('#mxm-f-hall');
        if (subSel && subSel.tagName === 'SELECT') global.SearchableDropdown.attach(subSel, { placeholder: 'Choose subject', searchPlaceholder: 'Search subjects...' });
        if (tchSel && tchSel.tagName === 'SELECT') global.SearchableDropdown.attach(tchSel, { placeholder: 'Choose faculty', searchPlaceholder: 'Search faculty...' });
        if (hallSel && hallSel.tagName === 'SELECT') global.SearchableDropdown.attach(hallSel, { placeholder: 'Choose hall / room', searchPlaceholder: 'Search rooms...' });
      }
      slotForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const mod = S.modal;
        if (!mod) return;
        const payload = { period: mod.period };
        if (mod.type === 'slot-edit') {
          payload.action = 'edit_slot';
          payload.subject = S.overlayEl.querySelector('#mxm-f-subject')?.value || '';
          payload.teacher = S.overlayEl.querySelector('#mxm-f-teacher')?.value || '';
          payload.hall = S.overlayEl.querySelector('#mxm-f-hall')?.value || '';
        } else if (mod.type === 'sub') {
          payload.action = 'substitute';
          const tchEl = S.overlayEl.querySelector('#mxm-f-teacher');
          payload.teacher = tchEl?.value || '';
          payload.reason = S.overlayEl.querySelector('#mxm-f-reason')?.value || '';
          if (!payload.teacher) {
            toast('Please select a substitute teacher', 'error');
            return;
          }
          const opt = tchEl?.selectedOptions?.[0];
          const match = (S.overview?.teachers || []).find(t => t.name.toLowerCase() === payload.teacher.toLowerCase());
          if (opt && opt.dataset.id) {
            payload.teacherId = opt.dataset.id;
            payload.teacherTrackId = opt.dataset.trackId || '';
          } else if (match) {
            payload.teacherId = match._id;
            payload.teacherTrackId = match.trackId || '';
          }
        } else if (mod.type === 'hall') {
          payload.action = 'change_hall';
          payload.hall = S.overlayEl.querySelector('#mxm-f-hall')?.value || '';
        } else if (mod.type === 'swap') {
          payload.action = 'swap';
          payload.targetPeriod = Number(S.overlayEl.querySelector('#mxm-f-target')?.value || 1);
        }
        const submitBtn = S.overlayEl ? S.overlayEl.querySelector('button[type="submit"], .mxm-btn-pri') : null;
        await runDayAction(S.activeClassId, mod.date, payload, {
          btn: submitBtn,
          busy: 'Saving…',
          done: 'Saved',
          onDone: () => {
            S.modal = null;
            renderOverlay();
          }
        });
      });
    }
  }

  function computeVersionDiffText(curVer, cmpVer) {
    if (!curVer || !cmpVer) return 'Select two versions to compare';
    if (curVer.versionNumber === cmpVer.versionNumber) return curVer.diffText || 'Same version';
    const curSlots = Array.isArray(curVer.snapshot?.slots) ? curVer.snapshot.slots : [];
    const cmpSlots = Array.isArray(cmpVer.snapshot?.slots) ? cmpVer.snapshot.slots : [];
    const diffs = [];
    for (const cSlot of curSlots) {
      const oSlot = cmpSlots.find(s => Number(s.period) === Number(cSlot.period));
      const cText = cSlot.state === 'cancelled' ? 'Cancelled' : `${cSlot.now?.subject || 'Free'} (${cSlot.now?.teacher || '—'} · ${cSlot.now?.hall || '—'})`;
      const oText = !oSlot ? 'Free' : (oSlot.state === 'cancelled' ? 'Cancelled' : `${oSlot.now?.subject || 'Free'} (${oSlot.now?.teacher || '—'} · ${oSlot.now?.hall || '—'})`);
      if (cText !== oText || cSlot.state !== oSlot?.state) {
        diffs.push(`P${cSlot.period}: ${oText} -> ${cText}`);
      }
    }
    return diffs.length ? diffs.join(' · ') : (cmpVer.diffText || curVer.diffText || 'No slot differences');
  }

  function onDocKeyDown(e) {
    if (e.key === 'Escape') {
      let changed = false;
      if (S.ctxMenu) { S.ctxMenu = null; changed = true; }
      if (S.popover) { S.popover = null; changed = true; }
      if (S.modal) { S.modal = null; changed = true; }
      if (changed) renderOverlay();
    }
  }

  function onDocClick(e) {
    if (S.ctxMenu && !e.target.closest('.mt-ctx-menu')) {
      S.ctxMenu = null;
      renderOverlay();
    }
    if (S.popover && !e.target.closest('.mt-popover') && !e.target.closest('[data-mxm-board-cell]') && !e.target.closest('[data-mxm-reset-day-pop]')) {
      S.popover = null;
      renderOverlay();
    }
  }

  function setEnv() {
    S.env = 'production';
    if (typeof S.onEnvSync === 'function') S.onEnvSync('production');
  }

  function mount(el, opts = {}) {
    S.mountEl = el;
    S.env = 'production';
    if (typeof opts.onEnvSync === 'function') S.onEnvSync = opts.onEnvSync;
    if (!mount._docBound) {
      document.addEventListener('click', onDocClick);
      document.addEventListener('keydown', onDocKeyDown);
      mount._docBound = true;
    }
    const parsedRoute = opts.initialRoute
      || (global.MusterRoute ? global.MusterRoute.parse(window.location.pathname, window.location.search) : null);
    const mxmRoute = (parsedRoute && parsedRoute.tab === 'manage-matrix') ? parsedRoute : null;
    loadOverview(false, '', mxmRoute);
  }

  function unmount() {
    S.popover = null;
    S.ctxMenu = null;
    S.modal = null;
    if (S.overlayEl) {
      S.overlayEl.innerHTML = '';
    }
  }

  global.TTMxm = {
    render: renderSkeleton,
    mount,
    unmount,
    setEnv,
    getUrl: buildCurrentUrl,
    navigateFromUrl: (parsed) => applyParsedRoute(parsed)
  };
})(window);


// ── TTC Auto-Suggest Substitute delegated handler (no HOD, junior role, low load, +30% class faculty) ──
if (typeof document !== 'undefined' && !window.__mxmAutoSuggestBound) {
  window.__mxmAutoSuggestBound = true;
  document.addEventListener('click', async function (ev) {
    const pickBtn = ev.target && ev.target.closest ? ev.target.closest('[data-mxm-pick-sub]') : null;
    if (pickBtn) {
      const sel = document.getElementById('mxm-f-teacher');
      if (sel) {
        const name = pickBtn.getAttribute('data-name') || '';
        const id = pickBtn.getAttribute('data-id') || '';
        const tr = pickBtn.getAttribute('data-track') || '';
        let opt = Array.from(sel.options).find(o => (tr && o.getAttribute('data-track-id') === tr) || (id && o.getAttribute('data-id') === id) || o.value === name);
        if (!opt && name) {
          opt = document.createElement('option');
          opt.value = name;
          opt.textContent = name;
          opt.setAttribute('data-id', id);
          opt.setAttribute('data-track-id', tr);
          sel.appendChild(opt);
        }
        if (opt) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      return;
    }

    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-mxm-auto-suggest]') : null;
    if (!btn) return;
    const box = document.getElementById('mxm-auto-suggest-box');
    const dt = btn.getAttribute('data-date') || new Date().toISOString().slice(0, 10);
    const pr = btn.getAttribute('data-period') || '1';
    const cid = btn.getAttribute('data-class-id') || '';
    if (box) {
      box.style.display = 'block';
      box.textContent = 'Ranking free non-HOD faculty (junior role, low load, +30% class match)…';
    }
    try {
      const tok = (typeof getToken === 'function' ? getToken() : null) || sessionStorage.getItem('eams_token') || '';
      const qs = '?date=' + encodeURIComponent(dt) + '&period=' + encodeURIComponent(pr) + (cid ? '&classId=' + encodeURIComponent(cid) : '');
      const res = await fetch('/api/substitution/auto-suggest' + qs, {
        headers: tok ? { Authorization: 'Bearer ' + tok } : {}
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
      const cands = Array.isArray(json.candidates) ? json.candidates.slice(0, 5) : [];
      if (!box) return;
      if (!cands.length) {
        box.textContent = 'No free non-HOD substitute candidates found for this period.';
        return;
      }
      const escLocal = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      box.innerHTML = '<div style="font-weight:700;color:var(--gD,#14532d);margin-bottom:6px;font-size:11.5px;">Top Suggested Substitutes (Non-HOD · Click to select)</div>' +
        '<div style="display:flex;flex-direction:column;gap:5px;">' +
        cands.map((c, idx) =>
          '<button type="button" data-mxm-pick-sub="1" data-name="' + escLocal(c.name) + '" data-id="' + escLocal(c._id || '') + '" data-track="' + escLocal(c.trackId || '') + '" ' +
          'style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;text-align:left;padding:6px 9px;border-radius:8px;border:1px solid var(--br,#cfe0d1);background:#fff;cursor:pointer;font-size:12px;">' +
            '<span><strong>' + (idx === 0 ? '★ ' : '') + escLocal(c.name) + '</strong> <span style="color:var(--tmu,#526656);">(' + escLocal(c.designation || 'Faculty') + ' · ' + escLocal(c.todayPeriods) + 'p today)</span></span>' +
            '<span style="font-size:10.5px;color:var(--gD,#14532d);font-weight:600;">' + escLocal((c.tags || []).slice(0, 2).join(' · ')) + '</span>' +
          '</button>'
        ).join('') +
        '</div>';
    } catch (err) {
      if (box) box.textContent = (err && err.message) || 'Auto-suggest failed.';
    }
  });
}
