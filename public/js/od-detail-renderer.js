/* ==========================================================================
   MusterODView — Shared Rich OD Details, Workflow Stepper & History Renderer
   Used by Teacher (Mentor / Class Advisor) and Controller (HoD / Principal)
   ========================================================================== */
(function (global) {
  'use strict';

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isSafeUrl(u) {
    if (!u || typeof u !== 'string') return false;
    return /^https?:\/\//i.test(u.trim());
  }

  function fmtDate(val) {
    if (!val) return '—';
    var s = String(val).trim();
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[3] + '/' + m[2] + '/' + m[1];
    var d = new Date(val);
    if (isNaN(d.getTime())) return s;
    var dd = String(d.getDate()).padStart(2, '0');
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    return dd + '/' + mm + '/' + d.getFullYear();
  }

  function fmtDateTime(val) {
    if (!val) return '';
    var d = new Date(val);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function formatCoverage(coverage, periods) {
    var key = String(coverage || 'full_day').toLowerCase();
    if (key === 'periods') {
      var list = Array.isArray(periods)
        ? periods.map(Number).filter(function (n) { return !isNaN(n); }).sort(function (a, b) { return a - b; })
        : [];
      return list.length ? 'Periods ' + list.map(function (p) { return 'P' + p; }).join(', ') : 'Specific Periods';
    }
    var map = {
      full_day: 'Full Day',
      fn: 'Forenoon (FN)',
      an: 'Afternoon (AN)',
      none: 'Log Only (No-OD)'
    };
    return map[key] || coverage || 'Full Day';
  }

  function normalizeSteps(od) {
    if (od && Array.isArray(od.workflowSteps) && od.workflowSteps.length) {
      return od.workflowSteps;
    }
    if (!od) return [];
    var chain = Array.isArray(od.approvalChain) ? od.approvalChain : [];
    var byStage = {};
    chain.forEach(function (c) {
      if (c && c.stage) byStage[String(c.stage).toLowerCase()] = c;
    });
    var order = ['mentor', 'advisor', 'hod'];
    if (od.requestPrincipal || od.currentStage === 'principal' || byStage.principal) {
      order.push('principal');
    }
    var labels = { mentor: 'Mentor', advisor: 'Class Advisor', hod: 'HoD', principal: 'Principal' };
    var defaults = {
      mentor: od.mentorName || 'Assigned Mentor',
      advisor: od.advisorName || 'Class Advisor',
      hod: od.deptCode ? ('HoD (' + od.deptCode + ')') : 'Head of Department',
      principal: 'Principal'
    };
    var cur = String(od.currentStage || '').toLowerCase();
    var stAll = String(od.status || 'pending').toLowerCase();
    var termAppr = ['approved', 'awaiting_outcome', 'evidence_overdue', 'completed'].indexOf(stAll) >= 0;

    return order.map(function (stage) {
      var e = byStage[stage];
      var st = 'upcoming';
      if (e) st = String(e.status || 'approved').toLowerCase();
      else if (stAll === 'cancelled') st = 'cancelled';
      else if (stAll === 'rejected') st = cur === stage ? 'rejected' : 'upcoming';
      else if (stAll === 'returned') st = cur === stage ? 'returned' : 'upcoming';
      else if (termAppr) st = 'approved';
      else if (cur === stage) st = 'pending';
      else {
        var ci = order.indexOf(cur);
        var mi = order.indexOf(stage);
        if (ci > mi && ci !== -1) st = 'approved';
      }
      return {
        stage: stage,
        label: labels[stage] || stage,
        status: st,
        approverName: (e && e.approverName) || defaults[stage],
        approverRole: (e && e.approverRole) || labels[stage],
        decidedAt: (e && e.decidedAt) || null,
        remarks: (e && e.remarks) || ''
      };
    });
  }

  function normalizeOd(raw) {
    if (!raw) return {};
    var ev = raw.eventDetails || {};
    var dates = Array.isArray(raw.dates) ? raw.dates.slice().sort() : [];
    var fromDate = raw.fromDate || raw.startDate || ev.startDate || dates[0] || '';
    var toDate = raw.toDate || raw.endDate || ev.endDate || dates[dates.length - 1] || fromDate;
    var periods = Array.isArray(raw.periods) ? raw.periods : [];
    return {
      requestId: raw.requestId || raw.trackId || '',
      eventSelection: raw.eventSelection || (raw.eventId ? 'Registered Academic Event' : 'Custom Event Entry'),
      eventTitle: raw.eventTitle || raw.eventName || ev.name || 'Academic Event',
      category: raw.category || ev.type || 'Technical',
      subType: raw.subType || ev.subType || 'General',
      level: raw.level || ev.level || 'Inter-Collegiate',
      mode: raw.mode || ev.mode || 'Offline',
      organizer: raw.organizer || ev.organizer || '',
      hostCollege: raw.hostCollege || ev.hostCollege || '',
      venue: raw.venue || ev.venue || '',
      city: raw.city || ev.city || '',
      websiteUrl: raw.websiteUrl || ev.websiteUrl || '',
      description: raw.description || ev.description || raw.reason || '',
      coverage: raw.coverage || 'full_day',
      coverageLabel: raw.coverageLabel || formatCoverage(raw.coverage, periods),
      periods: periods,
      fromDate: fromDate,
      toDate: toDate,
      dates: dates,
      daysCount: Number(raw.daysCount) || dates.length || 1,
      studentName: raw.studentName || 'Student',
      studentRegNo: raw.studentRegNo || raw.rollNumber || '',
      className: raw.className || '',
      deptCode: raw.deptCode || '',
      mentorName: raw.mentorName || '',
      mentorDept: raw.mentorDept || '',
      advisorName: raw.advisorName || '',
      substituteRepName: raw.substituteRepName || '',
      evidenceAtRequest: Array.isArray(raw.evidenceAtRequest) ? raw.evidenceAtRequest : [],
      score: raw.score != null ? raw.score : (raw.odVerificationScore != null ? raw.odVerificationScore : null),
      workflowSteps: normalizeSteps(raw),
      status: raw.status || 'pending',
      currentStage: raw.currentStage || 'mentor'
    };
  }

  function renderSummaryStrip(summary) {
    if (!summary) return '';
    var pct = summary.attendancePercent !== undefined && summary.attendancePercent !== null
      ? summary.attendancePercent
      : (summary.attendance ? summary.attendance.overallPercentage : null);
    var leaves = summary.leavesTaken !== undefined
      ? summary.leavesTaken
      : (summary.totals ? (Number(summary.totals.leaveDays || 0) + Number(summary.totals.permissionDays || 0)) : '—');
    var ods = summary.odTaken !== undefined
      ? summary.odTaken
      : (summary.totals ? Number(summary.totals.odDays || 0) : '—');
    var pctCls = typeof pct === 'number' ? (pct < 65 ? 'is-danger' : (pct < 75 ? 'is-warn' : '')) : '';

    return '<div class="mod-kpi-strip">' +
      '<div class="mod-kpi-card"><div class="mod-kpi-val ' + pctCls + '">' + (typeof pct === 'number' ? (pct + '%') : '—') + '</div><div class="mod-kpi-lbl">Attendance</div></div>' +
      '<div class="mod-kpi-card"><div class="mod-kpi-val is-warn">' + esc(leaves) + '</div><div class="mod-kpi-lbl">Leave Days Taken</div></div>' +
      '<div class="mod-kpi-card"><div class="mod-kpi-val">' + esc(ods) + '</div><div class="mod-kpi-lbl">OD Days Taken</div></div>' +
    '</div>';
  }

  function renderFullDetails(rawOd, opts) {
    opts = opts || {};
    var od = normalizeOd(rawOd);
    var dateRange = od.fromDate
      ? (od.toDate && od.toDate !== od.fromDate ? (fmtDate(od.fromDate) + ' → ' + fmtDate(od.toDate)) : fmtDate(od.fromDate))
      : '—';
    var dateTooltip = od.dates.length > 1 ? od.dates.map(fmtDate).join(', ') : '';
    var locParts = [od.hostCollege, od.venue, od.city].filter(Boolean);
    var locationText = locParts.length ? locParts.join(' · ') : '—';

    var periodsHtml = '';
    if (String(od.coverage).toLowerCase() === 'periods' && od.periods.length) {
      periodsHtml = '<div class="mod-period-pills">' + od.periods.map(function (p) {
        return '<span class="mod-period-pill">Period ' + esc(p) + '</span>';
      }).join('') + '</div>';
    }

    var docsHtml = '';
    if (od.evidenceAtRequest.length) {
      docsHtml = '<div class="mod-docs-list">' + od.evidenceAtRequest.map(function (doc, idx) {
        var label = doc.fileName || ('Document ' + (idx + 1));
        if (isSafeUrl(doc.webViewLink)) {
          return '<a class="mod-doc-link" href="' + esc(doc.webViewLink) + '" target="_blank" rel="noopener noreferrer"><re-icon icon="external-link" size="12"></re-icon> ' + esc(label) + '</a>';
        }
        return '<span class="mod-sel-badge">' + esc(label) + '</span>';
      }).join('') + '</div>';
    } else {
      docsHtml = '<span style="color:var(--tmu);font-size:12px;">No supporting document attached</span>';
    }

    var websiteHtml = isSafeUrl(od.websiteUrl)
      ? '<a href="' + esc(od.websiteUrl) + '" target="_blank" rel="noopener noreferrer" style="color:var(--gD);font-weight:700;text-decoration:underline;">' + esc(od.websiteUrl) + '</a>'
      : '';

    var rolesLine = [];
    if (od.mentorName) rolesLine.push('Mentor: ' + od.mentorName + (od.mentorDept ? ' (' + od.mentorDept + ')' : ''));
    if (od.advisorName) rolesLine.push('Advisor: ' + od.advisorName);
    if (od.substituteRepName) rolesLine.push('Sub Rep: ' + od.substituteRepName);

    var studentBanner = opts.showStudentHeader ? (
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px dashed var(--br);">' +
        '<div><div style="font-size:13.5px;font-weight:800;color:var(--td);">' + esc(od.studentName) + '</div>' +
        '<div style="font-size:11.5px;color:var(--tmu);font-weight:600;">' + esc([od.studentRegNo, od.className, od.deptCode].filter(Boolean).join(' · ')) + '</div></div>' +
        (od.score != null ? '<span class="mod-sel-badge" style="background:var(--gLt);color:var(--gD);">Verification Score: ' + esc(od.score) + ' pts</span>' : '') +
      '</div>'
    ) : '';

    return '<div class="mod-detail-card">' +
      studentBanner +
      '<div class="mod-detail-head">' +
        '<div>' +
          '<h4 class="mod-event-title">' + esc(od.eventTitle) + '</h4>' +
          '<div class="mod-req-meta">' +
            (od.requestId ? '<span class="mod-code">' + esc(od.requestId) + '</span>' : '') +
            '<span class="mod-sel-badge">' + esc(od.eventSelection) + '</span>' +
          '</div>' +
        '</div>' +
        '<div>' +
          '<div class="mod-cov-pill">' + esc(od.coverageLabel) + '</div>' +
          '<div class="mod-days-sub">' + esc(od.daysCount) + ' ' + (od.daysCount === 1 ? 'Day' : 'Days') + '</div>' +
        '</div>' +
      '</div>' +

      '<div class="mod-tax-row">' +
        '<span class="mod-tax-chip is-cat"><span>Category</span> ' + esc(od.category) + '</span>' +
        '<span class="mod-tax-chip"><span>Subtype</span> ' + esc(od.subType) + '</span>' +
        '<span class="mod-tax-chip"><span>Level</span> ' + esc(od.level) + '</span>' +
        '<span class="mod-tax-chip"><span>Mode</span> ' + esc(od.mode) + '</span>' +
      '</div>' +

      '<div class="mod-grid">' +
        '<div class="mod-field" ' + (dateTooltip ? ('title="' + esc(dateTooltip) + '"') : '') + '>' +
          '<div class="mod-field-lbl">Date From → To</div>' +
          '<div class="mod-field-val">' + esc(dateRange) + '</div>' +
        '</div>' +
        '<div class="mod-field">' +
          '<div class="mod-field-lbl">Attendance Coverage</div>' +
          '<div class="mod-field-val">' + esc(od.coverageLabel) + periodsHtml + '</div>' +
        '</div>' +
        '<div class="mod-field">' +
          '<div class="mod-field-lbl">Organizer</div>' +
          '<div class="mod-field-val">' + esc(od.organizer || '—') + '</div>' +
        '</div>' +
        '<div class="mod-field">' +
          '<div class="mod-field-lbl">Host College / Venue / City</div>' +
          '<div class="mod-field-val">' + esc(locationText) + '</div>' +
        '</div>' +
        (rolesLine.length ? (
          '<div class="mod-field span-2">' +
            '<div class="mod-field-lbl">Assigned Approvers &amp; Representatives</div>' +
            '<div class="mod-field-val">' + esc(rolesLine.join('  ·  ')) + '</div>' +
          '</div>'
        ) : '') +
        (websiteHtml ? (
          '<div class="mod-field span-2">' +
            '<div class="mod-field-lbl">Event Website</div>' +
            '<div class="mod-field-val">' + websiteHtml + '</div>' +
          '</div>'
        ) : '') +
        '<div class="mod-field span-2">' +
          '<div class="mod-field-lbl">Attached Documents (' + od.evidenceAtRequest.length + ')</div>' +
          docsHtml +
        '</div>' +
      '</div>' +

      '<div class="mod-field-lbl" style="margin-bottom:4px;">Purpose / Description</div>' +
      '<div class="mod-purpose-box">' + esc(od.description || 'No additional description provided.') + '</div>' +
    '</div>';
  }

  function renderWorkflowStepper(rawOd) {
    var steps = Array.isArray(rawOd) ? rawOd : normalizeSteps(rawOd);
    if (!steps.length) return '';

    var statusMeta = {
      approved:       { icon: '✓', text: 'Approved' },
      skipped_merged: { icon: '⇄', text: 'Auto-Merged' },
      pending:        { icon: '●', text: 'Awaiting' },
      rejected:       { icon: '✕', text: 'Rejected' },
      returned:       { icon: '↩', text: 'Returned' },
      cancelled:      { icon: '–', text: 'Cancelled' },
      upcoming:       { icon: '○', text: 'Pending' }
    };

    var cards = steps.map(function (s) {
      var st = String(s.status || 'upcoming').toLowerCase();
      var meta = statusMeta[st] || statusMeta.upcoming;
      var ts = s.decidedAt ? fmtDateTime(s.decidedAt) : '';
      return '<div class="mod-step is-' + esc(st) + '">' +
        '<div class="mod-step-top">' +
          '<div style="display:flex;align-items:center;gap:6px;">' +
            '<span class="mod-step-node">' + meta.icon + '</span>' +
            '<span class="mod-step-role">' + esc(s.label || s.stage) + '</span>' +
          '</div>' +
          '<span class="mod-step-pill">' + esc(meta.text) + '</span>' +
        '</div>' +
        '<div class="mod-step-actor">' + esc(s.approverName || '—') + '</div>' +
        (ts ? '<div class="mod-step-time">' + esc(ts) + '</div>' : '<div class="mod-step-time">' + (st === 'pending' ? 'Currently at this stage' : (st === 'upcoming' ? 'Queued next' : '')) + '</div>') +
        (s.remarks ? '<div class="mod-step-remark">“' + esc(s.remarks) + '”</div>' : '') +
      '</div>';
    }).join('');

    return '<div class="mod-section-card">' +
      '<div class="mod-section-hd">' +
        '<span class="mod-section-title"><re-icon icon="git-commit" size="14"></re-icon> OD Approval Workflow (Mentor → Class Advisor → HoD)</span>' +
      '</div>' +
      '<div class="mod-stepper">' + cards + '</div>' +
    '</div>';
  }

  function renderMiniWorkflowPills(rawOd) {
    var steps = Array.isArray(rawOd) ? rawOd : normalizeSteps(rawOd);
    if (!steps.length) return '';
    var shortLbl = { mentor: 'Mentor', advisor: 'Advisor', hod: 'HoD', principal: 'Principal' };
    var iconMap = { approved: '✓', skipped_merged: '✓', pending: '●', rejected: '✕', returned: '↩', upcoming: '○', cancelled: '–' };
    return '<div class="mod-mini-flow">' + steps.map(function (s) {
      var st = String(s.status || 'upcoming').toLowerCase();
      return '<span class="mod-mini-pill is-' + esc(st) + '" title="' + esc((s.label || s.stage) + ': ' + st + (s.approverName ? ' (' + s.approverName + ')' : '')) + '">' +
        esc(shortLbl[s.stage] || s.label || s.stage) + ' ' + (iconMap[st] || '○') +
      '</span>';
    }).join('') + '</div>';
  }

  function renderStudentHistory(summary) {
    var list = (summary && Array.isArray(summary.history)) ? summary.history : [];
    var rowsHtml = '';
    if (!list.length) {
      rowsHtml = '<div style="text-align:center;padding:18px 12px;color:var(--tmu);font-size:12px;">No prior leave or OD requests recorded for this student.</div>';
    } else {
      rowsHtml = '<div class="mod-hist-list">' + list.slice(0, 15).map(function (h) {
        var isOd = h.kind === 'od';
        var stKey = String(h.status || 'Pending').toLowerCase();
        var dRange = h.fromDate
          ? (h.toDate && h.toDate !== h.fromDate ? (fmtDate(h.fromDate) + ' → ' + fmtDate(h.toDate)) : fmtDate(h.fromDate))
          : '—';
        return '<div class="mod-hist-row">' +
          '<div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1;">' +
            '<span class="mod-hist-kind ' + (isOd ? 'is-od' : 'is-leave') + '">' + (isOd ? 'OD' : 'Leave') + '</span>' +
            '<div style="min-width:0;">' +
              '<div style="font-weight:700;color:var(--td);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(h.title || (isOd ? 'On-Duty' : 'Leave')) + '</div>' +
              '<div style="font-size:11px;color:var(--tmu);">' + esc(dRange) + ' · ' + esc(h.days || 1) + 'd' + (h.requestId ? (' · ' + esc(h.requestId)) : '') + '</div>' +
            '</div>' +
          '</div>' +
          '<span class="mod-hist-status is-' + esc(stKey) + '">' + esc(h.status || 'Pending') + '</span>' +
        '</div>';
      }).join('') + '</div>';
    }

    return '<div class="mod-section-card">' +
      '<div class="mod-section-hd">' +
        '<span class="mod-section-title"><re-icon icon="history" size="14"></re-icon> Student Recent Leave &amp; OD History</span>' +
        '<span style="font-size:11px;font-weight:700;color:var(--tmu);">' + list.length + ' record' + (list.length === 1 ? '' : 's') + '</span>' +
      '</div>' +
      rowsHtml +
    '</div>';
  }

  function renderCompleteBundle(rawOd, studentSummary, opts) {
    var summary = studentSummary || (rawOd && rawOd.studentSummary) || null;
    var closed = (rawOd && rawOd.closedDates) || [];
    return '<div class="mod-wrap">' +
      (closed.length ? '<p class="mod-closed" role="status" style="margin:0 0 12px;padding:10px 12px;border-radius:10px;background:#fef3c7;color:#92400e;font-size:12.5px;">The semester of ' + closed.map(function (d) { return esc(fmtDate(d)); }).join(', ') + ' is closed. You can approve this request, but the attendance of ' + (closed.length === 1 ? 'that day' : 'those days') + ' stays as it is.</p>' : '') +
      renderSummaryStrip(summary) +
      renderFullDetails(rawOd, opts) +
      renderWorkflowStepper(rawOd) +
      renderStudentHistory(summary) +
    '</div>';
  }

  global.MusterODView = {
    formatCoverage: formatCoverage,
    formatDate: fmtDate,
    normalizeSteps: normalizeSteps,
    renderSummaryStrip: renderSummaryStrip,
    renderFullDetails: renderFullDetails,
    renderWorkflowStepper: renderWorkflowStepper,
    renderMiniWorkflowPills: renderMiniWorkflowPills,
    renderStudentHistory: renderStudentHistory,
    renderCompleteBundle: renderCompleteBundle
  };
})(window);
