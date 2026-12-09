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
    const teachers = [...new Set(rawTeachers)].filter(Boolean).sort((a, b) => a.localeCompare(b));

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

    const facultyRows = Array.from(activeNamesSet).map(facName => {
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
    const isSettingsTab = ctx.workloadTab === 'settings';
    const isScheduleTab = ctx.workloadTab === 'schedule';
    const isWorkloadTab = !isScheduleTab && !isSettingsTab;
    const exportBtnLabel = isScheduleTab ? 'Export schedule CSV' : 'Export workload CSV';

    const gliderStyle = _lastGliderRect
      ? ` style="--tt-glider-x:${_lastGliderRect.x}px;--tt-glider-w:${_lastGliderRect.w}px;"`
      : '';

    return `
      <div class="wl-header-shell">
        <div class="wl-tabs-strip">
          <div class="wl-tabs-list tt-hub-pills has-glider" role="tablist" aria-label="Faculty workload views"${gliderStyle}>
            <span class="tt-hub-pill-glider" aria-hidden="true"${_lastGliderRect ? ' style="opacity:1"' : ''}></span>
            <button type="button" class="wl-tab-btn tt-hub-filter-btn ${isWorkloadTab ? 'active is-active' : ''}" id="tab-workload-fac" role="tab" aria-selected="${isWorkloadTab ? 'true' : 'false'}">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-8M3 20h18"></path></svg>
              <span>Workload distribution</span>
            </button>
            <button type="button" class="wl-tab-btn tt-hub-filter-btn ${isScheduleTab ? 'active is-active' : ''}" id="tab-workload-sch" role="tab" aria-selected="${isScheduleTab ? 'true' : 'false'}">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16v14H4zM4 10h16M9 3v5M15 3v5"></path></svg>
              <span>Weekly schedule</span>
            </button>
            ${ctx.canEditSettings ? `
              <button type="button" class="wl-tab-btn tt-hub-filter-btn ${isSettingsTab ? 'active is-active' : ''}" id="tab-workload-set" role="tab" aria-selected="${isSettingsTab ? 'true' : 'false'}">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                <span>Settings</span>
              </button>
            ` : ''}
          </div>
          ${!isSettingsTab ? `
            <div class="wl-head-actions">
              ${isScheduleTab ? renderFacultyDropdownOnly(ds.selectedTeacher, ds.teachers, ctx) : ''}
              <button type="button" class="wl-btn" id="export-workload-btn">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 11l5 5 5-5M4 21h16"></path></svg>
                <span>${esc(exportBtnLabel)}</span>
              </button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }

  function renderWorkloadDistributionTab(ds) {
    const c = ds.counts;
    const filters = [
      { id: 'all', label: 'All faculty', count: c.all, dot: '#2E7D32' },
      { id: 'over', label: 'Over limit', count: c.over, dot: '#C62828' },
      { id: 'ok', label: 'Within range', count: c.ok, dot: '#66BB6A' },
      { id: 'low', label: 'Below minimum', count: c.low, dot: '#D97706' },
      { id: 'none', label: 'No policy', count: c.none, dot: '#9AA89A' }
    ];

    const filterBarHtml = `
      <div class="wl-filter-bar">
        ${filters.map(f => `
          <button type="button" class="wl-btn ${uiState.filter === f.id ? 'is-active-filter' : ''}" data-wl-filter="${f.id}" aria-pressed="${uiState.filter === f.id ? 'true' : 'false'}">
            <span class="wl-filter-dot" style="background:${f.dot};"></span>
            <span>${esc(f.label)}</span>
            <b>${f.count}</b>
          </button>
        `).join('')}

        <input type="search" class="wl-fc wl-search-fc" id="wl-search-input" aria-label="Search faculty" placeholder="Search faculty" value="${esc(uiState.searchQuery)}" autocomplete="off" spellcheck="false">
        <button type="button" class="wl-btn wl-sort-btn" id="wl-sort-toggle">
          ${uiState.sortDesc ? 'Highest load first' : 'Lowest load first'}
        </button>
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
    const pc = n => ((Math.max(0, Number(n || 0)) / scaleMax) * 100).toFixed(2) + '%';

    const headRow = `
      <div class="wl-ledger-head">
        <span>Faculty</span>
        <span class="wl-ledger-scale">
          <span>0</span>
          <span class="wl-scale-legend">
            <span>Periods/wk:</span>
            <span class="wl-scale-key"><i class="wl-scale-swatch" style="background:#D97706;"></i> Lab</span>
            <span class="wl-scale-key"><i class="wl-scale-swatch" style="background:#2E7D32;"></i> Theory</span>
            <span class="wl-scale-key"><i class="wl-scale-swatch" style="background:#0F766E;"></i> Total</span>
            <span>· Shaded band = policy range</span>
          </span>
          <span>${scaleMax}</span>
        </span>
        <span>Total</span>
        <span>Status</span>
      </div>
    `;

    if (!filtered.length) {
      return `
        <div class="wl-ledger-scroll">
          ${headRow}
          <div class="wl-empty-row">
            <span>No faculty match this search and filter.</span>
            <button type="button" class="wl-btn" id="wl-clear-find">Show all faculty</button>
          </div>
        </div>
      `;
    }

    const rowsHtml = filtered.map((r, idx) => {
      const key = statusKey(r);
      const hasPol = Boolean(r.hasPolicy && r.allowedMax !== null && r.allowedMax > 0);
      const maxTxt = hasPol ? String(r.allowedMax) : '—';
      const minVal = (hasPol && r.weeklyMin !== null && r.weeklyMin > 0) ? Number(r.weeklyMin) : 0;
      const capVal = hasPol ? Number(r.allowedMax) : 0;
      const bandWidth = Math.max(0, capVal - minVal);
      const isOpen = Boolean(uiState.expandedFaculty && uiState.expandedFaculty.toLowerCase() === r.name.toLowerCase());
      const isOver = key === 'over';
      const courses = buildExpandedCourses(r);
      const theoryH = Number(r.theoryHours || 0);
      const labH = Number(r.labHours || 0);
      const workH = theoryH + labH;
      const theoryLabel = theoryH >= 2 ? `${theoryH}T` : (theoryH > 0 ? String(theoryH) : '');
      const labLabel = labH >= 2 ? `${labH}L` : (labH > 0 ? String(labH) : '');
      const barTitle = hasPol
        ? `Lab ${labH} · Theory ${theoryH} · Total ${workH} / Policy ${minVal}–${capVal}`
        : `Lab ${labH} · Theory ${theoryH} · Total ${workH} (No policy)`;

      let barLayersHtml = '';
      if (theoryH > 0 && labH > 0) {
        const isEqual = theoryH === labH;
        const labZ = labH <= theoryH ? 3 : 2;
        const theoryZ = theoryH < labH ? 3 : 2;
        barLayersHtml = `
          <span class="wl-bar-seg is-total ${isOver ? 'is-over' : ''}" style="width:${pc(workH)};">${workH}</span>
          <span class="wl-bar-seg is-theory" style="width:${pc(theoryH)};z-index:${theoryZ};">${theoryLabel}</span>
          <span class="wl-bar-seg is-lab ${isEqual ? 'is-half' : ''}" style="width:${pc(labH)};z-index:${labZ};">${labLabel}</span>
        `;
      } else if (theoryH > 0) {
        barLayersHtml = `<span class="wl-bar-seg is-theory ${isOver ? 'is-over-solo' : ''}" style="width:${pc(theoryH)};z-index:2;box-shadow:none;">${theoryLabel}</span>`;
      } else if (labH > 0) {
        barLayersHtml = `<span class="wl-bar-seg is-lab ${isOver ? 'is-over-solo' : ''}" style="width:${pc(labH)};z-index:2;box-shadow:none;">${labLabel}</span>`;
      }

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

            <span class="wl-bar-track" title="${esc(barTitle)}">
              ${hasPol ? `<span class="wl-bar-band" style="left:${pc(minVal)};width:${pc(bandWidth)};"></span>` : ''}
              <span class="wl-bar-fill-layer">${barLayersHtml}</span>
            </span>

            <span class="wl-total-cell">
              <b class="wl-total-num">${r.totalLoad}</b><span class="wl-mu"> / ${esc(maxTxt)}</span>
            </span>

            <span class="wl-status-chip is-${key}">${esc(statusLabel(r))}</span>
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
      <div class="wl-ledger-scroll">
        ${headRow}
        ${rowsHtml}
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

    const hero = `
      <div class="wl-hero-card">
        <div class="wl-hero-left">
          <span class="wl-hero-avatar">${esc(initials(selectedTeacher))}</span>
          <div>
            <h2 class="wl-hero-title">
              <span>${esc(selectedTeacher)}</span>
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
            : ctx.emptyState(`No slots scheduled for ${esc(selectedTeacher)}`, 'This faculty member has no teaching allocations in the current active dataset.')}
        </div>
        <div class="wl-detail-foot">
          <div class="wl-detail-foot-box">
            <h4>Subjects (${target.subjectsArr.length})</h4>
            <div class="wl-pill-wrap">
              ${target.subjectsArr.length ? target.subjectsArr.map(sub => `<span class="wl-tag wl-hover-chip" data-wl-hl-kind="subject" data-wl-hl-val="${esc(sub)}">${esc(sub)}</span>`).join('') : '<span style="font-size:11.5px;color:var(--tmu)">—</span>'}
            </div>
          </div>
          <div class="wl-detail-foot-box">
            <h4>Sections &amp; Rooms</h4>
            <div class="wl-pill-wrap">
              ${target.sectionsArr.map(sec => `<span class="pill pri wl-hover-chip" data-wl-hl-kind="section" data-wl-hl-val="${esc(sec)}" style="font-size:10.5px;padding:2px 7px;">${esc(sec)}</span>`).join('')}
              ${target.roomsArr.map(rm => `<span class="wl-tag wl-hover-chip" data-wl-hl-kind="room" data-wl-hl-val="${esc(rm)}"><re-icon icon="pin"></re-icon> ${esc(rm)}</span>`).join('')}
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

  const DEFAULT_POLICY_RULES = [
    { designation: 'Professor', minPerWeek: 14, maxPerWeek: 18, maxPerDay: 4, maxInRow: 2, floorLoad: 8 },
    { designation: 'Associate Professor', minPerWeek: 16, maxPerWeek: 20, maxPerDay: 4, maxInRow: 3, floorLoad: 10 },
    { designation: 'Assistant Professor', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10 },
    { designation: 'Lecturer', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10 },
    { designation: 'Default', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10 }
  ];

  function getSettingsRulesForDept(deptId, ctx) {
    const list = Array.isArray(ctx.workloadPolicies) ? ctx.workloadPolicies : [];
    const found = list.find(p => String((p.deptId && (p.deptId._id || p.deptId)) || '') === String(deptId || ''));
    if (found && Array.isArray(found.designationRules) && found.designationRules.length) {
      return found.designationRules.map(r => ({
        designation: r.designation || 'Default',
        minPerWeek: Number(r.minPerWeek ?? 18),
        maxPerWeek: Number(r.maxPerWeek ?? 24),
        maxPerDay: Number(r.maxPerDay ?? 5),
        maxInRow: Number(r.maxInRow ?? 3),
        floorLoad: Number(r.floorLoad ?? 0)
      }));
    }
    return DEFAULT_POLICY_RULES.map(r => ({ ...r }));
  }

  function renderSettingsTab(ctx) {
    if (!ctx.canEditSettings) {
      return `<div class="wl-card"><div class="wl-empty-inline"><h3>Access restricted</h3><p>Only Timetable Coordinators (TTC) and Heads of Department (HoD) can configure workload settings.</p></div></div>`;
    }

    const depts = Array.isArray(ctx.departments) ? ctx.departments : [];
    if (!uiState.settingsDeptId) {
      uiState.settingsDeptId = String(ctx.userDeptId || (depts[0] && (depts[0]._id || depts[0].id)) || '');
      uiState.settingsRules = null;
    }
    if (!uiState.settingsRules) {
      uiState.settingsRules = getSettingsRulesForDept(uiState.settingsDeptId, ctx);
    }

    const rules = uiState.settingsRules || [];

    return `
      <div class="wl-settings-bar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <label for="wl-settings-dept" style="font-size:12.5px;font-weight:600;color:#1A2E1A;">Department</label>
          <select id="wl-settings-dept" class="wl-fc" style="min-width:240px;">
            ${depts.length ? depts.map(d => {
              const id = String(d._id || d.id || '');
              const label = d.name ? `${d.name}${d.code ? ` (${d.code})` : ''}` : (d.code || id);
              return `<option value="${esc(id)}" ${id === String(uiState.settingsDeptId) ? 'selected' : ''}>${esc(label)}</option>`;
            }).join('') : `<option value="">No departments found</option>`}
          </select>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button" class="wl-btn" id="wl-settings-add-row">+ Add designation</button>
          <button type="button" class="wl-btn" id="wl-settings-reset">Reset to defaults</button>
        </div>
      </div>

      <div class="wl-card">
        <div class="wl-table-wrap">
          <table class="wl-settings-table">
            <thead>
              <tr>
                <th>Designation</th>
                <th>Min / week</th>
                <th>Max / week</th>
                <th>Max / day</th>
                <th>Max in row</th>
                <th>Floor load</th>
                <th style="width:70px;text-align:right;">Action</th>
              </tr>
            </thead>
            <tbody>
              ${rules.map((r, i) => `
                <tr data-wl-rule-idx="${i}">
                  <td><input type="text" class="wl-settings-desig" data-wl-rule-field="designation" value="${esc(r.designation)}" placeholder="e.g. Professor"></td>
                  <td><input type="number" min="0" max="60" class="wl-settings-num" data-wl-rule-field="minPerWeek" value="${Number(r.minPerWeek ?? 0)}"></td>
                  <td><input type="number" min="1" max="60" class="wl-settings-num" data-wl-rule-field="maxPerWeek" value="${Number(r.maxPerWeek ?? 24)}"></td>
                  <td><input type="number" min="1" max="12" class="wl-settings-num" data-wl-rule-field="maxPerDay" value="${Number(r.maxPerDay ?? 5)}"></td>
                  <td><input type="number" min="1" max="10" class="wl-settings-num" data-wl-rule-field="maxInRow" value="${Number(r.maxInRow ?? 3)}"></td>
                  <td><input type="number" min="0" max="40" class="wl-settings-num" data-wl-rule-field="floorLoad" value="${Number(r.floorLoad ?? 0)}"></td>
                  <td style="text-align:right;">
                    <button type="button" class="wl-btn" data-wl-rule-remove="${i}" style="height:30px;padding:0 10px;font-size:11.5px;" ${rules.length <= 1 ? 'disabled' : ''}>Remove</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <div class="wl-settings-foot">
          <span class="wl-mu">Changes apply immediately to Workload distribution policy bands and status limits.</span>
          <button type="button" class="wl-btn wl-soft" id="wl-settings-save">Save workload policy</button>
        </div>
      </div>
    `;
  }

  function render(ctx) {
    _lastCtx = ctx;
    _skipRowEntrance = false;
    const isSettingsTab = ctx.workloadTab === 'settings';
    const isScheduleTab = ctx.workloadTab === 'schedule';

    const ds = collectFacultyDataset(ctx);
    if (!isScheduleTab && !isSettingsTab && !ds.isAll && !uiState.expandedFaculty) {
      uiState.expandedFaculty = ds.selectedTeacher;
    }

    const headerHtml = renderHeaderAndTabs(ds, ctx);
    let bodyHtml;

    if (isSettingsTab) {
      bodyHtml = renderSettingsTab(ctx);
    } else if (isScheduleTab) {
      bodyHtml = renderScheduleContent(ds, ctx);
    } else {
      bodyHtml = renderWorkloadDistributionTab(ds);
    }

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

    if (_lastCtx.workloadTab === 'settings') {
      body.innerHTML = renderSettingsTab(_lastCtx);
    } else if (_lastCtx.workloadTab === 'schedule') {
      body.innerHTML = renderScheduleContent(ds, _lastCtx);
    } else {
      _skipRowEntrance = false;
      body.innerHTML = renderWorkloadDistributionTab(ds);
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

      if (e.target.closest('#wl-settings-add-row')) {
        uiState.settingsRules = [...(uiState.settingsRules || []), { designation: '', minPerWeek: 16, maxPerWeek: 22, maxPerDay: 5, maxInRow: 3, floorLoad: 10 }];
        refreshPartial('all');
        return;
      }

      if (e.target.closest('#wl-settings-reset')) {
        uiState.settingsRules = DEFAULT_POLICY_RULES.map(r => ({ ...r }));
        refreshPartial('all');
        return;
      }

      const removeRuleBtn = e.target.closest('[data-wl-rule-remove]');
      if (removeRuleBtn) {
        const idx = Number(removeRuleBtn.dataset.wlRuleRemove);
        if (Array.isArray(uiState.settingsRules) && uiState.settingsRules.length > 1) {
          uiState.settingsRules.splice(idx, 1);
          refreshPartial('all');
        }
        return;
      }

      if (e.target.closest('#wl-settings-save')) {
        if (!uiState.settingsDeptId || typeof _lastCtx.saveWorkloadPolicy !== 'function') return;
        const cleaned = (uiState.settingsRules || [])
          .map(r => ({
            designation: String(r.designation || '').trim(),
            minPerWeek: Number(r.minPerWeek || 0),
            maxPerWeek: Number(r.maxPerWeek || 1),
            maxPerDay: Number(r.maxPerDay || 1),
            maxInRow: Number(r.maxInRow || 1),
            floorLoad: Number(r.floorLoad || 0)
          }))
          .filter(r => r.designation);
        if (cleaned.length) {
          _lastCtx.saveWorkloadPolicy(uiState.settingsDeptId, cleaned);
        }
      }
    });

    root.addEventListener('input', function (e) {
      const target = e.target;
      if (!target || !_lastCtx) return;

      if (target.id === 'tt-faculty-search-input') {
        _lastCtx.filterFacultyDropdown(target.value, target);
        return;
      }

      if (target.id === 'wl-search-input') {
        uiState.searchQuery = target.value || '';
        refreshPartial('ledger');
      }
    });

    root.addEventListener('change', function (e) {
      const target = e.target;
      if (!target || !_lastCtx) return;

      if (target.id === 'wl-settings-dept') {
        uiState.settingsDeptId = target.value || '';
        uiState.settingsRules = getSettingsRulesForDept(uiState.settingsDeptId, _lastCtx);
        refreshPartial('all');
        return;
      }

      const ruleField = target.dataset.wlRuleField;
      if (ruleField) {
        const rowEl = target.closest('[data-wl-rule-idx]');
        const idx = rowEl ? Number(rowEl.dataset.wlRuleIdx) : -1;
        if (idx >= 0 && Array.isArray(uiState.settingsRules) && uiState.settingsRules[idx]) {
          uiState.settingsRules[idx][ruleField] = ruleField === 'designation' ? target.value : Number(target.value || 0);
        }
      }
    });

    root.addEventListener('mouseover', function (e) {
      const chip = e.target.closest('[data-wl-hl-kind]');
      if (!chip) return;
      const item = chip.closest('.wl-sched-item');
      if (!item) return;
      const kind = chip.dataset.wlHlKind;
      const val = String(chip.dataset.wlHlVal || '').trim().toLowerCase();
      if (!val) return;
      item.classList.add('wl-has-hover');
      item.querySelectorAll('.ttx-card-wrap').forEach(card => {
        let raw = '';
        if (kind === 'subject') raw = card.dataset.ttxSubject || '';
        else if (kind === 'section') raw = card.dataset.ttxSection || '';
        else if (kind === 'room') raw = card.dataset.ttxRoom || '';
        const norm = raw.trim().toLowerCase();
        const isMatch = kind === 'section'
          ? norm.split(/[,/]+/).map(s => s.trim()).includes(val) || norm === val
          : norm === val;
        card.classList.toggle('wl-slot-hl', isMatch);
      });
    });

    root.addEventListener('mouseout', function (e) {
      const chip = e.target.closest('[data-wl-hl-kind]');
      if (!chip) return;
      const related = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-wl-hl-kind]') : null;
      if (related === chip) return;
      const item = chip.closest('.wl-sched-item');
      if (!item) return;
      item.classList.remove('wl-has-hover');
      item.querySelectorAll('.ttx-card-wrap.wl-slot-hl').forEach(card => card.classList.remove('wl-slot-hl'));
    });
  }

  global.TTWorkloadView = {
    render,
    bind,
    uiState
  };
})(typeof window !== 'undefined' ? window : globalThis);
