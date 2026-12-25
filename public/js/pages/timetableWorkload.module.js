/**
 * public/js/pages/timetableWorkload.module.js
 * Redesigned Faculty Workload & Schedule UI/UX for the Timetable portal.
 * Matches dev/plan/ongoing/New folder specification with smooth animations
 * while preserving all Muster workload, prep load, policy, blend, and env concepts.
 */
(function (global) {
  'use strict';

  const uiState = {
    filter: 'all', // 'all' | 'over' | 'ok' | 'low' | 'none'
    searchQuery: '',
    sortDesc: true,
    expandedFaculty: null,
    settingsDeptId: '',
    settingsRules: null
  };

  let _lastCtx = null;
  let _skipRowEntrance = false;
  let _lastGliderRect = null;

  function esc(v) {
    if (typeof global.esc === 'function') return global.esc(v);
    return String(v ?? '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '??';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function statusKey(row) {
    const hasPol = Boolean(row.hasPolicy && row.allowedMax !== null && row.allowedMax > 0);
    if (!hasPol) return 'none';
    if (row.overLimit) return 'over';
    if (row.belowMin) return 'low';
    return 'ok';
  }

  const STATUS_META = {
    over: { label: 'Over limit', cls: 'is-over', dot: '#C62828' },
    ok: { label: 'Within range', cls: 'is-ok', dot: '#66BB6A' },
    low: { label: 'Below minimum', cls: 'is-low', dot: '#D97706' },
    none: { label: 'No policy', cls: 'is-none', dot: '#9AA89A' }
  };

  function statusLabel(row) {
    return STATUS_META[statusKey(row)].label;
  }

  function statusPillHtml(row) {
    const key = statusKey(row);
    const meta = STATUS_META[key];
    return `<span class="wl-status-chip ${meta.cls}">${esc(meta.label)}</span>`;
  }

  function resolveTeacherRole(lim, sum) {
    const raw = (lim && lim.tDoc && lim.tDoc.designation) || (sum && sum.desig) || '';
    const cleaned = String(raw).trim();
    if (!cleaned || cleaned.toLowerCase() === 'default' || cleaned.toLowerCase() === 'policy') {
      return 'Faculty';
    }
    return cleaned;
  }

  function resolveDepartmentTitle(facultyRows) {
    const fullNames = new Set();
    const codes = new Set();
    facultyRows.forEach(r => {
      const tDoc = r.tDoc;
      const dObj = tDoc && tDoc.deptId && typeof tDoc.deptId === 'object' ? tDoc.deptId : null;
      const full = (dObj && dObj.name) || (tDoc && tDoc.department) || '';
      if (full && String(full).trim().length > 6) {
        fullNames.add(String(full).trim());
      } else if (r.dept) {
        codes.add(r.dept);
      }
    });
    if (fullNames.size === 1) return Array.from(fullNames)[0];
    if (fullNames.size > 1) return 'All Departments';
    if (codes.size === 1) return Array.from(codes)[0];
    return 'All Departments';
  }

  function buildExpandedCourses(row) {
    const entries = Array.isArray(row.entries) ? row.entries : [];
    const satMode = typeof global.getEffectiveSaturdayMode === 'function'
      ? (global.getEffectiveSaturdayMode() === 2 ? 'Mode 2' : 'Mode 1')
      : 'Mode 1';

    if (!entries.length) {
      const fallback = Array.from(row.subjectDetails ? row.subjectDetails.values() : []);
      return fallback
        .map(item => ({
          code: item.name,
          type: item.type || 'Theory',
          sections: Array.from(item.sections || []).join(', ') || '—',
          hours: Number(item.hours || 0),
          sharePct: row.workload ? Math.round((Number(item.hours || 0) / row.workload) * 100) : 0,
          blendTeachersLabel: item.blendTeachersLabel || ''
        }))
        .sort((a, b) => b.hours - a.hours);
    }

    const sessions = new Map();
    entries.forEach(e => {
      if (!e || e.isSpanContinuation || Number(e.spanIndex) > 0) return;
      const isSat = String(e.day || '').toLowerCase().startsWith('sat');
      if (isSat && satMode !== 'Mode 2') return;

      const pNum = parseInt(String(e.period || '').replace(/\D+/g, ''), 10) || 1;
      const setCode = e.timingSetCode || 'SET_1';
      const sKey = e.combinedGroupId
        ? ('comb_' + String(e.combinedGroupId))
        : (String(e.day || '') + '_' + pNum + '_' + setCode);

      if (!sessions.has(sKey)) {
        const dur = Math.max(1, Number(e.span || e.duration || 1));
        const isActivity = Boolean(e.activityId || e.activityLabel || e.type === 'activity' || e.kind === 'activity');
        const isLab = Boolean(
          e.isLab === true ||
          e.kind === 'lab' ||
          e.type === 'Lab' ||
          e.part === 'lab' ||
          /\b(?:lab|laboratory)\b|-L$/i.test(String(e.subject || ''))
        );
        sessions.set(sKey, {
          code: e.subject || e.activityLabel || 'Scheduled Slot',
          type: isActivity ? 'Activity' : (isLab ? 'Lab' : 'Theory'),
          hours: dur,
          sections: new Set(e.section || e.className ? [e.section || e.className] : []),
          blendTeachersLabel: e.blendTeachersLabel || ''
        });
      } else {
        const rec = sessions.get(sKey);
        if (e.section || e.className) rec.sections.add(e.section || e.className);
        if (!rec.blendTeachersLabel && e.blendTeachersLabel) rec.blendTeachersLabel = e.blendTeachersLabel;
      }
    });

    const grouped = new Map();
    sessions.forEach(sess => {
      const secArr = Array.from(sess.sections).sort();
      const secStr = secArr.join(', ') || '—';
      const gKey = `${sess.code}||${sess.type}||${secStr}`;
      if (!grouped.has(gKey)) {
        grouped.set(gKey, {
          code: sess.code,
          type: sess.type,
          sections: secStr,
          hours: 0,
          blendTeachersLabel: sess.blendTeachersLabel
        });
      }
      const gRec = grouped.get(gKey);
      gRec.hours += sess.hours;
      if (!gRec.blendTeachersLabel && sess.blendTeachersLabel) {
        gRec.blendTeachersLabel = sess.blendTeachersLabel;
      }
    });

    const denom = Math.max(1, Number(row.workload || 0));
    return Array.from(grouped.values())
      .map(c => ({
        ...c,
        sharePct: row.workload ? Math.round((c.hours / denom) * 100) : 0
      }))
      .sort((a, b) => b.hours - a.hours || a.code.localeCompare(b.code));
  }

  function collectFacultyDataset(ctx) {
    const entries = ctx.getAllClassesEntries();
    const annotatedAll = ctx.getAnnotatedTeacherViewEntries(entries);
    const ctxForWl = typeof ctx.buildClientRuleContext === 'function'
      ? ctx.buildClientRuleContext(annotatedAll)
      : null;

    const rawTeachers = (ctx.TEACHERS && ctx.TEACHERS.length)
      ? ctx.TEACHERS
      : [...new Set((annotatedAll || []).map(e => e.teacher).filter(Boolean))];
    // Only the signed-in user's department staff are listed (a TTC sees their own department's load,
    // not the load of other departments' staff who teach into the same classes).
    const deptScopeId = String(ctx.userDeptId || '');
    const teacherDeptId = tDoc => {
      const d = tDoc && tDoc.deptId;
      return d ? String(d._id || d.id || d) : '';
    };
    const inScope = name => {
      if (!deptScopeId) return true;
      try {
        const lim = ctx.getTeacherPolicyLimits(name, null);
        return teacherDeptId(lim && lim.tDoc) === deptScopeId;
      } catch (_) {
        return false;
      }
    };
    const teachers = [...new Set(rawTeachers)].filter(Boolean).filter(inScope).sort((a, b) => a.localeCompare(b));

    const activeNamesSet = new Set();
    annotatedAll.forEach(e => {
      if (e && e.teacher) activeNamesSet.add(e.teacher);
    });
    const selectedTeacher = (!ctx.selectedFaculty || ctx.selectedFaculty.toLowerCase() === 'all')
      ? 'all'
      : ctx.selectedFaculty;
    if (selectedTeacher !== 'all' && !activeNamesSet.size) {
      activeNamesSet.add(selectedTeacher);
    }

    const facultyRows = Array.from(activeNamesSet).filter(inScope).map(facName => {
      const sum = ctx.getTeacherSummaryData(facName, annotatedAll, ctxForWl);
      const lim = ctx.getTeacherPolicyLimits(facName, ctxForWl);
      const dept = ctx.getTeacherDeptCode(facName) || '';
      const role = resolveTeacherRole(lim, sum);
      const displayTotal = Number(sum.workload || 0);
      const hasPol = Boolean(sum.hasPolicy && sum.allowedMax !== null && sum.allowedMax > 0);
      const overLimit = Boolean(hasPol && displayTotal > Number(sum.allowedMax));
      const belowMin = Boolean(hasPol && sum.weeklyMin !== null && displayTotal < Number(sum.weeklyMin));
      return {
        ...sum,
        totalLoad: displayTotal,
        prepLoad: 0,
        overLimit,
        belowMin,
        name: facName,
        role,
        dept,
        tDoc: lim.tDoc || null,
        ruleTotal: lim.totalLoad,
        floorLoad: lim.floorLoad,
        deduction: (lim.tDoc && Array.isArray(lim.tDoc.responsibilities))
          ? lim.tDoc.responsibilities.reduce((s, r) => s + (Number(r && r.workloadPeriodsPerWeek) || 0), 0)
          : 0,
        sectionsArr: Array.from(sum.sections || []),
        roomsArr: Array.from(sum.rooms || []),
        subjectsArr: Array.from(sum.subjects || [])
      };
    });

    facultyRows.sort((a, b) => b.totalLoad - a.totalLoad || a.name.localeCompare(b.name));

    const totalFaculty = facultyRows.length;
    const totalLoadSum = facultyRows.reduce((s, r) => s + r.totalLoad, 0);
    const avgNumeric = totalFaculty ? (totalLoadSum / totalFaculty) : 0;
    const avgDisplay = Number.isInteger(avgNumeric) ? String(avgNumeric) : String(Math.round(avgNumeric));
    const deptAvg = totalFaculty ? avgNumeric.toFixed(1) : '0.0';
    const maxTeacherLoad = facultyRows.length ? Math.max(...facultyRows.map(r => r.totalLoad)) : 0;
    const maxPolicyOrLoad = facultyRows.length
      ? Math.max(...facultyRows.map(r => Math.max(r.totalLoad, Number(r.allowedMax || 0))))
      : 0;
    const scaleMax = Math.max(24, Math.ceil(maxPolicyOrLoad / 6) * 6);
    const peakTeacher = facultyRows.length ? facultyRows[0] : null;
    const deptTitle = resolveDepartmentTitle(facultyRows);

    const counts = {
      all: facultyRows.length,
      over: facultyRows.filter(r => statusKey(r) === 'over').length,
      ok: facultyRows.filter(r => statusKey(r) === 'ok').length,
      low: facultyRows.filter(r => statusKey(r) === 'low').length,
      none: facultyRows.filter(r => statusKey(r) === 'none').length
    };
    const withPoliciesCount = counts.all - counts.none;
    const depts = [...new Set(facultyRows.map(r => r.dept).filter(Boolean))].sort();

    return {
      entries,
      annotatedAll,
      ctxForWl,
      teachers,
      selectedTeacher,
      isAll: selectedTeacher === 'all',
      facultyRows,
      totalFaculty,
      avgDisplay,
      deptAvg,
      deptTitle,
      maxTeacherLoad,
      scaleMax,
      peakTeacher,
      counts,
      withPoliciesCount,
      depts
    };
  }

  function filterAndSortRows(rows) {
    const q = uiState.searchQuery.trim().toLowerCase();
    const filtered = rows.filter(r => {
      if (uiState.filter !== 'all' && statusKey(r) !== uiState.filter) return false;
      if (q) {
        const hay = `${r.name} ${r.role} ${r.dept} ${r.subjectsArr.join(' ')} ${r.sectionsArr.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = filtered.slice();
    if (uiState.sortDesc) {
      sorted.sort((a, b) => b.totalLoad - a.totalLoad || a.name.localeCompare(b.name));
    } else {
      sorted.sort((a, b) => a.totalLoad - b.totalLoad || a.name.localeCompare(b.name));
    }
    return sorted;
  }

  function renderHeaderAndTabs(ds, ctx) {
    const isScheduleTab = ctx.workloadTab === 'schedule';
    const isWorkloadTab = !isScheduleTab;
    const exportBtnLabel = 'Export All Faculty Matrix (.xlsx)';

    const gliderStyle = _lastGliderRect
      ? ` style="--tt-glider-x:${_lastGliderRect.x}px;--tt-glider-w:${_lastGliderRect.w}px;"`
      : '';

    const tabsHtml = `
      <div class="wl-tabs-list tt-hub-pills has-glider" role="tablist" aria-label="Faculty workload views"${gliderStyle}>
        <span class="tt-hub-pill-glider" aria-hidden="true"${_lastGliderRect ? ' style="opacity:1"' : ''}></span>
        <button type="button" class="wl-tab-btn tt-hub-filter-btn ${isWorkloadTab ? 'active is-active' : ''}" id="tab-workload-fac" role="tab" aria-selected="${isWorkloadTab ? 'true' : 'false'}">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-8M22 20H2"></path></svg>
          <span>Workload distribution</span>
        </button>
        <button type="button" class="wl-tab-btn tt-hub-filter-btn ${isScheduleTab ? 'active is-active' : ''}" id="tab-workload-sch" role="tab" aria-selected="${isScheduleTab ? 'true' : 'false'}">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"></rect><path d="M3 10h18M8 3v4M16 3v4"></path></svg>
          <span>Weekly schedule</span>
        </button>
      </div>
    `;

    const exportBtnHtml = `
      <button type="button" class="wl-btn wl-pill-btn" id="export-workload-btn">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M8 11l4 4 4-4M5 20h14"></path></svg>
        <span>${esc(exportBtnLabel)}</span>
      </button>
    `;

    if (ctx.compactHeader) {
      const searchHtml = isWorkloadTab ? `
        <div class="wl-search-wrap">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"></circle><path d="M16 16l4 4"></path></svg>
          <input type="search" class="wl-fc wl-search-fc" id="wl-search-input" aria-label="Search faculty" placeholder="Search faculty…" value="${esc(uiState.searchQuery)}" autocomplete="off" spellcheck="false">
        </div>
      ` : '';
      return `
        <div class="wl-compact-bar">
          ${tabsHtml}
          <div class="wl-compact-actions">
            ${isScheduleTab ? renderFacultyDropdownOnly(ds.selectedTeacher, ds.teachers, ctx) : searchHtml}
            ${ctx.canEditSettings ? `<button type="button" class="wl-btn wl-pill-btn" id="wl-open-rulebook-policy-btn"><span>Workload limits in Rule Book</span><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg></button>` : ''}
            ${exportBtnHtml}
          </div>
        </div>
      `;
    }

    return `
      <div class="tt-hub-header wl-top-header">
        <div>
          <h1>Faculty Workload &amp; Schedule</h1>
          <p>Inspect teaching load balance, weekly schedules, and Rule Book policy compliance.</p>
        </div>
        <div class="wl-head-actions">
          ${isScheduleTab ? renderFacultyDropdownOnly(ds.selectedTeacher, ds.teachers, ctx) : ''}
          ${ctx.canEditSettings ? `<button type="button" class="wl-btn wl-pill-btn" id="wl-open-rulebook-policy-btn"><span>Workload limits in Rule Book</span><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg></button>` : ''}
          ${exportBtnHtml}
        </div>
      </div>
      ${isScheduleTab ? `
      <div class="wl-header-shell">
        <div class="wl-tabs-strip">
          ${tabsHtml}
        </div>
      </div>
      ` : ''}
    `;
  }

  function renderWorkloadDistributionTab(ds, ctx) {
    const isCompact = Boolean(ctx && ctx.compactHeader);
    const c = ds.counts;
    const filters = [
      { id: 'all', label: 'All faculty', count: c.all, dotStyle: '' },
      { id: 'over', label: 'Over limit', count: c.over, dotStyle: 'background:#ff6b4a;' },
      { id: 'ok', label: 'Within range', count: c.ok, dotStyle: 'background:#3b3770;' },
      { id: 'low', label: 'Below minimum', count: c.low, dotStyle: 'border:2px solid #ff6b4a;background:transparent;' },
      { id: 'none', label: 'No policy', count: c.none, dotStyle: 'background:#a6a3cc;' }
    ];

    const gliderStyle = _lastGliderRect
      ? ` style="--tt-glider-x:${_lastGliderRect.x}px;--tt-glider-w:${_lastGliderRect.w}px;"`
      : '';

    const topRowHtml = isCompact ? '' : `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;width:100%;">
          <div class="wl-tabs-list tt-hub-pills has-glider" role="tablist" aria-label="Faculty workload views"${gliderStyle}>
            <span class="tt-hub-pill-glider" aria-hidden="true"${_lastGliderRect ? ' style="opacity:1"' : ''}></span>
            <button type="button" class="wl-tab-btn tt-hub-filter-btn active is-active" id="tab-workload-fac" role="tab" aria-selected="true">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-8M22 20H2"></path></svg>
              <span>Workload distribution</span>
            </button>
            <button type="button" class="wl-tab-btn tt-hub-filter-btn" id="tab-workload-sch" role="tab" aria-selected="false">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"></rect><path d="M3 10h18M8 3v4M16 3v4"></path></svg>
              <span>Weekly schedule</span>
            </button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto;">
            <div class="wl-search-wrap">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"></circle><path d="M16 16l4 4"></path></svg>
              <input type="search" class="wl-fc wl-search-fc" id="wl-search-input" aria-label="Search faculty" placeholder="Search faculty" value="${esc(uiState.searchQuery)}" autocomplete="off" spellcheck="false">
            </div>
          </div>
        </div>`;

    const filterBarHtml = `
      <div class="wl-filter-bar wf-toolbar" style="flex-direction:column;align-items:stretch;gap:10px;">
        ${topRowHtml}
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;width:100%;">
          <div class="wl-fchips">
            ${filters.map(f => `
              <button type="button" class="wl-fchip ${uiState.filter === f.id ? 'on' : ''}" data-wl-filter="${f.id}" aria-pressed="${uiState.filter === f.id ? 'true' : 'false'}">
                ${f.dotStyle ? `<i style="${f.dotStyle}"></i>` : ''}
                <span>${esc(f.label)}</span>
                <b>${f.count}</b>
              </button>
            `).join('')}
          </div>
          <button type="button" class="wl-btn wl-pill-btn wl-sort-btn" id="wl-sort-toggle" style="margin-left:auto;">
            <span>${uiState.sortDesc ? 'Highest load first' : 'Lowest load first'}</span>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>
          </button>
        </div>
      </div>
    `;

    return `
      ${filterBarHtml}
      <div class="wl-card" id="wl-ledger-region">
        ${renderWorkloadCardInner(ds)}
      </div>
    `;
  }

  function renderWorkloadCardInner(ds) {
    const filtered = filterAndSortRows(ds.facultyRows);
    const scaleMax = ds.scaleMax || 24;
    const pc = n => ((Math.max(0, Number(n || 0)) / scaleMax) * 100).toFixed(3) + '%';

    // Dominant policy for legend & footer summary
    const polRows = ds.facultyRows.filter(r => r.hasPolicy && r.allowedMax !== null && r.allowedMax > 0);
    const domPol = polRows[0] || null;
    const domMin = domPol && domPol.weeklyMin > 0 ? Number(domPol.weeklyMin) : null;
    const domMax = domPol ? Number(domPol.allowedMax) : scaleMax;
    const domRole = domPol ? domPol.role : 'Faculty';

    const cardTopBar = `
      <div class="wl-card-top">
        <b>Periods a week</b>
        <span style="flex:1"></span>
        <span class="wl-legend-item"><i class="wl-sw-theory" style="background:#3b3770;"></i>Theory</span>
        <span class="wl-legend-item"><i class="wl-sw-lab" style="background:#a9a4e3;"></i>Lab</span>
        <span class="wl-legend-item"><i class="wl-sw-short" style="border:2px dashed #ff6b4a;background:#fff0eb;box-sizing:border-box;"></i>Short of the minimum</span>
        ${domPol ? `<span class="wl-legend-item"><i class="wl-sw-band" style="background:#e0def3;"></i>Policy range, ${domMin || 0} to ${domMax}</span>` : ''}
      </div>
    `;

    const midTick = Math.round(scaleMax / 2);
    const q1Tick = Math.round(scaleMax / 4);
    const minTickHtml = (domMin && domMin > 0 && domMin < scaleMax)
      ? `<span class="wl-tick-min" style="left:${pc(domMin)};">${domMin} min</span>`
      : '';

    const headRow = `
      <div class="wl-ledger-head">
        <span>Faculty</span>
        <div class="wl-scale-axis">
          <span class="wl-tick" style="left:0%;">0</span>
          ${q1Tick > 0 && q1Tick < midTick ? `<span class="wl-tick" style="left:${pc(q1Tick)};">${q1Tick}</span>` : ''}
          <span class="wl-tick" style="left:${pc(midTick)};">${midTick}</span>
          ${minTickHtml}
          <span class="wl-tick" style="left:100%;">${scaleMax}</span>
        </div>
        <span style="text-align:right;">Total</span>
        <span>Status</span>
      </div>
    `;

    if (!filtered.length) {
      return `
        ${cardTopBar}
        <div class="wl-ledger-scroll">
          ${headRow}
          <div class="wl-empty-row">
            <span>No faculty match this search and filter.</span>
            <button type="button" class="wl-btn wl-pill-btn" id="wl-clear-find">Show all faculty</button>
          </div>
        </div>
      `;
    }

    const rowsHtml = filtered.map((r, idx) => {
      const key = statusKey(r);
      const hasPol = Boolean(r.hasPolicy && r.allowedMax !== null && r.allowedMax > 0);
      const maxTxt = hasPol ? String(r.allowedMax) : '—';
      const minVal = (hasPol && r.weeklyMin !== null && r.weeklyMin > 0) ? Number(r.weeklyMin) : 0;
      const capVal = hasPol ? Number(r.allowedMax) : scaleMax;
      const bandRight = Math.max(0, 100 - (Math.min(scaleMax, capVal) / scaleMax) * 100).toFixed(3) + '%';
      const isOpen = Boolean(uiState.expandedFaculty && uiState.expandedFaculty.toLowerCase() === r.name.toLowerCase());
      const courses = buildExpandedCourses(r);
      const theoryH = Number(r.theoryHours || 0);
      const labH = Number(r.labHours || 0);
      const workH = theoryH + labH;
      const gapCount = (hasPol && minVal > 0 && workH < minVal) ? (minVal - workH) : 0;

      const theoryLabel = theoryH >= 3 ? `${theoryH} theory` : (theoryH > 0 ? String(theoryH) : '');
      const labLabel = labH >= 4 ? `${labH} lab` : (labH > 0 ? String(labH) : '');
      const theoryRadius = labH > 0 ? '9px 0 0 9px' : '9px';
      const labRadius = theoryH > 0 ? '0 9px 9px 0' : '9px';

      const tipTitle = esc(r.name);
      const tipLine1 = `${theoryH} theory + ${labH} lab = ${workH} periods a week.`;
      const tipLine2 = !hasPol
        ? 'No workload policy configured for this role.'
        : (gapCount > 0
          ? `${gapCount} periods below the minimum of ${minVal}. The allowed range is ${minVal} to ${capVal}.`
          : (workH > capVal
            ? `${workH - capVal} periods above the maximum of ${capVal}. The allowed range is ${minVal} to ${capVal}.`
            : `Within the allowed range of ${minVal} to ${capVal} periods.`));

      const statusBadge = key === 'ok'
        ? `<span class="wl-stt is-ok"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>${esc(statusLabel(r))}</span>`
        : `<span class="wl-stt is-${key}">${esc(statusLabel(r))}</span>`;

      return `
        <div class="wl-row-item ${isOpen ? 'is-open' : ''} ${_skipRowEntrance ? 'no-anim' : ''}" style="--wl-i:${idx};" data-wl-row-name="${esc(r.name)}">
          <button type="button" class="wl-row-trigger" data-wl-toggle-row="${esc(r.name)}" aria-expanded="${isOpen ? 'true' : 'false'}">
            <span class="wl-row-fac">
              <span class="wl-row-avatar is-${key}">${esc(initials(r.name))}</span>
              <span class="wl-row-ident">
                <b class="wl-row-name">${esc(r.name)}</b>
                <span class="wl-row-role">${esc(r.role)}</span>
              </span>
            </span>

            <span class="wl-bar-track" style="--wl-max:${scaleMax};">
              <span class="wl-trk" style="--wl-max:${scaleMax};"></span>
              ${hasPol && minVal > 0 ? `<span class="wl-band" style="left:${pc(minVal)};right:${bandRight};--wl-band-cols:${Math.max(1, capVal - minVal)};"></span>` : ''}
              ${gapCount > 0 ? `<span class="wl-gap" style="left:${pc(workH)};width:${pc(gapCount)};">${gapCount >= 2 ? '−' + gapCount : ''}</span>` : ''}
              ${theoryH > 0 ? `<span class="wl-grp is-theory" style="--n:${theoryH};left:0%;width:${pc(Math.min(scaleMax, theoryH))};border-radius:${theoryRadius};" title="${theoryH} theory periods">${esc(theoryLabel)}</span>` : ''}
              ${labH > 0 ? `<span class="wl-grp is-lab" style="--n:${labH};left:${pc(Math.min(scaleMax, theoryH))};width:${pc(Math.max(0, Math.min(scaleMax - theoryH, labH)))};border-radius:${labRadius};" title="${labH} lab periods">${esc(labLabel)}</span>` : ''}
              ${hasPol && minVal > 0 ? `<span class="wl-minl" style="left:${pc(minVal)};"></span>` : ''}
              <span class="wl-tip" role="tooltip">
                <b>${tipTitle}</b>
                <span class="wl-tip-sub">${esc(tipLine1)}</span>
                <span class="wl-tip-note">${esc(tipLine2)}</span>
              </span>
            </span>

            <span class="wl-total-cell">
              <b class="wl-total-num">${r.totalLoad}</b><span class="wl-mu"> of ${esc(maxTxt)}</span>
            </span>

            <span>${statusBadge}</span>
          </button>

          <div class="wl-acc-drawer" aria-hidden="${isOpen ? 'false' : 'true'}">
            <div class="wl-acc-drawer-overflow">
              <div class="wl-acc-drawer-inner">
                ${courses.length ? courses.map(course => `
                  <div class="wl-course-row">
                    <div class="wl-course-code">
                      <span>${esc(course.code)}</span>
                      ${course.blendTeachersLabel ? `<span class="wl-course-blend">Blend: ${esc(course.blendTeachersLabel)}</span>` : ''}
                    </div>
                    <span class="wl-course-type">${esc(course.type)}</span>
                    <span class="wl-course-sec">${esc(course.sections)}</span>
                    <span class="wl-course-hrs">${course.hours} ${course.hours === 1 ? 'period' : 'periods'}</span>
                    <span class="wl-course-share">${course.sharePct}% of teaching</span>
                  </div>
                `).join('') : `<div class="wl-acc-empty">No scheduled courses found for ${esc(r.name)}.</div>`}
                <div class="wl-acc-actions">
                  <button type="button" class="wl-btn wl-soft" data-wl-open-schedule="${esc(r.name)}">Open weekly schedule</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    return `
      ${cardTopBar}
      <div class="wl-ledger-scroll">
        ${headRow}
        ${rowsHtml}
      </div>
      <div class="wl-card-foot">
        ${filtered.length} faculty${domPol ? ` · ${esc(domRole)} policy: minimum ${domMin || 0}, maximum ${domMax} periods a week` : ''}
      </div>
    `;
  }

  /* ── Weekly Schedule & Subjects Tabs (kept clean & functional until next step) ─ */
  function renderFacultyDropdownOnly(selectedTeacher, teachers, ctx) {
    const isAll = !selectedTeacher || selectedTeacher.toLowerCase() === 'all';
    const currentFacultyLabel = isAll ? 'All Teaching Faculty' : selectedTeacher;
    const currentFacultyDept = !isAll ? (ctx.getTeacherDeptCode(selectedTeacher) || 'Faculty') : '';
    const triggerBadge = isAll ? `${teachers.length} Faculty` : currentFacultyDept;

    return `
      <div class="tt-custom-dropdown" id="tt-faculty-dropdown">
        <input type="hidden" id="faculty-filter" value="${esc(selectedTeacher)}">
        <div class="tt-dropdown-trigger" id="tt-faculty-dropdown-trigger" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false">
          <div class="tt-dropdown-trigger-left">
            <span class="tt-dropdown-trigger-icon">${isAll ? '<re-icon icon="users"></re-icon>' : '<re-icon icon="user"></re-icon>'}</span>
            <span class="tt-dropdown-trigger-text" id="tt-selected-faculty-label">${esc(currentFacultyLabel)}</span>
          </div>
          <div class="tt-dropdown-trigger-right">
            <span class="tt-dropdown-trigger-badge">${esc(triggerBadge)}</span>
            <span class="tt-dropdown-trigger-arrow">&#9662;</span>
          </div>
        </div>
        <div class="tt-dropdown-menu" id="tt-faculty-dropdown-menu" role="listbox" style="display:none;">
          <div class="tt-dropdown-search-box">
            <span class="tt-dropdown-search-icon"><re-icon icon="search"></re-icon></span>
            <input type="text" class="tt-dropdown-search-input" id="tt-faculty-search-input" placeholder="Search faculty by name or dept…" autocomplete="off" spellcheck="false">
            <button type="button" class="tt-dropdown-search-clear" id="tt-faculty-search-clear" style="display:none;" title="Clear search"><re-icon icon="x"></re-icon></button>
          </div>
          <div class="tt-dropdown-menu-header">
            <span class="tt-dropdown-menu-header-title" id="tt-faculty-dropdown-count-text">Available Faculty (${teachers.length})</span>
            <span class="tt-dropdown-menu-header-hint">Click or press Enter</span>
          </div>
          <div class="tt-dropdown-list" id="tt-faculty-options-list">
            <div class="tt-dropdown-item ${isAll ? 'selected' : ''}" data-value="all" data-dept="all" data-search="all teaching faculty" role="option" aria-selected="${isAll ? 'true' : 'false'}">
              <div class="tt-dropdown-item-left">
                <span class="tt-dropdown-item-dot" style="${isAll ? 'background:var(--gD,#1b5e20);' : ''}"></span>
                <span class="tt-dropdown-item-text" style="font-weight:700;"><re-icon icon="users"></re-icon> All Teaching Faculty</span>
              </div>
              <div class="tt-dropdown-item-right">
                <span class="tt-dropdown-item-badge">All</span>
                <span class="tt-dropdown-item-check">${isAll ? '<re-icon icon="check"></re-icon>' : ''}</span>
              </div>
            </div>
            ${teachers.map(t => {
              const isSelected = !isAll && t.toLowerCase() === selectedTeacher.toLowerCase();
              const dept = ctx.getTeacherDeptCode(t) || 'CSE';
              return `<div class="tt-dropdown-item ${isSelected ? 'selected' : ''}" data-value="${esc(t)}" data-dept="${esc(dept)}" data-search="${esc(t)} ${esc(dept)}" role="option" aria-selected="${isSelected ? 'true' : 'false'}">
                <div class="tt-dropdown-item-left">
                  <span class="tt-dropdown-item-dot"></span>
                  <span class="tt-dropdown-item-text">${esc(t)}</span>
                </div>
                <div class="tt-dropdown-item-right">
                  <span class="tt-dropdown-item-badge">${esc(dept)}</span>
                  <span class="tt-dropdown-item-check">${isSelected ? '<re-icon icon="check"></re-icon>' : ''}</span>
                </div>
              </div>`;
            }).join('')}
          </div>
          <div class="tt-dropdown-empty" id="tt-faculty-dropdown-empty" style="display:none;">
            <span class="tt-dropdown-empty-icon"><re-icon icon="search"></re-icon></span>
            <div class="tt-dropdown-empty-title">No matching faculty found</div>
            <div class="tt-dropdown-empty-desc">No instructor matches &ldquo;<span id="tt-empty-faculty-query"></span>&rdquo;</div>
          </div>
        </div>
      </div>
    `;
  }

  function renderSingleFacultyScheduleOnly(ds, ctx, overrideTeacher) {
    const selectedTeacher = overrideTeacher || ds.selectedTeacher;
    if (!selectedTeacher || selectedTeacher === 'all') {
      return `<div class="wl-panel"><div class="wl-empty-inline"><h3>No instructors scheduled</h3><p>No active faculty schedules found in this environment.</p></div></div>`;
    }
    const target = ds.facultyRows.find(v => v.name.toLowerCase() === selectedTeacher.toLowerCase())
      || (() => {
        const s = ctx.getTeacherSummaryData(selectedTeacher, ds.annotatedAll, ds.ctxForWl);
        const capVal = (s.hasPolicy && s.allowedMax !== null) ? s.allowedMax : null;
        return {
          ...s,
          totalLoad: Number(s.workload || 0),
          name: selectedTeacher,
          role: s.desig || 'Instructor',
          dept: ctx.getTeacherDeptCode(selectedTeacher) || '',
          overLimit: Boolean(capVal && Number(s.workload || 0) > capVal),
          belowMin: Boolean(s.hasPolicy && s.weeklyMin !== null && Number(s.workload || 0) < Number(s.weeklyMin)),
          sectionsArr: Array.from(s.sections || []),
          roomsArr: Array.from(s.rooms || []),
          subjectsArr: Array.from(s.subjects || [])
        };
      })();

    const capTxt = (target.hasPolicy && target.allowedMax !== null) ? String(target.allowedMax) : '—';
    const limDoc = (ctx.getTeacherPolicyLimits && ctx.getTeacherPolicyLimits(selectedTeacher, null)?.tDoc) || null;
    const tDoc = target.tDoc || limDoc;
    const displayHeadingName = (tDoc && tDoc.displayName && String(tDoc.displayName).trim())
      ? String(tDoc.displayName).trim()
      : selectedTeacher;

    const hero = `
      <div class="wl-hero-card">
        <div class="wl-hero-left">
          <span class="wl-hero-avatar">${esc(initials(displayHeadingName))}</span>
          <div>
            <h2 class="wl-hero-title">
              <span>${esc(displayHeadingName)}</span>
              ${target.dept ? `<span class="wl-dept-tag">${esc(target.dept)}</span>` : ''}
              ${statusPillHtml(target)}
            </h2>
            <div class="wl-hero-sub">
              <span>${target.sectionsArr.length} section(s): ${esc(target.sectionsArr.join(', ') || '—')}</span>
            </div>
          </div>
        </div>
        <div class="wl-stat-cards is-compact">
          <div class="wl-stat-card tone-green">
            <span class="wl-stat-card-lbl">Total Load</span>
            <span class="wl-stat-card-val wl-mono">${target.totalLoad} / ${esc(capTxt)}</span>
          </div>
          <div class="wl-stat-card tone-green">
            <span class="wl-stat-card-lbl">Theory</span>
            <span class="wl-stat-card-val wl-mono">${target.theoryHours}h</span>
          </div>
          <div class="wl-stat-card tone-amber">
            <span class="wl-stat-card-lbl">Lab</span>
            <span class="wl-stat-card-val wl-mono">${target.labHours}h</span>
          </div>
        </div>
      </div>
    `;

    const gridPanel = `
      <div class="wl-panel">
        <div class="panel-body">
          ${target.entries.length
            ? ctx.renderTeacherWeeklyGrid(target.entries)
            : (typeof ctx.emptyState === 'function'
              ? ctx.emptyState(`No slots scheduled for ${esc(selectedTeacher)}`, 'This faculty member has no teaching allocations in the current active dataset.')
              : `<div class="wl-empty-inline"><h3>No slots scheduled for ${esc(selectedTeacher)}</h3><p>This faculty member has no teaching allocations in the current active dataset.</p></div>`)}
        </div>
        <div class="wl-detail-foot">
          <div class="wl-detail-foot-box">
            <h4>Subjects (${target.subjectsArr.length})</h4>
            <div class="wl-pill-wrap">
              ${target.subjectsArr.length ? target.subjectsArr.map(sub => `<button type="button" class="wl-tag wl-chip-sub wl-hover-chip" data-wl-hl-kind="subject" data-wl-hl-val="${esc(sub)}"><span class="wl-chip-dot"></span>${esc(sub)}</button>`).join('') : '<span style="font-size:11.5px;color:var(--tmu)">—</span>'}
            </div>
          </div>
          <div class="wl-detail-foot-box">
            <h4>Sections &amp; Rooms</h4>
            <div class="wl-pill-wrap">
              ${target.sectionsArr.map(sec => `<button type="button" class="wl-tag wl-chip-sec wl-hover-chip" data-wl-hl-kind="section" data-wl-hl-val="${esc(sec)}">${esc(sec)}</button>`).join('')}
              ${target.roomsArr.map(rm => `<button type="button" class="wl-tag wl-chip-room wl-hover-chip" data-wl-hl-kind="room" data-wl-hl-val="${esc(rm)}"><re-icon icon="pin" size="12"></re-icon> ${esc(rm)}</button>`).join('')}
              ${(!target.sectionsArr.length && !target.roomsArr.length) ? '<span style="font-size:11.5px;color:var(--tmu)">—</span>' : ''}
            </div>
          </div>
        </div>
      </div>
    `;

    return `<div class="wl-sched-item">${hero}${gridPanel}</div>`;
  }

  function renderScheduleContent(ds, ctx) {
    if (!ds.isAll) {
      return renderSingleFacultyScheduleOnly(ds, ctx, ds.selectedTeacher);
    }
    if (!ds.facultyRows.length) {
      return `<div class="wl-panel"><div class="wl-empty-inline"><h3>No instructors scheduled</h3><p>No active faculty schedules found in this environment.</p></div></div>`;
    }
    return `<div class="wl-sched-stack">${ds.facultyRows.map(r => renderSingleFacultyScheduleOnly(ds, ctx, r.name)).join('')}</div>`;
  }

  /* Workload policy settings migrated to Rule Book & Settings (public/js/pages/timetableRulebook.module.js) */

  function render(ctx) {
    _lastCtx = ctx;
    _skipRowEntrance = false;
    const isScheduleTab = ctx.workloadTab === 'schedule';

    const ds = collectFacultyDataset(ctx);
    if (!isScheduleTab && !ds.isAll && !uiState.expandedFaculty) {
      uiState.expandedFaculty = ds.selectedTeacher;
    }

    const headerHtml = renderHeaderAndTabs(ds, ctx);
    const bodyHtml = isScheduleTab ? renderScheduleContent(ds, ctx) : renderWorkloadDistributionTab(ds, ctx);

    return `<div class="wl-shell" id="tt-wl-root">${headerHtml}<div class="wl-shell" id="tt-wl-body">${bodyHtml}</div></div>`;
  }

  function toggleRowInPlace(name) {
    const region = document.getElementById('wl-ledger-region');
    if (!region) return;
    const targetLower = String(name || '').toLowerCase();
    const isCurrentlyOpen = Boolean(uiState.expandedFaculty && uiState.expandedFaculty.toLowerCase() === targetLower);
    uiState.expandedFaculty = isCurrentlyOpen ? null : name;

    region.querySelectorAll('.wl-row-item').forEach(item => {
      const rowName = String(item.dataset.wlRowName || '').toLowerCase();
      const shouldOpen = Boolean(uiState.expandedFaculty && rowName === uiState.expandedFaculty.toLowerCase());
      item.classList.toggle('is-open', shouldOpen);
      const btn = item.querySelector('.wl-row-trigger');
      if (btn) btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
      const drawer = item.querySelector('.wl-acc-drawer');
      if (drawer) drawer.setAttribute('aria-hidden', shouldOpen ? 'false' : 'true');
    });
  }

  function refreshPartial(kind) {
    if (!_lastCtx) return;
    const root = document.getElementById('tt-wl-root');
    if (!root) return;

    const ds = collectFacultyDataset(_lastCtx);

    if (kind === 'ledger') {
      _skipRowEntrance = true;
      const region = document.getElementById('wl-ledger-region');
      if (region) {
        region.innerHTML = renderWorkloadCardInner(ds);
        return;
      }
    }

    const body = document.getElementById('tt-wl-body');
    if (!body) return;
    const activeId = document.activeElement ? document.activeElement.id : '';
    const selPos = (document.activeElement && typeof document.activeElement.selectionStart === 'number')
      ? document.activeElement.selectionStart
      : null;

    if (_lastCtx.workloadTab === 'schedule') {
      body.innerHTML = renderScheduleContent(ds, _lastCtx);
    } else {
      _skipRowEntrance = false;
      body.innerHTML = renderWorkloadDistributionTab(ds, _lastCtx);
    }

    if (activeId) {
      const el = document.getElementById(activeId);
      if (el) {
        el.focus();
        if (selPos !== null && typeof el.setSelectionRange === 'function') {
          try { el.setSelectionRange(selPos, selPos); } catch (_) {}
        }
      }
    }
  }

  function syncTabsGlider(root, animate) {
    const rail = root ? root.querySelector('.wl-tabs-list') : null;
    const glider = rail ? rail.querySelector('.tt-hub-pill-glider') : null;
    const activeBtn = rail ? rail.querySelector('.wl-tab-btn.active') : null;
    if (!rail || !glider || !activeBtn) return;

    const x = activeBtn.offsetLeft;
    const w = activeBtn.offsetWidth;
    if (!w) return;

    if (!animate) {
      glider.classList.add('no-anim');
    } else {
      glider.classList.remove('no-anim');
    }
    rail.style.setProperty('--tt-glider-x', x + 'px');
    rail.style.setProperty('--tt-glider-w', w + 'px');
    glider.style.opacity = '1';
    _lastGliderRect = { x, w };
    if (!animate) {
      void glider.offsetWidth;
      const restore = () => glider.classList.remove('no-anim');
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(restore);
      } else {
        restore();
      }
    }
  }

  function bind(rootContainer) {
    const root = rootContainer || document.getElementById('tt-wl-root');
    if (!root) return;

    const shouldAnimate = Boolean(_lastGliderRect);
    if (shouldAnimate && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => syncTabsGlider(root, true));
    } else {
      syncTabsGlider(root, false);
    }

    if (root.dataset.wlBound === '1') return;
    root.dataset.wlBound = '1';

    root.addEventListener('click', function (e) {
      if (!_lastCtx) return;

      const filterBtn = e.target.closest('[data-wl-filter]');
      if (filterBtn) {
        uiState.filter = filterBtn.dataset.wlFilter || 'all';
        refreshPartial('all');
        return;
      }

      if (e.target.closest('#wl-sort-toggle')) {
        uiState.sortDesc = !uiState.sortDesc;
        refreshPartial('all');
        return;
      }

      if (e.target.closest('#wl-clear-find')) {
        uiState.filter = 'all';
        uiState.searchQuery = '';
        refreshPartial('all');
        return;
      }

      const rowToggle = e.target.closest('[data-wl-toggle-row]');
      if (rowToggle) {
        toggleRowInPlace(rowToggle.dataset.wlToggleRow || '');
        return;
      }

      const openSchedBtn = e.target.closest('[data-wl-open-schedule]');
      if (openSchedBtn) {
        const facName = openSchedBtn.dataset.wlOpenSchedule || 'all';
        _lastCtx.selectWorkloadTab('schedule');
        _lastCtx.selectFaculty(facName);
        return;
      }

      if (e.target.closest('#wl-open-rulebook-policy-btn')) {
        if (typeof _lastCtx.selectWorkloadTab === 'function') _lastCtx.selectWorkloadTab('settings');
      }
    });

    root.addEventListener('input', function (e) {
      const target = e.target;
      if (!target || !_lastCtx) return;

      if (target.id === 'tt-faculty-search-input') {
        if (typeof _lastCtx.filterFacultyDropdown === 'function') {
          _lastCtx.filterFacultyDropdown(target.value, target);
        }
        return;
      }

      if (target.id === 'wl-search-input') {
        uiState.searchQuery = target.value || '';
        refreshPartial('ledger');
      }
    });

    function applyChipHighlight(item, chip) {
      if (!chip) {
        item.classList.remove('wl-has-hover');
        item.querySelectorAll('.ttx-card-wrap.wl-slot-hl').forEach(card => card.classList.remove('wl-slot-hl'));
        return;
      }
      const kind = chip.dataset.wlHlKind;
      const val = String(chip.dataset.wlHlVal || '').trim().toLowerCase();
      if (!val) return;
      item.classList.add('wl-has-hover');
      item.querySelectorAll('.ttx-card-wrap').forEach(card => {
        let isMatch = false;
        if (kind === 'subject') {
          const normSub = String(card.dataset.ttxSubject || '').trim().toLowerCase();
          const normRaw = String(card.dataset.ttxSubjectRaw || '').trim().toLowerCase();
          isMatch = normSub === val || normRaw === val
            || normSub.endsWith(' ' + val) || val.endsWith(' ' + normSub)
            || (normRaw && (normRaw.endsWith(' ' + val) || val.endsWith(' ' + normRaw)));
        } else if (kind === 'section') {
          const normSec = String(card.dataset.ttxSection || '').trim().toLowerCase();
          isMatch = normSec.split(/[,/]+/).map(s => s.trim()).includes(val) || normSec === val;
        } else if (kind === 'room') {
          const normRm = String(card.dataset.ttxRoom || '').replace(/\s+/g, ' ').trim().toLowerCase();
          const normVal = val.replace(/\s+/g, ' ');
          isMatch = normRm === normVal || normRm.replace(/[\s-]+/g, '') === normVal.replace(/[\s-]+/g, '');
        }
        card.classList.toggle('wl-slot-hl', isMatch);
      });
    }

    root.addEventListener('click', function (e) {
      const chip = e.target.closest('[data-wl-hl-kind]');
      if (!chip) return;
      const item = chip.closest('.wl-sched-item');
      if (!item) return;
      const wasActive = chip.classList.contains('is-active');
      item.querySelectorAll('[data-wl-hl-kind].is-active').forEach(c => c.classList.remove('is-active'));
      if (wasActive) {
        applyChipHighlight(item, null);
        return;
      }
      chip.classList.add('is-active');
      applyChipHighlight(item, chip);
    });

    root.addEventListener('mouseover', function (e) {
      const chip = e.target.closest('[data-wl-hl-kind]');
      if (!chip) return;
      const item = chip.closest('.wl-sched-item');
      if (!item) return;
      applyChipHighlight(item, chip);
    });

    root.addEventListener('mouseout', function (e) {
      const chip = e.target.closest('[data-wl-hl-kind]');
      if (!chip) return;
      const related = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-wl-hl-kind]') : null;
      if (related === chip) return;
      const item = chip.closest('.wl-sched-item');
      if (!item) return;
      const activeChip = item.querySelector('[data-wl-hl-kind].is-active');
      applyChipHighlight(item, activeChip);
    });
  }

  global.TTWorkloadView = {
    render,
    bind,
    uiState
  };
})(typeof window !== 'undefined' ? window : globalThis);
