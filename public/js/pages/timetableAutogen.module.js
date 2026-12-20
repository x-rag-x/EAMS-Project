/**
 * public/js/pages/timetableAutogen.module.js
 * AutoGen Studio v3 — 3-Step Flow (Set up -> Generate -> Choose), inline Rule Book,
 * Unified Runs & Kept Options view, and explicit Edge States. Zero Web Storage usage.
 */
(function (root) {
  'use strict';

  var Shared = root.AutoGenShared || (typeof require === 'function' ? require('../shared/autogen.shared') : null);
  var LOCKED_DEFAULTS = (Shared && Shared.LOCKED_CONDITION_IDS) || ['TIM-3', 'STF-2', 'STF-5', 'STF-8', 'HALL-2'];
  var SELECTABLE_DEFAULTS = (Shared && Shared.SELECTABLE_CONDITION_IDS) || [];

  var STAGE_MAP = {
    queued: 0,
    snapshotting: 1,
    fixing: 2,
    placing: 2,
    checking: 3,
    reassigning: 4,
    diversifying: 4,
    finalizing: 5,
    done: 6,
    completed: 6,
    partial: 6,
    stopped: 6
  };

  var PIPELINE_STAGES = ['Queued', 'Snapshot', 'Place', 'Check', 'Diversify', 'Finalize', 'Done'];

  var RULE_CATS = [
    { key: 'all', label: 'Everything' },
    { key: 'periods', label: 'Periods and blocks' },
    { key: 'staffing', label: 'Staff and workload' },
    { key: 'halls', label: 'Halls and labs' },
    { key: 'coordination', label: 'Other departments' },
    { key: 'engine', label: 'Engine, always on' }
  ];

  var SETUP_CAT_CARDS = [
    { key: 'periods', title: 'Periods & blocks', desc: 'Doubles, labs, lunch' },
    { key: 'staffing', title: 'Staff & workload', desc: 'Advisors, lunch, fairness' },
    { key: 'halls', title: 'Halls & labs', desc: 'Home hall, lab rooms' },
    { key: 'coordination', title: 'Other departments', desc: 'Open draft clashes' }
  ];

  var THEORY_COLORS = [
    'ags-cell-lavender',
    'ags-cell-mint',
    'ags-cell-periwinkle',
    'ags-cell-peach',
    'ags-cell-teal',
    'ags-cell-rose',
    'ags-cell-amber',
    'ags-cell-sky',
    'ags-cell-sage',
    'ags-cell-indigo'
  ];
  var LAB_COLORS = ['ags-cell-lab-green', 'ags-cell-lab-teal', 'ags-cell-lab-indigo'];

  var _mountEl = null;
  var _pollTimer = null;
  var _runTabTimer = null;
  var _boundEl = null;
  var _boundTopbarEl = null;
  var _loadingBoot = false;
  var _lastAgsGliderRect = null;

  var _st = {
    viewMode: 'studio',       // 'studio' | 'runs' (also accepts legacy 'drafts' | 'history')
    step: 'setup',            // 'setup' | 'generate' | 'choose' | 'run'
    bulkPickMode: 'best',     // 'best' | '1' | '2' | 'custom'
    runTabState: null,        // { status: 'idle'|'running'|'done', startedAt, minDurationMs, elapsedMs, passCount, bestScore, logs, postIssues, snapshotKey }
    wsMode: 'new',            // 'new' | 'existing'
    workspaces: [],
    workspaceId: '',
    wsIsNew: false,
    deptClassIds: [],
    mainDrafts: [],
    newBatch: '',
    newName: '',
    selectedClassIds: [],
    primaryRoomDrafts: {},
    savingRooms: false,
    roomSaveError: '',
    creating: false,
    createError: '',
    scope: 'batch',
    targetClassId: '',
    saturdayMode: 'Mode 1',
    strategy: 'overwrite',    // 'overwrite' (Rebuild) | 'fix' (Repair)
    staffingMode: 'keep',     // 'keep' | 'restaff'
    conditionsCatalog: null,
    selectedConditions: SELECTABLE_DEFAULTS.slice(),
    timeBudget: 'auto',
    subjectSetConfirmed: false,
    ruleBookOpen: false,
    ruleBookCat: 'all',
    ruleBookFilter: 'all',    // 'all' | 'core'
    ruleBookSearch: '',
    ruleBookSelectedId: '',
    testResult: null,
    testLoading: false,
    testError: '',
    runId: '',
    run: null,
    recentRuns: [],
    draftWorkspaces: [],
    draftsLoading: false,
    draftsError: '',
    historyRuns: [],
    historyLoading: false,
    historyError: '',
    historyFilterStatus: '',
    historySearch: '',
    runsFilter: 'all',        // 'all' | 'needs_choice' | 'saved' | 'older'
    expandedRunIds: {},
    runStarting: false,
    stopPending: false,
    concurrencyConflict: false,
    maintenanceBlocked: false,
    activePickClassId: '',
    selections: {},
    previewTab: 'selected',   // '1' | '2' | 'diff' | 'selected'
    matrixView: null,
    editedClasses: [],
    validationResult: null,
    clashPlan: null,
    clashTestLoading: false,
    clashApplyLoading: false,
    confirmMixedClashes: false,
    applying: false,
    applyResult: null,
    applyError: '',
    copiedTrackId: '',
    verifiedTargetClassIds: null,
    verifiedReferenceClassIds: null,
    refVerifyModal: {
      open: false,
      loading: false,
      verifying: false,
      error: '',
      action: 'run',
      triggerBtn: null,
      targetClassIds: [],
      accountedClassIds: null,
      skippedClassIds: [],
      expandedDepts: {},
      workloadTab: 'faculty',
      data: null
    }
  };

  function esc(val) {
    if (typeof root.escapeHtml === 'function') return root.escapeHtml(val);
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/`/g, '&#96;')
      .replace(/\//g, '&#x2F;');
  }

  function showMsg(msg, type) {
    if (typeof root.showToast === 'function') {
      root.dbToast(msg, type || 'info');
    }
  }

  function getMasterData() {
    if (typeof root.getTimetableMasterData === 'function') {
      var fromGetter = root.getTimetableMasterData();
      if (fromGetter && typeof fromGetter === 'object') return fromGetter;
    }
    if (root._masterData && typeof root._masterData === 'object') return root._masterData;
    return { departments: [], classes: [], subjects: [], teachers: [], rooms: [] };
  }

  function getPublicSettings() {
    if (typeof root.getTimetablePublicSettings === 'function') {
      return root.getTimetablePublicSettings() || null;
    }
    return root._publicSettings || null;
  }

  function canAccessAutogen() {
    var st = root.state || {};
    if (st.workspaceCapabilities && typeof st.workspaceCapabilities.canRunAutogen === 'boolean') {
      return st.workspaceCapabilities.canRunAutogen;
    }
    var user = st.user || (typeof root.getUser === 'function' ? root.getUser() : null);
    if (typeof root.isUserTTC === 'function') return Boolean(root.isUserTTC(user));
    return Boolean(user && (user.isTimeTableCoordinator === true || user.isAdmin === true || user.role === 'admin' || user.role === 'sudo'));
  }

  function canonicalStep(raw) {
    var s = String(raw || 'setup').toLowerCase();
    if (s === 'autogen' || s === 'generate') return 'generate';
    if (s === 'pick' || s === 'choose' || s === 'run') return 'choose';
    return 'setup';
  }

  function canonicalViewMode(raw) {
    var v = String(raw || 'studio').toLowerCase();
    if (v === 'drafts' || v === 'history' || v === 'runs') return 'runs';
    return 'studio';
  }

  function stepNum(step) {
    var s = canonicalStep(step);
    return s === 'choose' ? 3 : (s === 'generate' ? 2 : 1);
  }

  function canJumpToStep(step) {
    var s = canonicalStep(step);
    if (s === 'setup') return true;
    if (s === 'generate') return Boolean(_st.runId && _st.run);
    if (s === 'choose') return Boolean(_st.run && Array.isArray(_st.run.classResults) && _st.run.classResults.length > 0);
    return false;
  }

  function preferredRunUrlKey(run, fallbackId) {
    return (run && run.trackId) ? String(run.trackId) : String(fallbackId || '');
  }

  function getUrlRunId() {
    try {
      if (root.MusterRoute && typeof root.MusterRoute.legacyParams === 'function') {
        var lp = root.MusterRoute.legacyParams();
        if (lp && lp.get('runId')) return lp.get('runId') || '';
      }
      var sp = new URLSearchParams(root.location ? root.location.search : '');
      return sp.get('runId') || '';
    } catch (_) {
      return '';
    }
  }

  function syncRunIdToUrl(runId) {
    try {
      if (!root.location || !root.history || typeof root.history.replaceState !== 'function') return;
      if (root.MusterRoute && typeof root.MusterRoute.legacyParams === 'function' && typeof root.MusterRoute.fromLegacy === 'function') {
        var lp = root.MusterRoute.legacyParams();
        if (runId) lp.set('runId', String(runId));
        else lp.delete('runId');
        var mapped = root.MusterRoute.fromLegacy('/timetable', '?' + lp.toString());
        if (mapped) {
          root.history.replaceState({}, '', mapped);
          return;
        }
      }
      var url = new URL(root.location.href);
      if (runId) url.searchParams.set('runId', String(runId));
      else url.searchParams.delete('runId');
      var qs = url.searchParams.toString();
      root.history.replaceState({}, '', url.pathname + (qs ? '?' + qs : ''));
    } catch (_) {}
  }

  function activeWorkspace() {
    return _st.workspaces.find(function (w) { return String(w._id) === String(_st.workspaceId); }) || null;
  }

  function departmentClasses() {
    var md = getMasterData();
    var all = Array.isArray(md.classes) ? md.classes : [];
    if (!_st.deptClassIds.length) return all;
    var ids = new Set(_st.deptClassIds);
    return all.filter(function (c) { return ids.has(String(c._id || c.id)); });
  }

  function classBatchValue(c) {
    return (c && (c.batch || c.academicYear)) ? String(c.batch || c.academicYear) : '';
  }

  function formatBatchRange(b) {
    return String(b || '').replace(/-/g, ' \u2013 ');
  }

  function batchGroupList() {
    var map = {};
    departmentClasses().forEach(function (c) {
      var b = classBatchValue(c) || 'General';
      if (!map[b]) map[b] = { batch: b, year: c.year || '', classes: [] };
      if (!map[b].year && c.year) map[b].year = c.year;
      map[b].classes.push(c);
    });
    return Object.keys(map).sort().reverse().map(function (k) { return map[k]; });
  }

  function classesInScope() {
    if (_st.wsMode === 'existing' && _st.workspaceId) {
      var ws = activeWorkspace();
      var all = Array.isArray(getMasterData().classes) ? getMasterData().classes : [];
      if (ws && Array.isArray(ws.classIds) && ws.classIds.length) {
        var wsIds = new Set(ws.classIds.map(String));
        return all.filter(function (c) { return wsIds.has(String(c._id || c.id)); });
      }
      return departmentClasses();
    }
    if (!_st.newBatch) {
      var groups = batchGroupList();
      if (groups.length) _st.newBatch = groups[0].batch;
    }
    return departmentClasses().filter(function (c) {
      return (classBatchValue(c) || 'General') === _st.newBatch;
    });
  }

  function selectedScopeClasses() {
    var pool = classesInScope();
    if (!_st.selectedClassIds.length) return pool;
    var chosenSet = new Set(_st.selectedClassIds.map(String));
    var matched = pool.filter(function (c) { return chosenSet.has(String(c._id || c.id)); });
    return matched.length ? matched : pool;
  }

  function isClassChecked(c) {
    var cid = String(c._id || c.id);
    if (!_st.selectedClassIds.length) return true;
    return _st.selectedClassIds.indexOf(cid) !== -1;
  }

  function ensureScopeDefaults() {
    var pool = classesInScope();
    if (!_st.selectedClassIds.length && pool.length) {
      if (_st.scope === 'single_class' && _st.targetClassId) {
        _st.selectedClassIds = [String(_st.targetClassId)];
      } else {
        _st.selectedClassIds = pool.map(function (c) { return String(c._id || c.id); });
      }
    }
    var picked = selectedScopeClasses();
    if (picked.length === 1 && pool.length > 1) {
      _st.scope = 'single_class';
      _st.targetClassId = String(picked[0]._id || picked[0].id);
    } else if (_st.scope === 'single_class' && picked.length > 1) {
      _st.scope = 'batch';
    }
  }

  function suggestedWorkspaceName() {
    var picked = selectedScopeClasses();
    if (picked.length === 1 && picked[0]) return 'AutoGen \u00B7 ' + (picked[0].name || picked[0].code || 'Class');
    if (_st.newBatch && _st.newBatch !== 'General') return 'AutoGen \u00B7 Batch ' + formatBatchRange(_st.newBatch);
    return 'AutoGen Workspace';
  }

  function resolveHallLabel(c) {
    if (!c) return '';
    if (c.hallNo || c.homeHall) return String(c.hallNo || c.homeHall);
    var rooms = getMasterData().rooms || [];
    var r = rooms.find(function (rm) { return String(rm._id) === String(c.roomId || ''); });
    return r ? (r.hallNo || r.name || '') : '';
  }

  var FALLBACK_SET_1_YEARS = { '1': 1, '1ST': 1, I: 1, FIRST: 1, '4': 1, '4TH': 1, IV: 1, FOURTH: 1 };
  var FALLBACK_SET_2_YEARS = { '2': 1, '2ND': 1, II: 1, SECOND: 1, '3': 1, '3RD': 1, III: 1, THIRD: 1 };
  var FALLBACK_SEM_TO_YEAR = { '1': 'I', I: 'I', '2': 'I', II: 'I', '3': 'II', III: 'II', '4': 'II', IV: 'II', '5': 'III', V: 'III', '6': 'III', VI: 'III', '7': 'IV', VII: 'IV', '8': 'IV', VIII: 'IV' };
  var CANONICAL_TIMING_PERIODS = {
    SET_1: [
      { number: 1, start: '08:30', end: '09:15', isBreak: false, label: 'P1' },
      { number: 2, start: '09:15', end: '10:00', isBreak: false, label: 'P2' },
      { number: 0, start: '10:00', end: '10:15', isBreak: true, type: 'break', label: 'Break' },
      { number: 3, start: '10:15', end: '11:00', isBreak: false, label: 'P3' },
      { number: 4, start: '11:00', end: '11:45', isBreak: false, label: 'P4' },
      { number: 5, start: '11:45', end: '12:30', isBreak: false, label: 'P5' },
      { number: 0, start: '12:30', end: '13:15', isBreak: true, type: 'lunch', label: 'Lunch' },
      { number: 6, start: '13:15', end: '14:00', isBreak: false, label: 'P6' },
      { number: 7, start: '14:00', end: '14:45', isBreak: false, label: 'P7' },
      { number: 0, start: '14:45', end: '15:00', isBreak: true, type: 'tea', label: 'Tea' },
      { number: 8, start: '15:00', end: '15:45', isBreak: false, label: 'P8' },
      { number: 9, start: '15:45', end: '16:30', isBreak: false, label: 'P9' }
    ],
    SET_2: [
      { number: 1, start: '08:30', end: '09:15', isBreak: false, label: 'P1' },
      { number: 2, start: '09:15', end: '10:00', isBreak: false, label: 'P2' },
      { number: 3, start: '10:00', end: '10:45', isBreak: false, label: 'P3' },
      { number: 0, start: '10:45', end: '11:00', isBreak: true, type: 'break', label: 'Break' },
      { number: 4, start: '11:00', end: '11:45', isBreak: false, label: 'P4' },
      { number: 5, start: '11:45', end: '12:30', isBreak: false, label: 'P5' },
      { number: 6, start: '12:30', end: '13:15', isBreak: false, label: 'P6' },
      { number: 0, start: '13:15', end: '14:00', isBreak: true, type: 'lunch', label: 'Lunch' },
      { number: 7, start: '14:00', end: '14:45', isBreak: false, label: 'P7' },
      { number: 8, start: '14:45', end: '15:30', isBreak: false, label: 'P8' },
      { number: 0, start: '15:30', end: '15:45', isBreak: true, type: 'tea', label: 'Tea' },
      { number: 9, start: '15:45', end: '16:30', isBreak: false, label: 'P9' }
    ]
  };

  function timingSetForYearValue(year) {
    if (root.TTTime && typeof root.TTTime.timingSetForYear === 'function') {
      return root.TTTime.timingSetForYear(year);
    }
    if (year === null || year === undefined) return null;
    var tokens = String(year).trim().toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    for (var i = 0; i < tokens.length; i++) {
      if (FALLBACK_SET_1_YEARS[tokens[i]]) return 'SET_1';
      if (FALLBACK_SET_2_YEARS[tokens[i]]) return 'SET_2';
    }
    return null;
  }

  function resolveYearForClass(c) {
    if (c && c.year) return String(c.year).trim();
    var all = getMasterData().classes || [];
    var batch = classBatchValue(c) || _st.newBatch || (activeWorkspace() && activeWorkspace().academicYear) || '';
    if (batch) {
      var peer = all.find(function (x) { return x && x.year && classBatchValue(x) === batch; });
      if (peer && peer.year) return String(peer.year).trim();
    }
    var semRaw = c && (c.sem || c.semester);
    if (semRaw) {
      var semTok = String(semRaw).replace(/\b(semester|sem)\b/gi, '').trim().toUpperCase();
      if (FALLBACK_SEM_TO_YEAR[semTok]) return FALLBACK_SEM_TO_YEAR[semTok];
    }
    return '';
  }

  function resolveTimingCode(c) {
    var yr = resolveYearForClass(c);
    var byYear = yr ? timingSetForYearValue(yr) : null;
    if (byYear) return byYear;
    var explicit = (c && (c.timingSetCode || c.timingSet)) || '';
    if (explicit) {
      var up = String(explicit).trim().toUpperCase();
      if (up === '2' || up === 'SET_2' || up === 'SET2') return 'SET_2';
      if (up === '1' || up === 'SET_1' || up === 'SET1') return 'SET_1';
    }
    return 'SET_1';
  }

  function formatShortTime12(hhmm) {
    var parts = String(hhmm || '').split(':');
    var h = parseInt(parts[0], 10);
    var m = parts[1] || '00';
    if (isNaN(h)) return String(hhmm || '');
    var h12 = ((h + 11) % 12) + 1;
    return h12 + ':' + m;
  }

  function resolveTimingSchedule(c) {
    var code = resolveTimingCode(c);
    var sharedSet = (root.TTTime && root.TTTime.TIMING_SETS && root.TTTime.TIMING_SETS[code]) || null;
    var rawPeriods = (sharedSet && Array.isArray(sharedSet.periods) && sharedSet.periods.length)
      ? sharedSet.periods
      : (CANONICAL_TIMING_PERIODS[code] || CANONICAL_TIMING_PERIODS.SET_1);
    return {
      code: code,
      cols: rawPeriods.map(function (item) {
        var num = Number(item.periodNumber !== undefined ? item.periodNumber : (item.number || 0));
        var isBrk = Boolean(item.isBreak || item.type === 'break' || item.type === 'lunch' || item.type === 'tea' || num === 0);
        var range = formatShortTime12(item.start) + '\u2013' + formatShortTime12(item.end);
        if (isBrk) {
          var brkName = item.type === 'lunch' || /lunch/i.test(item.label || '')
            ? 'Lunch'
            : (item.type === 'tea' || /tea/i.test(item.label || '') ? 'Tea' : 'Break');
          return { brk: brkName, range: range };
        }
        return { p: num, time: formatShortTime12(item.start), range: range };
      })
    };
  }

  function resolveTimingLabel(c) {
    var code = resolveTimingCode(c);
    return code === 'SET_2' ? 'Set 2' : 'Set 1';
  }

  function isSubjectSetConfirmedForClass(c) {
    var cid = String(c._id || c.id);
    if (_st.testResult && Array.isArray(_st.testResult.targetClasses)) {
      var tc = _st.testResult.targetClasses.find(function (x) { return String(x.classId) === cid; });
      if (tc && typeof tc.subjectSetConfirmed === 'boolean') return tc.subjectSetConfirmed;
    }
    if (typeof c.subjectSetConfirmed === 'boolean') return c.subjectSetConfirmed;
    return true;
  }

  // true / false once the server has reported it, null while it is still unknown (before the pre-flight test).
  function subjectSetKnownState(c) {
    var cid = String(c._id || c.id);
    if (_st.testResult && Array.isArray(_st.testResult.targetClasses)) {
      var tc = _st.testResult.targetClasses.find(function (x) { return String(x.classId) === cid; });
      if (tc && typeof tc.subjectSetConfirmed === 'boolean') return tc.subjectSetConfirmed;
    }
    if (typeof c.subjectSetConfirmed === 'boolean') return c.subjectSetConfirmed;
    return null;
  }

  function workspaceHasNonEmptyDrafts(ws) {
    if (!ws || _st.wsIsNew) return false;
    if (typeof ws.startedCount === 'number') return ws.startedCount > 0;
    if (Array.isArray(ws.drafts)) return ws.drafts.some(function (d) { return d && !d.isEmpty; });
    return _st.wsMode === 'existing' && Boolean(_st.workspaceId);
  }

  function repairAvailable() {
    if (_st.wsMode !== 'existing' || !_st.workspaceId) return false;
    var ws = activeWorkspace();
    return Boolean(ws && workspaceHasNonEmptyDrafts(ws));
  }

  function normalizedPayload() {
    ensureScopeDefaults();
    var picked = selectedScopeClasses();
    var explicitTargets = Array.isArray(_st.verifiedTargetClassIds) && _st.verifiedTargetClassIds.length
      ? _st.verifiedTargetClassIds.slice()
      : null;
    var singleOnly = explicitTargets ? (explicitTargets.length === 1) : (_st.scope === 'single_class' || picked.length === 1);
    var targetId = explicitTargets
      ? (explicitTargets.length === 1 ? explicitTargets[0] : null)
      : (singleOnly && picked[0] ? String(picked[0]._id || picked[0].id) : (_st.targetClassId || null));
    var payload = {
      workspaceId: _st.workspaceId,
      scope: singleOnly ? 'single_class' : 'batch',
      strategy: _st.strategy || 'overwrite',
      staffingMode: _st.staffingMode || 'keep',
      saturdayMode: _st.saturdayMode || 'Mode 1',
      conditions: _st.selectedConditions.slice()
    };
    if (singleOnly && targetId) payload.targetClassId = targetId;
    if (explicitTargets) payload.targetClassIds = explicitTargets;
    if (Array.isArray(_st.verifiedReferenceClassIds)) payload.referenceClassIds = _st.verifiedReferenceClassIds.slice();
    return payload;
  }

  function buildSelectionsArray() {
    var run = _st.run;
    if (!run || !Array.isArray(run.classResults)) return [];
    return run.classResults.map(function (cr) {
      var cid = String(cr.classId);
      return { classId: cid, option: Number(_st.selections[cid] || 1) };
    });
  }

  function formatDurationMs(ms) {
    var totalSec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    var m = Math.floor(totalSec / 60);
    var s = totalSec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function formatRelativeTime(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      var now = new Date();
      var sameDay = d.toDateString() === now.toDateString();
      var yest = new Date(now.getTime() - 86400000).toDateString() === d.toDateString();
      var timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
      if (sameDay) return 'Today, ' + timeStr;
      if (yest) return 'Yesterday, ' + timeStr;
      return d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ', ' + timeStr;
    } catch (_) {
      return '';
    }
  }

  function availableTheoryRooms() {
    var md = getMasterData();
    return (md.rooms || []).filter(function (r) {
      return r && r.type !== 'Lab' && r.rawType !== 'Lab' && (!r.status || r.status === 'Available');
    });
  }

  function effectivePrimaryRoomId(cls) {
    if (!cls) return '';
    var cid = String(cls._id || cls.id);
    if (Object.prototype.hasOwnProperty.call(_st.primaryRoomDrafts, cid)) {
      return String(_st.primaryRoomDrafts[cid] || '');
    }
    var rid = cls.roomId && (cls.roomId._id || cls.roomId);
    if (rid) return String(rid);
    if (cls.hallNo) {
      var rm = (getMasterData().rooms || []).find(function (r) {
        return String(r.hallNo || r.name || '').trim().toLowerCase() === String(cls.hallNo).trim().toLowerCase();
      });
      if (rm) return String(rm._id || rm.id);
    }
    return '';
  }

  function primaryRoomAssignmentsState() {
    var picked = selectedScopeClasses();
    var usage = {};
    picked.forEach(function (c) {
      var rid = effectivePrimaryRoomId(c);
      if (rid) {
        if (!usage[rid]) usage[rid] = [];
        usage[rid].push(c.name || c.code || String(c._id || c.id));
      }
    });
    var rows = picked.map(function (c) {
      var cid = String(c._id || c.id);
      var rid = effectivePrimaryRoomId(c);
      var dupes = rid && usage[rid] && usage[rid].length > 1
        ? usage[rid].filter(function (n) { return n !== (c.name || c.code || cid); })
        : [];
      return {
        cid: cid,
        className: c.name || c.code || cid,
        roomId: rid,
        duplicateWith: dupes,
        missing: !rid
      };
    });
    var hasDirty = Object.keys(_st.primaryRoomDrafts).length > 0;
    var hasIssues = rows.some(function (r) { return r.missing || r.duplicateWith.length > 0; });
    return { rows: rows, usage: usage, hasDirty: hasDirty, hasIssues: hasIssues };
  }

  function autoFillPrimaryRooms() {
    var rooms = availableTheoryRooms();
    var stateInfo = primaryRoomAssignmentsState();
    var used = {};
    stateInfo.rows.forEach(function (r) {
      if (r.roomId && !r.duplicateWith.length) used[r.roomId] = true;
    });
    var seenKeep = {};
    stateInfo.rows.forEach(function (r) {
      if (r.roomId && !seenKeep[r.roomId]) {
        seenKeep[r.roomId] = true;
        used[r.roomId] = true;
        return;
      }
      var free = rooms.find(function (rm) { return !used[String(rm._id || rm.id)]; });
      if (free) {
        var fid = String(free._id || free.id);
        _st.primaryRoomDrafts[r.cid] = fid;
        used[fid] = true;
      }
    });
    _st.roomSaveError = '';
    _st.testResult = null;
    renderAndBind();
  }

  async function savePrimaryRooms(silent) {
    if (_st.savingRooms) return false;
    var stateInfo = primaryRoomAssignmentsState();
    if (!stateInfo.rows.length) return false;
    _st.savingRooms = true;
    _st.roomSaveError = '';
    if (!silent) renderAndBind();
    try {
      var wsId = await ensureWorkspaceProvisioned();
      if (!wsId) {
        _st.roomSaveError = _st.createError || 'Select or create a workspace first.';
        return false;
      }
      var res = await apiReq('POST', '/autogen/primary-rooms', {
        workspaceId: wsId,
        assignments: stateInfo.rows.map(function (r) {
          return { classId: r.cid, roomId: r.roomId || null };
        })
      });
      var updated = (res && res.data && Array.isArray(res.data.updated)) ? res.data.updated : [];
      var md = getMasterData();
      updated.forEach(function (u) {
        var cls = (md.classes || []).find(function (c) { return String(c._id || c.id) === String(u.classId); });
        if (cls) {
          cls.roomId = u.roomId || null;
          cls.hallNo = u.hallNo || '';
        }
      });
      _st.primaryRoomDrafts = {};
      _st.testResult = null;
      if (!silent) showMsg('Primary classrooms saved.', 'success');
      return true;
    } catch (err) {
      _st.roomSaveError = (err && err.message) || 'Could not save primary classrooms.';
      return false;
    } finally {
      _st.savingRooms = false;
      renderAndBind();
    }
  }

  function isTerminalStatus(status) {
    return ['completed', 'partial', 'stopped', 'failed'].indexOf(String(status || '')) !== -1;
  }

  function stopPolling() {
    if (_pollTimer) {
      clearTimeout(_pollTimer);
      _pollTimer = null;
    }
  }

  async function apiReq(method, path, body, opts) {
    if (typeof root.apiCall === 'function') {
      return root.apiCall(method, path, body, opts);
    }
    throw new Error('API client unavailable');
  }

  function lookupTeacherObj(slot) {
    var md = getMasterData();
    return (md.teachers || []).find(function (t) { return String(t._id) === String((slot && slot.teacherId) || ''); }) || null;
  }

  function lookupTeacherName(slot) {
    if (slot && (slot.teacherName || slot.teacher)) return String(slot.teacherName || slot.teacher);
    var found = lookupTeacherObj(slot);
    return found ? (found.fullName || found.name || '') : '';
  }

  function lookupRoomLabel(slot) {
    if (slot && (slot.room || slot.hallNo || slot.hallName)) return String(slot.room || slot.hallNo || slot.hallName);
    var md = getMasterData();
    var found = (md.rooms || []).find(function (r) { return String(r._id) === String((slot && (slot.hallId || slot.roomId)) || ''); });
    return found ? (found.hallNo || found.name || '') : '';
  }

  function lookupSubjectCode(slot) {
    if (!slot) return '';
    if (slot.subjectShortName || slot.shortName || slot.shortForm) {
      return String(slot.subjectShortName || slot.shortName || slot.shortForm);
    }
    var md = getMasterData();
    var found = (md.subjects || []).find(function (s) { return String(s._id) === String(slot.subjectId || ''); });
    if (found && (found.shortForm || found.shortName)) return String(found.shortForm || found.shortName);
    if (slot.subjectCode) return String(slot.subjectCode);
    return found ? (found.code || found.courseCode || found.name || '') : (slot.subjectName || slot.subject || '');
  }

  function lookupSubjectLabel(slot) {
    if (!slot) return '';
    if (slot.subjectShortName || slot.shortName || slot.shortForm) {
      return String(slot.subjectShortName || slot.shortName || slot.shortForm);
    }
    var md = getMasterData();
    var found = (md.subjects || []).find(function (s) { return String(s._id) === String(slot.subjectId || ''); });
    if (found) return found.shortForm || found.shortName || found.code || found.name || '';
    return slot.subjectCode || slot.subjectName || slot.subject || 'Subject';
  }

  function lookupSubjectDisplay(slot) {
    if (!slot) return '';
    var md = getMasterData();
    var found = (md.subjects || []).find(function (s) { return String(s._id) === String(slot.subjectId || ''); });
    var shortForm = String(
      slot.subjectShortName || slot.shortName || slot.shortForm ||
      (found && (found.shortForm || found.shortName)) || ''
    ).trim();
    var courseCode = String(
      (found && (found.courseCode || (found.code && found.code !== shortForm ? found.code : ''))) ||
      slot.courseCode ||
      (slot.subjectCode && slot.subjectCode !== shortForm ? slot.subjectCode : '') || ''
    ).trim();
    if (courseCode && shortForm && courseCode.toUpperCase() !== shortForm.toUpperCase()) {
      return courseCode + ' ' + shortForm;
    }
    return shortForm || courseCode || String(slot.subjectCode || slot.subjectName || slot.subject || 'Subject');
  }

  function optionPlacedPeriods(opt) {
    if (!opt || !Array.isArray(opt.grid)) return 0;
    return opt.grid.reduce(function (acc, s) { return acc + Math.max(1, Number((s && s.span) || 1)); }, 0);
  }

  function optionUnplacedPeriods(opt) {
    if (!opt) return 9999;
    if (Array.isArray(opt.unplaced) && opt.unplaced.length) {
      return opt.unplaced.reduce(function (acc, u) { return acc + Math.max(1, Number((u && (u.shortfall || u.periods || u.count)) || 1)); }, 0);
    }
    return Number(opt.unplacedCount || 0);
  }

  function compareOptionQuality(a, b) {
    var failA = (!a || a.state === 'failed') ? 1 : 0;
    var failB = (!b || b.state === 'failed') ? 1 : 0;
    if (failA !== failB) return failA - failB;
    var hardA = Number((a && a.hardViolationCount) || 0);
    var hardB = Number((b && b.hardViolationCount) || 0);
    if (hardA !== hardB) return hardA - hardB;
    var unpA = optionUnplacedPeriods(a);
    var unpB = optionUnplacedPeriods(b);
    if (unpA !== unpB) return unpA - unpB;
    var plA = optionPlacedPeriods(a);
    var plB = optionPlacedPeriods(b);
    if (plA !== plB) return plB - plA;
    var warnA = (a && Array.isArray(a.warnings)) ? a.warnings.length : 0;
    var warnB = (b && Array.isArray(b.warnings)) ? b.warnings.length : 0;
    if (warnA !== warnB) return warnA - warnB;
    var prefA = Number((a && a.prefScore) || 0);
    var prefB = Number((b && b.prefScore) || 0);
    if (prefA !== prefB) return prefB - prefA;
    return Number((a && a.option) || 1) - Number((b && b.option) || 1);
  }

  function pickBestOptionForClass(cr) {
    var opts = (cr && Array.isArray(cr.options)) ? cr.options : [];
    var opt1 = opts.find(function (o) { return Number(o.option) === 1; }) || null;
    var opt2 = opts.find(function (o) { return Number(o.option) === 2; }) || null;
    if (!opt1 && !opt2) return 1;
    if (!opt2 || opt2.state === 'failed') return (opt1 && opt1.state !== 'failed') ? 1 : 2;
    if (!opt1 || opt1.state === 'failed') return 2;
    return compareOptionQuality(opt1, opt2) <= 0 ? 1 : 2;
  }

  function seedDefaultSelectionsFromRun(run) {
    if (!run || !Array.isArray(run.classResults)) return;
    for (var i = 0; i < run.classResults.length; i++) {
      var cr = run.classResults[i];
      var cid = String(cr.classId);
      if (!_st.selections[cid]) {
        var defaultPick = (cr.chosenOption === 1 || cr.chosenOption === 2)
          ? cr.chosenOption
          : pickBestOptionForClass(cr);
        _st.selections[cid] = defaultPick;
      }
    }
    if (!_st.activePickClassId && run.classResults[0]) {
      _st.activePickClassId = String(run.classResults[0].classId);
    }
    _st.bulkPickMode = 'best';
  }

  // ── Rules Catalog Helpers ──────────────────────────────────────────────────────
  function fullRuleEntries() {
    var cat = _st.conditionsCatalog || {};
    var locked = Array.isArray(cat.locked) && cat.locked.length
      ? cat.locked
      : LOCKED_DEFAULTS.map(function (id) { return { id: id, name: id, level: 'Hard', locked: true, section: 'general' }; });
    var selectable = Array.isArray(cat.selectable) ? cat.selectable : [];
    var invariants = Array.isArray(cat.invariants) ? cat.invariants : [];
    var policies = Array.isArray(cat.policies) ? cat.policies : [];

    var out = [];
    locked.forEach(function (c) { out.push(Object.assign({ locked: true, isCore: true, bucket: c.section || 'periods' }, c)); });
    selectable.forEach(function (c) { out.push(Object.assign({ locked: false, isCore: false, bucket: c.section || 'general' }, c)); });
    invariants.concat(policies).forEach(function (c) { out.push(Object.assign({ locked: true, isCore: true, bucket: 'engine' }, c)); });
    return out;
  }

  function sectionCounts(sectionKey) {
    var cat = _st.conditionsCatalog || {};
    var selectable = (Array.isArray(cat.selectable) ? cat.selectable : []).filter(function (c) {
      return (c.section || 'general') === sectionKey;
    });
    var on = selectable.filter(function (c) { return _st.selectedConditions.indexOf(c.id) !== -1; }).length;
    return { on: on, total: selectable.length, items: selectable };
  }

  function ruleBookBucketCounts(bucketKey) {
    var all = fullRuleEntries().filter(function (r) {
      if (bucketKey === 'all') return true;
      if (bucketKey === 'engine') return r.bucket === 'engine';
      return r.bucket === bucketKey;
    });
    var on = all.filter(function (r) {
      return r.locked || _st.selectedConditions.indexOf(r.id) !== -1;
    }).length;
    return { on: on, total: all.length, items: all };
  }

  // ── Bootstrap & API Operations ─────────────────────────────────────────────────
  async function bootstrapData(forceRunId) {
    if (_loadingBoot) return;
    _loadingBoot = true;
    renderAndBind();
    try {
      var wsPromise = apiReq('GET', '/timetable/workspaces?scope=dept', undefined, { cache: false }).catch(function () { return null; });
      var mainPromise = apiReq('GET', '/timetable/main-drafts', undefined, { cache: false }).catch(function () { return null; });
      var condPromise = _st.conditionsCatalog
        ? Promise.resolve(null)
        : apiReq('GET', '/autogen/conditions').catch(function () { return null; });

      var results = await Promise.all([wsPromise, condPromise, mainPromise]);
      var wsRes = results[0];
      var condRes = results[1];
      var mainRes = results[2];

      if (wsRes && Array.isArray(wsRes.workspaces)) {
        _st.workspaces = wsRes.workspaces.filter(function (w) { return w && w.status === 'open' && w.kind !== 'production'; });
      }
      if (mainRes && Array.isArray(mainRes.drafts)) {
        _st.mainDrafts = mainRes.drafts;
        _st.deptClassIds = mainRes.drafts.map(function (d) { return String(d.classId); });
      }
      if (_st.workspaceId && !activeWorkspace()) {
        _st.workspaceId = '';
        _st.wsMode = 'new';
      }

      var groups = batchGroupList();
      if (!_st.newBatch && groups.length) _st.newBatch = groups[0].batch;
      ensureScopeDefaults();

      var pubSettings = getPublicSettings();
      if (pubSettings && pubSettings.academic && pubSettings.academic.saturdayMode) {
        _st.saturdayMode = pubSettings.academic.saturdayMode;
      }

      if (condRes && condRes.data) {
        _st.conditionsCatalog = condRes.data;
        if (!_st.selectedConditions.length && Array.isArray(condRes.data.selectable)) {
          _st.selectedConditions = condRes.data.selectable
            .filter(function (c) { return c && c.rulebookEnabled !== false; })
            .map(function (c) { return c.id; });
        }
      }

      apiReq('GET', '/autogen/runs?' + (_st.workspaceId ? 'workspaceId=' + encodeURIComponent(_st.workspaceId) + '&' : '') + 'limit=25')
        .then(function (r) {
          _st.recentRuns = (r && Array.isArray(r.data)) ? r.data : [];
          if (!_st.historyRuns.length) _st.historyRuns = _st.recentRuns.slice();
          renderAndBind();
        })
        .catch(function () {});
      loadDraftWorkspaces({ silent: true });

      var runIdToOpen = forceRunId || getUrlRunId();
      if (runIdToOpen) {
        await openRun(runIdToOpen);
      }
    } finally {
      _loadingBoot = false;
      renderAndBind();
    }
  }

  async function loadDraftWorkspaces(opts) {
    var silent = Boolean(opts && opts.silent);
    if (!silent) {
      _st.draftsLoading = true;
      _st.draftsError = '';
      renderAndBind();
    }
    try {
      var q = _st.workspaceId ? ('?workspaceId=' + encodeURIComponent(_st.workspaceId)) : '';
      var res = await apiReq('GET', '/autogen/draft-workspaces' + q);
      _st.draftWorkspaces = (res && Array.isArray(res.data)) ? res.data : [];
    } catch (err) {
      if (!silent) _st.draftsError = (err && err.message) || 'Failed to load kept options.';
    } finally {
      _st.draftsLoading = false;
      if (!silent) renderAndBind();
    }
  }

  async function loadRunHistory(opts) {
    var silent = Boolean(opts && opts.silent);
    if (!silent) {
      _st.historyLoading = true;
      _st.historyError = '';
      renderAndBind();
    }
    try {
      var sp = new URLSearchParams();
      if (_st.workspaceId && _st.wsMode === 'existing') sp.set('workspaceId', _st.workspaceId);
      if (_st.historyFilterStatus) sp.set('status', _st.historyFilterStatus);
      if (_st.historySearch && _st.historySearch.trim()) sp.set('q', _st.historySearch.trim());
      sp.set('limit', '50');
      var res = await apiReq('GET', '/autogen/runs?' + sp.toString());
      _st.historyRuns = (res && Array.isArray(res.data)) ? res.data : [];
    } catch (err) {
      if (!silent) _st.historyError = (err && err.message) || 'Failed to load AutoGen runs.';
    } finally {
      _st.historyLoading = false;
      if (!silent) renderAndBind();
    }
  }

  async function ensureWorkspaceProvisioned() {
    if (_st.wsMode === 'existing' && _st.workspaceId) return _st.workspaceId;
    var picked = selectedScopeClasses();
    if (!picked.length) {
      _st.createError = 'Pick at least one class first.';
      return '';
    }
    if (_st.workspaceId && _st.wsIsNew) return _st.workspaceId;

    _st.creating = true;
    _st.createError = '';
    renderAndBind();
    try {
      var res = await apiReq('POST', '/timetable/workspaces', {
        name: (_st.newName || '').trim() || suggestedWorkspaceName(),
        label: 'AutoGen',
        classIds: picked.map(function (c) { return String(c._id || c.id); })
      });
      var ws = res.workspace;
      _st.workspaces = [ws].concat(_st.workspaces);
      _st.workspaceId = String(ws._id);
      _st.wsIsNew = true;
      _st.strategy = 'overwrite';
      return _st.workspaceId;
    } catch (err) {
      _st.createError = (err && err.message) || 'The workspace could not be created.';
      return '';
    } finally {
      _st.creating = false;
      renderAndBind();
    }
  }

  var _verifySeq = 0;

  async function runMatrixVerification() {
    var m = _st.refVerifyModal;
    var seq = ++_verifySeq;
    m.error = '';
    if (!m.data) m.loading = true;
    else m.verifying = true;
    renderAndBind();

    try {
      var wsId = _st.workspaceId || await ensureWorkspaceProvisioned();
      if (!wsId) {
        m.loading = false;
        m.verifying = false;
        m.error = _st.createError || 'Please select at least one class in the workspace first.';
        renderAndBind();
        return;
      }
      var targets = Array.isArray(m.targetClassIds) && m.targetClassIds.length
        ? m.targetClassIds.slice()
        : selectedScopeClasses().map(function (c) { return String(c._id || c.id); });
      m.targetClassIds = targets;

      var body = {
        workspaceId: wsId,
        scope: targets.length === 1 ? 'single_class' : 'batch',
        targetClassIds: targets,
        accountedClassIds: m.accountedClassIds,
        skippedClassIds: Array.isArray(m.skippedClassIds) ? m.skippedClassIds : [],
        saturdayMode: _st.saturdayMode || 'Mode 1',
        conditions: _st.selectedConditions.slice()
      };
      if (targets.length === 1) body.targetClassId = targets[0];

      var res = await apiReq('POST', '/autogen/verify-matrices', body, { timeout: 60000 });
      if (seq !== _verifySeq) return;
      var data = (res && res.data) ? res.data : null;
      m.data = data;
      if (data && Array.isArray(data.accountedClassIds)) {
        m.accountedClassIds = data.accountedClassIds.slice();
      }
      m.loading = false;
      m.verifying = false;
      renderAndBind();
    } catch (err) {
      if (seq !== _verifySeq) return;
      m.loading = false;
      m.verifying = false;
      m.error = (err && err.message) || 'Could not verify class matrices.';
      renderAndBind();
    }
  }

  async function openReferenceVerifyModal(action, btn) {
    var m = _st.refVerifyModal;
    var picked = selectedScopeClasses().map(function (c) { return String(c._id || c.id); });
    m.open = true;
    m.loading = true;
    m.verifying = false;
    m.error = '';
    m.action = action || 'run';
    m.triggerBtn = btn || null;
    m.targetClassIds = picked;
    m.accountedClassIds = null;
    m.skippedClassIds = [];
    m.expandedDepts = {}; // Req: collapsed by default
    m.workloadTab = 'faculty';
    m.data = null;
    renderAndBind();
    await runMatrixVerification();
  }

  function closeReferenceVerifyModal() {
    _verifySeq++;
    _st.refVerifyModal.open = false;
    _st.refVerifyModal.loading = false;
    _st.refVerifyModal.verifying = false;
    _st.refVerifyModal.error = '';
    renderAndBind();
  }

  function toggleVerifyClassMode(cid, mode) {
    var m = _st.refVerifyModal;
    if (!cid || (mode !== 'account' && mode !== 'skip')) return;
    var acct = new Set(Array.isArray(m.accountedClassIds) ? m.accountedClassIds.map(String) : []);
    var skip = new Set(Array.isArray(m.skippedClassIds) ? m.skippedClassIds.map(String) : []);
    if (mode === 'account') {
      acct.add(String(cid));
      skip.delete(String(cid));
    } else {
      acct.delete(String(cid));
      skip.add(String(cid));
    }
    m.accountedClassIds = Array.from(acct);
    m.skippedClassIds = Array.from(skip);
    runMatrixVerification();
  }

  function toggleVerifyDeptBulk(deptId, mode) {
    var m = _st.refVerifyModal;
    if (!m.data || !Array.isArray(m.data.departments)) return;
    var dept = m.data.departments.find(function (d) { return String(d.deptId) === String(deptId); });
    if (!dept) return;
    var acct = new Set(Array.isArray(m.accountedClassIds) ? m.accountedClassIds.map(String) : []);
    var skip = new Set(Array.isArray(m.skippedClassIds) ? m.skippedClassIds.map(String) : []);
    (dept.classes || []).forEach(function (c) {
      var cid = String(c.classId);
      if (mode === 'account') {
        if (c.hasMatrix) {
          acct.add(cid);
          skip.delete(cid);
        }
      } else {
        acct.delete(cid);
        skip.add(cid);
      }
    });
    m.accountedClassIds = Array.from(acct);
    m.skippedClassIds = Array.from(skip);
    runMatrixVerification();
  }

  function confirmReferenceVerifyModal() {
    var m = _st.refVerifyModal;
    var data = m.data;
    if (!data || m.loading || m.verifying) return;
    var targets = Array.isArray(m.targetClassIds) ? m.targetClassIds.slice() : [];
    if (!targets.length) {
      m.error = 'Select at least one class to generate.';
      renderAndBind();
      return;
    }
    var vErr = (data.verification && Number(data.verification.errorCount || 0)) || 0;
    var feas = data.feasibility || {};
    if (vErr > 0) {
      m.error = vErr + ' verification error(s) must be resolved before AutoGen can run.';
      renderAndBind();
      return;
    }
    if (!feas.ran || !feas.ok) {
      var blk = (feas.blockers && feas.blockers[0] && feas.blockers[0].message) || 'Feasibility check blocked AutoGen.';
      m.error = blk;
      renderAndBind();
      return;
    }
    _st.verifiedTargetClassIds = targets;
    _st.verifiedReferenceClassIds = Array.isArray(data.accountedClassIds) ? data.accountedClassIds.slice() : [];
    _st.testResult = null;
    var action = m.action;
    var triggerBtn = m.triggerBtn;
    m.open = false;
    renderAndBind();

    if (action === 'test') {
      runPreflightTest(triggerBtn, { skipVerify: true });
    } else {
      startAutoGenRun({ skipVerify: true });
    }
  }

  async function runPreflightTest(btn, opts) {
    if (!(opts && opts.skipVerify)) {
      return openReferenceVerifyModal('test', btn);
    }
    var targetBtn = btn || (typeof document !== 'undefined' ? document.getElementById('ags-run-test-btn') : null);
    _st.maintenanceBlocked = false;
    _st.testLoading = true;
    _st.testError = '';
    renderAndBind();
    var validationOnly = false;
    var task = async function () {
      var wsId = await ensureWorkspaceProvisioned();
      if (!wsId) {
        if (_st.createError === 'Pick at least one class first.') {
          validationOnly = true;
          return null;
        }
        throw new Error(_st.createError || 'Workspace setup failed.');
      }
      if (Object.keys(_st.primaryRoomDrafts).length > 0) {
        var savedRooms = await savePrimaryRooms(true);
        if (!savedRooms && _st.roomSaveError) throw new Error(_st.roomSaveError);
      }
      var res = await apiReq('POST', '/autogen/test', normalizedPayload(), { timeout: 120000 });
      _st.testResult = (res && res.data) ? res.data : null;
      return _st.testResult;
    };
    try {
      if (typeof root.withBtn === 'function') {
        return await root.withBtn(targetBtn, { busy: 'Checking…', done: 'Checked' }, task);
      }
      return await task();
    } catch (err) {
      if (err && (err.status === 503 || (err.data && err.data.code === 'PUB-23'))) {
        _st.maintenanceBlocked = true;
      }
      if (!validationOnly) {
        _st.testError = (err && err.message) || 'Pre-flight check failed.';
        if (typeof dbToast === 'function') dbToast('Couldn’t run the check. Give it another try.', 'error');
      }
      return null;
    } finally {
      _st.testLoading = false;
      renderAndBind();
    }
  }

  async function startAutoGenRun(opts) {
    if (_st.runStarting) return;
    if (!(opts && opts.skipVerify)) {
      return openReferenceVerifyModal('run', null);
    }
    _st.runStarting = true;
    _st.applyResult = null;
    _st.applyError = '';
    _st.validationResult = null;
    _st.concurrencyConflict = false;
    _st.maintenanceBlocked = false;
    _st.selections = {};
    _st.activePickClassId = '';
    renderAndBind();
    try {
      var wsId = await ensureWorkspaceProvisioned();
      if (!wsId) {
        _st.runStarting = false;
        renderAndBind();
        return;
      }
      if (Object.keys(_st.primaryRoomDrafts).length > 0) {
        var saved = await savePrimaryRooms(true);
        if (!saved && _st.roomSaveError) {
          _st.runStarting = false;
          renderAndBind();
          return;
        }
      }
      if (!_st.testResult) {
        var checkRes = await apiReq('POST', '/autogen/test', normalizedPayload(), { timeout: 120000 });
        _st.testResult = (checkRes && checkRes.data) ? checkRes.data : null;
        if (_st.testResult && Array.isArray(_st.testResult.blockers) && _st.testResult.blockers.length > 0) {
          _st.runStarting = false;
          renderAndBind();
          return;
        }
      }

      var payload = normalizedPayload();
      payload.timeBudget = _st.timeBudget || 'auto';
      payload.subjectSetConfirmed = Boolean(_st.subjectSetConfirmed);
      payload.verifyMatrices = true;
      var res = await apiReq('POST', '/autogen/runs', payload);
      var d = (res && res.data) ? res.data : {};
      _st.runId = String(d.runId || '');
      _st.run = {
        _id: _st.runId,
        trackId: d.trackId || '',
        status: d.status || 'queued',
        strategy: payload.strategy,
        staffingMode: payload.staffingMode,
        saturdayMode: payload.saturdayMode,
        timeBudget: payload.timeBudget,
        conditions: payload.conditions,
        queuePosition: d.queuePosition || 0,
        optionWorkspaces: d.optionWorkspaces || null,
        telemetry: {
          phase: 'queued',
          iteration: 0,
          totalPlaced: 0,
          totalTarget: 0,
          hardViolations: 0,
          prefScore: 0,
          elapsedMs: 0,
          message: 'Queued for solver worker\u2026',
          recentEvents: []
        },
        classResults: []
      };
      _st.viewMode = 'studio';
      _st.ruleBookOpen = false;
      _st.step = 'generate';
      syncRunIdToUrl(preferredRunUrlKey(_st.run, _st.runId));
      loadDraftWorkspaces({ silent: true });
      loadRunHistory({ silent: true });
      renderAndBind();
      schedulePoll(_st.runId);
    } catch (err) {
      var code = err && err.data && err.data.code;
      if (code === 'AUTOGEN_CONCURRENCY_LIMIT') {
        _st.concurrencyConflict = true;
      } else if (err && (err.status === 503 || code === 'PUB-23')) {
        _st.maintenanceBlocked = true;
      } else {
        if (typeof dbToast === 'function') dbToast('Couldn’t start AutoGen right now. Please try again.', 'error');
      }
    } finally {
      _st.runStarting = false;
      renderAndBind();
    }
  }

  async function stopActiveRun() {
    if (!_st.runId || _st.stopPending) return;
    _st.stopPending = true;
    renderAndBind();
    try {
      await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/stop');
      showMsg('Stop signal sent \u2014 keeping best valid options.', 'info');
      schedulePoll(_st.runId);
    } catch (err) {
      _st.stopPending = false;
      if (typeof dbToast === 'function') dbToast('Couldn’t stop the AutoGen run', 'error', err);
      renderAndBind();
    }
  }

  async function openRun(runId) {
    if (!runId) return;
    _st.runId = String(runId);
    stopPolling();
    try {
      var res = await apiReq('GET', '/autogen/runs/' + encodeURIComponent(_st.runId));
      var run = res && res.data ? res.data : null;
      if (!run) return;
      _st.run = run;
      if (run._id) _st.runId = String(run._id);
      syncRunIdToUrl(preferredRunUrlKey(run, _st.runId));
      if (run.workspaceId) {
        _st.workspaceId = String(run.workspaceId);
        _st.wsMode = 'existing';
      }
      _st.wsIsNew = false;
      _st.matrixView = null;
      _st.ruleBookOpen = false;
      _st.concurrencyConflict = false;
      _st.selections = {};
      _st.activePickClassId = '';
      _st.applyError = '';
      _st.applyResult = null;
      _st.editedClasses = [];
      _st.validationResult = null;
      _st.clashPlan = null;
      if (run.scope) _st.scope = run.scope;
      if (run.targetClassId) _st.targetClassId = String(run.targetClassId);
      if (run.strategy) _st.strategy = run.strategy;
      if (run.staffingMode) _st.staffingMode = run.staffingMode;
      if (run.timeBudget) _st.timeBudget = run.timeBudget;
      if (Array.isArray(run.conditions) && run.conditions.length) {
        _st.selectedConditions = run.conditions.filter(function (c) { return LOCKED_DEFAULTS.indexOf(c) === -1; });
      }
      seedDefaultSelectionsFromRun(run);
      _st.viewMode = 'studio';
      _st.step = (Array.isArray(run.classResults) && run.classResults.length && isTerminalStatus(run.status) && run.status !== 'failed')
        ? 'choose'
        : 'generate';
      renderAndBind();
      if (!isTerminalStatus(run.status)) {
        schedulePoll(_st.runId);
      }
    } catch (err) {
      if (typeof dbToast === 'function') dbToast('Couldn’t load the AutoGen run', 'error', err);
    }
  }

  function schedulePoll(runId) {
    stopPolling();
    if (!runId) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    _pollTimer = setTimeout(async function () {
      try {
        var res = await apiReq(
          'GET',
          '/autogen/runs/' + encodeURIComponent(runId) + '?_t=' + Date.now(),
          undefined,
          { cache: false, background: true }
        );
        var run = res && res.data ? res.data : null;
        if (run) {
          _st.run = run;
          if (isTerminalStatus(run.status)) {
            _st.stopPending = false;
            seedDefaultSelectionsFromRun(run);
            if (Array.isArray(run.classResults) && run.classResults.length > 0 && run.status !== 'failed') {
              showMsg('AutoGen finished. Compare and choose your options.', 'success');
              loadDraftWorkspaces({ silent: true });
              loadRunHistory({ silent: true });
              if (root.TTNotif && typeof root.TTNotif.refresh === 'function') {
                root.TTNotif.refresh();
              }
            }
            renderAndBind();
            return;
          }
          renderAndBind();
        }
      } catch (_) {}
      if (_mountEl && _st.runId === runId && (!_st.run || !isTerminalStatus(_st.run.status))) {
        schedulePoll(runId);
      }
    }, 2000);
  }

  async function viewOptionMatrix(runId, optNum, classId) {
    if (!runId) return;
    if (!_st.run || String(_st.run._id) !== String(runId) || !Array.isArray(_st.run.classResults) || !_st.run.classResults.length) {
      await openRun(runId);
    }
    var results = (_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : [];
    if (!results.length) {
      showMsg('This run has no options to show yet.', 'warn');
      return;
    }
    var found = results.find(function (c) { return String(c.classId) === String(classId); }) || results[0];
    _st.viewMode = 'studio';
    _st.step = 'choose';
    _st.activePickClassId = String(found.classId);
    _st.matrixView = { classId: String(found.classId), option: Number(optNum) === 2 ? 2 : 1 };
    renderAndBind();
  }

  async function archiveDraftWorkspace(wsId, btn) {
    if (!wsId) return;
    var targetBtn = btn || (typeof document !== 'undefined' ? document.querySelector('.ags-draft-archive-btn[data-ws-id="' + String(wsId).replace(/"/g, '\\"') + '"]') : null);
    var task = async function () {
      await apiReq('POST', '/autogen/draft-workspaces/' + encodeURIComponent(wsId) + '/archive', {});
      await loadDraftWorkspaces();
    };
    try {
      if (typeof root.withBtn === 'function') {
        await root.withBtn(targetBtn, { busy: 'Archiving…', done: 'Archived' }, task);
      } else {
        await task();
      }
    } catch (err) {
      if (typeof dbToast === 'function') dbToast('Unable to archive the draft right now', 'error', err);
    }
  }

  async function validateCurrentSelection() {
    if (!_st.runId) return null;
    _st.applyError = '';
    try {
      var res = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/validate-selection', {
        selections: buildSelectionsArray()
      }, { timeout: 120000 });
      _st.validationResult = (res && res.data) ? res.data : null;
      if (_st.validationResult && _st.validationResult.ok) {
        showMsg('No clashes found across your selected options.', 'success');
      }
      renderAndBind();
      revealClashCenter();
      return _st.validationResult;
    } catch (err) {
      _st.applyError = (err && err.message) || 'Validation check failed.';
      renderAndBind();
      return null;
    }
  }

  function isApplied() {
    return Boolean(_st.run && _st.run.applyState && (_st.run.applyState.status === 'applied' || _st.run.applyState.appliedAt));
  }

  function selectionChanged() {
    var results = (_st.run && _st.run.classResults) || [];
    return results.some(function (cr) { return Number(_st.selections[String(cr.classId)] || 1) !== Number(cr.chosenOption || 0); });
  }

  async function applySelectedOptions(forceConfirmMixed, confirmReplaceEdits, confirmStale) {
    if (!_st.runId || _st.applying) return;
    _st.applying = true;
    _st.applyError = '';
    _st.applyResult = null;
    _st.editedClasses = [];
    if (forceConfirmMixed) _st.confirmMixedClashes = true;
    renderAndBind();
    var sent = buildSelectionsArray();
    try {
      var res = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/apply', {
        selections: sent,
        confirmMixedClashes: Boolean(_st.confirmMixedClashes),
        replace: isApplied(),
        confirmReplaceEdits: Boolean(confirmReplaceEdits),
        confirmStale: confirmStale !== undefined ? Boolean(confirmStale) : true,
        label: 'autogen'
      }, { timeout: 120000 });
      _st.applyResult = (res && res.data) ? res.data : { ok: true };
      if (_st.run) {
        _st.run.applyState = Object.assign({}, _st.run.applyState || {}, {
          status: 'applied',
          appliedAt: new Date().toISOString(),
          checkpointId: _st.applyResult.checkpointId || ''
        });
        (_st.run.classResults || []).forEach(function (cr) {
          var pick = sent.find(function (x) { return x.classId === String(cr.classId); });
          if (pick) cr.chosenOption = pick.option;
        });
      }
      _st.wsIsNew = false;
      if (_st.workspaceId) _st.wsMode = 'existing';
      _st.validationResult = null;
      _st.confirmMixedClashes = false;
      if (typeof root.invalidateTimetableCaches === 'function') root.invalidateTimetableCaches();
      showMsg('Saved as workspace drafts.', 'success');
      loadDraftWorkspaces({ silent: true });
      loadRunHistory({ silent: true });
      return true;
    } catch (err) {
      var d = (err && err.data) || {};
      var details = d.details || {};
      if (err && err.status === 409 && d.code === 'AUTOGEN_DRAFT_EDITED') {
        _st.editedClasses = details.editedClasses || [];
      } else if (err && err.status === 409 && d.code === 'AUTOGEN_CLASH') {
        _st.validationResult = {
          ok: false,
          staleClasses: [],
          mixedClashes: details.mixedClashes || [],
          externalClashes: details.externalClashes || []
        };
        _st.applyError = (err.message || 'Your mixed choices share a teacher.') + ' Change choices or save with clash.';
      } else if (err && err.status === 409 && d.code === 'AUTOGEN_STALE') {
        _st.validationResult = {
          ok: false,
          staleClasses: details.staleClasses || [],
          mixedClashes: [],
          externalClashes: []
        };
        _st.applyError = (err.message || 'Drafts changed after AutoGen ran.') + ' Run again so newer work is not overwritten.';
      } else {
        _st.applyError = (err && err.message) || 'Failed to save workspace drafts.';
      }
    } finally {
      _st.applying = false;
      renderAndBind();
    }
    return false;
  }

  async function relaxRulesAndRerun(ruleCsv) {
    if (_st.runStarting) return;
    var toRemove = String(ruleCsv || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (toRemove.length) {
      _st.selectedConditions = _st.selectedConditions.filter(function (id) { return toRemove.indexOf(id) === -1; });
    }
    _st.timeBudget = '5m';
    _st.testResult = null;
    await startAutoGenRun();
  }

  async function repairAndCompletePartialRun() {
    if (_st.runStarting || _st.applying) return;
    if (!isApplied() || selectionChanged()) {
      var saved = await applySelectedOptions(true, false);
      if (!saved) return;
    }
    if (_st.workspaceId) _st.wsMode = 'existing';
    _st.strategy = 'fix';
    _st.timeBudget = '5m';
    _st.testResult = null;
    await startAutoGenRun();
  }

  async function rerunFullBudgetSearch() {
    if (_st.runStarting) return;
    _st.timeBudget = '5m';
    _st.testResult = null;
    await startAutoGenRun();
  }

  async function saveAndOpenMatrix() {
    if (!isApplied() || selectionChanged()) {
      var saved = await applySelectedOptions(false, false);
      if (!saved) return;
    }
    var openWs = (_st.run && _st.run.workspaceId) || _st.workspaceId;
    if (openWs && typeof root.openWorkspacePage === 'function') {
      root.openWorkspacePage(String(openWs));
      return;
    }
    if (typeof root.switchTab === 'function') {
      root.switchTab('grid');
    }
  }

  async function testResolveClashes() {
    if (!_st.runId || _st.clashTestLoading) return;
    _st.clashTestLoading = true;
    _st.applyError = '';
    renderAndBind();
    try {
      var res = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/resolve-clashes', {
        selections: buildSelectionsArray(),
        previewOnly: true
      }, { timeout: 120000 });
      _st.clashPlan = (res && res.data) ? res.data : null;
      if (_st.clashPlan && _st.clashPlan.resolvedCount > 0) {
        showMsg('Test run found fixes for ' + _st.clashPlan.resolvedCount + ' clash(es). Review and apply below.', 'success');
      }
    } catch (err) {
      _st.applyError = (err && err.message) || 'Could not test-run clash resolution.';
    } finally {
      _st.clashTestLoading = false;
      renderAndBind();
    }
  }

  function stopRunTabTimer() {
    if (_runTabTimer) {
      clearTimeout(_runTabTimer);
      _runTabTimer = null;
    }
  }

  function clientPostAutogenAuditSummary() {
    var results = (_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : [];
    var nearbyIssues = [];
    var p1Issues = [];
    var doubleCapIssues = [];
    var totalPref = 0;

    results.forEach(function (cr) {
      var cid = String(cr.classId);
      var picked = Number(_st.selections[cid] || pickBestOptionForClass(cr) || 1);
      var opt = (cr.options || []).find(function (o) { return Number(o.option) === picked; }) || (cr.options || [])[0];
      if (!opt) return;
      totalPref += Number(opt.prefScore || 0);
      var grid = Array.isArray(opt.grid) ? opt.grid : [];
      var byDay = {};
      var p1SeenTeachers = {};
      var p1SeenSubjects = {};
      grid.forEach(function (s) {
        if (!s || !s.day) return;
        if (!byDay[s.day]) byDay[s.day] = [];
        byDay[s.day].push(s);
        if (Number(s.period) === 1 && !s.isLab && s.kind !== 'lab') {
          var tk = String(s.teacherId || s.teacherName || s.teacher || '');
          var sk = String(s.subjectId || s.subjectCode || s.subject || '');
          if (tk && p1SeenTeachers[tk]) {
            p1Issues.push({ className: cr.className || cid, day: s.day, teacher: lookupTeacherName(s) || tk, subject: lookupSubjectDisplay(s) });
          }
          if (tk) p1SeenTeachers[tk] = true;
          if (sk) p1SeenSubjects[sk] = true;
        }
      });
      Object.keys(byDay).forEach(function (d) {
        var daySlots = byDay[d];
        var doubles = daySlots.filter(function (s) { return !s.isLab && s.kind !== 'lab' && (s.kind === 'double' || Number(s.span || 1) === 2); });
        if (doubles.length > 2) {
          doubleCapIssues.push({ className: cr.className || cid, day: d, count: doubles.length });
        }
        var singles = daySlots.filter(function (s) { return !s.isLab && s.kind !== 'lab' && s.kind !== 'activity' && !s.activityId && Number(s.span || 1) === 1; })
          .sort(function (a, b) { return Number(a.period) - Number(b.period); });
        for (var i = 0; i < singles.length; i++) {
          for (var j = i + 1; j < singles.length; j++) {
            if (String(singles[i].subjectId || '') === String(singles[j].subjectId || '') && (Number(singles[j].period) - Number(singles[i].period)) <= 2) {
              nearbyIssues.push({
                className: cr.className || cid,
                day: d,
                p1: singles[i].period,
                p2: singles[j].period,
                subject: lookupSubjectDisplay(singles[i])
              });
              break;
            }
          }
        }
      });
    });

    return {
      nearbyIssues: nearbyIssues,
      p1Issues: p1Issues,
      doubleCapIssues: doubleCapIssues,
      avgPrefScore: results.length ? Math.round(totalPref / results.length) : 0,
      totalPostIssues: nearbyIssues.length + p1Issues.length + doubleCapIssues.length
    };
  }

  async function startRunTabVerification(forceRestart) {
    if (!_st.runId || !_st.run) return;
    var snapKey = String(_st.runId) + ':' + JSON.stringify(buildSelectionsArray());
    if (!forceRestart && _st.runTabState && _st.runTabState.snapshotKey === snapKey && (_st.runTabState.status === 'running' || _st.runTabState.status === 'done')) {
      return;
    }
    stopRunTabTimer();
    _st.validationResult = null;
    _st.clashPlan = null;
    _st.applyError = '';

    var startedAt = Date.now();
    _st.runTabState = {
      status: 'running',
      startedAt: startedAt,
      minDurationMs: 0,
      elapsedMs: 0,
      passCount: 1,
      bestScore: 0,
      logs: ['Pass 1: Running constraint suite & post-AutoGen checks across selected options…'],
      postAudit: null,
      snapshotKey: snapKey
    };
    renderAndBind();
    revealClashCenter();

    var runOnePass = async function (passIdx) {
      if (!_st.runTabState || _st.runTabState.snapshotKey !== snapKey) return;
      var passError = '';
      try {
        var res = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/validate-selection', {
          selections: buildSelectionsArray()
        }, { timeout: 120000, background: true });
        if (res && res.data) _st.validationResult = res.data;
        else passError = 'The server returned no result for this check.';
      } catch (err) {
        passError = (err && err.message) || 'The clash check could not be completed.';
      }
      var post = clientPostAutogenAuditSummary();
      if (_st.runTabState && _st.runTabState.snapshotKey === snapKey) {
        _st.runTabState.passCount = passIdx;
        _st.runTabState.error = passError;
        _st.runTabState.postAudit = post;
        _st.runTabState.bestScore = Math.max(_st.runTabState.bestScore || 0, post.avgPrefScore || 0);
        var clashCnt = ((_st.validationResult && _st.validationResult.mixedClashes) ? _st.validationResult.mixedClashes.length : 0) +
          ((_st.validationResult && _st.validationResult.externalClashes) ? _st.validationResult.externalClashes.length : 0) +
          ((_st.validationResult && _st.validationResult.workspaceClashes) ? _st.validationResult.workspaceClashes.length : 0);
        _st.runTabState.logs = [
          'Pass ' + passIdx + ': ' + clashCnt + ' clash(es), ' + post.totalPostIssues + ' post-AutoGen note(s), best pref ' + _st.runTabState.bestScore
        ].concat(_st.runTabState.logs).slice(0, 6);
      }
    };

    await runOnePass(1);
    if (_st.runTabState && _st.runTabState.snapshotKey === snapKey) {
      _st.runTabState.status = 'done';
      _st.runTabState.elapsedMs = Date.now() - startedAt;
      renderAndBind();
      revealClashCenter();
    }
  }

  async function applyResolvedClashes(targetClashKey) {
    if (!_st.runId || _st.clashApplyLoading) return;
    _st.clashApplyLoading = true;
    _st.applyError = '';
    renderAndBind();
    try {
      var body = {
        selections: buildSelectionsArray(),
        previewOnly: false
      };
      if (targetClashKey) body.targetClashKey = String(targetClashKey);
      var res = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/resolve-clashes', body, { timeout: 120000 });
      var data = (res && res.data) ? res.data : null;
      var remaining = Array.isArray(data && data.remainingClashes) ? data.remainingClashes : [];
      var remainingKeys = new Set(remaining.map(function (c) { return String(c && c.key || ''); }).filter(Boolean));

      // Immediately remove resolved clash(es) from in-memory validation & clashPlan lists
      if (_st.validationResult && Array.isArray(_st.validationResult.mixedClashes)) {
        _st.validationResult.mixedClashes = remaining.slice();
        _st.validationResult.ok = remaining.length === 0 && !(_st.validationResult.externalClashes || []).length;
      }
      if (_st.clashPlan && Array.isArray(_st.clashPlan.resolutions)) {
        _st.clashPlan.resolutions = _st.clashPlan.resolutions.filter(function (item) {
          var k = String((item && item.clash && item.clash.key) || '');
          if (targetClashKey && k === String(targetClashKey)) return false;
          return !k || remainingKeys.has(k);
        });
        _st.clashPlan.remainingClashes = remaining.slice();
        _st.clashPlan.resolvedCount = _st.clashPlan.resolutions.filter(function (r) { return r && r.resolved; }).length;
      }

      var savedSelections = Object.assign({}, _st.selections);
      await openRun(_st.runId);
      _st.selections = savedSelections;
      _st.step = 'choose';

      if (remaining.length === 0) {
        _st.validationResult = null;
        _st.clashPlan = null;
        showMsg('All clashes resolved! You can now save cleanly.', 'success');
      } else {
        // Refresh validation & Clash Fix Tester suggestions strictly for remaining clashes
        var valRes = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/validate-selection', {
          selections: buildSelectionsArray()
        }, { timeout: 120000 }).catch(function () { return null; });
        if (valRes && valRes.data) _st.validationResult = valRes.data;

        if (targetClashKey) {
          var prevRes = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/resolve-clashes', {
            selections: buildSelectionsArray(),
            previewOnly: true
          }, { timeout: 120000 }).catch(function () { return null; });
          if (prevRes && prevRes.data) _st.clashPlan = prevRes.data;
          showMsg('Applied fix and removed clash. Updated suggestions for remaining ' + remaining.length + ' clash(es).', 'success');
        } else {
          _st.clashPlan = null;
        }
      }
    } catch (err) {
      _st.applyError = (err && err.message) || 'Could not apply clash fixes.';
    } finally {
      _st.clashApplyLoading = false;
      renderAndBind();
    }
  }

  async function editWorkspaceAllClassesInMatrix() {
    if (!isApplied() || selectionChanged()) {
      var saved = await applySelectedOptions(true, true, true);
      if (!saved) return;
    }
    var openWs = (_st.run && _st.run.workspaceId) || _st.workspaceId;
    var wsObj = activeWorkspace();
    var wsName = (wsObj && wsObj.name) || (_st.run && _st.run.workspaceName) || _st.newName || 'Workspace';
    var clsNames = ((_st.run && _st.run.classResults) || []).map(function (c) { return c.className || c.classId; }).filter(Boolean);
    if (openWs && typeof root.openAllWorkspaceClassesInMatrix === 'function') {
      await root.openAllWorkspaceClassesInMatrix({
        workspaceId: String(openWs),
        workspaceName: wsName,
        classNames: clsNames
      });
      return;
    }
    if (openWs && typeof root.openWorkspacePage === 'function') {
      root.openWorkspacePage(String(openWs));
      return;
    }
    if (typeof root.switchTab === 'function') root.switchTab('grid');
  }

  // ── Run Fix engine ──────────────────────────────────────────────────────────
  // Counts cross-class teacher/room overlaps for a given Option 1/2 choice per class (combined sessions are not clashes).
  function localSessionClashCount(selMap) {
    var results = (_st.run && _st.run.classResults) || [];
    var occ = {};
    results.forEach(function (cr) {
      var cid = String(cr.classId);
      var opt = Number(selMap[cid] || 1);
      var o = (cr.options || []).find(function (x) { return Number(x.option) === opt && x.state !== 'failed' && Array.isArray(x.grid); });
      if (!o) return;
      o.grid.forEach(function (s) {
        if (!s || !s.day) return;
        var p0 = parseInt(String(s.period || '').replace(/\D+/g, ''), 10);
        if (!p0) return;
        var span = Math.max(1, Number(s.span || s.duration || 1));
        var subj = String(s.subjectId || s.shortName || s.subject || '');
        var comb = Boolean(s.combinedGroupId) || (Array.isArray(s.combinedWith) && s.combinedWith.length > 0);
        var keys = [];
        if (s.teacherId) keys.push('t|' + s.teacherId);
        var hid = s.hallId || s.roomId;
        if (hid) keys.push('h|' + hid);
        for (var p = p0; p < p0 + span; p++) {
          keys.forEach(function (k) {
            var key = s.day + '|' + p + '|' + k;
            (occ[key] = occ[key] || []).push({ cid: cid, g: s.combinedGroupId ? String(s.combinedGroupId) : '', comb: comb, subj: subj });
          });
        }
      });
    });
    var count = 0;
    Object.keys(occ).forEach(function (key) {
      var list = occ[key];
      for (var i = 0; i < list.length; i++) {
        for (var j = i + 1; j < list.length; j++) {
          var a = list[i];
          var b = list[j];
          if (a.cid === b.cid) continue;
          if (a.g && a.g === b.g) continue;
          if (a.comb && b.comb && a.subj === b.subj) continue;
          count++;
        }
      }
    });
    return count;
  }

  // Finds the Option 1/2 mix with the fewest clashes (exhaustive up to 12 flexible classes, hill-climb beyond),
  // preferring the mix closest to what the user already chose.
  function findBestOptionMix() {
    var results = (_st.run && _st.run.classResults) || [];
    var cur = {};
    var flex = [];
    results.forEach(function (cr) {
      var cid = String(cr.classId);
      cur[cid] = Number(_st.selections[cid] || pickBestOptionForClass(cr) || 1);
      var ok = [1, 2].filter(function (n) {
        return (cr.options || []).some(function (o) { return Number(o.option) === n && o.state !== 'failed' && Array.isArray(o.grid); });
      });
      if (ok.length > 1) flex.push(cid);
    });
    var bestSel = Object.assign({}, cur);
    var bestCount = localSessionClashCount(cur);
    var bestDiff = 0;
    if (bestCount === 0 || !flex.length) return { selections: bestSel, clashes: bestCount };
    var trial = Object.assign({}, cur);
    var consider = function () {
      var c = localSessionClashCount(trial);
      var diff = flex.filter(function (id) { return trial[id] !== cur[id]; }).length;
      if (c < bestCount || (c === bestCount && diff < bestDiff)) {
        bestCount = c;
        bestDiff = diff;
        bestSel = Object.assign({}, trial);
      }
    };
    if (flex.length <= 12) {
      for (var mask = 0; mask < (1 << flex.length); mask++) {
        for (var i = 0; i < flex.length; i++) trial[flex[i]] = ((mask >> i) & 1) ? 2 : 1;
        consider();
      }
    } else {
      var improved = true;
      var guard = 0;
      while (improved && bestCount > 0 && guard++ < 10) {
        improved = false;
        for (var k = 0; k < flex.length; k++) {
          trial = Object.assign({}, bestSel);
          trial[flex[k]] = trial[flex[k]] === 1 ? 2 : 1;
          var before = bestCount;
          consider();
          if (bestCount < before) improved = true;
        }
      }
    }
    return { selections: bestSel, clashes: bestCount };
  }

  async function runClashFixEngine() {
    if (!_st.runId || _st.clashFixRunning || _st.clashApplyLoading || _st.clashTestLoading) return;
    _st.clashFixRunning = true;
    _st.applyError = '';
    renderAndBind();
    var notes = [];
    try {
      // Step 1: choose the Option 1/2 mix with the fewest clashes.
      var mix = findBestOptionMix();
      var switched = Object.keys(mix.selections).filter(function (id) { return Number(_st.selections[id]) !== mix.selections[id]; });
      if (switched.length) {
        Object.assign(_st.selections, mix.selections);
        notes.push('switched ' + switched.length + ' class option(s)');
      }
      // Step 2: confirm with the server's own clash check.
      var val = await validateCurrentSelection();
      if (!val) return;
      var left = (val.mixedClashes || []).length;
      // Step 3: whatever is left goes to the slot move / swap / replacement-teacher engine.
      if (left > 0) {
        await applyResolvedClashes('');
        if (_st.applyError) return;
        left = _st.validationResult ? (_st.validationResult.mixedClashes || []).length : 0;
        notes.push('slot moves, swaps or teacher replacements applied');
      }
      if (left === 0) {
        showMsg('Run Fix: all clashes resolved' + (notes.length ? ' (' + notes.join('; ') + ')' : '') + '. You can now save cleanly.', 'success');
      } else {
        _st.applyError = 'Run Fix cleared what it could' + (notes.length ? ' (' + notes.join('; ') + ')' : '') + ', but ' + left + ' clash(es) need a manual change. Use Edit In Matrix, or re-run AutoGen for the affected classes.';
      }
    } catch (err) {
      _st.applyError = (err && err.message) || 'Run Fix failed.';
    } finally {
      _st.clashFixRunning = false;
      renderAndBind();
    }
  }

  async function autoAlignMixedClashes() {
    var results = (_st.run && _st.run.classResults) || [];
    if (!results.length) return;
    var vote1 = 0;
    var vote2 = 0;
    results.forEach(function (cr) {
      var cur = Number(_st.selections[String(cr.classId)] || pickBestOptionForClass(cr) || 1);
      if (cur === 2) vote2++;
      else vote1++;
    });
    var alignedOpt = vote2 > vote1 ? 2 : 1;
    results.forEach(function (cr) {
      var avail = (cr.options || []).find(function (o) { return Number(o.option) === alignedOpt && o.state !== 'failed'; });
      if (avail) _st.selections[String(cr.classId)] = alignedOpt;
    });
    await validateCurrentSelection();
  }

  async function fixAllClashesInOneRepairRun() {
    if (_st.runStarting || _st.applying) return;
    var saved = await applySelectedOptions(true, false);
    if (!saved) return;
    if (_st.workspaceId) _st.wsMode = 'existing';
    _st.strategy = 'fix';
    _st.timeBudget = '5m';
    _st.testResult = null;
    await startAutoGenRun();
  }

  function resetToSetup() {
    stopPolling();
    stopRunTabTimer();
    Object.assign(_st, {
      viewMode: 'studio',
      step: 'setup',
      bulkPickMode: 'best',
      runTabState: null,
      ruleBookOpen: false,
      matrixView: null,
      concurrencyConflict: false,
      maintenanceBlocked: false,
      runId: '',
      run: null,
      testResult: null,
      testError: '',
      selections: {},
      activePickClassId: '',
      validationResult: null,
      applyResult: null,
      applyError: '',
      editedClasses: []
    });
    syncRunIdToUrl('');
    renderAndBind();
  }

  // ── Render: Sub-header & 4-Step Horizontal Stepper ──────────────────────────────
  function renderViewToggleHtml() {
    var mode = canonicalViewMode(_st.viewMode);
    var totalRunsCount = (_st.historyRuns && _st.historyRuns.length) || (_st.recentRuns && _st.recentRuns.length) || 0;
    var gliderStyle = _lastAgsGliderRect
      ? ' style="--tt-glider-x:' + _lastAgsGliderRect.x + 'px;--tt-glider-w:' + _lastAgsGliderRect.w + 'px;"'
      : '';
    return '<div class="ags-view-pills tt-hub-pills has-glider" role="tablist" aria-label="AutoGen Views"' + gliderStyle + '>' +
      '<span class="tt-hub-pill-glider" aria-hidden="true"' + (_lastAgsGliderRect ? ' style="opacity:1"' : '') + '></span>' +
      '<button type="button" class="tt-hub-filter-btn ' + (mode === 'studio' ? 'is-active' : '') + '" data-ags-view="studio" role="tab" aria-selected="' + (mode === 'studio' ? 'true' : 'false') + '">Studio</button>' +
      '<button type="button" class="tt-hub-filter-btn ' + (mode === 'runs' ? 'is-active' : '') + '" data-ags-view="runs" role="tab" aria-selected="' + (mode === 'runs' ? 'true' : 'false') + '">Runs' +
        (totalRunsCount ? ' <span class="tt-hub-pill-count">' + esc(totalRunsCount) + '</span>' : '') +
      '</button>' +
    '</div>';
  }

  function syncTopbarViewsSlot() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    var slot = document.getElementById('ags-topbar-views-slot');
    if (!slot) return;
    if (_boundTopbarEl) {
      _boundTopbarEl.removeEventListener('click', onRootClick);
      _boundTopbarEl = null;
    }
    slot.innerHTML = '';
    slot.style.display = 'none';
  }

  function renderHeader() {
    return '<div class="tt-hub-header">' +
      '<div class="ags-hd-copy">' +
        '<span class="ags-eyebrow"><re-icon icon="sparkles" size="13"></re-icon> AutoGen Studio</span>' +
        '<h1>AutoGen</h1>' +
        '<p>Generate conflict-free timetables, compare options, and run verification tests.</p>' +
      '</div>' +
      '<div class="ags-hd-actions">' +
        renderViewToggleHtml() +
        '<button type="button" class="ags-pill ags-pill-pri" id="ags-new-run-btn"><re-icon icon="plus" size="15"></re-icon> New Run</button>' +
      '</div>' +
    '</div>';
  }

  function renderSubbar() {
    if (canonicalViewMode(_st.viewMode) !== 'studio') return '';
    var curNum = stepNum(_st.step);
    var ws = activeWorkspace();
    var wsLabel = ws ? ws.name : ((_st.newName || '').trim() || suggestedWorkspaceName());
    var steps = [
      { key: 'setup', num: 1, title: 'Set up', desc: 'Classes, rooms and rules' },
      { key: 'generate', num: 2, title: 'Generate', desc: 'Engine builds two options' },
      { key: 'choose', num: 3, title: 'Choose', desc: 'Compare, verify and save' }
    ];

    return '<div class="ags-subbar">' +
      '<div class="ags-stepper3" role="tablist" aria-label="AutoGen Steps">' +
        steps.map(function (st, idx) {
          var isAct = curNum === st.num;
          var isDone = curNum > st.num;
          var disAttr = canJumpToStep(st.key) ? '' : 'disabled';
          var node = '<button type="button" class="ags-step-node ' + (isAct ? 'is-active' : (isDone ? 'is-complete' : '')) + '" data-ags-step="' + st.key + '" ' + disAttr + (isAct ? ' aria-current="step"' : '') + '>' +
            '<span class="ags-step-circle">' + (isDone ? '<re-icon icon="check" size="13"></re-icon>' : st.num) + '</span>' +
            '<span class="ags-step-copy"><span class="ags-step-title">' + st.title + '</span><span class="ags-step-desc">' + st.desc + '</span></span>' +
          '</button>';
          return idx < steps.length - 1 ? (node + '<span class="ags-step-line ' + (isDone ? 'is-done' : '') + '" aria-hidden="true"></span>') : node;
        }).join('') +
      '</div>' +
      '<div class="ags-subbar-ws"><span>Workspace</span> <b>' + esc(wsLabel) + '</b></div>' +
    '</div>';
  }

  // ── Edge State Card Builders (12 states matching Edge states.png) ──────────────
  function renderEdgeCard(opts) {
    var boxRows = Array.isArray(opts.rows) && opts.rows.length
      ? '<div class="ags-edge-box' + (opts.scrollable ? ' is-scroll' : '') + '">' +
          (opts.summaryHtml ? '<div class="ags-edge-summary">' + opts.summaryHtml + '</div>' : '') +
          opts.rows.map(function (r) {
            return '<div class="ags-edge-box-row">' +
              '<span>' + r.left + '</span>' +
              '<span>' + r.right + '</span>' +
            '</div>';
          }).join('') +
        '</div>'
      : '';
    var actionsHtml = (opts.actions && opts.actions.length)
      ? '<div class="ags-edge-actions">' + opts.actions.join('') + '</div>'
      : '';
    return '<div class="ags-edge-card">' +
      '<span class="ags-badge ' + esc(opts.badgeCls || 'ags-badge-neutral') + '">' + esc(opts.badge) + '</span>' +
      '<h3 class="ags-edge-title">' + esc(opts.title) + '</h3>' +
      '<p class="ags-edge-body">' + esc(opts.body) + '</p>' +
      boxRows +
      actionsHtml +
    '</div>';
  }

  // ── Step 1: Set up (1 · Set up.png) ────────────────────────────────────────────
  function renderMiniThumb(isRepair) {
    var cells = [];
    for (var i = 0; i < 24; i++) {
      var cls = '';
      if (isRepair) {
        if (i === 1 || i === 8 || i === 15) cls = 'c-pin';
        else if (i === 3 || i === 10 || i === 17) cls = 'c-fix';
        else if (i % 5 === 0) cls = 'c-gap';
        else cls = 'c-new';
      } else {
        if (i === 2 || i === 7 || i === 14 || i === 20) cls = 'c-pin';
        else if (i % 4 !== 3) cls = 'c-new';
      }
      cells.push('<span class="' + cls + '"></span>');
    }
    return '<div class="ags-mini-thumb" aria-hidden="true">' + cells.join('') + '</div>';
  }

  function renderPreFlightRail() {
    var picked = selectedScopeClasses();
    var targetCount = picked.length;
    var ttCount = targetCount * 2;
    var res = _st.testResult;
    var blockers = (res && Array.isArray(res.blockers)) ? res.blockers : [];
    var warnings = (res && Array.isArray(res.warnings)) ? res.warnings : [];

    var confirmedCount = picked.filter(isSubjectSetConfirmedForClass).length;
    var unconfirmed = picked.filter(function (c) { return !isSubjectSetConfirmedForClass(c); });

    var badgeText = blockers.length
      ? ('Blocked \u00B7 ' + blockers.length)
      : (res ? (warnings.length || unconfirmed.length ? ('Ready \u00B7 ' + (warnings.length || unconfirmed.length) + ' warning') : 'Ready')
        : (unconfirmed.length ? ('Ready \u00B7 ' + unconfirmed.length + ' warning') : 'Ready'));
    var badgeCls = blockers.length ? 'ags-badge-danger' : 'ags-badge-mint';

    var hasBlocker = function (rx) { return blockers.some(function (b) { return rx.test(String(b.code || '') + ' ' + String(b.message || '')); }); };
    var hasWarn = function (rx) { return warnings.some(function (w) { return rx.test(String(w.code || '') + ' ' + String(w.message || '')); }); };

    var checks = [
      { label: 'Every class has subjects', code: 'SET', state: hasBlocker(/SUBJECT|SET|EMPTY/i) ? 'fail' : 'ok' },
      { label: 'Labs fit one per day', code: 'PER-5', state: hasBlocker(/PER-5|LAB/i) ? 'fail' : 'ok' },
      { label: 'Minimum periods fit the week', code: 'TIM-3', state: hasBlocker(/TIM-3|QUOTA|MIN/i) ? 'fail' : 'ok' },
      { label: 'Lab rooms available', code: 'HALL-3', state: hasBlocker(/HALL-3|ROOM|HALL/i) ? 'fail' : 'ok' },
      {
        label: 'Subject sets confirmed',
        code: (!res && picked.some(function (c) { return subjectSetKnownState(c) === null; }))
          ? 'run test to verify'
          : (confirmedCount + ' of ' + targetCount),
        state: (unconfirmed.length > 0 || hasWarn(/SUBJECT_SET_UNCONFIRMED/i)) ? 'warn' : 'ok'
      }
    ];

    var overrideHtml = (unconfirmed.length > 0 || hasWarn(/SUBJECT_SET_UNCONFIRMED/i))
      ? '<div class="ags-pf-override">' +
          '<div><strong>' + esc(unconfirmed.map(function (c) { return c.name || c.code; }).join(', ') || 'Class') + ' subject set is not confirmed.</strong></div>' +
          '<label><input type="checkbox" id="ags-confirm-subjset-cb" ' + (_st.subjectSetConfirmed ? 'checked' : '') + '> <span>Generate with it anyway</span></label>' +
        '</div>'
      : '';

    var canStart = targetCount > 0 && !_st.runStarting && !_st.creating && !blockers.length;

    var repairOn = _st.strategy === 'fix' && repairAvailable();
    var budgetText = (!_st.timeBudget || _st.timeBudget === 'auto') ? 'Auto' : String(_st.timeBudget).replace(/m$/, ' min');
    var summaryRows = [
      ['Strategy', repairOn ? 'Repair' : 'Rebuild'],
      ['Staff', _st.staffingMode === 'restaff' ? 'Auto-assign' : 'Keep assigned'],
      ['Days', _st.saturdayMode === 'Mode 2' ? 'Mon\u2013Sat' : 'Mon\u2013Fri'],
      ['Time budget', budgetText]
    ];

    return '<div class="ags-preflight-card">' +
      '<div class="ags-pf-top">' +
        '<span class="ags-pf-eyebrow">Pre-flight</span>' +
        '<span class="ags-badge ' + badgeCls + '">' + esc(badgeText) + '</span>' +
      '</div>' +
      '<div class="ags-pf-hero">' +
        '<span class="ags-pf-big ags-num">' + esc(ttCount) + '</span>' +
        '<span class="ags-pf-sub">timetables \u00B7 ' + esc(targetCount) + ' ' + (targetCount === 1 ? 'class' : 'classes') + ' \u00D7 2 options</span>' +
      '</div>' +
      '<div class="ags-pf-sum">' +
        summaryRows.map(function (r) {
          return '<div class="ags-pf-sum-row"><span class="ags-pf-sum-k">' + esc(r[0]) + '</span><span class="ags-pf-sum-v">' + esc(r[1]) + '</span></div>';
        }).join('') +
      '</div>' +
      '<div class="ags-pf-list">' +
        checks.map(function (chk) {
          var ic = chk.state === 'fail' ? '!' : (chk.state === 'warn' ? '!' : '\u2713');
          return '<div class="ags-pf-row">' +
            '<span class="ags-pf-ic is-' + chk.state + '">' + ic + '</span>' +
            '<span>' + esc(chk.label) + '</span>' +
            '<span class="ags-pf-code ags-num">' + esc(chk.code) + '</span>' +
          '</div>';
        }).join('') +
      '</div>' +
      overrideHtml +
      '<div class="ags-pf-actions">' +
        '<button type="button" class="ags-pill ags-pill-mint" id="ags-start-run-btn" ' + (canStart ? '' : 'disabled') + '>' +
          '<re-icon icon="play" size="14"></re-icon> ' + (_st.runStarting || _st.creating ? 'Starting\u2026' : 'Start AutoGen') +
        '</button>' +
        '<button type="button" class="ags-pill ags-pill-ghost-dark" id="ags-run-test-btn" ' + (_st.testLoading ? 'disabled' : '') + '>' +
          (_st.testLoading ? 'Checking\u2026' : 'Check again') +
        '</button>' +
      '</div>' +
      '<div class="ags-pf-foot">Writes only to this workspace\u2019s drafts. Production is not touched.</div>' +
    '</div>';
  }

  function renderPendingChoiceCard() {
    var pending = (_st.recentRuns || []).find(function (r) {
      var st = String(r.status || '');
      var applied = r.applyState && (r.applyState.status === 'applied' || r.applyState.appliedAt);
      return (st === 'completed' || st === 'partial' || st === 'stopped') && !applied && !r.legacy;
    });
    if (!pending) return '';
    var title = pending.batch ? ('CSE \u00B7 Batch ' + formatBatchRange(pending.batch)) : (pending.trackId || 'Recent run');
    return '<div class="ags-card" style="padding:16px 18px;">' +
      '<div style="font-size:11.5px;color:#6b7280;margin-bottom:8px;">Waiting for your choice</div>' +
      '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;">' +
        '<strong style="font-size:13.5px;color:#111827;">' + esc(title) + '</strong>' +
        '<span class="ags-mono" style="font-size:11.5px;color:#6b7280;">' + esc(pending.trackId || '') + '</span>' +
      '</div>' +
      '<div style="font-size:12px;color:#6b7280;margin:4px 0 10px;">' + esc(formatRelativeTime(pending.completedAt || pending.createdAt) || 'Completed') + ' \u00B7 not saved yet</div>' +
      '<button type="button" class="ags-link-green ags-history-open-run-btn" data-run-id="' + esc(pending._id) + '">Continue choosing \u2192</button>' +
    '</div>';
  }

  function renderBlockedCardIfNeeded() {
    if (_st.maintenanceBlocked) {
      return renderEdgeCard({
        badge: 'Maintenance \u00B7 PUB-23',
        badgeCls: 'ags-badge-warn',
        title: 'AutoGen is paused for maintenance',
        body: 'A scheduled timetable push is in progress. You can start a run when it finishes.',
        actions: ['<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-run-test-btn">Check again</button>']
      });
    }
    if (_st.concurrencyConflict) {
      var live = (_st.recentRuns || []).find(function (r) { return !isTerminalStatus(r.status); });
      return renderEdgeCard({
        badge: 'Already running',
        badgeCls: 'ags-badge-neutral',
        title: 'A run is in progress for this workspace',
        body: 'Only so many runs can work at once. Follow the current one instead of starting another.',
        actions: [
          live ? '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm ags-history-open-run-btn" data-run-id="' + esc(live._id) + '">Open the live run</button>' : '',
          '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-dismiss-conflict-btn">Back to set up</button>'
        ].filter(Boolean)
      });
    }
    if (_st.testError) {
      return renderEdgeCard({
        badge: 'Pre-flight check failed',
        badgeCls: 'ags-badge-danger',
        title: 'Could not run pre-flight check',
        body: _st.testError,
        actions: ['<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-run-test-btn">Check again</button>']
      });
    }
    var blockers = (_st.testResult && Array.isArray(_st.testResult.blockers)) ? _st.testResult.blockers : [];
    if (!blockers.length) return '';

    var rows = blockers.slice(0, 6).map(function (b) {
      var txt = (b.className ? (b.className + ': ') : '') + (b.message || b.code || 'Prerequisite blocker');
      var isSubj = /SUBJECT|QUOTA|LAB|CURRICULUM/i.test(String(b.code || '') + ' ' + String(b.message || ''));
      var link = isSubj
        ? '<button type="button" class="ags-link-green ags-goto-view-btn" data-view="subjects">' + (/QUOTA/i.test(String(b.message || '')) ? 'Edit quota' : (/LAB/i.test(String(b.message || '')) ? 'Review labs' : 'Add subjects')) + '</button>'
        : '<button type="button" class="ags-link-green ags-goto-view-btn" data-view="grid">Open Matrix</button>';
      return { left: esc(txt), right: link };
    });

    return renderEdgeCard({
      badge: 'Pre-flight blocked',
      badgeCls: 'ags-badge-danger',
      title: blockers.length + ' ' + (blockers.length === 1 ? 'thing' : 'things') + ' to fix before the engine can start',
      body: 'Resolve the prerequisites below and run Check again.',
      rows: rows,
      actions: ['<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-run-test-btn">Check again</button>']
    });
  }

  function buildGrievancePrefillUrl(opts) {
    opts = opts || {};
    var params = new URLSearchParams();
    params.set('pop', 'csk3f3');
    if (opts.subject) params.set('gsubj', opts.subject);
    if (opts.category) params.set('gcat', opts.category);
    if (opts.priority) params.set('gpriority', opts.priority);
    if (opts.detail) params.set('gdetail', opts.detail);
    return '/teacher/grievance?' + params.toString();
  }

  function renderHelpTip(cfg) {
    var url = buildGrievancePrefillUrl({
      subject: cfg.subject,
      category: cfg.category || 'timetable',
      priority: cfg.priority || 'Normal',
      detail: cfg.detail
    });
    return '<span class="ags-help-wrap">' +
      '<button type="button" class="ags-help-btn" aria-label="' + esc(cfg.ariaLabel) + '" aria-describedby="' + esc(cfg.tipId) + '" data-ags-help-url="' + esc(url) + '">?</button>' +
      '<span class="ags-help-tip" id="' + esc(cfg.tipId) + '" role="tooltip">' +
        '<strong class="ags-help-tip-title">' + esc(cfg.title) + '</strong>' +
        '<span class="ags-help-tip-body">' + esc(cfg.body) + '</span>' +
        '<a class="ags-help-tip-cta" href="' + esc(url) + '">Ask Admin in Grievances →</a>' +
      '</span>' +
    '</span>';
  }

  function renderSetupStep() {
    if (_loadingBoot && !_st.conditionsCatalog && !(_st.workspaces || []).length && !(_st.mainDrafts || []).length) {
      return '<div class="ags-setup-grid" aria-busy="true" aria-label="Loading AutoGen setup">' +
        '<div class="ags-setup-main">' +
          '<div class="ags-skel-card">' +
            '<div class="ags-skel-row"><span class="ags-skel ags-skel-h1"></span><span class="ags-skel ags-skel-pill"></span></div>' +
            '<span class="ags-skel ags-skel-sub"></span>' +
            '<div class="ags-skel-chips">' +
              '<span class="ags-skel ags-skel-pill"></span>' +
              '<span class="ags-skel ags-skel-pill"></span>' +
              '<span class="ags-skel ags-skel-pill"></span>' +
              '<span class="ags-skel ags-skel-pill"></span>' +
            '</div>' +
            '<span class="ags-skel ags-skel-box"></span>' +
          '</div>' +
          '<div class="ags-skel-card">' +
            '<div class="ags-skel-row"><span class="ags-skel ags-skel-h1"></span><span class="ags-skel ags-skel-pill"></span></div>' +
            '<div class="ags-rcat-grid">' +
              '<span class="ags-skel ags-skel-box"></span>' +
              '<span class="ags-skel ags-skel-box"></span>' +
              '<span class="ags-skel ags-skel-box"></span>' +
              '<span class="ags-skel ags-skel-box"></span>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="ags-setup-rail">' +
          '<div class="ags-skel-rail">' +
            '<span class="ags-skel ags-skel-h1"></span>' +
            '<span class="ags-skel ags-skel-sub"></span>' +
            '<span class="ags-skel ags-skel-box"></span>' +
            '<span class="ags-skel ags-skel-pill" style="width:100%;height:42px;"></span>' +
          '</div>' +
        '</div>' +
      '</div>';
    }
    ensureScopeDefaults();
    var groups = batchGroupList();
    var pool = classesInScope();
    var wsList = _st.workspaces || [];
    var isRepair = _st.strategy === 'fix' && repairAvailable();
    var canRepair = repairAvailable();

    var allSelectableIds = ((_st.conditionsCatalog && _st.conditionsCatalog.selectable) || SELECTABLE_DEFAULTS).map(function (c) {
      return typeof c === 'string' ? c : c.id;
    });
    var coreCount = ((_st.conditionsCatalog && _st.conditionsCatalog.locked) || LOCKED_DEFAULTS).length;
    var allOn = _st.selectedConditions.length >= allSelectableIds.length && allSelectableIds.length > 0;
    var noneOn = _st.selectedConditions.length === 0;

    var quickChipsPool = pool.slice(0, 3);
    var classSelectorHtml = _st.wsMode === 'existing'
      ? '<div class="ags-ws-list">' +
          (wsList.length
            ? wsList.map(function (w) {
                var active = String(w._id) === String(_st.workspaceId);
                return '<button type="button" class="ags-batch-card ' + (active ? 'is-selected' : '') + '" data-ags-pick-ws="' + esc(w._id) + '">' +
                  '<span class="ags-batch-title">' + esc(w.name || 'Workspace') + '</span>' +
                  '<span class="ags-batch-sub">' + esc((w.classIds || []).length) + ' classes \u00B7 ' + esc(w.trackId || '') + '</span>' +
                '</button>';
              }).join('')
            : '<div class="ags-batch-sub" style="grid-column:1/-1;padding:8px 0;">No open draft workspaces found. Switch to New workspace.</div>') +
        '</div>'
      : '<div class="ags-batch-grid">' +
          groups.map(function (g) {
            var active = g.batch === _st.newBatch;
            return '<button type="button" class="ags-batch-card ' + (active ? 'is-selected' : '') + '" data-ags-pick-batch="' + esc(g.batch) + '">' +
              '<span class="ags-batch-title">' + esc(formatBatchRange(g.batch)) + '</span>' +
              '<span class="ags-batch-sub">' + (g.year ? ('Year ' + esc(g.year) + ' \u00B7 ') : '') + esc(g.classes.length) + ' ' + (g.classes.length === 1 ? 'class' : 'classes') + '</span>' +
            '</button>';
          }).join('') +
        '</div>';

    var classesGridHtml = '<div class="ags-class-grid">' +
      (pool.length
        ? pool.map(function (c) {
            var cid = String(c._id || c.id);
            var checked = isClassChecked(c);
            var ssState = subjectSetKnownState(c);
            var metaParts = [];
            var semVal = c.semester || c.sem;
            if (semVal) metaParts.push('Sem ' + semVal);
            metaParts.push(resolveTimingLabel(c));
            var hall = resolveHallLabel(c);
            if (hall) metaParts.push(hall);
            return '<button type="button" class="ags-cls-card ' + (checked ? 'is-checked' : '') + '" data-ags-toggle-class="' + esc(cid) + '" aria-pressed="' + checked + '">' +
              '<div class="ags-cls-top">' +
                '<span class="ags-cls-name">' + esc(c.name || c.code || cid) + '</span>' +
                '<span class="ags-cls-chk">' + (checked ? '\u2713' : '') + '</span>' +
              '</div>' +
              '<div class="ags-cls-meta">' + esc(metaParts.join(' \u00B7 ')) + '</div>' +
              '<div class="ags-cls-state ' + (ssState === false ? 'is-warn' : (ssState ? 'is-ok' : '')) + '">' +
                (ssState === false ? 'Subject set not confirmed' : (ssState ? 'Subject set confirmed' : 'Subject set not checked yet')) +
              '</div>' +
            '</button>';
          }).join('')
        : '<div style="grid-column:1/-1;font-size:12.5px;color:#6b7280;padding:8px 0;">No classes available for this selection.</div>') +
    '</div>';

    var proomState = primaryRoomAssignmentsState();
    var theoryRooms = availableTheoryRooms();
    var assignedUniqueCount = proomState.rows.filter(function (r) { return !r.missing && !r.duplicateWith.length; }).length;
    var hasDuplicates = proomState.rows.some(function (r) { return r.duplicateWith.length > 0; });
    var proomBadgeCls = hasDuplicates ? 'ags-badge-danger' : (!proomState.hasIssues ? 'ags-badge-ok' : 'ags-badge-neutral');
    var proomBadgeText = hasDuplicates
      ? 'Duplicate room'
      : (!proomState.hasIssues ? 'All unique' : (assignedUniqueCount + ' of ' + proomState.rows.length + ' set'));
    var primaryRoomsHtml = proomState.rows.length
      ? '<div class="ags-card">' +
          '<div class="ags-card-hd">' +
            '<div class="ags-card-hd-main">' +
              '<span class="ags-card-ico"><re-icon icon="arrow-door-in" size="17"></re-icon></span>' +
              '<div>' +
                '<h3 class="ags-card-title">Primary classrooms <span class="ags-badge ' + proomBadgeCls + '">' + esc(proomBadgeText) + '</span>' +
                  renderHelpTip({
                    tipId: 'ags-primary-rooms-tip',
                    ariaLabel: 'Classroom missing? Ask admin in Grievances',
                    title: 'Classroom or hall missing?',
                    body: 'Rooms come from the central Room Registry. If a lecture hall or lab is missing or assigned to another class, notify Admin in Grievances.',
                    category: 'facilities',
                    priority: 'Normal',
                    subject: 'Missing or unassigned classroom in AutoGen Timetable',
                    detail: 'Hi Admin, a primary classroom or lab is missing from the AutoGen room selector. Please add or assign the hall for our department: '
                  }) +
                '</h3>' +
                '<p class="ags-card-sub">Each class keeps its own dedicated Theory classroom (1 per class).</p>' +
              '</div>' +
            '</div>' +
            '<div class="ags-card-tools">' +
              '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-autofill-rooms-btn">Auto-fill free rooms</button>' +
              (proomState.hasDirty
                ? '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-save-rooms-btn" ' + (_st.savingRooms ? 'disabled' : '') + '>' + (_st.savingRooms ? 'Saving\u2026' : 'Save rooms') + '</button>'
                : '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-save-rooms-btn" disabled>Saved</button>') +
            '</div>' +
          '</div>' +
          (_st.roomSaveError ? '<div class="ags-badge ags-badge-danger" style="margin-bottom:10px;">' + esc(_st.roomSaveError) + '</div>' : '') +
          '<div class="ags-prooms-grid">' +
            proomState.rows.map(function (r) {
              var clsState = r.duplicateWith.length ? ' is-bad' : (!r.missing ? ' is-assigned' : '');
              var tagText = r.duplicateWith.length
                ? ('Shared with ' + r.duplicateWith.join(', '))
                : (r.missing ? 'Unassigned' : 'Unique');
              return '<div class="ags-proom-item' + clsState + '">' +
                '<div class="ags-proom-top">' +
                  '<span class="ags-proom-cls">' + esc(r.className) + '</span>' +
                  '<span class="ags-proom-tag">' + esc(tagText) + '</span>' +
                '</div>' +
                '<select class="ags-proom-sel" data-ags-proom-class="' + esc(r.cid) + '" aria-label="Primary classroom for ' + esc(r.className) + '">' +
                  '<option value="">Choose classroom\u2026</option>' +
                  theoryRooms.map(function (rm) {
                    var rid = String(rm._id || rm.id);
                    var rmLabel = rm.hallNo || rm.name || rid;
                    var usedBy = (proomState.usage[rid] || []).filter(function (n) { return n !== r.className; });
                    var optTxt = rmLabel + (usedBy.length ? (' (in use: ' + usedBy.join(', ') + ')') : '');
                    return '<option value="' + esc(rid) + '" ' + (rid === r.roomId ? 'selected' : '') + '>' + esc(optTxt) + '</option>';
                  }).join('') +
                '</select>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>'
      : '';

    var nameFieldHtml = _st.wsMode === 'new'
      ? '<div class="ags-scope-field"><label class="ags-field-lbl" for="ags-new-name">Workspace name</label>' +
          '<input type="text" id="ags-new-name" class="ags-input" maxlength="120" value="' + esc(_st.newName || suggestedWorkspaceName()) + '" placeholder="' + esc(suggestedWorkspaceName()) + '"></div>'
      : '<div class="ags-scope-field"><span class="ags-field-lbl">Selected workspace</span>' +
          '<div class="ags-input is-static">' + esc((activeWorkspace() && activeWorkspace().name) || 'Choose a workspace on the left') + '</div></div>';

    var quickFocusHtml = quickChipsPool.length
      ? '<div class="ags-quick"><span class="ags-quick-lbl">Quick focus</span><div class="ags-quick-chips">' +
          quickChipsPool.map(function (c) {
            var cid = String(c._id || c.id);
            return '<button type="button" class="ags-chip-pill" data-ags-only-class="' + esc(cid) + '">Only ' + esc(c.name || c.code) + '</button>';
          }).join('') +
        '</div></div>'
      : '';

    var rulesCardHtml = '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div class="ags-card-hd-main">' +
          '<span class="ags-card-ico"><re-icon icon="check-circle" size="17"></re-icon></span>' +
          '<div>' +
            '<h3 class="ags-card-title">Rules' +
              renderHelpTip({
                tipId: 'ags-rules-tip',
                ariaLabel: 'Need a locked rule changed? Ask admin in Grievances',
                title: 'Need a scheduling rule exception?',
                body: 'Core scheduling rules are locked by institution policy. Click to request a rulebook adjustment or department exception from Admin.',
                category: 'timetable',
                priority: 'Normal',
                subject: 'Timetable AutoGen rulebook exception request',
                detail: 'Hi Admin, our department needs a scheduling rule adjustment or exception in AutoGen Rules. Rule and justification: '
              }) +
            '</h3>' +
            '<p class="ags-card-sub ags-num">' + esc(_st.selectedConditions.length) + ' of ' + esc(allSelectableIds.length) + ' optional rules on, plus the ' + esc(coreCount) + ' core rules.</p>' +
          '</div>' +
        '</div>' +
        '<div class="ags-card-tools">' +
          '<div class="ags-seg">' +
            '<button type="button" class="ags-seg-btn ' + (!noneOn && allOn ? 'is-active' : '') + '" id="ags-select-all-conds">All rules</button>' +
            '<button type="button" class="ags-seg-btn ' + (noneOn ? 'is-active' : '') + '" id="ags-clear-conds">Core only</button>' +
          '</div>' +
          '<button type="button" class="ags-link-green" id="ags-open-rulebook-btn">Open rule book \u2192</button>' +
        '</div>' +
      '</div>' +
      '<div class="ags-rcat-grid">' +
        SETUP_CAT_CARDS.map(function (sc) {
          var cnt = sectionCounts(sc.key);
          var anyOn = cnt.on > 0;
          return '<div class="ags-rcat-card">' +
            '<div class="ags-rcat-top">' +
              '<span class="ags-rcat-name">' + esc(sc.title) + '</span>' +
              '<label class="ags-switch" aria-label="Toggle ' + esc(sc.title) + '">' +
                '<input type="checkbox" class="ags-cat-toggle-cb" data-cat="' + esc(sc.key) + '" ' + (anyOn ? 'checked' : '') + '>' +
                '<span class="ags-switch-track"></span>' +
              '</label>' +
            '</div>' +
            '<div class="ags-rcat-cnt ags-num">' + esc(cnt.on) + '/' + esc(cnt.total) + '</div>' +
            '<div class="ags-rcat-desc">' + esc(sc.desc) + '</div>' +
          '</div>';
        }).join('') +
      '</div>' +
      '<div class="ags-core-bar">' +
        '<re-icon icon="lock" size="14"></re-icon>' +
        '<span>5 core rules are always on: weekly quota, 2 subjects per teacher, weekly load, daily caps, no hall overlap.</span>' +
      '</div>' +
    '</div>';

    return '<div class="ags-setup-grid">' +
      '<div class="ags-setup-main">' +
        renderBlockedCardIfNeeded() +
        '<div class="ags-card">' +
          '<div class="ags-card-hd">' +
            '<div class="ags-card-hd-main">' +
              '<span class="ags-card-ico"><re-icon icon="users" size="17"></re-icon></span>' +
              '<div>' +
                '<h3 class="ags-card-title">Which classes?' +
                  renderHelpTip({
                    tipId: 'ags-which-classes-tip',
                    ariaLabel: 'Class not found? Ask admin in Grievances',
                    title: 'Class or batch not listed?',
                    body: 'Only active classes configured in Master Data appear here. If a section or batch is missing, click to raise a pre-filled ticket with Admin in Grievances.',
                    category: 'timetable',
                    priority: 'Normal',
                    subject: 'Class or batch not found in AutoGen Timetable',
                    detail: 'Hi Admin, a class or batch is missing from the "Which classes?" selector in Timetable AutoGen' + (_st.selectedBatch ? (' (Batch: ' + _st.selectedBatch + ')') : '') + '. Please add or activate the following class: '
                  }) +
                '</h3>' +
                '<p class="ags-card-sub">Each class gets two timetables to choose from.</p>' +
              '</div>' +
            '</div>' +
            '<div class="ags-seg">' +
              '<button type="button" class="ags-seg-btn ' + (_st.wsMode === 'new' ? 'is-active' : '') + '" data-ags-ws-mode="new">New workspace</button>' +
              '<button type="button" class="ags-seg-btn ' + (_st.wsMode === 'existing' ? 'is-active' : '') + '" data-ags-ws-mode="existing">Open workspace</button>' +
            '</div>' +
          '</div>' +
          '<div class="ags-scope-bar">' +
            '<div class="ags-scope-field">' +
              '<span class="ags-field-lbl">' + (_st.wsMode === 'existing' ? 'Open workspace' : 'Batch') + '</span>' +
              classSelectorHtml +
            '</div>' +
            nameFieldHtml +
          '</div>' +
          '<div class="ags-sub-hd">' +
            '<span class="ags-field-lbl">Classes in scope</span>' +
            '<span class="ags-sub-count ags-num">' + esc(selectedScopeClasses().length) + ' of ' + esc(pool.length) + ' selected</span>' +
            quickFocusHtml +
          '</div>' +
          classesGridHtml +
          (_st.createError ? '<div class="ags-badge ags-badge-danger" style="margin-top:12px;">' + esc(_st.createError) + '</div>' : '') +
        '</div>' +

        primaryRoomsHtml +

        '<div class="ags-card">' +
          '<div class="ags-card-hd">' +
            '<div class="ags-card-hd-main">' +
              '<span class="ags-card-ico"><re-icon icon="settings" size="17"></re-icon></span>' +
              '<div>' +
                '<h3 class="ags-card-title">How should it build?</h3>' +
                '<p class="ags-card-sub">Pick a strategy, then tune how the engine runs.</p>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="ags-build-layout">' +
          '<div class="ags-mode-grid">' +
            '<button type="button" class="ags-mode-card ' + (!isRepair ? 'is-selected' : '') + '" data-ags-strategy="overwrite">' +
              renderMiniThumb(false) +
              '<div>' +
                '<div class="ags-mode-title">Rebuild</div>' +
                '<div class="ags-mode-desc">Keeps pinned slots and builds everything else again.</div>' +
                '<div class="ags-mode-note is-ok">Dark = pinned \u00B7 light = built new</div>' +
              '</div>' +
            '</button>' +
            '<button type="button" class="ags-mode-card ' + (isRepair ? 'is-selected' : '') + '" data-ags-strategy="fix" ' + (canRepair ? '' : 'disabled') + '>' +
              renderMiniThumb(true) +
              '<div>' +
                '<div class="ags-mode-title">Repair</div>' +
                '<div class="ags-mode-desc">Keeps valid blocks, fixes clashes and fills the gaps.</div>' +
                '<div class="ags-mode-note ' + (canRepair ? 'is-ok' : 'is-warn') + '">' +
                  (canRepair ? 'Preserves existing valid draft blocks' : 'Needs a workspace that has drafts') +
                '</div>' +
              '</div>' +
            '</button>' +
          '</div>' +
          '<div class="ags-settings">' +
            '<div class="ags-setting">' +
              '<div class="ags-setting-copy"><span class="ags-setting-lbl">Staff' +
                renderHelpTip({
                  tipId: 'ags-staff-tip',
                  ariaLabel: 'Teacher missing or wrong workload? Ask admin in Grievances',
                  title: 'Teacher missing or workload outdated?',
                  body: 'Staff assignments and weekly load caps come from department faculty records. Click to ask Admin to add a teacher or update their load limit.',
                  category: 'timetable',
                  priority: 'Normal',
                  subject: 'Faculty assignment or workload update needed for AutoGen',
                  detail: 'Hi Admin, a faculty member is missing or needs a subject/workload cap update for Timetable AutoGen. Faculty and details: '
                }) +
              '</span><span class="ags-setting-hint">Keep the teachers already assigned, or let the engine pick.</span></div>' +
              '<div class="ags-seg">' +
                '<button type="button" class="ags-seg-btn ' + (_st.staffingMode === 'keep' ? 'is-active' : '') + '" data-ags-staff="keep">Keep assigned</button>' +
                '<button type="button" class="ags-seg-btn ' + (_st.staffingMode === 'restaff' ? 'is-active' : '') + '" data-ags-staff="restaff">Auto-assign</button>' +
              '</div>' +
            '</div>' +
            '<div class="ags-setting">' +
              '<div class="ags-setting-copy"><span class="ags-setting-lbl">Day order</span><span class="ags-setting-hint">Whether Saturday is a teaching day.</span></div>' +
              '<div class="ags-seg">' +
                '<button type="button" class="ags-seg-btn ' + (_st.saturdayMode === 'Mode 1' ? 'is-active' : '') + '" data-ags-sat="Mode 1">Mon\u2013Fri</button>' +
                '<button type="button" class="ags-seg-btn ' + (_st.saturdayMode === 'Mode 2' ? 'is-active' : '') + '" data-ags-sat="Mode 2">Mon\u2013Sat</button>' +
              '</div>' +
            '</div>' +
            '<div class="ags-setting">' +
              '<div class="ags-setting-copy"><span class="ags-setting-lbl">Time budget</span><span class="ags-setting-hint">Longer searches can find better options.</span></div>' +
              '<div class="ags-seg">' +
                [
                  { k: 'auto', l: 'Auto' },
                  { k: '1m', l: '1 min' },
                  { k: '3m', l: '3 min' },
                  { k: '5m', l: '5 min' }
                ].map(function (b) {
                  return '<button type="button" class="ags-seg-btn ' + (_st.timeBudget === b.k ? 'is-active' : '') + '" data-ags-budget="' + b.k + '">' + b.l + '</button>';
                }).join('') +
              '</div>' +
            '</div>' +
          '</div>' +
          '</div>' +
        '</div>' +

        rulesCardHtml +
      '</div>' +

      '<div class="ags-setup-rail">' +
        renderPreFlightRail() +
        renderPendingChoiceCard() +
      '</div>' +
    '</div>';
  }

  // ── Rule Book Sub-View (Redesigned Master-Detail Workbench) ──────────────────
  function renderRuleBook() {
    var allEntries = fullRuleEntries();
    var allSelectable = allEntries.filter(function (r) { return !r.locked; });
    var onSelectableCount = allSelectable.filter(function (r) { return _st.selectedConditions.indexOf(r.id) !== -1; }).length;
    var coreCount = allEntries.filter(function (r) { return r.bucket !== 'engine' && r.locked; }).length;
    var engineCount = allEntries.filter(function (r) { return r.bucket === 'engine'; }).length;

    var bucketItems = ruleBookBucketCounts(_st.ruleBookCat).items;
    var q = (_st.ruleBookSearch || '').trim().toLowerCase();
    var filtered = bucketItems.filter(function (r) {
      if (_st.ruleBookFilter === 'core' && !r.isCore) return false;
      if (!q) return true;
      var hay = (r.id + ' ' + (r.name || '') + ' ' + (r.summary || '') + ' ' + (r.details || '') + ' ' + (r.categoryLabel || '')).toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    var selectedIdx = filtered.findIndex(function (r) { return r.id === _st.ruleBookSelectedId; });
    var selectedRule = (selectedIdx >= 0 ? filtered[selectedIdx] : filtered[0]) || allEntries[0] || null;
    if (selectedRule) {
      _st.ruleBookSelectedId = selectedRule.id;
      if (selectedIdx < 0) selectedIdx = filtered.indexOf(selectedRule);
    }

    var lvlClass = function (lvl) {
      var l = String(lvl || 'Hard').toLowerCase();
      if (l === 'warning') return 'is-warn';
      if (l === 'preference') return 'is-pref';
      return 'is-hard';
    };

    var whenLabel = function (w) {
      var k = String(w || 'both').toLowerCase();
      if (k === 'assign') return 'Setup & Teacher Assignment';
      if (k === 'run' || k === 'place') return 'Timetable Generation';
      return 'Setup & Engine Run';
    };

    var prevRule = (selectedIdx > 0) ? filtered[selectedIdx - 1] : null;
    var nextRule = (selectedIdx >= 0 && selectedIdx + 1 < filtered.length) ? filtered[selectedIdx + 1] : null;
    var selectedIsOn = selectedRule ? (selectedRule.locked || _st.selectedConditions.indexOf(selectedRule.id) !== -1) : false;
    var summaryText = selectedRule ? String(selectedRule.summary || '') : '';
    var detailText = selectedRule ? String(selectedRule.details || selectedRule.summary || '') : '';
    var hasDistinctSummary = summaryText && detailText && summaryText.trim() !== detailText.trim();

    var inspectorHtml = selectedRule
      ? '<div class="ags-rb-inspector">' +
          '<div class="ags-rb-insp-hero">' +
            '<div class="ags-rb-insp-top">' +
              '<div class="ags-rb-insp-badges">' +
                '<span class="ags-rb-insp-id">' + esc(selectedRule.id) + '</span>' +
                (selectedRule.categoryLabel
                  ? '<span class="ags-rb-insp-cat">' + esc(selectedRule.categoryLabel) + '</span>'
                  : '') +
                '<span class="ags-lvl-tag ' + lvlClass(selectedRule.level) + '">' + esc(selectedRule.level || 'Hard') + '</span>' +
              '</div>' +
              (filtered.length > 1
                ? '<div class="ags-rb-insp-pager">' +
                    '<button type="button" class="ags-rb-nav-btn" ' + (prevRule ? 'data-ags-rb-jump="' + esc(prevRule.id) + '" title="Previous rule (' + esc(prevRule.id) + ')"' : 'disabled') + '><re-icon icon="chevron-left" size="14"></re-icon></button>' +
                    '<span class="ags-rb-nav-cnt ags-num">' + esc(selectedIdx + 1) + ' / ' + esc(filtered.length) + '</span>' +
                    '<button type="button" class="ags-rb-nav-btn" ' + (nextRule ? 'data-ags-rb-jump="' + esc(nextRule.id) + '" title="Next rule (' + esc(nextRule.id) + ')"' : 'disabled') + '><re-icon icon="chevron-right" size="14"></re-icon></button>' +
                  '</div>'
                : '') +
            '</div>' +
            '<h3 class="ags-rb-insp-title">' + esc(selectedRule.name || selectedRule.id) + '</h3>' +
            (hasDistinctSummary
              ? '<p class="ags-rb-insp-summary">' + esc(summaryText) + '</p>'
              : '') +
            '<div class="ags-rb-insp-status">' +
              (selectedRule.locked
                ? '<span class="ags-rb-insp-lockpill"><re-icon icon="lock" size="13"></re-icon> Always active \u00B7 ' + esc(selectedRule.enforcement || 'Core engine check') + '</span>'
                : '<label class="ags-rb-insp-toggle">' +
                    '<span class="ags-switch">' +
                      '<input type="checkbox" class="ags-cond-cb" value="' + esc(selectedRule.id) + '" ' + (selectedIsOn ? 'checked' : '') + '>' +
                      '<span class="ags-switch-track"></span>' +
                    '</span>' +
                    '<span class="ags-rb-insp-toggle-lbl">' + (selectedIsOn ? 'Active for this AutoGen run' : 'Turned off for this run') + '</span>' +
                  '</label>') +
            '</div>' +
          '</div>' +
          '<div class="ags-rb-insp-content">' +
            '<div class="ags-rb-insp-section">' +
              '<div class="ags-rb-insp-lbl">How this rule works</div>' +
              '<p class="ags-rb-insp-body">' + esc(detailText) + '</p>' +
            '</div>' +
            (selectedRule.example
              ? '<div class="ags-rb-insp-ex">' +
                  '<div class="ags-rb-insp-ex-lbl"><re-icon icon="sparkles" size="13"></re-icon> Real Example</div>' +
                  '<div class="ags-rb-insp-ex-txt">' + esc(selectedRule.example) + '</div>' +
                '</div>'
              : '') +
            '<div class="ags-rb-insp-meta">' +
              '<div class="ags-rb-meta-tile">' +
                '<span class="ags-rb-meta-k">Category</span>' +
                '<span class="ags-rb-meta-v">' + esc(selectedRule.categoryLabel || selectedRule.section || 'General') + '</span>' +
              '</div>' +
              '<div class="ags-rb-meta-tile">' +
                '<span class="ags-rb-meta-k">Severity</span>' +
                '<span class="ags-rb-meta-v">' + esc(selectedRule.level || 'Hard') + '</span>' +
              '</div>' +
              '<div class="ags-rb-meta-tile">' +
                '<span class="ags-rb-meta-k">Enforcement</span>' +
                '<span class="ags-rb-meta-v">' + esc(selectedRule.enforcement || whenLabel(selectedRule.when)) + '</span>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>'
      : '<div class="ags-rb-inspector"><div class="ags-rb-insp-content"><p class="ags-rb-insp-body">Select a rule from the list to inspect full explanation, examples, and enforcement details.</p></div></div>';

    return '<div class="ags-rb-hd">' +
        '<div>' +
          '<h2 class="ags-rb-title">Rule book</h2>' +
          '<p class="ags-rb-sub ags-num">' + esc(onSelectableCount) + ' of ' + esc(allSelectable.length) + ' optional rules on. ' + esc(coreCount) + ' core rules and ' + esc(engineCount) + ' engine checks are always on.</p>' +
        '</div>' +
        '<div class="ags-rb-tools">' +
          '<div class="ags-search-pill">' +
            '<re-icon icon="search" size="14"></re-icon>' +
            '<input type="search" id="ags-rb-search" value="' + esc(_st.ruleBookSearch) + '" placeholder="Search rule or ID, e.g. lunch">' +
          '</div>' +
          '<button type="button" class="ags-pill ' + (_st.ruleBookFilter === 'all' ? 'ags-pill-green-out' : 'ags-pill-out') + ' ags-pill-sm" data-ags-rb-filter="all">All rules</button>' +
          '<button type="button" class="ags-pill ' + (_st.ruleBookFilter === 'core' ? 'ags-pill-green-out' : 'ags-pill-out') + ' ags-pill-sm" data-ags-rb-filter="core">Core only</button>' +
          '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-close-rulebook-btn">Done</button>' +
        '</div>' +
      '</div>' +
      '<div class="ags-rb-cats" role="tablist" aria-label="Rule categories">' +
        RULE_CATS.map(function (cat) {
          var cnt = ruleBookBucketCounts(cat.key);
          return '<button type="button" role="tab" aria-selected="' + (_st.ruleBookCat === cat.key ? 'true' : 'false') + '" class="ags-rb-cat-btn ' + (_st.ruleBookCat === cat.key ? 'is-active' : '') + '" data-ags-rb-cat="' + esc(cat.key) + '">' +
            '<span>' + esc(cat.label) + '</span>' +
            '<span class="ags-rb-cat-cnt ags-num">' + esc(cnt.on) + '/' + esc(cnt.total) + '</span>' +
          '</button>';
        }).join('') +
      '</div>' +
      '<div class="ags-rb-grid">' +
        '<div class="ags-rb-table-card" id="ags-rb-list">' +
          (filtered.length
            ? filtered.map(function (r) {
                var isSel = selectedRule && selectedRule.id === r.id;
                var checked = r.locked || _st.selectedConditions.indexOf(r.id) !== -1;
                var rowTitle = r.name && r.name !== r.id ? r.name : (r.summary || r.id);
                var rowSummary = (r.summary && r.summary !== rowTitle) ? r.summary : '';
                return '<div class="ags-rb-row ' + (isSel ? 'is-selected' : '') + '" data-ags-rb-row="' + esc(r.id) + '" tabindex="0">' +
                  (r.locked
                    ? '<span class="ags-rb-lock" title="Always on"><re-icon icon="lock" size="15"></re-icon></span>'
                    : '<label class="ags-switch" aria-label="Toggle ' + esc(r.id) + '">' +
                        '<input type="checkbox" class="ags-cond-cb" value="' + esc(r.id) + '" ' + (checked ? 'checked' : '') + '>' +
                        '<span class="ags-switch-track"></span>' +
                      '</label>') +
                  '<span class="ags-rb-id">' + esc(r.id) + '</span>' +
                  '<div class="ags-rb-row-copy">' +
                    '<span class="ags-rb-name">' + esc(rowTitle) + '</span>' +
                    (rowSummary ? '<span class="ags-rb-row-sum">' + esc(rowSummary) + '</span>' : '') +
                  '</div>' +
                  '<span class="ags-lvl-tag ' + lvlClass(r.level) + '">' + esc(r.level || 'Hard') + '</span>' +
                '</div>';
              }).join('')
            : '<div style="padding:36px 24px;text-align:center;color:#6b7280;font-size:13px;">No rules match that filter.</div>') +
        '</div>' +
        inspectorHtml +
      '</div>';
  }

  // ── Step 2: Generate (2 · Generate.png) ────────────────────────────────────────
  function renderGenerateStep() {
    var run = _st.run || {};
    var tel = run.telemetry || {};
    var status = String(run.status || 'queued');
    var phase = String(tel.phase || status);
    var totalTarget = Number(tel.totalTarget || 0);
    var totalPlaced = Number(tel.totalPlaced || 0);
    var iter = Number(tel.iteration || run.attempts || 0);
    var defaultMaxAttempts = (run.timeBudget === '5m' || run.timeBudget === 'auto')
      ? 200
      : (run.timeBudget === '3m' ? 120 : (run.timeBudget === '1m' ? 45 : 12));
    var maxAttempts = Number(tel.maxAttempts || 0) || defaultMaxAttempts;
    var hardViol = Number(tel.hardViolations || 0);
    var prefScore = Number(tel.prefScore || run.bestScore || 0);
    var bestIter = Number(tel.bestIteration || (iter > 0 ? Math.min(iter, maxAttempts) : 0));
    var hasOptions = Array.isArray(run.classResults) && run.classResults.length > 0;
    var isFailed = status === 'failed';
    var isActive = !isTerminalStatus(status);

    var budgetLabel = (run.timeBudget && run.timeBudget !== 'auto') ? (run.timeBudget === '1m' ? '01:00' : (run.timeBudget === '3m' ? '03:00' : '05:00')) : '05:00 max';
    var classNamesText = (run.classResults && run.classResults.length)
      ? run.classResults.map(function (c) { return c.className || c.classId; }).join(', ')
      : selectedScopeClasses().map(function (c) { return c.name || c.code; }).join(', ');

    var heroTitle = isFailed
      ? 'The engine stopped before finishing'
      : (isActive ? (_st.stopPending ? 'Stopping early\u2026' : 'Building two options per class')
        : (status === 'partial' ? 'Options ready with gaps' : 'Two options are ready'));
    var statusLabel = status.charAt(0).toUpperCase() + status.slice(1);
    var badgeCls = isFailed ? 'ags-badge-danger' : (status === 'partial' ? 'ags-badge-warn' : 'ags-badge-dark');

    var segTotal = Math.min(maxAttempts, 12);
    var filledSegs = maxAttempts > 0 ? Math.round((Math.min(iter, maxAttempts) / maxAttempts) * segTotal) : 0;
    var bestSeg = (bestIter > 0 && maxAttempts > 0)
      ? Math.max(1, Math.min(segTotal, Math.round((Math.min(bestIter, maxAttempts) / maxAttempts) * segTotal)))
      : 0;
    var attemptSegs = '';
    for (var i = 1; i <= segTotal; i++) {
      var segCls = 'ags-attempt-seg';
      if (i === bestSeg && !isActive && bestIter > 0) segCls += ' is-best';
      else if (i <= filledSegs) segCls += ' is-done';
      else if (isActive && i === filledSegs + 1) segCls += ' is-now';
      attemptSegs += '<span class="' + segCls + '"></span>';
    }

    var visualTotal = 200;
    var visualPlaced = totalTarget > 0
      ? Math.round((Math.min(totalPlaced, totalTarget) / totalTarget) * visualTotal)
      : 0;
    var unplacedCount = Math.max(0, totalTarget - totalPlaced);
    var placedPct = totalTarget > 0 ? Math.min(100, Math.round((Math.min(totalPlaced, totalTarget) / totalTarget) * 100)) : 0;
    var squaresHtml = '';
    for (var sIdx = 0; sIdx < visualTotal; sIdx++) {
      var sqCls = 'ags-psq';
      if (sIdx < visualPlaced) sqCls += ' is-placed';
      else if (!isActive && unplacedCount > 0) sqCls += ' is-gap';
      squaresHtml += '<span class="' + sqCls + '"></span>';
    }

    var pipeIdx = STAGE_MAP[phase] !== undefined ? STAGE_MAP[phase] : 2;
    var recentEvents = Array.isArray(tel.recentEvents) ? tel.recentEvents.slice().reverse() : [];
    var rulesOnCount = (Array.isArray(run.conditions) ? run.conditions.length : (_st.selectedConditions.length + LOCKED_DEFAULTS.length));
    var notifs = run.notifications || {};
    var inAppText = (notifs.inApp && notifs.inApp.status) ? (String(notifs.inApp.status).charAt(0).toUpperCase() + String(notifs.inApp.status).slice(1)) : 'Pending';
    var emailText = (notifs.email && notifs.email.status) ? (String(notifs.email.status).charAt(0).toUpperCase() + String(notifs.email.status).slice(1)) : 'Pending';

    var failedBanner = isFailed
      ? '<div style="margin-bottom:4px;">' + renderEdgeCard({
          badge: 'Run failed',
          badgeCls: 'ags-badge-danger',
          title: 'The engine stopped before finishing',
          body: 'No draft was changed. Your set up is kept, so you can run it again as it is.',
          actions: [
            '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-run-again-btn">Run again</button>',
            '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-copy-track-btn">' + (_st.copiedTrackId === (run.trackId || _st.runId) ? 'Copied' : 'Copy Track ID') + '</button>'
          ]
        }) + '</div>'
      : '';

    return failedBanner +
      '<div class="ags-gen-hero">' +
        '<div class="ags-gen-top">' +
          '<div>' +
            '<h2 class="ags-gen-title">' + esc(heroTitle) + ' <span class="ags-badge ' + badgeCls + '">' + esc(statusLabel) + '</span></h2>' +
            '<p class="ags-gen-sub">' + esc(run.trackId || _st.runId) + (classNamesText ? ' \u00B7 ' + esc(classNamesText) : '') + ' \u00B7 ' + (run.strategy === 'fix' ? 'Repair' : 'Rebuild') + ' \u00B7 ' + (run.staffingMode === 'restaff' ? 'Auto-assign staff' : 'Keep assigned staff') + '</p>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            (isActive
              ? '<button type="button" class="ags-pill ags-pill-ghost-dark ags-pill-sm" id="ags-stop-run-btn" ' + (_st.stopPending ? 'disabled' : '') + '>' + (_st.stopPending ? 'Stopping\u2026' : 'Stop early &amp; keep best') + '</button>'
              : '<button type="button" class="ags-pill ags-pill-ghost-dark ags-pill-sm" id="ags-run-again-btn">Run again</button>') +
            (hasOptions && !isFailed
              ? '<button type="button" class="ags-pill ags-pill-mint ags-pill-sm" data-ags-nav="choose">Compare options \u2192</button>'
              : '') +
          '</div>' +
        '</div>' +
        '<div class="ags-attempt-meta">' +
          '<span>Attempt ' + esc(Math.min(iter, maxAttempts)) + ' of ' + maxAttempts + '</span>' +
          '<span>' + esc(formatDurationMs(tel.elapsedMs)) + ' of ' + esc(budgetLabel) + '</span>' +
        '</div>' +
        '<div class="ags-attempt-segs">' + attemptSegs + '</div>' +
        '<div class="ags-gen-kpis">' +
          '<div class="ags-gen-kpi ags-gen-kpi-main">' +
            '<div class="ags-gen-kpi-lbl">Placement progress</div>' +
            '<div class="ags-gen-count-line">' +
              '<span class="ags-gen-big ags-num">' + esc(totalPlaced) + '</span>' +
              '<span class="ags-gen-of ags-num">of ' + esc(totalTarget || '—') + ' periods placed</span>' +
            '</div>' +
            '<div class="ags-gen-bar" role="progressbar" aria-label="Periods placed" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + placedPct + '"><span class="ags-gen-bar-fill" style="width:' + placedPct + '%;"></span></div>' +
          '</div>' +
          '<div class="ags-gen-kpi"><div class="ags-gen-kpi-lbl">Rule gaps</div><div class="ags-gen-kpi-val ags-num">' + esc(hardViol) + '</div></div>' +
          '<div class="ags-gen-kpi"><div class="ags-gen-kpi-lbl">Preference score</div><div class="ags-gen-kpi-val ags-num">' + esc(prefScore) + '</div></div>' +
          '<div class="ags-gen-kpi"><div class="ags-gen-kpi-lbl">Best attempt so far</div><div class="ags-gen-kpi-val is-sm ags-num">Attempt ' + esc(bestIter || 1) + ' \u00B7 ' + esc(hardViol) + ' gaps' + (tel.bestUnplacedPeriods != null ? (' \u00B7 ' + esc(tel.bestUnplacedPeriods) + ' unplaced') : '') + ' \u00B7 score ' + esc(prefScore) + '</div></div>' +
        '</div>' +
      '</div>' +

      '<div class="ags-gen-foot">' +
        '<div class="ags-card">' +
          '<div class="ags-card-hd" style="margin-bottom:12px;"><h3 class="ags-card-title">What the engine is doing</h3></div>' +
          '<div class="ags-pipeline">' +
            PIPELINE_STAGES.map(function (stLabel, idx) {
              var pCls = 'ags-pipe-step';
              if (idx < pipeIdx || (!isActive && !isFailed && idx <= pipeIdx)) pCls += ' is-done';
              else if (idx === pipeIdx) pCls += ' is-now';
              return '<div class="' + pCls + '">' + esc(stLabel) + '</div>';
            }).join('') +
          '</div>' +
          '<div class="ags-log-list" aria-live="polite">' +
            (recentEvents.length
              ? recentEvents.map(function (ev, idx) {
                  var tagText = /PER-|WARN|NOTE/i.test(String(ev.msg || '')) ? 'Note' : (ev.phase === 'placing' ? 'Placed' : 'Engine');
                  var tagCls = tagText === 'Note' ? 'ags-badge-warn' : 'ags-badge-ok';
                  var ts = formatDurationMs(ev.elapsedMs != null ? ev.elapsedMs : Math.max(1000, (recentEvents.length - idx) * 4000));
                  return '<div class="ags-log-row">' +
                    '<span class="ags-log-time">' + esc(ts) + '</span>' +
                    '<span class="ags-badge ' + tagCls + '">' + esc(tagText) + '</span>' +
                    '<span>' + esc(ev.msg || '') + '</span>' +
                  '</div>';
                }).join('')
              : '<div style="font-size:12.5px;color:#6b7280;">Waiting for solver worker events\u2026</div>') +
          '</div>' +
        '</div>' +

        '<div class="ags-gen-side">' +
        '<div class="ags-card ags-gen-map">' +
          '<h3 class="ags-card-title">Placement map</h3>' +
          '<p class="ags-card-sub" style="margin-bottom:12px;">Every square is one period in the latest attempt.</p>' +
          '<div class="ags-period-squares">' + squaresHtml + '</div>' +
          '<div class="ags-gen-legend">Dark squares are placed. Amber is still unplaced.</div>' +
        '</div>' +
        '<div class="ags-card">' +
          '<h3 class="ags-card-title">You can leave this tab</h3>' +
          '<p class="ags-card-sub" style="margin-top:6px;">The run continues on the server. You get an in-app notification and an email when it finishes.</p>' +
          '<div class="ags-kv-list">' +
            '<div class="ags-kv-row"><span>Rules on</span><b class="ags-num">' + esc(rulesOnCount) + '</b></div>' +
            '<div class="ags-kv-row"><span>Saturday</span><b>' + (run.saturdayMode === 'Mode 2' ? 'Separate Saturday' : 'Mon\u2013Fri') + '</b></div>' +
            '<div class="ags-kv-row"><span>In-app alert</span><b>' + esc(inAppText) + '</b></div>' +
            '<div class="ags-kv-row"><span>Email</span><b>' + esc(emailText) + '</b></div>' +
          '</div>' +
          '<button type="button" class="ags-link-green" data-ags-view="runs">See all runs \u2192</button>' +
        '</div>' +
        '</div>' +
      '</div>';
  }

  // ── Step 3: Choose (3 · Choose.png) ────────────────────────────────────────────
  function buildSlotSignature(slot) {
    if (!slot) return '';
    return [lookupSubjectCode(slot), slot.teacherId || '', slot.hallId || slot.roomId || '', slot.span || 1].join('|');
  }

  function renderRichWeekGrid(classObj, opt1, opt2, modeKey) {
    var activeOpt = modeKey === '2' ? opt2 : opt1;
    var compareOpt = modeKey === '2' ? opt1 : opt2;
    var slots = (activeOpt && Array.isArray(activeOpt.grid)) ? activeOpt.grid : [];
    var otherSlots = (compareOpt && Array.isArray(compareOpt.grid)) ? compareOpt.grid : [];
    var isDiffMode = modeKey === 'diff';

    var days = (_st.saturdayMode === 'Mode 2' || slots.some(function (s) { return s && s.day === 'Saturday'; }))
      ? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
      : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

    var schedule = resolveTimingSchedule(classObj);
    var colSeq = schedule.cols;
    var periodCols = colSeq.filter(function (c) { return !c.brk && c.p; });
    var clsNameLabel = (classObj && (classObj.name || classObj.className || classObj.code)) || '';

    var colorMap = {};
    var thIdx = 0;
    var lbIdx = 0;
    function cellTone(slot) {
      if (slot.pinned && !slot.isLab && Number(slot.span || 1) < 3) return 'ags-cell-pin';
      var code = lookupSubjectCode(slot);
      if (/^(LIB|MEN)$/i.test(code)) return 'ags-cell-neutral';
      var isLab = Boolean(slot.isLab || Number(slot.span || 1) >= 3);
      if (colorMap[code]) return colorMap[code];
      colorMap[code] = isLab
        ? LAB_COLORS[(lbIdx++) % LAB_COLORS.length]
        : THEORY_COLORS[(thIdx++) % THEORY_COLORS.length];
      return colorMap[code];
    }

    var headHtml = '<tr><th class="ags-week-day"><div class="ags-mx-day-hd"><span>Day / Time</span></div></th>' + periodCols.map(function (c) {
      return '<th>Period ' + c.p + '<small>' + esc(c.range) + '</small></th>';
    }).join('') + '</tr>';

    var bodyHtml = days.map(function (full) {
      var daySlots = slots.filter(function (s) { return s && s.day === full; });
      var cmpDaySlots = otherSlots.filter(function (s) { return s && s.day === full; });
      var tds = '<td class="ags-week-day">' +
        '<div class="ags-mx-day-name">' + esc(full) + '</div>' +
        (clsNameLabel ? '<div class="ags-mx-day-cls">' + esc(clsNameLabel) + '</div>' : '') +
      '</td>';

      for (var i = 0; i < periodCols.length; i++) {
        var col = periodCols[i];
        var p = col.p;
        var found = daySlots.find(function (s) { return Number(s.period) === p; });
        if (found) {
          var span = Math.max(1, Number(found.span || 1));
          var colSpanCount = Math.min(span, periodCols.length - i);
          var endCol = periodCols[i + colSpanCount - 1] || col;
          i += colSpanCount - 1;

          var tone = cellTone(found);
          var subjText = lookupSubjectDisplay(found);
          var tName = lookupTeacherName(found);
          var rName = lookupRoomLabel(found);
          var isCombined = Boolean(found.combinedGroupId || (Array.isArray(found.combinedWith) && found.combinedWith.length));
          var roomMeta = (isCombined ? '<span class="ags-mx-comb">C \u00B7 </span>' : '') + esc(rName || (found.pinned ? 'Pinned' : '\u2014'));

          var diffCls = '';
          var diffState = '';
          if (isDiffMode) {
            var cmpSlot = cmpDaySlots.find(function (s) { return Number(s.period) === p; });
            var isSame = buildSlotSignature(found) === buildSlotSignature(cmpSlot);
            diffCls = isSame ? ' is-same' : ' is-diff';
            diffState = isSame ? 'same' : 'diff';
          }
          var startPart = String(col.range || '').split(/\s*[–-]\s*/)[0] || '';
          var endParts = String(endCol.range || '').split(/\s*[–-]\s*/);
          var endPart = endParts.length > 1 ? endParts[1] : (endParts[0] || '');
          var agClock = (startPart && endPart) ? (startPart + ' \u2013 ' + endPart) : (col.range || '');
          var optLabel = modeKey === '2' ? 'AutoGen \u00B7 Option 2' : (modeKey === '1' ? 'AutoGen \u00B7 Option 1' : 'AutoGen Candidate');
          var fullSubjName = found.subjectName && String(found.subjectName) !== String(subjText) ? String(found.subjectName) : '';
          var titleText = subjText + (fullSubjName ? ' (' + fullSubjName + ')' : '') + (tName ? ' \u2014 ' + tName : '') + (rName ? ' \u00B7 ' + rName : '');
          tds += '<td colspan="' + colSpanCount + '">' +
            '<div class="ags-week-cell ' + tone + diffCls + '" title="' + esc(titleText) + '">' +
              '<div class="ags-week-code">' + esc(subjText) + '</div>' +
              '<div class="ags-week-teacher">' + esc(tName || '\u2014') + '</div>' +
              '<div class="ags-week-meta">' + roomMeta + '</div>' +
            '</div>' +
          '</td>';
        } else {
          tds += '<td><div class="ags-week-cell is-empty">\u2014</div></td>';
        }
      }
      return '<tr>' + tds + '</tr>';
    }).join('');

    var breakSummary = colSeq.filter(function (c) { return c.brk; }).map(function (b) {
      return esc(b.brk + ' ' + b.range);
    }).join(' \u00B7 ');

    return '<div class="ags-week-scroll"><table class="ags-week-tbl"><thead>' + headHtml + '</thead><tbody>' + bodyHtml + '</tbody></table></div>' +
      (breakSummary ? '<div class="ags-week-brk-note" style="font-size:11px;color:#6b7280;margin-top:6px;">Breaks: ' + breakSummary + '</div>' : '');
  }

  function renderMiniGrid(gridSlots, classObj) {
    var slots = Array.isArray(gridSlots) ? gridSlots : [];
    return renderRichWeekGrid(classObj || null, { grid: slots }, null, '1');
  }

  // ── Clash Center: one panel for verification progress, results, errors and fixes ──
  function clashResource(c) {
    var md = getMasterData();
    var isHall = c.type === 'hall' || c.ruleId === 'HALL-2';
    var name;
    if (isHall) {
      name = c.hallName || ((md.rooms || []).find(function (r) { return String(r._id || r.id) === String(c.hallId || ''); }) || {}).hallNo || 'Classroom';
    } else {
      name = c.teacherName || ((md.teachers || []).find(function (t) { return String(t._id || t.id) === String(c.teacherId || ''); }) || {}).fullName || 'Teacher';
    }
    return { isHall: isHall, name: name };
  }

  function revealClashCenter() {
    try {
      var el = document.getElementById('ags-clash-center');
      if (!el || typeof el.scrollIntoView !== 'function') return;
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    } catch (_) { /* scrolling is a nicety, never fatal */ }
  }

  function renderClashCenter() {
    var rts = _st.runTabState;
    var val = _st.validationResult;
    if (!rts && !val) return '';
    if (rts && rts.status === 'running') return '';

    var anchor = ' id="ags-clash-center"';
    var pa = (rts && rts.postAudit) || { nearbyIssues: [], p1Issues: [], doubleCapIssues: [], totalPostIssues: 0 };
    var postTotal = Number(pa.totalPostIssues || 0);

    var head = function (badgeCls, badgeText, title, sub) {
      return '<div class="ags-clash-hd"><span class="ags-badge ' + badgeCls + '">' + esc(badgeText) + '</span>' +
        '<h3 class="ags-clash-title">' + esc(title) + '</h3>' +
        '<p class="ags-clash-sub">' + esc(sub) + '</p></div>';
    };
    var tile = function (label, count, tone) {
      return '<div class="ags-clash-tile is-' + tone + '"><div class="ags-clash-tile-val ags-num">' + esc(count) + '</div><div class="ags-clash-tile-lbl">' + esc(label) + '</div></div>';
    };
    var retryBtn = '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-clash-retry-btn">Re-check</button>';

    // Verification could not complete: say so instead of showing nothing.
    if (!val) {
      if (!(rts && rts.error)) return '';
      return '<section class="ags-clash is-error"' + anchor + ' aria-live="polite">' +
        head('ags-badge-danger', 'Check failed', 'We could not finish the clash check', rts.error) +
        '<div class="ags-clash-actions">' +
          '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-clash-retry-btn">Try again</button>' +
          '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-dismiss-val-btn">Dismiss</button>' +
        '</div>' +
      '</section>';
    }

    var mixed = Array.isArray(val.mixedClashes) ? val.mixedClashes : [];
    var ext = Array.isArray(val.externalClashes) ? val.externalClashes : [];
    var wsClashes = Array.isArray(val.workspaceClashes) ? val.workspaceClashes : [];
    var total = mixed.length + ext.length + wsClashes.length;
    var teacherCnt = mixed.filter(function (m) { return m.type === 'teacher' || m.ruleId === 'STF-4'; }).length;
    var roomCnt = mixed.length - teacherCnt;
    var extTeacher = ext.filter(function (m) { return m.type === 'teacher' || m.ruleId === 'STF-4'; }).length;
    var extRoom = ext.length - extTeacher;
    var wsHardCnt = wsClashes.filter(function (c) { return c.severity === 'hard'; }).length;

    var tilesHtml = '<div class="ags-clash-tiles">' +
      tile('Teacher clashes', teacherCnt + extTeacher, (teacherCnt + extTeacher) ? 'bad' : 'ok') +
      tile('Room clashes', roomCnt + extRoom, (roomCnt + extRoom) ? 'bad' : 'ok') +
      tile('Against Production', ext.length, ext.length ? 'bad' : 'ok') +
      (wsClashes.length > 0 ? tile('Other & Rule checks', wsClashes.length, wsHardCnt ? 'bad' : 'warn') : '') +
      tile('Post-AutoGen notes', postTotal, postTotal ? 'warn' : 'ok') +
    '</div>';

    var notesHtml = '';
    if (postTotal > 0) {
      var noteRows = [];
      (pa.nearbyIssues || []).forEach(function (n) {
        noteRows.push((n.className || 'Class') + ' \u00B7 ' + (n.day || '') + ': ' + (n.subject || 'Subject') + ' repeats in P' + n.p1 + ' and P' + n.p2);
      });
      (pa.p1Issues || []).forEach(function (n) {
        noteRows.push((n.className || 'Class') + ' \u00B7 ' + (n.day || '') + ': ' + (n.teacher || 'Teacher') + ' takes P1 more than once');
      });
      (pa.doubleCapIssues || []).forEach(function (n) {
        noteRows.push((n.className || 'Class') + ' \u00B7 ' + (n.day || '') + ': ' + n.count + ' doubles (max 2 per day)');
      });
      notesHtml = '<details class="ags-clash-notes"><summary>Post-AutoGen notes (' + esc(postTotal) + ')</summary>' +
        '<ul>' + noteRows.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul></details>';
    }

    // All clear.
    if (total === 0) {
      return '<section class="ags-clash is-clear"' + anchor + ' aria-live="polite">' +
        head('ags-badge-ok', 'All clear', 'No clashes found', 'No teacher or classroom overlaps across your selected options, and none against Production.') +
        tilesHtml + notesHtml +
        '<div class="ags-clash-actions">' + retryBtn +
          '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-dismiss-val-btn">Hide</button>' +
        '</div>' +
      '</section>';
    }

    // Clashes found.
    var plan = _st.clashPlan;
    var planList = (plan && Array.isArray(plan.resolutions)) ? plan.resolutions : [];
    var isRunTabRunning = false;

    var rowHtml = function (idx, ruleLabel, when, detail, fixHtml, sideHtml, extra) {
      return '<div class="ags-clash-row' + (extra ? ' ' + extra : '') + '">' +
        '<span class="ags-clash-num ags-num">' + idx + '</span>' +
        '<div class="ags-clash-main">' +
          '<div class="ags-clash-line"><strong>' + esc(ruleLabel) + '</strong>' + (when ? '<span class="ags-clash-when">' + esc(when) + '</span>' : '') + '</div>' +
          '<div class="ags-clash-detail">' + esc(detail) + '</div>' + (fixHtml || '') +
        '</div>' +
        '<div class="ags-clash-side">' + sideHtml + '</div>' +
      '</div>';
    };

    var mixedRows = planList.length
      ? planList.map(function (resItem, idx) {
          var m = resItem.clash || {};
          var r = clashResource(m);
          var detail = m.reason || ((r.isHall ? ('Room ' + r.name) : r.name) + ' overlaps on ' + (m.day || ''));
          var proceedBtn = resItem.resolved
            ? '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm ags-proceed-clash-btn" data-clash-key="' + esc(m.key || '') + '" data-clash-idx="' + idx + '" ' + (_st.clashApplyLoading ? 'disabled' : '') + '>Proceed</button>'
            : '<span class="ags-badge ags-badge-danger">' + esc(resItem.label || 'Manual edit') + '</span>';
          var fix = '<div class="ags-clash-fix ' + (resItem.resolved ? 'is-ok' : 'is-bad') + '">\u21B3 ' + esc(resItem.summary || '') + '</div>';
          return rowHtml(idx + 1, (m.ruleId || (r.isHall ? 'HALL-2' : 'STF-4')) + ' \u00B7 ' + (r.isHall ? ('Room ' + r.name) : r.name), (m.day || '') + ' \u00B7 P' + (m.periodA || ''), detail, fix, proceedBtn, '');
        })
      : mixed.map(function (m, idx) {
          var r = clashResource(m);
          var detail = m.reason
            ? m.reason
            : ((r.isHall ? ('Room ' + r.name) : r.name) + ' is double-booked on ' + (m.day || '') + ' (' + (m.classA || 'Class A') + ' P' + (m.periodA || '') + (m.subjectA ? (' \u00B7 ' + m.subjectA) : '') + ', Opt ' + Number(m.optionA || 1) + ' vs ' + (m.classB || 'Class B') + ' P' + (m.periodB || '') + (m.subjectB ? (' \u00B7 ' + m.subjectB) : '') + ', Opt ' + Number(m.optionB || 1) + ').');
          return rowHtml(idx + 1, (m.ruleId || (r.isHall ? 'HALL-2' : 'STF-4')) + ' \u00B7 ' + (r.isHall ? ('Room ' + r.name) : r.name), (m.day || '') + ' \u00B7 P' + (m.periodA || ''), detail, '',
            '<span class="ags-badge ags-badge-neutral">' + esc((m.classA || '') + ' & ' + (m.classB || '')) + '</span>', '');
        });

    var extRows = ext.map(function (c, idx) {
      var r = clashResource(c);
      var pTxt = c.period ? ' P' + c.period : '';
      var detail = (r.isHall ? ('Room ' + r.name) : r.name) + ' in ' + (c.className || 'this class') + ' clashes with Production on ' + (c.day || '') + pTxt +
        (c.externalClass ? (' (' + c.externalClass + ')') : '') + '.';
      return rowHtml(mixed.length + idx + 1, (c.ruleId || (r.isHall ? 'HALL-2' : 'STF-4')) + ' \u00B7 ' + (r.isHall ? ('Room ' + r.name) : r.name),
        (c.day || '') + (c.period ? ' \u00B7 P' + c.period : ''), detail, '',
        '<span class="ags-badge ags-badge-danger">' + esc(c.source || 'Production') + '</span>', 'is-prod');
    });

    var wsRows = wsClashes.map(function (c, idx) {
      var pTxt = c.period ? (' \u00B7 P' + c.period) : '';
      var sevLbl = String(c.severity || 'warning').toUpperCase();
      var badgeCls = c.severity === 'hard' ? 'ags-badge-danger' : 'ags-badge-warn';
      return rowHtml(mixed.length + ext.length + idx + 1, sevLbl + ' \u00B7 ' + (c.className || 'Workspace'),
        (c.day || '') + pTxt, c.message || 'Workspace rule issue detected.', '',
        '<span class="ags-badge ' + badgeCls + '">' + esc(c.layerLabel || 'Workspace') + '</span>', '');
    });

    var groupsHtml = '';
    if (mixedRows.length) {
      groupsHtml += '<div class="ags-clash-group"><div class="ags-clash-group-hd"><span>Between your selected classes</span><b class="ags-num">' + esc(mixedRows.length) + '</b></div>' + mixedRows.join('') + '</div>';
    }
    if (extRows.length) {
      groupsHtml += '<div class="ags-clash-group"><div class="ags-clash-group-hd"><span>Against Production</span><b class="ags-num">' + esc(extRows.length) + '</b></div>' + extRows.join('') + '</div>';
    }
    if (wsRows.length) {
      groupsHtml += '<details class="ags-clash-notes ags-clash-ws-details"><summary><span>Other &amp; Workspace rule checks (' + esc(wsRows.length) + ')</span></summary><div class="ags-clash-group" style="padding:10px 12px 12px;">' + wsRows.join('') + '</div></details>';
    }

    var actions = [];
    if (mixed.length) {
      if (plan && plan.resolvedCount > 0) {
        actions.push('<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-apply-clash-fixes-btn" ' + (_st.clashApplyLoading ? 'disabled' : '') + '>' + (_st.clashApplyLoading ? 'Proceeding\u2026' : 'Proceed All') + '</button>');
      }
      actions.push('<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-test-clash-fix-btn" ' + (_st.clashTestLoading ? 'disabled' : '') + '>' + (_st.clashTestLoading ? 'Testing fixes\u2026' : 'Clash Fix Tester') + '</button>');
      actions.push('<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-run-clash-fix-btn" ' + ((_st.clashFixRunning || _st.clashApplyLoading || _st.clashTestLoading) ? 'disabled' : '') + '>' + (_st.clashFixRunning ? 'Fixing\u2026' : 'Run Fix') + '</button>');
      actions.push('<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-edit-in-matrix-btn" ' + (_st.applying ? 'disabled' : '') + '>Edit In Matrix</button>');
      actions.push('<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-force-mixed-apply-btn">Save with clashes</button>');
    } else if (wsClashes.length) {
      actions.push('<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-edit-in-matrix-btn" ' + (_st.applying ? 'disabled' : '') + '>Edit In Matrix</button>');
    }
    if (ext.length) {
      actions.push('<button type="button" class="ags-pill ags-pill-out ags-pill-sm ags-goto-view-btn" data-view="grid">Open Matrix</button>');
    }
    actions.push(retryBtn);
    actions.push('<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-dismiss-val-btn">' + (mixed.length ? 'Dismiss' : 'Change choices') + '</button>');

    var rangeLabel = '1 - ' + total + ' clash' + (total === 1 ? '' : 'es');
    var kinds = [];
    if (teacherCnt && roomCnt) kinds.push('teacher & classroom clashes');
    else if (roomCnt) kinds.push('classroom clashes');
    else if (teacherCnt) kinds.push('teacher clashes');
    if (ext.length) kinds.push('clashes with Production');
    if (wsClashes.length) kinds.push('workspace rule checks');
    var phrase = kinds.join(' & ');

    var body;
    if (!mixed.length && !ext.length && wsClashes.length) {
      body = 'Workspace verification surfaced ' + wsClashes.length + ' schedule rule or cross-workspace check(s). Inspect them below or open Edit In Matrix.';
    } else if (!mixed.length) {
      body = 'These generated slots overlap with the published Production timetable. Change your option choices, or fix the slots in the Matrix, then re-check.';
    } else if (plan) {
      body = 'Clash Fix Tester evaluated ' + (planList.length || mixed.length) + ' clash(es): ' + (plan.resolvedCount || 0) + ' fix ready. Click Proceed on any clash to apply and remove it, or Proceed All.' + (ext.length ? ' Production clashes need a different option or a Matrix edit.' : '');
    } else {
      body = 'Found ' + rangeLabel + '. Run Clash Fix Tester to compute slot swaps, moves, or teacher replacements, or Edit In Matrix.';
    }

    return '<section class="ags-clash is-bad"' + anchor + ' aria-live="polite">' +
      head('ags-badge-danger', rangeLabel, rangeLabel + ' \u00B7 ' + phrase + ' detected', body) +
      tilesHtml +
      '<div class="ags-clash-list">' + groupsHtml + '</div>' +
      notesHtml +
      '<div class="ags-clash-actions">' + actions.join('') + '</div>' +
    '</section>';
  }

  function renderEdgeFeedbackStack() {
    var blocks = [];
    var run = _st.run || {};
    var isLegacyRun = Boolean(run.legacy || (run.classResults || []).some(function (c) {
      return (c.options || []).some(function (o) { return o && o.legacy; });
    }));
    if (isLegacyRun) {
      blocks.push(renderEdgeCard({
        badge: 'Older run',
        badgeCls: 'ags-badge-neutral',
        title: 'This run is read only',
        body: 'It was made by an earlier version of the engine. You can preview it but not save it.',
        actions: ['<button type="button" class="ags-pill ags-pill-pri ags-pill-sm ags-open-opt-matrix-btn" data-class-id="' + esc(_st.activePickClassId) + '" data-option="1">Preview</button>']
      }));
    }

    // Partial result unplaced notice (list ALL errors with scroll + 1-click fix & rerun actions)
    var groupedUnplaced = [];
    var groupIndex = {};
    var unplacedTotalPeriods = 0;
    var hasRoomShortage = false;
    var hasStaffShortage = false;
    var relaxableSet = {};
    var RELAXABLE_RULES = ['PER-9', 'PER-5', 'STF-14', 'HALL-3', 'HALL-5', 'HALL-6'];
    var activeSelectablePool = Array.isArray(run.conditions) && run.conditions.length
      ? run.conditions
      : _st.selectedConditions;

    (run.classResults || []).forEach(function (cr) {
      var chosen = Number(_st.selections[String(cr.classId)] || 1);
      var opt = (cr.options || []).find(function (o) { return Number(o.option) === chosen; });
      if (opt && Array.isArray(opt.unplaced) && opt.unplaced.length) {
        opt.unplaced.forEach(function (u) {
          var pCount = Math.max(1, Number(u.shortfall || u.periods || u.count || 1) || 1);
          unplacedTotalPeriods += pCount;
          var rawReason = String(u.reason || '').replace(/^GEN-7:\s*/i, '').trim();
          var subjLabel = u.subjectShortName || u.shortName || u.subjectCode || u.subjectName || 'Subject';
          var clsLabel = cr.className || 'Class';
          if (/\b(?:HALL-2|HALL-3|HALL-5|HALL-6)\b|room|hall/i.test(rawReason)) hasRoomShortage = true;
          if (/\b(?:STF-2|STF-4|STF-5|STF-8|STF-14)\b|teacher|faculty/i.test(rawReason)) hasStaffShortage = true;
          RELAXABLE_RULES.forEach(function (rid) {
            if (rawReason.indexOf(rid) !== -1 && activeSelectablePool.indexOf(rid) !== -1) {
              relaxableSet[rid] = true;
            }
          });
          var key = String(cr.classId || clsLabel) + '|' + String(u.subjectId || subjLabel) + '|' + String(u.part || '') + '|' + rawReason;
          if (Object.prototype.hasOwnProperty.call(groupIndex, key)) {
            groupedUnplaced[groupIndex[key]].count += pCount;
          } else {
            groupIndex[key] = groupedUnplaced.length;
            groupedUnplaced.push({
              clsLabel: clsLabel,
              subjLabel: subjLabel,
              reason: rawReason,
              count: pCount
            });
          }
        });
      }
    });
    if (groupedUnplaced.length) {
      var unplacedRows = groupedUnplaced.map(function (g) {
        var reasonShort = g.reason ? ' \u00B7 ' + g.reason : '';
        return {
          left: esc(g.clsLabel + ' \u00B7 ' + g.subjLabel + reasonShort),
          right: '<strong style="color:#166534;">' + esc(g.count + ' ' + (g.count === 1 ? 'period' : 'periods')) + '</strong>'
        };
      });
      var relaxRules = Object.keys(relaxableSet);
      var partialActions = [];
      if (relaxRules.length) {
        partialActions.push(
          '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-relax-rerun-btn" data-relax-rules="' + esc(relaxRules.join(',')) + '" ' + (_st.runStarting ? 'disabled' : '') + '>' +
            'Relax ' + esc(relaxRules.join(', ')) + ' &amp; Re-run (5m max)' +
          '</button>'
        );
      }
      partialActions.push(
        '<button type="button" class="ags-pill ' + (relaxRules.length ? 'ags-pill-out' : 'ags-pill-pri') + ' ags-pill-sm" id="ags-repair-complete-btn" ' + (_st.runStarting || _st.applying ? 'disabled' : '') + '>' +
          (_st.runStarting || _st.applying ? 'Starting Repair\u2026' : 'Complete gaps (Repair \u00B7 5m)') +
        '</button>'
      );
      partialActions.push(
        '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-rerun-5m-btn" ' + (_st.runStarting ? 'disabled' : '') + '>' +
          'Re-run Full Search (5m max)' +
        '</button>'
      );
      if (hasRoomShortage) {
        partialActions.push('<button type="button" class="ags-pill ags-pill-out ags-pill-sm ags-goto-view-btn" data-view="rooms">Manage Rooms</button>');
      }
      if (hasStaffShortage) {
        partialActions.push('<button type="button" class="ags-pill ags-pill-out ags-pill-sm ags-goto-view-btn" data-view="workload">Check Faculty Load</button>');
      }
      partialActions.push(
        '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-save-and-open-matrix-btn" ' + (_st.applying ? 'disabled' : '') + '>' +
          'Save &amp; Place Manually' +
        '</button>'
      );
      blocks.push(renderEdgeCard({
        badge: 'Partial result',
        badgeCls: 'ags-badge-warn',
        title: unplacedTotalPeriods + ' ' + (unplacedTotalPeriods === 1 ? 'period' : 'periods') + ' could not be placed',
        body: 'Both options are usable. Review all ' + unplacedTotalPeriods + ' unplaced periods below, or use a 1-click fix to re-run and complete them.',
        scrollable: true,
        summaryHtml: '<span>Showing all ' + groupedUnplaced.length + ' unplaced ' + (groupedUnplaced.length === 1 ? 'entry' : 'entries') + '</span>' +
          '<strong style="color:#b45309;">' + esc(unplacedTotalPeriods) + ' ' + (unplacedTotalPeriods === 1 ? 'period' : 'periods') + ' total</strong>',
        rows: unplacedRows,
        actions: partialActions
      }));
    }

    var rts = _st.runTabState;
    if (rts && rts.status === 'running') {
      var pa = rts.postAudit || { nearbyIssues: [], p1Issues: [], doubleCapIssues: [] };
      blocks.push('<div class="ags-gen-hero" id="ags-clash-center">' +
        '<div class="ags-gen-top">' +
          '<div>' +
            '<h2 class="ags-gen-title">Auto Run Verification &amp; Post-AutoGen Tests <span class="ags-badge ags-badge-warn">Running</span></h2>' +
            '<p class="ags-gen-sub">Running all constraint checks &amp; post-AutoGen tests…</p>' +
          '</div>' +
          '<div class="ags-num" style="font-size:13px;font-weight:700;color:#9ce0aa;">' + esc(formatDurationMs(rts.elapsedMs)) + '</div>' +
        '</div>' +
        '<div class="ags-runtab-prog"><div class="ags-runtab-prog-fill" style="width:65%;"></div></div>' +
        '<div class="ags-runtab-checks">' +
          '<div class="ags-runtab-chk"><span>Engine Pass</span><b class="ags-num">Pass ' + esc(rts.passCount || 1) + '</b></div>' +
          '<div class="ags-runtab-chk"><span>Adjacent / Gap-1 Singles</span><b class="ags-num">' + esc(pa.nearbyIssues ? pa.nearbyIssues.length : 0) + '</b></div>' +
          '<div class="ags-runtab-chk"><span>Max 2 Doubles / Day</span><b class="ags-num">' + esc(pa.doubleCapIssues ? pa.doubleCapIssues.length : 0) + '</b></div>' +
          '<div class="ags-runtab-chk"><span>P1 Staff Diversity</span><b class="ags-num">' + esc(pa.p1Issues ? pa.p1Issues.length : 0) + '</b></div>' +
        '</div>' +
      '</div>');
    }

    var val = _st.validationResult;
    if (val) {
      if (val.staleClasses && val.staleClasses.length) {
        blocks.push(renderEdgeCard({
          badge: 'Drafts changed',
          badgeCls: 'ags-badge-warn',
          title: 'These options are now out of date',
          body: 'The drafts changed after this run took its snapshot. Save to overwrite the selected workspace draft with your edited options, or run again.',
          actions: [
            '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-force-stale-apply-btn">Save to selected workspace draft</button>',
            '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-run-again-btn">Run again</button>',
            '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-dismiss-val-btn">View options</button>'
          ]
        }));
      }
    }

    blocks.push(renderClashCenter());

    if (_st.editedClasses.length) {
      var names = _st.editedClasses.map(function (c) { return c.className || c.classId; }).join(', ');
      blocks.push(renderEdgeCard({
        badge: 'Edited after saving',
        badgeCls: 'ags-badge-warn',
        title: names + ' was edited since you saved',
        body: 'Saving again replaces those manual edits with the generated option.',
        actions: [
          '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-dismiss-edits-btn">Keep my edits</button>',
          '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-replace-edits-btn">Replace them</button>'
        ]
      }));
    }

    if (_st.applyError && !val && !_st.editedClasses.length) {
      blocks.push('<div class="ags-badge ags-badge-danger" style="padding:10px 14px;border-radius:12px;">' + esc(_st.applyError) + '</div>');
    }

    if (isApplied() && !_st.applyError && !_st.editedClasses.length) {
      var ws = activeWorkspace();
      blocks.push('<div class="ags-card" style="background:#eaf4ec;border-color:#96c9a2;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:14px 18px;">' +
        '<div style="font-size:13px;color:#0f3d1e;"><strong>Saved as the drafts of ' + esc((ws && ws.name) || 'the workspace') + '.</strong> The other option stays in Runs and can replace it later.</div>' +
        '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-open-ws-btn">Open Workspace</button>' +
      '</div>');
    }

    return blocks.join('');
  }

  function renderMatrixView() {
    var results = (_st.run && _st.run.classResults) || [];
    var v = _st.matrixView;
    var cr = results.find(function (c) { return String(c.classId) === String(v.classId); }) || results[0];
    var opt = (cr && cr.options || []).find(function (o) { return Number(o.option) === Number(v.option); }) || null;
    var label = (cr && cr.className) || 'Class';
    var slots = (opt && Array.isArray(opt.grid)) ? opt.grid : [];
    var matrixClassObj = (getMasterData().classes || []).find(function (c) { return String(c._id || c.id) === String(cr && cr.classId); }) || null;
    var matrix = !slots.length
      ? '<div class="ags-card-sub">This option has no timetable for this class.</div>'
      : (typeof root.renderReadOnlyMatrix === 'function' ? root.renderReadOnlyMatrix(label, slots) : renderMiniGrid(slots, matrixClassObj));

    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div><h3 class="ags-card-title">' + esc(label) + ' \u00B7 Option ' + esc(v.option) + '</h3>' +
        '<p class="ags-card-sub">View only. Open full matrix to inspect individual faculty &amp; rooms.</p></div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
          [1, 2].map(function (n) {
            return '<button type="button" class="ags-pill ' + (n === Number(v.option) ? 'ags-pill-pri' : 'ags-pill-out') + ' ags-pill-sm" data-ags-matrix-option="' + n + '">Option ' + n + '</button>';
          }).join('') +
          '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-matrix-close-btn">Back to options</button>' +
        '</div>' +
      '</div>' +
      (results.length > 1
        ? '<div class="ags-filter-pills" style="margin-bottom:14px;">' + results.map(function (c) {
            var cid = String(c.classId);
            return '<button type="button" class="ags-fpill ' + (cid === String(cr.classId) ? 'is-active' : '') + '" data-ags-matrix-class="' + esc(cid) + '">' + esc(c.className || cid) + '</button>';
          }).join('') + '</div>'
        : '') +
      '<div class="ags-matrix-view">' + matrix + '</div>' +
    '</div>';
  }

  function renderChooseStep() {
    var run = _st.run || {};
    var classResults = Array.isArray(run.classResults) ? run.classResults : [];
    if (!classResults.length) {
      return renderEdgeCard({
        badge: 'No options yet',
        badgeCls: 'ags-badge-warn',
        title: 'No generated options are ready for this run',
        body: 'Check the solver progress in Step 2 or start a new run.',
        actions: ['<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" data-ags-nav="generate">Back to Generate</button>']
      });
    }

    if (_st.matrixView) return renderMatrixView();

    var activeCr = classResults.find(function (c) { return String(c.classId) === String(_st.activePickClassId); }) || classResults[0];
    var activeCid = String(activeCr.classId);
    var activeBestNum = pickBestOptionForClass(activeCr);
    var activeOptNum = Number(_st.selections[activeCid] || activeBestNum || 1);
    var opt1 = (activeCr.options || []).find(function (o) { return Number(o.option) === 1; }) || null;
    var opt2 = (activeCr.options || []).find(function (o) { return Number(o.option) === 2; }) || null;

    var previewKey = (_st.previewTab === '1' || _st.previewTab === '2') ? _st.previewTab : String(activeOptNum);

    var isLegacyRun = Boolean(run.legacy || classResults.some(function (c) {
      return (c.options || []).some(function (o) { return o && o.legacy; });
    }));

    var chosenCount = classResults.filter(function (c) { return Boolean(_st.selections[String(c.classId)]); }).length;
    var mdClasses = getMasterData().classes || [];
    var activeClassObj = Object.assign({ name: activeCr.className || '' }, mdClasses.find(function (c) { return String(c._id || c.id) === activeCid; }) || {});

    var renderCmpCard = function (optObj, num) {
      var isPicked = activeOptNum === num;
      var isBest = num === activeBestNum && Boolean(optObj && optObj.state !== 'failed');
      var isFailed = !optObj || optObj.state === 'failed';
      var gaps = optObj ? Number(optObj.hardViolationCount || 0) : 0;
      var warns = optObj ? Number((optObj.warnings && optObj.warnings.length) || 0) : 0;
      var pref = optObj ? Number(optObj.prefScore || 0) : 0;
      var placed = optObj && Array.isArray(optObj.grid)
        ? optObj.grid.reduce(function (acc, s) { return acc + Math.max(1, Number((s && s.span) || 1)); }, 0)
        : 0;
      var isShowing = previewKey === String(num);

      return '<div class="ags-cmp-card ' + (isPicked ? 'is-chosen' : '') + '">' +
        '<div class="ags-cmp-hd">' +
          '<div class="ags-cmp-title-wrap">' +
            '<span class="ags-cmp-title">Option ' + num + (isShowing ? ' \u00B7 showing' : '') + '</span>' +
            (isBest ? '<span class="ags-badge ags-badge-best">Best</span>' : '') +
          '</div>' +
          '<button type="button" class="ags-pill ' + (isPicked ? 'ags-pill-pri' : 'ags-pill-out') + ' ags-pill-sm ags-pick-opt-btn" data-class-id="' + esc(activeCid) + '" data-option="' + num + '" ' + (isFailed ? 'disabled' : '') + '>' +
            (isPicked ? '\u2713 Chosen' : 'Choose') +
          '</button>' +
        '</div>' +
        ((num === 2 && optObj && (optObj.identicalToOption1 || optObj.state === 'identical'))
          ? '<span class="ags-badge ags-badge-neutral" style="align-self:flex-start;">Matches Option 1 cleanly</span>'
          : '') +
        '<div class="ags-cmp-metrics">' +
          '<div><div class="ags-cmp-m-val ags-num ' + (gaps === 0 ? 'is-ok' : 'is-bad') + '">' + esc(gaps) + '</div><div class="ags-cmp-m-lbl">Rule gaps</div></div>' +
          '<div><div class="ags-cmp-m-val ags-num ' + (warns === 0 ? 'is-ok' : 'is-warn') + '">' + esc(warns) + '</div><div class="ags-cmp-m-lbl">Warnings</div></div>' +
          '<div><div class="ags-cmp-m-val ags-num">' + esc(pref) + '</div><div class="ags-cmp-m-lbl">Preference</div></div>' +
          '<div><div class="ags-cmp-m-val ags-num">' + esc(placed) + '</div><div class="ags-cmp-m-lbl">Periods placed</div></div>' +
        '</div>' +
      '</div>';
    };

    var choiceSummary = classResults.map(function (cr) {
      return (cr.className || cr.classId) + ': ' + (_st.selections[String(cr.classId)] || pickBestOptionForClass(cr));
    }).join(' \u00B7 ');

    var diffBannerHtml = '';
    if (previewKey === 'diff') {
      var g1 = (opt1 && Array.isArray(opt1.grid)) ? opt1.grid : [];
      var g2 = (opt2 && Array.isArray(opt2.grid)) ? opt2.grid : [];
      var diffSlots = 0;
      var g2Map = {};
      g2.forEach(function (s) { if (s && s.day && s.period) g2Map[s.day + ':' + s.period] = buildSlotSignature(s); });
      g1.forEach(function (s) { if (s && s.day && s.period && g2Map[s.day + ':' + s.period] !== buildSlotSignature(s)) diffSlots++; });
      var divPct = opt2 && opt2.diversityPct != null ? Number(opt2.diversityPct) : 0;
      var isIdent = Boolean(opt2 && (opt2.identicalToOption1 || opt2.state === 'identical')) || (diffSlots === 0 && g1.length === g2.length);
      diffBannerHtml = '<div style="margin:8px 0 2px;padding:7px 11px;border-radius:10px;background:#f0fdf4;border:1px solid #bbf7d0;font-size:12px;color:#14532d;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
        '<span>' + (isIdent
          ? '<strong>Options 1 &amp; 2 are identical</strong> — no conflicting alternatives changed.'
          : '<strong>' + esc(diffSlots) + ' slot(s) differ</strong> between Option 1 and Option 2 (' + esc(divPct) + '% schedule difference). Outlined cells differ; faded cells are identical.') +
        '</span>' +
      '</div>';
    }

    return renderEdgeFeedbackStack() +
      '<div class="ags-choose-grid">' +
        '<div class="ags-choose-main">' +
          '<div class="ags-choose-rail">' +
            '<div class="ags-choose-rail-top">' +
              '<div class="ags-choose-cnt ags-num">' + esc(chosenCount) + ' of ' + esc(classResults.length) + ' classes chosen</div>' +
              '<div class="ags-choose-bulk-actions">' +
                '<span class="ags-rail-lbl">Apply to all classes</span>' +
                '<button type="button" class="ags-pill ' + (_st.bulkPickMode === 'best' ? 'ags-pill-pri is-act' : 'ags-pill-out') + ' ags-pill-sm" id="ags-pick-best-all-btn">Best for all</button>' +
                '<button type="button" class="ags-pill ' + (_st.bulkPickMode === '1' ? 'ags-pill-pri is-act' : 'ags-pill-out') + ' ags-pill-sm" id="ags-pick-all-1-btn">Option 1 for all</button>' +
                '<button type="button" class="ags-pill ' + (_st.bulkPickMode === '2' ? 'ags-pill-pri is-act' : 'ags-pill-out') + ' ags-pill-sm" id="ags-pick-all-2-btn">Option 2 for all</button>' +
              '</div>' +
            '</div>' +
            '<div class="ags-choose-rail-list">' +
              classResults.map(function (cr) {
                var cid = String(cr.classId);
                var bestNum = pickBestOptionForClass(cr);
                var pickedNum = _st.selections[cid] || bestNum;
                var isAct = cid === activeCid;
                var clsObj = mdClasses.find(function (c) { return String(c._id || c.id) === cid; });
                var hall = resolveHallLabel(clsObj);
                return '<button type="button" class="ags-cls-rail-btn ' + (isAct ? 'is-active' : '') + '" data-ags-pick-class="' + esc(cid) + '">' +
                  '<div style="min-width:0">' +
                    '<div class="ags-cls-rail-name">' + esc(cr.className || cid) + '</div>' +
                    '<div class="ags-cls-rail-sub">' + (hall ? esc(hall) + ' \u00B7 ' : '') + 'Opt ' + esc(pickedNum) + (pickedNum === bestNum ? ' \u00B7 Best' : '') + '</div>' +
                  '</div>' +
                  '<span class="ags-cls-rail-num ags-num">' + esc(pickedNum) + '</span>' +
                '</button>';
              }).join('') +
            '</div>' +
            '<div class="ags-cmp-row">' +
              renderCmpCard(opt1, 1) +
              renderCmpCard(opt2, 2) +
            '</div>' +
          '</div>' +

          '<div class="ags-week-card">' +
            '<div class="ags-card-hd" style="margin-bottom:4px;">' +
              '<h3 class="ags-card-title">' + esc(activeCr.className || 'Class') + ' \u00B7 Option ' + esc(previewKey === 'diff' ? activeOptNum : previewKey) + ' week</h3>' +
              '<div class="ags-seg">' +
                '<button type="button" class="ags-seg-btn ' + (previewKey === '1' ? 'is-active' : '') + '" data-ags-preview-tab="1">Option 1</button>' +
                '<button type="button" class="ags-seg-btn ' + (previewKey === '2' ? 'is-active' : '') + '" data-ags-preview-tab="2">Option 2</button>' +
              '</div>' +
            '</div>' +
            diffBannerHtml +
            renderRichWeekGrid(activeClassObj, opt1, opt2, previewKey) +
            '<div class="ags-week-foot">' +
              '<span>Solid blocks are labs. Pinned slots stay in both options.</span>' +
              '<span>Timing ' + esc(resolveTimingLabel(activeClassObj)) + (resolveYearForClass(activeClassObj) ? ' \u00B7 Year ' + esc(resolveYearForClass(activeClassObj)) : '') + '</span>' +
            '</div>' +
          '</div>' +

          '<div class="ags-save-bar">' +
            '<div class="ags-save-copy">' +
              '<div class="ags-save-title">Ready to verify &amp; save</div>' +
              '<div class="ags-save-sub">' + esc(choiceSummary) + '</div>' +
            '</div>' +
            '<div class="ags-save-actions">' +
              '<button type="button" class="ags-pill ags-pill-ghost-dark ags-pill-sm" id="ags-open-run-tab-btn" ' + (isLegacyRun ? 'disabled' : '') + '>Run tests &amp; fix clashes</button>' +
              '<button type="button" class="ags-pill ags-pill-mint" id="ags-apply-btn" ' + ((_st.applying || isLegacyRun || (isApplied() && !selectionChanged())) ? 'disabled' : '') + '>' +
                (isLegacyRun ? 'Read only' : (_st.applying ? 'Saving\u2026' : (!isApplied() ? 'Save to workspace drafts' : (selectionChanged() ? 'Replace saved option' : 'Saved')))) +
              '</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  // ── Unified Runs & Kept Options View (Runs and kept options.png) ──────────────
  function classifyRunBucket(r) {
    var st = String(r.status || '');
    var applied = Boolean(r.applyState && (r.applyState.status === 'applied' || r.applyState.appliedAt));
    if ((st === 'completed' || st === 'partial' || st === 'stopped') && !applied && !r.legacy) return 'needs_choice';
    if (applied && !r.legacy) return 'saved';
    return 'older';
  }

  function renderKeptOptionBox(run, optNum) {
    var rId = String(run._id);
    var optWsIds = run.optionWorkspaces || {};
    var targetWsId = optNum === 1 ? optWsIds.option1WorkspaceId : optWsIds.option2WorkspaceId;
    var linkedWs = (_st.draftWorkspaces || []).find(function (w) {
      return (targetWsId && String(w._id) === String(targetWsId)) ||
        (w.autogenMeta && String(w.autogenMeta.runId) === rId && Number(w.autogenMeta.optionNumber) === optNum);
    }) || null;

    var classes = (linkedWs && Array.isArray(linkedWs.classes)) ? linkedWs.classes : [];
    var metricMap = {};
    if (linkedWs && Array.isArray(linkedWs.optionMetrics)) {
      linkedWs.optionMetrics.forEach(function (m) { metricMap[String(m.classId)] = m; });
    }

    return '<div class="ags-kept-card">' +
      '<div class="ags-kept-hd">' +
        '<span class="ags-kept-title">Option ' + optNum + '</span>' +
        '<div class="ags-kept-links">' +
          '<button type="button" class="ags-link-green ags-history-open-matrix-btn" data-run-id="' + esc(rId) + '" data-option="' + optNum + '">View matrix</button>' +
          (linkedWs ? '<button type="button" class="ags-link-danger ags-draft-archive-btn" data-ws-id="' + esc(linkedWs._id) + '">Archive</button>' : '') +
        '</div>' +
      '</div>' +
      (classes.length
        ? classes.map(function (cls) {
            var m = metricMap[String(cls.classId)] || {};
            var slotsLbl = esc(cls.slotCount || 45) + ' periods';
            var scoreLbl = m.prefScore !== undefined ? ('score ' + esc(m.prefScore)) : ('Rev ' + esc(cls.revision || 1));
            return '<div class="ags-kept-row">' +
              '<strong>' + esc(cls.className || cls.classId) + '</strong>' +
              '<span style="color:#6b7280;">' + slotsLbl + (cls.editedInMatrix ? ' \u00B7 Edited' : '') + '</span>' +
              '<span class="ags-kept-score ags-num">' + scoreLbl + '</span>' +
            '</div>';
          }).join('')
        : '<div style="font-size:12px;color:#6b7280;padding:8px 0;">Open run in Studio to inspect or compare Option ' + optNum + '.</div>') +
    '</div>';
  }

  function renderRunsView() {
    var allRuns = Array.isArray(_st.historyRuns) && _st.historyRuns.length ? _st.historyRuns : (_st.recentRuns || []);
    var counts = { all: allRuns.length, needs_choice: 0, saved: 0, older: 0 };
    allRuns.forEach(function (r) { counts[classifyRunBucket(r)] += 1; });

    var q = (_st.historySearch || '').trim().toLowerCase();
    var visibleRuns = allRuns.filter(function (r) {
      if (_st.runsFilter !== 'all' && classifyRunBucket(r) !== _st.runsFilter) return false;
      if (!q) return true;
      var hay = ((r.trackId || '') + ' ' + (r.batch || '') + ' ' + (r.startedBy || '') + ' ' + (r.status || '')).toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    if (_st.historyLoading && !allRuns.length) {
      var skelRow = '<div class="ags-skel-run">' +
        '<div class="ags-skel-run-left">' +
          '<span class="ags-skel ags-skel-ico"></span>' +
          '<div style="display:flex;flex-direction:column;gap:6px;flex:1;">' +
            '<span class="ags-skel ags-skel-h1" style="height:16px;width:220px;"></span>' +
            '<span class="ags-skel ags-skel-sub" style="height:12px;width:180px;"></span>' +
          '</div>' +
        '</div>' +
        '<span class="ags-skel ags-skel-btn"></span>' +
      '</div>';
      return '<div class="ags-runs-list" aria-busy="true" aria-label="Loading runs">' + skelRow + skelRow + skelRow + '</div>';
    }
    if (!allRuns.length) {
      return renderEdgeCard({
        badge: 'First visit',
        badgeCls: 'ags-badge-neutral',
        title: 'No runs yet',
        body: 'Pick a batch, check it, and get two timetables for every class.',
        actions: ['<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-first-run-btn">Set up your first run</button>']
      });
    }

    var firstNeedsChoiceId = '';
    for (var i = 0; i < visibleRuns.length; i++) {
      if (classifyRunBucket(visibleRuns[i]) === 'needs_choice') {
        firstNeedsChoiceId = String(visibleRuns[i]._id);
        break;
      }
    }

    return '<div class="ags-runs-bar">' +
        '<div class="ags-filter-pills">' +
          [
            { k: 'all', l: 'All ' + counts.all },
            { k: 'needs_choice', l: 'Needs your choice ' + counts.needs_choice },
            { k: 'saved', l: 'Saved ' + counts.saved },
            { k: 'older', l: 'Failed and older ' + counts.older }
          ].map(function (f) {
            return '<button type="button" class="ags-fpill ags-num ' + (_st.runsFilter === f.k ? 'is-active' : '') + '" data-ags-runs-filter="' + f.k + '">' + esc(f.l) + '</button>';
          }).join('') +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
          '<div class="ags-search-pill">' +
            '<re-icon icon="search" size="14"></re-icon>' +
            '<input type="search" id="ags-history-search" value="' + esc(_st.historySearch) + '" placeholder="Search Track ID or class">' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="ags-runs-list">' +
        (visibleRuns.length
          ? visibleRuns.map(function (r) {
              var rid = String(r._id);
              var bucket = classifyRunBucket(r);
              var isExpanded = _st.expandedRunIds.hasOwnProperty(rid)
                ? Boolean(_st.expandedRunIds[rid])
                : (rid === firstNeedsChoiceId);
              var stStr = String(r.status || 'completed');
              var badgeLabel = stStr.charAt(0).toUpperCase() + stStr.slice(1);
              var badgeCls = stStr === 'failed' ? 'ags-badge-danger' : (stStr === 'partial' ? 'ags-badge-warn' : (stStr === 'stopped' ? 'ags-badge-neutral' : 'ags-badge-ok'));
              var saveStateText = r.legacy ? 'Read only' : (stStr === 'failed' ? 'Nothing to save' : (bucket === 'saved' ? 'Saved to drafts' : 'Not saved yet'));
              var ctaLabel = r.legacy ? 'Preview' : (stStr === 'failed' ? 'Set up again' : (bucket === 'needs_choice' ? 'Choose options' : 'Open run'));
              var ctaCls = bucket === 'needs_choice' ? 'ags-pill-pri' : 'ags-pill-green-out';
              var titleText = r.batch ? ('Batch ' + formatBatchRange(r.batch)) : (r.scope === 'single_class' ? 'Single class' : 'Whole batch');
              var stratText = r.strategy === 'fix' ? 'Repair' : 'Rebuild';
              var canExpand = stStr !== 'failed';

              return '<div class="ags-run-item ' + (bucket === 'needs_choice' ? 'is-needs-choice' : '') + '">' +
                '<div class="ags-run-hd">' +
                  '<div class="ags-run-left">' +
                    (canExpand
                      ? '<button type="button" class="ags-run-expand" data-ags-toggle-run="' + esc(rid) + '" aria-expanded="' + isExpanded + '" title="' + (isExpanded ? 'Collapse options' : 'Show kept options') + '">' +
                          '<re-icon icon="' + (isExpanded ? 'chevron-down' : 'chevron-right') + '" size="14"></re-icon>' +
                        '</button>'
                      : '<span class="ags-run-expand" aria-hidden="true" style="cursor:default;"><re-icon icon="chevron-right" size="14"></re-icon></span>') +
                    '<div>' +
                      '<div class="ags-run-title">' + esc(titleText) + (r.legacy ? ' \u00B7 older engine' : '') + '</div>' +
                      '<div class="ags-run-sub">' + esc(r.trackId || rid.slice(-6)) + ' \u00B7 ' + esc(stratText) + ' \u00B7 ' + esc(formatRelativeTime(r.createdAt) || 'Recorded run') + '</div>' +
                    '</div>' +
                  '</div>' +
                  '<div class="ags-run-right">' +
                    '<span class="ags-badge ' + badgeCls + '">' + esc(badgeLabel) + '</span>' +
                    '<span class="ags-run-save-txt">' + esc(saveStateText) + '</span>' +
                    '<button type="button" class="ags-pill ' + ctaCls + ' ags-pill-sm ' + (stStr === 'failed' ? 'ags-rerun-setup-btn' : 'ags-history-open-run-btn') + '" data-run-id="' + esc(rid) + '">' + esc(ctaLabel) + '</button>' +
                  '</div>' +
                '</div>' +
                (isExpanded && canExpand
                  ? '<div class="ags-run-body">' +
                      renderKeptOptionBox(r, 1) +
                      renderKeptOptionBox(r, 2) +
                    '</div>'
                  : '') +
              '</div>';
            }).join('')
          : '<div class="ags-card" style="text-align:center;padding:30px;color:#6b7280;font-size:13px;">No matching runs for this filter.</div>') +
      '</div>' +
      '<div class="ags-runs-foot">Generated Options and History are now one list. Each run holds its two kept options.</div>';
  }

  // ── Root Render ────────────────────────────────────────────────────────────────
  function render(renderOpts) {
    var skipPortalModal = Boolean(renderOpts && renderOpts.skipPortalModal);
    if (!canAccessAutogen()) {
      syncTopbarViewsSlot(false);
      return '<div class="ags-root" id="ags-studio-root">' +
        renderEdgeCard({
          badge: 'No access \u00B7 ROLE-3',
          badgeCls: 'ags-badge-danger',
          title: 'Only the timetable coordinator can run AutoGen',
          body: 'Ask your department timetable coordinator or an admin to run it for you.',
          actions: ['<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-back-matrix-btn">Open Timetable Matrix</button>']
        }) +
      '</div>';
    }

    syncTopbarViewsSlot(true);

    var st = root.state || {};
    var isDev = !st.env || st.env === 'development';
    if (!isDev) {
      return '<div class="ags-root" id="ags-studio-root">' +
        renderHeader() +
        renderEdgeCard({
          badge: 'Production mode',
          badgeCls: 'ags-badge-warn',
          title: 'AutoGen works on drafts only',
          body: 'You are viewing the live timetable. Switch to Development to set up a run. Production stays as it is.',
          actions: ['<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-switch-dev-btn">Switch to Development</button>']
        }) +
      '</div>';
    }

    var mode = canonicalViewMode(_st.viewMode);
    var step = canonicalStep(_st.step);
    var body = '';
    if (mode === 'runs') {
      body = renderRunsView();
    } else if (_st.ruleBookOpen) {
      body = renderRuleBook();
    } else if (step === 'generate') {
      body = renderGenerateStep();
    } else if (step === 'choose') {
      body = renderChooseStep();
    } else {
      body = renderSetupStep();
    }

    var headerHtml = renderHeader();

    return '<div class="ags-root" id="ags-studio-root">' +
      headerHtml +
      renderSubbar() +
      body +
      (skipPortalModal ? '' : renderReferenceVerifyModal()) +
    '</div>';
  }

  function renderVerifyStatusBadge(status) {
    if (status === 'verified') return '<span class="ags-ref-st is-ok">&#10003; Verified</span>';
    if (status === 'room_clash') return '<span class="ags-ref-st is-err">&#10005; Room clash</span>';
    if (status === 'faculty_clash') return '<span class="ags-ref-st is-err">&#10005; Faculty clash</span>';
    if (status === 'missing') return '<span class="ags-ref-st is-err">&#10005; Missing info</span>';
    if (status === 'skipped_shared') return '<span class="ags-ref-st is-warn">&#9888; Skipped</span>';
    if (status === 'skipped') return '<span class="ags-ref-st is-muted">Skipped</span>';
    return '<span class="ags-ref-st is-muted">Empty</span>';
  }

  function renderVerifyDeptStatusBadge(dept) {
    if (dept.errorCount > 0) {
      return '<span class="ags-ref-st is-err">&#10005; ' + esc(dept.errorCount) + ' clash' + (dept.errorCount === 1 ? '' : 'es') + '</span>';
    }
    if (dept.warningCount > 0) {
      return '<span class="ags-ref-st is-warn">&#9888; ' + esc(dept.warningCount) + ' skipped</span>';
    }
    if (dept.accountedCount > 0) {
      return '<span class="ags-ref-st is-ok">&#10003; Verified</span>';
    }
    return '<span class="ags-ref-st is-muted">' + (dept.skippedCount > 0 ? 'Skipped' : 'Empty') + '</span>';
  }

  function renderReferenceVerifyModal() {
    var m = _st.refVerifyModal;
    if (!m || !m.open) return '';

    var data = m.data || null;
    var sum = (data && data.summary) ? data.summary : { accountedCount: 0, totalClasses: 0, frozenFacultyCount: 0, frozenRoomCount: 0, pinnedTargetSlotCount: 0 };
    var selList = (data && Array.isArray(data.selectedClasses)) ? data.selectedClasses : selectedScopeClasses().map(function (c) {
      return { classId: String(c._id || c.id), className: c.name || 'Class' };
    });
    var selNames = selList.map(function (c) { return c.className || 'Class'; });
    var selText = selNames.length <= 4 ? selNames.join(', ') : (selNames.slice(0, 3).join(', ') + ' +' + (selNames.length - 3) + ' more');
    var selSub = selNames.length + ' ' + (selNames.length === 1 ? 'class' : 'classes') + ' \u00B7 ' +
      (selNames.length === 1 ? 'its matrix is' : 'their matrices are') + ' open for generation' +
      (sum.pinnedTargetSlotCount > 0 ? (' \u00B7 ' + sum.pinnedTargetSlotCount + ' pinned slot(s) locked') : '');

    var ver = (data && data.verification) ? data.verification : {
      errorCount: 0, warningCount: 0, facultyClashes: [], roomClashes: [],
      missingAssignments: [], overPlacedSubjects: [], skippedSharedWarnings: []
    };
    var feas = (data && data.feasibility) ? data.feasibility : { ran: false, ok: false, blockers: [], warnings: [] };
    var rem = (data && data.remainingWorkload) ? data.remainingWorkload : { byFaculty: [], bySubject: [], byClass: [] };
    var depts = (data && Array.isArray(data.departments)) ? data.departments : [];

    var step2Done = Boolean(data && !m.loading && ver.errorCount === 0);
    var step3Done = Boolean(step2Done && feas.ran && feas.ok);

    var deptsHtml = '';
    if (m.loading) {
      deptsHtml = '<div class="ags-ref-empty"><div class="ags-ref-spinner"></div><div>Checking Production matrices, occupancy index &amp; remaining hours\u2026</div></div>';
    } else if (!depts.length) {
      deptsHtml = '<div class="ags-ref-empty">No other classes found outside the selected AutoGen targets.</div>';
    } else {
      deptsHtml = depts.map(function (d) {
        var did = String(d.deptId);
        var isExpanded = Boolean(m.expandedDepts && m.expandedDepts[did]);
        var statsParts = [d.totalClasses + ' class' + (d.totalClasses === 1 ? '' : 'es'), d.accountedCount + ' accounted'];
        if (d.skippedCount > 0) statsParts.push(d.skippedCount + ' skipped');

        var tableHtml = '';
        if (isExpanded) {
          var rows = (d.classes || []).map(function (c) {
            var cid = String(c.classId);
            var isAcct = c.mode === 'account';
            var isSkip = c.mode === 'skip';
            return '<tr>' +
              '<td class="ags-ref-td-cls">' + esc(c.className) + '</td>' +
              '<td class="ags-ref-td-num">' + esc(c.filled) + ' / ' + esc(c.capacity) + '</td>' +
              '<td>' + renderVerifyStatusBadge(c.status) + '</td>' +
              '<td class="ags-ref-td-act">' +
                '<div class="ags-ref-mseg" role="group" aria-label="Matrix account mode for ' + esc(c.className) + '">' +
                  '<button type="button" class="ags-ref-mseg-btn' + (isAcct ? ' is-acct' : '') + '" data-ags-ref-toggle-cid="' + esc(cid) + '" data-ags-ref-toggle-mode="account">Account</button>' +
                  '<button type="button" class="ags-ref-mseg-btn' + (isSkip ? ' is-skip' : '') + '" data-ags-ref-toggle-cid="' + esc(cid) + '" data-ags-ref-toggle-mode="skip">Skip</button>' +
                '</div>' +
              '</td>' +
            '</tr>';
          }).join('');
          tableHtml = '<div class="ags-ref-dept-body">' +
            '<table class="ags-ref-tbl">' +
              '<thead><tr><th>CLASS</th><th>FILLED</th><th>STATUS</th><th>MATRIX</th></tr></thead>' +
              '<tbody>' + rows + '</tbody>' +
            '</table>' +
          '</div>';
        }

        return '<div class="ags-ref-dept-card' + (isExpanded ? ' is-open' : '') + (d.errorCount > 0 ? ' has-err' : '') + '">' +
          '<div class="ags-ref-dept-hd">' +
            '<button type="button" class="ags-ref-dept-toggle" data-ags-ref-dept-toggle="' + esc(did) + '" aria-expanded="' + (isExpanded ? 'true' : 'false') + '">' +
              '<span class="ags-ref-chev">' + (isExpanded ? '&#9662;' : '&#9656;') + '</span>' +
              '<span class="ags-ref-dept-title">' + esc(d.deptCode || d.deptName) + '</span>' +
              '<span class="ags-ref-dept-meta">' + esc(statsParts.join(' \u00B7 ')) + '</span>' +
            '</button>' +
            '<div class="ags-ref-dept-right">' +
              (isExpanded ? '' : renderVerifyDeptStatusBadge(d)) +
              '<button type="button" class="ags-ref-bulk-link" data-ags-ref-dept-bulk="skip" data-ags-ref-dept-id="' + esc(did) + '">Skip all</button>' +
              '<button type="button" class="ags-ref-bulk-link" data-ags-ref-dept-bulk="account" data-ags-ref-dept-id="' + esc(did) + '">Account all</button>' +
            '</div>' +
          '</div>' +
          tableHtml +
        '</div>';
      }).join('');
    }

    var renderCheckItem = function (label, items, isWarn, kind) {
      var list = Array.isArray(items) ? items : [];
      var cnt = list.length;
      var iconHtml = cnt === 0
        ? '<span class="ags-ref-chk-ico is-ok">&#10003;</span>'
        : (isWarn ? '<span class="ags-ref-chk-ico is-warn">&#9888;</span>' : '<span class="ags-ref-chk-ico is-err">&#10005;</span>');
      var detailHtml = '';
      if (cnt > 0) {
        detailHtml = '<div class="ags-ref-chk-details">' + list.slice(0, 4).map(function (it) {
          var quickBtns = '';
          if ((kind === 'faculty_clash' || kind === 'room_clash') && it.classAId && it.classBId) {
            quickBtns = '<div class="ags-ref-chk-actions">' +
              '<button type="button" class="ags-ref-skip-chip" data-ags-ref-toggle-cid="' + esc(it.classAId) + '" data-ags-ref-toggle-mode="skip">Skip ' + esc(it.classAName) + '</button>' +
              '<button type="button" class="ags-ref-skip-chip" data-ags-ref-toggle-cid="' + esc(it.classBId) + '" data-ags-ref-toggle-mode="skip">Skip ' + esc(it.classBName) + '</button>' +
            '</div>';
          } else if (kind === 'missing' && it.classId) {
            quickBtns = '<div class="ags-ref-chk-actions">' +
              '<button type="button" class="ags-ref-skip-chip" data-ags-ref-toggle-cid="' + esc(it.classId) + '" data-ags-ref-toggle-mode="skip">Skip ' + esc(it.className) + '</button>' +
            '</div>';
          } else if (kind === 'skipped_warn' && it.classId) {
            quickBtns = '<div class="ags-ref-chk-actions">' +
              '<button type="button" class="ags-ref-skip-chip is-acct" data-ags-ref-toggle-cid="' + esc(it.classId) + '" data-ags-ref-toggle-mode="account">Account ' + esc(it.className) + '</button>' +
            '</div>';
          }
          return '<div class="ags-ref-chk-item"><p>' + esc(it.message) + '</p>' + quickBtns + '</div>';
        }).join('') + (cnt > 4 ? '<div class="ags-ref-chk-more">+' + (cnt - 4) + ' more item(s)</div>' : '') + '</div>';
      }
      return '<div class="ags-ref-chk-row' + (cnt > 0 ? (isWarn ? ' has-warn' : ' has-err') : '') + '">' +
        '<div class="ags-ref-chk-top">' +
          '<div class="ags-ref-chk-lbl">' + iconHtml + '<span>' + esc(label) + '</span></div>' +
          '<span class="ags-ref-chk-cnt">' + esc(cnt) + '</span>' +
        '</div>' +
        detailHtml +
      '</div>';
    };

    var verBadge = ver.errorCount > 0 || ver.warningCount > 0
      ? '<span class="ags-ref-ver-sum is-err">' + esc(ver.errorCount) + ' error' + (ver.errorCount === 1 ? '' : 's') + ' \u00B7 ' + esc(ver.warningCount) + ' warning' + (ver.warningCount === 1 ? '' : 's') + '</span>'
      : '<span class="ags-ref-ver-sum is-ok">All clear</span>';

    var wTab = m.workloadTab || 'faculty';
    var wRows = wTab === 'subjects' ? (rem.bySubject || []) : (wTab === 'classes' ? (rem.byClass || []) : (rem.byFaculty || []));
    var wColHdr = wTab === 'subjects' ? 'SUBJECT' : (wTab === 'classes' ? 'CLASS' : 'FACULTY');
    var wTableHtml = wRows.length
      ? '<div class="ags-ref-work-scroll"><table class="ags-ref-wtbl">' +
          '<thead><tr><th>' + wColHdr + '</th><th>NEED</th><th>FIXED</th><th>TO PLACE</th></tr></thead>' +
          '<tbody>' + wRows.map(function (r) {
            var label = wTab === 'subjects' ? (r.shortName || r.name) : (wTab === 'classes' ? r.className : r.name);
            return '<tr>' +
              '<td class="ags-ref-wname">' + esc(label) + '</td>' +
              '<td class="ags-ref-wnum">' + esc(r.need) + '</td>' +
              '<td class="ags-ref-wnum">' + esc(r.fixed) + '</td>' +
              '<td class="ags-ref-wnum is-bold">' + esc(r.toPlace) + '</td>' +
            '</tr>';
          }).join('') + '</tbody>' +
        '</table></div>'
      : '<div class="ags-ref-work-empty">No remaining curriculum workload rows to display.</div>';

    var feasHtml = '';
    if (!data || m.loading) {
      feasHtml = '<div class="ags-ref-feas is-idle"><div class="ags-ref-card-title">Feasibility check</div><p>Waiting for verification results\u2026</p></div>';
    } else if (!feas.ran) {
      feasHtml = '<div class="ags-ref-feas is-idle"><div class="ags-ref-card-title">Feasibility check</div><p>Runs once verification passes. It compares free slots with the remaining hours, including lab blocks that need consecutive periods.</p></div>';
    } else if (!feas.ok) {
      feasHtml = '<div class="ags-ref-feas is-err">' +
        '<div class="ags-ref-feas-hd"><span>&#10005; Feasibility blocked</span><span>' + esc((feas.blockers || []).length) + '</span></div>' +
        '<ul class="ags-ref-feas-list">' + (feas.blockers || []).slice(0, 5).map(function (b) {
          return '<li>' + esc(b.message) + '</li>';
        }).join('') + '</ul>' +
      '</div>';
    } else {
      feasHtml = '<div class="ags-ref-feas is-ok">' +
        '<div class="ags-ref-feas-hd"><span>&#10003; Feasible \u00B7 ready to generate</span><span>OK</span></div>' +
        '<p>Remaining hours fit inside open non-clashing windows, including 3-period consecutive lab blocks.</p>' +
        ((feas.warnings && feas.warnings.length)
          ? '<ul class="ags-ref-feas-warn">' + feas.warnings.slice(0, 3).map(function (w) { return '<li>' + esc(w.message) + '</li>'; }).join('') + '</ul>'
          : '') +
      '</div>';
    }

    var canRun = Boolean(data && !m.loading && !m.verifying && ver.errorCount === 0 && feas.ran && feas.ok);
    var footNote = '';
    if (m.loading || m.verifying) {
      footNote = '<span class="ags-ref-foot-note is-muted">Re-verifying occupancy and remaining hours\u2026</span>';
    } else if (ver.errorCount > 0) {
      footNote = '<span class="ags-ref-foot-note is-err">&#9888; ' + esc(ver.errorCount) + ' error' + (ver.errorCount === 1 ? '' : 's') + ' block AutoGen. Resolve the clash or skip conflicting classes.</span>';
    } else if (feas.ran && !feas.ok) {
      footNote = '<span class="ags-ref-foot-note is-err">&#10005; Feasibility check failed. Resolve the blocker above before running.</span>';
    } else if (canRun) {
      footNote = '<span class="ags-ref-foot-note is-ok">&#10003; All accounted matrices verified &amp; feasible \u00B7 writes to Dev draft.</span>';
    }

    var ctaLabel = m.action === 'test' ? 'Run Pre-Flight Check' : 'Run AutoGen';

    return '<div class="ags-ref-backdrop" id="ags-ref-verify-modal" role="dialog" aria-modal="true" aria-labelledby="ags-ref-modal-title">' +
      '<div class="ags-ref-modal">' +
        '<div class="ags-ref-modal-hd">' +
          '<div class="ags-ref-hd-left">' +
            '<div class="ags-ref-eyebrow">AUTOGEN \u00B7 PRE-RUN CHECK</div>' +
            '<h3 id="ags-ref-modal-title" class="ags-ref-modal-title">Verify class matrices</h3>' +
            '<p class="ags-ref-modal-sub">Accounted classes keep their slots. Their faculty and room schedules freeze, and AutoGen fills only what is left.</p>' +
          '</div>' +
          '<div class="ags-ref-hd-right">' +
            '<span class="ags-ref-badge is-coral">Frozen from Production</span>' +
            '<span class="ags-ref-badge is-lav">Writes to Dev draft</span>' +
            '<button type="button" class="ags-ref-close" id="ags-ref-close-btn" aria-label="Close">\u00D7</button>' +
          '</div>' +
        '</div>' +
        '<div class="ags-ref-steps">' +
          '<div class="ags-ref-step is-done"><span class="ags-ref-step-num">&#10003;</span><span>Select classes</span></div>' +
          '<span class="ags-ref-step-line"></span>' +
          '<div class="ags-ref-step ' + (step2Done ? 'is-done' : 'is-act') + '"><span class="ags-ref-step-num">' + (step2Done ? '&#10003;' : '2') + '</span><span>Verify and lock</span></div>' +
          '<span class="ags-ref-step-line"></span>' +
          '<div class="ags-ref-step ' + (step3Done ? 'is-done' : (step2Done ? 'is-act' : '')) + '"><span class="ags-ref-step-num">' + (step3Done ? '&#10003;' : '3') + '</span><span>Feasibility</span></div>' +
          '<span class="ags-ref-step-line"></span>' +
          '<div class="ags-ref-step ' + (canRun ? 'is-act' : '') + '"><span class="ags-ref-step-num">4</span><span>Generate</span></div>' +
        '</div>' +
        '<div class="ags-ref-strip">' +
          '<div class="ags-ref-strip-left">' +
            '<div class="ags-ref-eyebrow">SELECTED FOR AUTOGEN</div>' +
            '<div class="ags-ref-sel-names">' + esc(selText || 'Selected workspace classes') + '</div>' +
            '<div class="ags-ref-sel-sub">' + esc(selSub) + '</div>' +
          '</div>' +
          '<div class="ags-ref-kpis">' +
            '<div class="ags-ref-kpi"><div class="ags-ref-kpi-v">' + esc(sum.accountedCount) + ' / ' + esc(sum.totalClasses) + '</div><div class="ags-ref-kpi-l">classes accounted</div></div>' +
            '<div class="ags-ref-kpi"><div class="ags-ref-kpi-v">' + esc(sum.frozenFacultyCount) + '</div><div class="ags-ref-kpi-l">faculty schedules frozen</div></div>' +
            '<div class="ags-ref-kpi"><div class="ags-ref-kpi-v">' + esc(sum.frozenRoomCount) + '</div><div class="ags-ref-kpi-l">room schedules frozen</div></div>' +
          '</div>' +
        '</div>' +
        (m.error ? '<div class="ags-ref-err">' + esc(m.error) + '</div>' : '') +
        '<div class="ags-ref-grid">' +
          '<div class="ags-ref-left-col">' +
            '<div class="ags-ref-col-hd">' +
              '<h4>Production classes by department</h4>' +
              '<span>Selected classes are not listed here</span>' +
            '</div>' +
            '<div class="ags-ref-depts" id="ags-ref-list">' + deptsHtml + '</div>' +
            '<p class="ags-ref-legend"><strong>Account</strong> freezes the class and its faculty and room slots. <strong>Skip</strong> ignores it, so check shared faculty and rooms before skipping.</p>' +
          '</div>' +
          '<div class="ags-ref-side-col">' +
            '<div class="ags-ref-card">' +
              '<div class="ags-ref-card-hd"><span class="ags-ref-card-title">Verification</span>' + verBadge + '</div>' +
              '<div class="ags-ref-chk-list">' +
                renderCheckItem('Faculty double-booked', ver.facultyClashes, false, 'faculty_clash') +
                renderCheckItem('Room double-booked', ver.roomClashes, false, 'room_clash') +
                renderCheckItem('Missing faculty or room', ver.missingAssignments, false, 'missing') +
                renderCheckItem('Skipped but shares resources', ver.skippedSharedWarnings, true, 'skipped_warn') +
              '</div>' +
            '</div>' +
            '<div class="ags-ref-card">' +
              '<div class="ags-ref-card-hd">' +
                '<span class="ags-ref-card-title">Remaining workload</span>' +
                '<div class="ags-ref-whead-r">' +
                  '<div class="ags-ref-wtabs">' +
                    '<button type="button" class="ags-ref-wtab' + (wTab === 'faculty' ? ' is-act' : '') + '" data-ags-ref-wtab="faculty">Faculty</button>' +
                    '<button type="button" class="ags-ref-wtab' + (wTab === 'subjects' ? ' is-act' : '') + '" data-ags-ref-wtab="subjects">Subjects</button>' +
                    '<button type="button" class="ags-ref-wtab' + (wTab === 'classes' ? ' is-act' : '') + '" data-ags-ref-wtab="classes">Classes</button>' +
                  '</div>' +
                  '<span class="ags-ref-card-sub">Periods per week</span>' +
                '</div>' +
              '</div>' +
              wTableHtml +
            '</div>' +
            feasHtml +
          '</div>' +
        '</div>' +
        '<div class="ags-ref-footer">' +
          '<div class="ags-ref-foot-status">' + footNote + '</div>' +
          '<div class="ags-ref-actions">' +
            '<button type="button" class="ags-ref-btn ags-ref-btn-cancel" id="ags-ref-cancel-btn">Cancel</button>' +
            '<button type="button" class="ags-ref-btn ags-ref-btn-reverify" id="ags-ref-reverify-btn"' + (m.loading || m.verifying ? ' disabled' : '') + '>' + (m.verifying ? 'Verifying\u2026' : 'Re-verify') + '</button>' +
            '<button type="button" class="ags-ref-btn ags-ref-btn-run' + (canRun ? ' is-ready' : '') + '" id="ags-ref-confirm-btn"' + (!canRun ? ' disabled' : '') + '>' + ctaLabel + '</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ── Delegated Event Handling ───────────────────────────────────────────────────
  function onRootClick(e) {
    var target = e.target;
    if (!target || typeof target.closest !== 'function') return;

    if (target.id === 'ags-ref-verify-modal' || target.closest('#ags-ref-close-btn') || target.closest('#ags-ref-cancel-btn')) {
      closeReferenceVerifyModal();
      return;
    }
    if (target.closest('#ags-ref-reverify-btn')) {
      runMatrixVerification();
      return;
    }
    if (target.closest('#ags-ref-confirm-btn')) {
      confirmReferenceVerifyModal();
      return;
    }
    var bulkBtn = target.closest('[data-ags-ref-dept-bulk]');
    if (bulkBtn) {
      e.stopPropagation();
      toggleVerifyDeptBulk(bulkBtn.getAttribute('data-ags-ref-dept-id'), bulkBtn.getAttribute('data-ags-ref-dept-bulk'));
      return;
    }
    var deptToggleBtn = target.closest('[data-ags-ref-dept-toggle]');
    if (deptToggleBtn) {
      var dId = deptToggleBtn.getAttribute('data-ags-ref-dept-toggle');
      if (dId) {
        _st.refVerifyModal.expandedDepts[dId] = !_st.refVerifyModal.expandedDepts[dId];
        renderAndBind();
      }
      return;
    }
    var toggleModeBtn = target.closest('[data-ags-ref-toggle-cid]');
    if (toggleModeBtn) {
      toggleVerifyClassMode(
        toggleModeBtn.getAttribute('data-ags-ref-toggle-cid'),
        toggleModeBtn.getAttribute('data-ags-ref-toggle-mode')
      );
      return;
    }
    var wTabBtn = target.closest('[data-ags-ref-wtab]');
    if (wTabBtn) {
      _st.refVerifyModal.workloadTab = wTabBtn.getAttribute('data-ags-ref-wtab') || 'faculty';
      renderAndBind();
      return;
    }

    var viewBtn = target.closest('[data-ags-view]');
    if (viewBtn) {
      _st.viewMode = canonicalViewMode(viewBtn.getAttribute('data-ags-view'));
      _st.ruleBookOpen = false;
      if (_st.viewMode !== 'studio') {
        syncRunIdToUrl('');
        loadRunHistory({ silent: true });
        loadDraftWorkspaces({ silent: true });
      } else if (_st.runId) {
        syncRunIdToUrl(preferredRunUrlKey(_st.run, _st.runId));
      }
      renderAndBind();
      return;
    }

    var stepBtn = target.closest('[data-ags-step]');
    if (stepBtn && !stepBtn.disabled) {
      var nextS = canonicalStep(stepBtn.getAttribute('data-ags-step'));
      if (canJumpToStep(nextS)) {
        _st.ruleBookOpen = false;
        _st.matrixView = null;
        _st.step = nextS;
        if (nextS === 'run') startRunTabVerification(false);
        else renderAndBind();
      }
      return;
    }

    var navBtn = target.closest('[data-ags-nav]');
    if (navBtn) {
      var targetStep = canonicalStep(navBtn.getAttribute('data-ags-nav'));
      if (canJumpToStep(targetStep)) {
        _st.ruleBookOpen = false;
        _st.matrixView = null;
        _st.step = targetStep;
        if (targetStep === 'run') startRunTabVerification(false);
        else renderAndBind();
      }
      return;
    }

    var helpBtn = target.closest('[data-ags-help-url]');
    if (helpBtn) {
      var helpUrl = helpBtn.getAttribute('data-ags-help-url');
      if (helpUrl) window.location.href = helpUrl;
      return;
    }

    var wsModeBtn = target.closest('[data-ags-ws-mode]');
    if (wsModeBtn) {
      _st.wsMode = wsModeBtn.getAttribute('data-ags-ws-mode') === 'existing' ? 'existing' : 'new';
      if (_st.wsMode === 'new') {
        _st.workspaceId = '';
        _st.wsIsNew = false;
        _st.strategy = 'overwrite';
      } else if (!_st.workspaceId && _st.workspaces.length) {
        _st.workspaceId = String(_st.workspaces[0]._id);
      }
      _st.selectedClassIds = [];
      _st.testResult = null;
      renderAndBind();
      return;
    }

    var pickBatch = target.closest('[data-ags-pick-batch]');
    if (pickBatch) {
      _st.newBatch = pickBatch.getAttribute('data-ags-pick-batch') || '';
      _st.selectedClassIds = [];
      _st.workspaceId = '';
      _st.testResult = null;
      _st.createError = '';
      renderAndBind();
      return;
    }

    var pickWs = target.closest('[data-ags-pick-ws]');
    if (pickWs) {
      _st.workspaceId = pickWs.getAttribute('data-ags-pick-ws') || '';
      _st.wsIsNew = false;
      _st.selectedClassIds = [];
      _st.testResult = null;
      renderAndBind();
      return;
    }

    var toggleCls = target.closest('[data-ags-toggle-class]');
    if (toggleCls) {
      var cid = toggleCls.getAttribute('data-ags-toggle-class');
      var pool = classesInScope().map(function (c) { return String(c._id || c.id); });
      if (!_st.selectedClassIds.length) _st.selectedClassIds = pool.slice();
      var idx = _st.selectedClassIds.indexOf(cid);
      if (idx === -1) _st.selectedClassIds.push(cid);
      else if (_st.selectedClassIds.length > 1) _st.selectedClassIds.splice(idx, 1);
      _st.testResult = null;
      renderAndBind();
      return;
    }

    var onlyCls = target.closest('[data-ags-only-class]');
    if (onlyCls) {
      var onlyId = onlyCls.getAttribute('data-ags-only-class');
      _st.selectedClassIds = [onlyId];
      _st.scope = 'single_class';
      _st.targetClassId = onlyId;
      _st.testResult = null;
      renderAndBind();
      return;
    }

    var stratBtn = target.closest('[data-ags-strategy]');
    if (stratBtn && !stratBtn.disabled) {
      _st.strategy = stratBtn.getAttribute('data-ags-strategy') || 'overwrite';
      _st.testResult = null;
      renderAndBind();
      return;
    }

    var staffBtn = target.closest('[data-ags-staff]');
    if (staffBtn) {
      _st.staffingMode = staffBtn.getAttribute('data-ags-staff') || 'keep';
      _st.testResult = null;
      renderAndBind();
      return;
    }

    var satBtn = target.closest('[data-ags-sat]');
    if (satBtn) {
      _st.saturdayMode = satBtn.getAttribute('data-ags-sat') || 'Mode 1';
      _st.testResult = null;
      renderAndBind();
      return;
    }

    var budgetBtn = target.closest('[data-ags-budget]');
    if (budgetBtn) {
      _st.timeBudget = budgetBtn.getAttribute('data-ags-budget') || 'auto';
      renderAndBind();
      return;
    }

    if (target.closest('#ags-select-all-conds')) {
      var cat = _st.conditionsCatalog && Array.isArray(_st.conditionsCatalog.selectable)
        ? _st.conditionsCatalog.selectable.map(function (c) { return c.id; })
        : SELECTABLE_DEFAULTS.slice();
      _st.selectedConditions = cat;
      _st.testResult = null;
      renderAndBind();
      return;
    }
    if (target.closest('#ags-clear-conds')) {
      _st.selectedConditions = [];
      _st.testResult = null;
      renderAndBind();
      return;
    }

    if (target.closest('#ags-open-rulebook-btn')) {
      if (typeof window !== 'undefined' && typeof window.switchTab === 'function') {
        window.switchTab('rulebook');
        return;
      }
      _st.ruleBookOpen = true;
      renderAndBind();
      return;
    }
    if (target.closest('#ags-close-rulebook-btn')) {
      _st.ruleBookOpen = false;
      renderAndBind();
      return;
    }

    var rbCat = target.closest('[data-ags-rb-cat]');
    if (rbCat) {
      _st.ruleBookCat = rbCat.getAttribute('data-ags-rb-cat') || 'all';
      renderAndBind();
      return;
    }

    var rbFilter = target.closest('[data-ags-rb-filter]');
    if (rbFilter) {
      _st.ruleBookFilter = rbFilter.getAttribute('data-ags-rb-filter') || 'all';
      renderAndBind();
      return;
    }

    var rbJump = target.closest('[data-ags-rb-jump]');
    if (rbJump) {
      _st.ruleBookSelectedId = rbJump.getAttribute('data-ags-rb-jump') || '';
      renderAndBind();
      var jumpedRow = _mountEl && _mountEl.querySelector('.ags-rb-row.is-selected');
      if (jumpedRow && typeof jumpedRow.scrollIntoView === 'function') {
        jumpedRow.scrollIntoView({ block: 'nearest' });
      }
      return;
    }

    var rbRow = target.closest('[data-ags-rb-row]');
    if (rbRow && !target.closest('.ags-switch')) {
      _st.ruleBookSelectedId = rbRow.getAttribute('data-ags-rb-row') || '';
      renderAndBind();
      return;
    }

    var testBtn = target.closest('#ags-run-test-btn');
    if (testBtn) {
      runPreflightTest(testBtn);
      return;
    }
    if (target.closest('#ags-start-run-btn')) {
      startAutoGenRun();
      return;
    }
    if (target.closest('#ags-run-again-btn') || target.closest('#ags-new-run-btn') || target.closest('#ags-first-run-btn') || target.closest('.ags-rerun-setup-btn')) {
      resetToSetup();
      return;
    }
    if (target.closest('#ags-stop-run-btn')) {
      stopActiveRun();
      return;
    }
    if (target.closest('#ags-copy-track-btn')) {
      var tid = (_st.run && _st.run.trackId) || _st.runId;
      if (tid && root.navigator && root.navigator.clipboard) {
        root.navigator.clipboard.writeText(tid).catch(function () {});
      }
      _st.copiedTrackId = tid;
      showMsg('Track ID copied.', 'info');
      renderAndBind();
      return;
    }
    if (target.closest('#ags-dismiss-conflict-btn')) {
      _st.concurrencyConflict = false;
      renderAndBind();
      return;
    }
    if (target.closest('#ags-dismiss-val-btn')) {
      _st.runTabState = null;
      _st.validationResult = null;
      _st.clashPlan = null;
      _st.applyError = '';
      renderAndBind();
      return;
    }
    if (target.closest('#ags-dismiss-edits-btn')) {
      _st.editedClasses = [];
      renderAndBind();
      return;
    }

    var pickClass = target.closest('[data-ags-pick-class]');
    if (pickClass) {
      _st.activePickClassId = pickClass.getAttribute('data-ags-pick-class') || '';
      renderAndBind();
      return;
    }

    var optBtn = target.closest('.ags-pick-opt-btn');
    if (optBtn && !optBtn.disabled) {
      var pickCid = optBtn.getAttribute('data-class-id');
      var pickOpt = Number(optBtn.getAttribute('data-option'));
      if (pickCid && (pickOpt === 1 || pickOpt === 2)) {
        _st.selections[pickCid] = pickOpt;
        _st.bulkPickMode = 'custom';
        _st.validationResult = null;
        _st.applyError = '';
        renderAndBind();
      }
      return;
    }

    if (target.closest('#ags-pick-best-all-btn')) {
      ((_st.run && _st.run.classResults) || []).forEach(function (cr) {
        _st.selections[String(cr.classId)] = pickBestOptionForClass(cr);
      });
      _st.bulkPickMode = 'best';
      _st.validationResult = null;
      renderAndBind();
      return;
    }

    if (target.closest('#ags-pick-all-1-btn') || target.closest('#ags-pick-all-2-btn')) {
      var allOpt = target.closest('#ags-pick-all-2-btn') ? 2 : 1;
      ((_st.run && _st.run.classResults) || []).forEach(function (cr) {
        var avail = (cr.options || []).find(function (o) { return Number(o.option) === allOpt && o.state !== 'failed'; });
        if (avail) _st.selections[String(cr.classId)] = allOpt;
      });
      _st.bulkPickMode = String(allOpt);
      _st.validationResult = null;
      renderAndBind();
      return;
    }

    var previewTab = target.closest('[data-ags-preview-tab]');
    if (previewTab) {
      _st.previewTab = previewTab.getAttribute('data-ags-preview-tab') || 'selected';
      renderAndBind();
      return;
    }

    var runsFilter = target.closest('[data-ags-runs-filter]');
    if (runsFilter) {
      _st.runsFilter = runsFilter.getAttribute('data-ags-runs-filter') || 'all';
      renderAndBind();
      return;
    }

    var toggleRun = target.closest('[data-ags-toggle-run]');
    if (toggleRun) {
      var rid = toggleRun.getAttribute('data-ags-toggle-run');
      var cur = Boolean(_st.expandedRunIds[rid]);
      _st.expandedRunIds[rid] = !cur;
      renderAndBind();
      return;
    }

    var histOpenBtn = target.closest('.ags-history-open-run-btn');
    if (histOpenBtn) {
      openRun(histOpenBtn.getAttribute('data-run-id') || '');
      return;
    }

    var histMatrixBtn = target.closest('.ags-history-open-matrix-btn');
    if (histMatrixBtn) {
      viewOptionMatrix(histMatrixBtn.getAttribute('data-run-id') || '', Number(histMatrixBtn.getAttribute('data-option') || 1), '');
      return;
    }

    var openOptMatrixBtn = target.closest('.ags-open-opt-matrix-btn');
    if (openOptMatrixBtn) {
      viewOptionMatrix(_st.runId, Number(openOptMatrixBtn.getAttribute('data-option') || 1), openOptMatrixBtn.getAttribute('data-class-id') || '');
      return;
    }

    var matrixOption = target.closest('[data-ags-matrix-option]');
    if (matrixOption && _st.matrixView) {
      _st.matrixView.option = Number(matrixOption.getAttribute('data-ags-matrix-option'));
      renderAndBind();
      return;
    }
    var matrixClass = target.closest('[data-ags-matrix-class]');
    if (matrixClass && _st.matrixView) {
      _st.matrixView.classId = matrixClass.getAttribute('data-ags-matrix-class') || '';
      _st.activePickClassId = _st.matrixView.classId;
      renderAndBind();
      return;
    }
    if (target.closest('#ags-matrix-close-btn')) {
      _st.matrixView = null;
      renderAndBind();
      return;
    }

    var draftArchiveBtn = target.closest('.ags-draft-archive-btn');
    if (draftArchiveBtn) {
      archiveDraftWorkspace(draftArchiveBtn.getAttribute('data-ws-id') || '', draftArchiveBtn);
      return;
    }

    if (target.closest('#ags-run-clash-fix-btn')) {
      runClashFixEngine();
      return;
    }
    if (target.closest('#ags-test-clash-fix-btn')) {
      testResolveClashes();
      return;
    }
    var proceedClashBtn = target.closest('.ags-proceed-clash-btn');
    if (proceedClashBtn) {
      applyResolvedClashes(proceedClashBtn.getAttribute('data-clash-key') || '');
      return;
    }
    if (target.closest('#ags-apply-clash-fixes-btn')) {
      applyResolvedClashes('');
      return;
    }
    if (target.closest('#ags-clash-retry-btn')) {
      startRunTabVerification(true);
      return;
    }
    if (target.closest('#ags-open-run-tab-btn')) {
      _st.viewMode = 'studio';
      _st.step = 'choose';
      startRunTabVerification(true);
      return;
    }
    if (target.closest('#ags-edit-in-matrix-btn')) {
      editWorkspaceAllClassesInMatrix();
      return;
    }
    if (target.closest('#ags-dismiss-run-tab-btn')) {
      stopRunTabTimer();
      _st.viewMode = 'studio';
      _st.step = 'setup';
      renderAndBind();
      return;
    }
    if (target.closest('#ags-auto-align-clashes-btn')) {
      autoAlignMixedClashes();
      return;
    }
    if (target.closest('#ags-fix-all-clashes-run-btn')) {
      fixAllClashesInOneRepairRun();
      return;
    }

    if (target.closest('#ags-validate-sel-btn')) {
      validateCurrentSelection();
      return;
    }
    if (target.closest('#ags-apply-btn')) {
      applySelectedOptions(false, false, true);
      return;
    }
    if (target.closest('#ags-force-stale-apply-btn')) {
      applySelectedOptions(false, true, true);
      return;
    }
    if (target.closest('#ags-force-mixed-apply-btn')) {
      applySelectedOptions(true, false);
      return;
    }
    if (target.closest('#ags-replace-edits-btn')) {
      applySelectedOptions(false, true);
      return;
    }
    if (target.closest('#ags-open-ws-btn')) {
      var openWs = (_st.run && _st.run.workspaceId) || _st.workspaceId;
      if (openWs && typeof root.openWorkspacePage === 'function') root.openWorkspacePage(String(openWs));
      return;
    }

    if (target.closest('#ags-autofill-rooms-btn')) {
      autoFillPrimaryRooms();
      return;
    }
    if (target.closest('#ags-save-rooms-btn')) {
      savePrimaryRooms(false).then(function (ok) {
        if (ok) runPreflightTest();
      });
      return;
    }

    var relaxBtn = target.closest('#ags-relax-rerun-btn');
    if (relaxBtn) {
      relaxRulesAndRerun(relaxBtn.getAttribute('data-relax-rules') || '');
      return;
    }
    if (target.closest('#ags-repair-complete-btn')) {
      repairAndCompletePartialRun();
      return;
    }
    if (target.closest('#ags-rerun-5m-btn')) {
      rerunFullBudgetSearch();
      return;
    }
    if (target.closest('#ags-save-and-open-matrix-btn')) {
      saveAndOpenMatrix();
      return;
    }

    var gotoView = target.closest('.ags-goto-view-btn');
    if (gotoView && typeof root.switchTab === 'function') {
      root.switchTab(gotoView.getAttribute('data-view') || 'grid');
      return;
    }
    if (target.closest('#ags-switch-dev-btn') && typeof root.switchEnv === 'function') {
      root.switchEnv('development').then(renderAndBind).catch(renderAndBind);
      return;
    }
    if (target.closest('#ags-back-matrix-btn')) {
      syncRunIdToUrl('');
      if (typeof root.switchTab === 'function') root.switchTab('grid');
    }
  }

  function onRootChange(e) {
    var target = e.target;
    if (!target) return;
    if (target.classList && target.classList.contains('ags-proom-sel')) {
      var pcid = target.getAttribute('data-ags-proom-class');
      if (pcid) {
        _st.primaryRoomDrafts[pcid] = target.value || '';
        _st.roomSaveError = '';
        _st.testResult = null;
        renderAndBind();
      }
      return;
    }
    if (target.id === 'ags-confirm-subjset-cb') {
      _st.subjectSetConfirmed = Boolean(target.checked);
      return;
    }
    if (target.classList && target.classList.contains('ags-cat-toggle-cb')) {
      var catKey = target.getAttribute('data-cat');
      var info = sectionCounts(catKey);
      var turnOn = Boolean(target.checked);
      info.items.forEach(function (c) {
        var idx = _st.selectedConditions.indexOf(c.id);
        if (turnOn && idx === -1) _st.selectedConditions.push(c.id);
        if (!turnOn && idx !== -1) _st.selectedConditions.splice(idx, 1);
      });
      _st.testResult = null;
      renderAndBind();
      return;
    }
    if (target.classList && target.classList.contains('ags-cond-cb')) {
      var id = target.value;
      var idx = _st.selectedConditions.indexOf(id);
      if (target.checked && idx === -1) _st.selectedConditions.push(id);
      else if (!target.checked && idx !== -1) _st.selectedConditions.splice(idx, 1);
      _st.testResult = null;
      renderAndBind();
    }
  }

  function onRootInput(e) {
    var target = e.target;
    if (!target) return;
    if (target.id === 'ags-new-name') {
      _st.newName = target.value || '';
      return;
    }
    if (target.id === 'ags-rb-search') {
      _st.ruleBookSearch = target.value || '';
      renderAndBind();
      var inp = _mountEl && _mountEl.querySelector('#ags-rb-search');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
      return;
    }
    if (target.id === 'ags-ref-search') {
      _st.refVerifyModal.search = target.value || '';
      syncRefVerifyModalPortal();
      var rInp = (typeof document !== 'undefined' && document.getElementById('ags-ref-search'))
        || (_mountEl && _mountEl.querySelector('#ags-ref-search'));
      if (rInp) { rInp.focus(); rInp.setSelectionRange(rInp.value.length, rInp.value.length); }
      return;
    }
    if (target.id === 'ags-history-search') {
      _st.historySearch = target.value || '';
      renderAndBind();
      var hInp = _mountEl && _mountEl.querySelector('#ags-history-search');
      if (hInp) { hInp.focus(); hInp.setSelectionRange(hInp.value.length, hInp.value.length); }
    }
  }

  function attachListeners(el) {
    if (!el || _boundEl === el) return;
    if (_boundEl) {
      _boundEl.removeEventListener('click', onRootClick);
      _boundEl.removeEventListener('change', onRootChange);
      _boundEl.removeEventListener('input', onRootInput);
    }
    el.addEventListener('click', onRootClick);
    el.addEventListener('change', onRootChange);
    el.addEventListener('input', onRootInput);
    _boundEl = el;
  }

  function syncAutogenGlider() {
    if (!_mountEl || typeof window === 'undefined') return;
    var rail = _mountEl.querySelector('.ags-view-pills.tt-hub-pills');
    var glider = rail ? rail.querySelector('.tt-hub-pill-glider') : null;
    var activeBtn = rail ? rail.querySelector('.tt-hub-filter-btn.is-active') : null;
    if (!rail || !glider || !activeBtn) return;
    var x = activeBtn.offsetLeft;
    var w = activeBtn.offsetWidth;
    if (!w) return;
    _lastAgsGliderRect = { x: x, w: w };
    rail.style.setProperty('--tt-glider-x', x + 'px');
    rail.style.setProperty('--tt-glider-w', w + 'px');
    glider.style.opacity = '1';
  }

  var _portalEl = null;

  function syncRefVerifyModalPortal() {
    if (typeof document === 'undefined' || !document.body) return false;
    var modalHtml = renderReferenceVerifyModal();
    if (!modalHtml) {
      if (_portalEl) {
        _portalEl.removeEventListener('click', onRootClick);
        _portalEl.removeEventListener('input', onRootInput);
        _portalEl.remove();
        _portalEl = null;
      }
      return true;
    }
    var prevList = _portalEl ? _portalEl.querySelector('#ags-ref-list') : null;
    var savedListScroll = prevList ? prevList.scrollTop : 0;
    if (!_portalEl || !_portalEl.parentNode) {
      _portalEl = document.getElementById('ags-ref-modal-host');
      if (!_portalEl) {
        _portalEl = document.createElement('div');
        _portalEl.id = 'ags-ref-modal-host';
        _portalEl.className = 'ags-portal-host';
        document.body.appendChild(_portalEl);
      }
      _portalEl.removeEventListener('click', onRootClick);
      _portalEl.removeEventListener('input', onRootInput);
      _portalEl.addEventListener('click', onRootClick);
      _portalEl.addEventListener('input', onRootInput);
    }
    _portalEl.innerHTML = modalHtml;
    if (savedListScroll > 0) {
      var nextList = _portalEl.querySelector('#ags-ref-list');
      if (nextList) nextList.scrollTop = savedListScroll;
    }
    return true;
  }

  function renderAndBind() {
    if (!_mountEl) return;
    var prevRbList = _mountEl.querySelector('#ags-rb-list');
    var savedRbScroll = prevRbList ? prevRbList.scrollTop : 0;
    var canPortal = typeof document !== 'undefined' && Boolean(document.body);
    _mountEl.innerHTML = render({ skipPortalModal: canPortal });
    if (canPortal) syncRefVerifyModalPortal();
    attachListeners(_mountEl);
    syncTopbarViewsSlot(false);
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(syncAutogenGlider);
    } else {
      syncAutogenGlider();
    }
    if (savedRbScroll > 0) {
      var nextRbList = _mountEl.querySelector('#ags-rb-list');
      if (nextRbList) nextRbList.scrollTop = savedRbScroll;
    }
  }

  function mount(containerEl, opts) {
    _mountEl = containerEl || (typeof document !== 'undefined' ? document.getElementById('tt-full-page-container') : null);
    if (opts && opts.fresh) {
      resetToSetup();
      _st.workspaceId = opts.workspaceId ? String(opts.workspaceId) : '';
      _st.wsMode = _st.workspaceId ? 'existing' : 'new';
      if (opts.classId) {
        _st.targetClassId = String(opts.classId);
        _st.selectedClassIds = [String(opts.classId)];
        _st.scope = 'single_class';
      }
    } else {
      if (opts && opts.workspaceId) {
        _st.workspaceId = String(opts.workspaceId);
        _st.wsMode = 'existing';
      }
      if (opts && opts.classId) {
        _st.targetClassId = String(opts.classId);
        _st.selectedClassIds = [String(opts.classId)];
      }
    }
    if (_mountEl) attachListeners(_mountEl);
    syncTopbarViewsSlot(true);
    bootstrapData(opts && opts.runId ? String(opts.runId) : '');
  }

  function unmount() {
    stopPolling();
    stopRunTabTimer();
    syncRunIdToUrl('');
    syncTopbarViewsSlot(false);
    _st.runId = '';
    if (_boundEl) {
      _boundEl.removeEventListener('click', onRootClick);
      _boundEl.removeEventListener('change', onRootChange);
      _boundEl.removeEventListener('input', onRootInput);
      _boundEl = null;
    }
    if (_portalEl) {
      _portalEl.removeEventListener('click', onRootClick);
      _portalEl.removeEventListener('input', onRootInput);
      _portalEl.remove();
      _portalEl = null;
    }
    _st.refVerifyModal.open = false;
    _mountEl = null;
  }

  function onVisibilityChange() {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      stopPolling();
    } else if (_mountEl && _st.runId && (!_st.run || !isTerminalStatus(_st.run.status))) {
      schedulePoll(_st.runId);
    }
  }

  function onRootKeydown(e) {
    if (e && e.key === 'Escape' && _st.refVerifyModal && _st.refVerifyModal.open) {
      e.preventDefault();
      closeReferenceVerifyModal();
    }
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('keydown', onRootKeydown);
  }
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('pagehide', stopPolling);
  }

  var api = {
    render: render,
    renderViewToggle: renderViewToggleHtml,
    syncTopbarViewsSlot: syncTopbarViewsSlot,
    mount: mount,
    unmount: unmount,
    openRun: openRun,
    syncRunIdToUrl: syncRunIdToUrl,
    _getState: function () { return _st; },
    _setStateForTest: function (patch) {
      if (patch && typeof patch === 'object') Object.assign(_st, patch);
    },
    _renderMiniGridForTest: renderMiniGrid
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.TTAutogen = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
