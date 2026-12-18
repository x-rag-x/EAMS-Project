'use strict';

/**
 * Shared OD Request workflow & full-detail serializer.
 * Used by both routes/od.routes.js (Mentor / Class Advisor) and
 * routes/controller.routes.js (HoD / Principal) so every role sees
 * identical, complete OD details and Mentor -> Advisor -> HoD status.
 */

const COVERAGE_LABELS = {
  full_day: 'Full Day',
  fn: 'Forenoon (FN)',
  an: 'Afternoon (AN)',
  periods: 'Specific Periods',
  none: 'Log Only (No Attendance Credit)'
};

function formatCoverageLabel(coverage, periods) {
  const key = String(coverage || 'full_day').toLowerCase();
  if (key === 'periods') {
    const sorted = Array.isArray(periods)
      ? periods.map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b)
      : [];
    return sorted.length ? `Periods ${sorted.map(p => `P${p}`).join(', ')}` : 'Specific Periods';
  }
  return COVERAGE_LABELS[key] || coverage || 'Full Day';
}

function buildOdWorkflowSteps(od) {
  if (!od) return [];
  const chain = Array.isArray(od.approvalChain) ? od.approvalChain : [];
  const byStage = {};
  for (const entry of chain) {
    if (entry && entry.stage) {
      byStage[String(entry.stage).toLowerCase()] = entry;
    }
  }

  const stageOrder = ['mentor', 'advisor', 'hod'];
  if (od.requestPrincipal || od.currentStage === 'principal' || byStage.principal) {
    stageOrder.push('principal');
  }

  const labels = {
    mentor: 'Mentor',
    advisor: 'Class Advisor',
    hod: 'HoD',
    principal: 'Principal'
  };

  const defaultActors = {
    mentor: od.mentorName || 'Assigned Mentor',
    advisor: od.advisorName || 'Class Advisor',
    hod: od.deptCode ? `HoD (${od.deptCode})` : 'Head of Department',
    principal: 'Principal'
  };

  const currentStage = String(od.currentStage || '').toLowerCase();
  const overallStatus = String(od.status || 'pending').toLowerCase();
  const isTerminalApproved = ['approved', 'awaiting_outcome', 'evidence_overdue', 'completed'].includes(overallStatus);

  return stageOrder.map(stage => {
    const entry = byStage[stage];
    let status = 'upcoming';

    if (entry) {
      status = String(entry.status || 'approved').toLowerCase();
    } else if (overallStatus === 'cancelled') {
      status = 'cancelled';
    } else if (overallStatus === 'rejected') {
      status = currentStage === stage ? 'rejected' : 'upcoming';
    } else if (overallStatus === 'returned') {
      status = currentStage === stage ? 'returned' : 'upcoming';
    } else if (isTerminalApproved) {
      status = 'approved';
    } else if (currentStage === stage) {
      status = 'pending';
    } else {
      const curIdx = stageOrder.indexOf(currentStage);
      const myIdx = stageOrder.indexOf(stage);
      if (curIdx > myIdx && curIdx !== -1) {
        status = 'approved';
      }
    }

    return {
      stage,
      label: labels[stage] || stage,
      status,
      approverName: (entry && entry.approverName) || defaultActors[stage],
      approverRole: (entry && entry.approverRole) || labels[stage],
      decidedAt: (entry && entry.decidedAt) || null,
      remarks: (entry && entry.remarks) || ''
    };
  });
}

function buildOdFullDetails(od, studentSummary = null) {
  const ev = (od && od.eventDetails) || {};
  const dates = Array.isArray(od && od.dates) ? od.dates.slice().sort() : [];
  const startDate = ev.startDate || dates[0] || '';
  const endDate = ev.endDate || dates[dates.length - 1] || startDate;
  const daysCount = Number(od && od.daysCount) || dates.length || 1;
  const periods = Array.isArray(od && od.periods)
    ? od.periods.map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b)
    : [];
  const workflowSteps = buildOdWorkflowSteps(od);

  return {
    requestId: od.requestId || '',
    trackId: od.trackId || '',
    eventId: od.eventId ? String(od.eventId) : null,
    eventSelection: od.eventId ? 'Registered Academic Event' : 'Custom Event Entry',
    eventName: ev.name || 'Academic Event',
    eventTitle: ev.name || 'Academic Event',
    category: ev.type || 'Technical',
    subType: ev.subType || 'General',
    level: ev.level || 'Inter-Collegiate',
    mode: ev.mode || 'Offline',
    organizer: ev.organizer || '',
    hostCollege: ev.hostCollege || '',
    venue: ev.venue || '',
    city: ev.city || '',
    websiteUrl: ev.websiteUrl || '',
    description: ev.description || '',
    coverage: od.coverage || 'full_day',
    coverageLabel: formatCoverageLabel(od.coverage, periods),
    periods,
    fromDate: startDate,
    toDate: endDate,
    startDate,
    endDate,
    dates,
    daysCount,
    isGroupOD: !!od.isGroupOD,
    studentName: od.studentName || 'Student',
    studentRegNo: od.studentRegNo || '',
    rollNumber: od.studentRegNo || '',
    studentTrackId: od.studentTrackId || '',
    className: od.className || '',
    deptCode: od.deptCode || '',
    year: od.year || null,
    section: od.section || '',
    mentorName: od.mentorName || '',
    mentorDept: od.mentorDept || '',
    advisorName: od.advisorName || '',
    substituteRepName: od.substituteRepName || '',
    evidenceAtRequest: Array.isArray(od.evidenceAtRequest) ? od.evidenceAtRequest : [],
    evidenceCount: Array.isArray(od.evidenceAtRequest) ? od.evidenceAtRequest.length : 0,
    outcome: od.outcome || null,
    verification: od.verification || null,
    status: od.status || 'pending',
    currentStage: od.currentStage || 'mentor',
    requestPrincipal: !!od.requestPrincipal,
    approvalChain: Array.isArray(od.approvalChain) ? od.approvalChain : [],
    workflowSteps,
    score: od.odVerificationScore != null ? od.odVerificationScore : null,
    studentSummary: studentSummary || null
  };
}

module.exports = {
  formatCoverageLabel,
  buildOdWorkflowSteps,
  buildOdFullDetails
};
