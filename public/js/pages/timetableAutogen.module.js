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

  var THEORY_COLORS = ['ags-cell-lavender', 'ags-cell-mint', 'ags-cell-periwinkle', 'ags-cell-peach', 'ags-cell-teal'];
  var LAB_COLORS = ['ags-cell-lab-green', 'ags-cell-lab-teal', 'ags-cell-lab-indigo'];

  var _mountEl = null;
  var _pollTimer = null;
  var _boundEl = null;
  var _loadingBoot = false;

  var _st = {
    viewMode: 'studio',       // 'studio' | 'runs' (also accepts legacy 'drafts' | 'history')
    step: 'setup',            // 'setup' | 'generate' | 'choose' (maps legacy 'scope','strategy','test','autogen','pick')
    wsMode: 'new',            // 'new' | 'existing'
    workspaces: [],
    workspaceId: '',
    wsIsNew: false,
    deptClassIds: [],
    mainDrafts: [],
    newBatch: '',
    newName: '',
    selectedClassIds: [],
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
    confirmMixedClashes: false,
    applying: false,
    applyResult: null,
    applyError: '',
    copiedTrackId: ''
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
      root.showToast(msg, type || 'info');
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
    if (s === 'pick' || s === 'choose') return 'choose';
    return 'setup';
  }

  function canonicalViewMode(raw) {
    var v = String(raw || 'studio').toLowerCase();
    if (v === 'drafts' || v === 'history' || v === 'runs') return 'runs';
    return 'studio';
  }

  function stepNum(step) {
    var s = canonicalStep(step);
    return s === 'generate' ? 2 : (s === 'choose' ? 3 : 1);
  }

  function canJumpToStep(step) {
    var s = canonicalStep(step);
    if (s === 'setup') return true;
    if (s === 'generate') return Boolean(_st.runId && _st.run);
    if (s === 'choose') return Boolean(_st.run && Array.isArray(_st.run.classResults) && _st.run.classResults.length > 0);
    return false;
  }

  function getUrlRunId() {
    try {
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

  function resolveTimingLabel(c) {
    var code = (c && (c.timingSetCode || c.timingSet)) || '';
    if (!code) return 'Set 1';
    return String(code).replace(/^SET_?/i, 'Set ');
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
    var singleOnly = _st.scope === 'single_class' || picked.length === 1;
    var targetId = singleOnly && picked[0] ? String(picked[0]._id || picked[0].id) : (_st.targetClassId || null);
    var payload = {
      workspaceId: _st.workspaceId,
      scope: singleOnly ? 'single_class' : 'batch',
      strategy: _st.strategy || 'overwrite',
      staffingMode: _st.staffingMode || 'keep',
      saturdayMode: _st.saturdayMode || 'Mode 1',
      conditions: _st.selectedConditions.slice()
    };
    if (singleOnly && targetId) payload.targetClassId = targetId;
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
    if (slot.subjectCode) return String(slot.subjectCode);
    var md = getMasterData();
    var found = (md.subjects || []).find(function (s) { return String(s._id) === String(slot.subjectId || ''); });
    return found ? (found.code || found.courseCode || found.name || '') : (slot.subjectName || slot.subject || '');
  }

  function lookupSubjectLabel(slot) {
    if (!slot) return '';
    var md = getMasterData();
    var found = (md.subjects || []).find(function (s) { return String(s._id) === String(slot.subjectId || ''); });
    if (found) return found.code || found.name || '';
    return slot.subjectCode || slot.subjectName || slot.subject || 'Subject';
  }

  function seedDefaultSelectionsFromRun(run) {
    if (!run || !Array.isArray(run.classResults)) return;
    for (var i = 0; i < run.classResults.length; i++) {
      var cr = run.classResults[i];
      var cid = String(cr.classId);
      if (!_st.selections[cid]) {
        var opt1 = (cr.options || []).find(function (o) { return Number(o.option) === 1; });
        var opt2 = (cr.options || []).find(function (o) { return Number(o.option) === 2; });
        var defaultPick = (cr.chosenOption === 1 || cr.chosenOption === 2)
          ? cr.chosenOption
          : ((opt1 && opt1.state !== 'failed') ? 1 : ((opt2 && opt2.state !== 'failed') ? 2 : 1));
        _st.selections[cid] = defaultPick;
      }
    }
    if (!_st.activePickClassId && run.classResults[0]) {
      _st.activePickClassId = String(run.classResults[0].classId);
    }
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
          _st.selectedConditions = condRes.data.selectable.map(function (c) { return c.id; });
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

  async function runPreflightTest() {
    _st.maintenanceBlocked = false;
    _st.testLoading = true;
    _st.testError = '';
    renderAndBind();
    try {
      var wsId = await ensureWorkspaceProvisioned();
      if (!wsId) {
        _st.testLoading = false;
        renderAndBind();
        return null;
      }
      var res = await apiReq('POST', '/autogen/test', normalizedPayload(), { timeout: 120000 });
      _st.testResult = (res && res.data) ? res.data : null;
      return _st.testResult;
    } catch (err) {
      if (err && (err.status === 503 || (err.data && err.data.code === 'PUB-23'))) {
        _st.maintenanceBlocked = true;
      }
      _st.testError = (err && err.message) || 'Pre-flight check failed.';
      return null;
    } finally {
      _st.testLoading = false;
      renderAndBind();
    }
  }

  async function startAutoGenRun() {
    if (_st.runStarting) return;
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
      syncRunIdToUrl(_st.runId);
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
        showMsg((err && err.message) || 'Could not start AutoGen.', 'error');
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
      showMsg((err && err.message) || 'Failed to stop run.', 'error');
      renderAndBind();
    }
  }

  async function openRun(runId) {
    if (!runId) return;
    _st.runId = String(runId);
    syncRunIdToUrl(_st.runId);
    stopPolling();
    try {
      var res = await apiReq('GET', '/autogen/runs/' + encodeURIComponent(_st.runId));
      var run = res && res.data ? res.data : null;
      if (!run) return;
      _st.run = run;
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
      if (run.scope) _st.scope = run.scope;
      if (run.targetClassId) _st.targetClassId = String(run.targetClassId);
      if (run.strategy) _st.strategy = run.strategy;
      if (run.staffingMode) _st.staffingMode = run.staffingMode;
      if (run.timeBudget) _st.timeBudget = run.timeBudget;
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
      showMsg((err && err.message) || 'Failed to load AutoGen run.', 'error');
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

  async function archiveDraftWorkspace(wsId) {
    if (!wsId) return;
    try {
      await apiReq('POST', '/autogen/draft-workspaces/' + encodeURIComponent(wsId) + '/archive', {});
      showMsg('Kept option archived.', 'info');
      await loadDraftWorkspaces();
    } catch (err) {
      showMsg((err && err.message) || 'Archive failed.', 'error');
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

  async function applySelectedOptions(forceConfirmMixed, confirmReplaceEdits) {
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
      _st.validationResult = null;
      _st.confirmMixedClashes = false;
      if (typeof root.invalidateTimetableCaches === 'function') root.invalidateTimetableCaches();
      showMsg('Saved as workspace drafts.', 'success');
      loadDraftWorkspaces({ silent: true });
      loadRunHistory({ silent: true });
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
  }

  function resetToSetup() {
    stopPolling();
    Object.assign(_st, {
      viewMode: 'studio',
      step: 'setup',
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

  // ── Render: Sub-header & 3-Step Horizontal Stepper ──────────────────────────────
  function renderSubbar() {
    var mode = canonicalViewMode(_st.viewMode);
    var curNum = stepNum(_st.step);
    var totalRunsCount = (_st.historyRuns && _st.historyRuns.length) || (_st.recentRuns && _st.recentRuns.length) || 0;
    var ws = activeWorkspace();
    var wsLabel = ws ? ws.name : ((_st.newName || '').trim() || suggestedWorkspaceName());

    var stepsHtml = mode === 'studio'
      ? '<div class="ags-stepper3" role="tablist" aria-label="AutoGen Steps">' +
          [
            { key: 'setup', num: 1, title: 'Set up' },
            { key: 'generate', num: 2, title: 'Generate' },
            { key: 'choose', num: 3, title: 'Choose' }
          ].map(function (st, idx) {
            var isAct = curNum === st.num;
            var isDone = curNum > st.num;
            var disAttr = canJumpToStep(st.key) ? '' : 'disabled';
            var node = '<button type="button" class="ags-step-node ' + (isAct ? 'is-active' : (isDone ? 'is-done' : '')) + '" data-ags-step="' + st.key + '" ' + disAttr + '>' +
              '<span class="ags-step-circle">' + (isDone ? '<re-icon icon="check" size="13"></re-icon>' : st.num) + '</span>' +
              '<span>' + st.title + '</span>' +
            '</button>';
            return idx < 2 ? (node + '<span class="ags-step-line ' + (isDone ? 'is-done' : '') + '" aria-hidden="true"></span>') : node;
          }).join('') +
        '</div>'
      : '';

    return '<div class="ags-subbar">' +
      '<div class="ags-subbar-left">' +
        '<div class="ags-seg" role="navigation" aria-label="AutoGen Views">' +
          '<button type="button" class="ags-seg-btn ' + (mode === 'studio' ? 'is-active' : '') + '" data-ags-view="studio">Studio</button>' +
          '<button type="button" class="ags-seg-btn ' + (mode === 'runs' ? 'is-active' : '') + '" data-ags-view="runs">Runs' +
            (totalRunsCount ? ' <span class="ags-seg-count">' + esc(totalRunsCount) + '</span>' : '') +
          '</button>' +
        '</div>' +
        stepsHtml +
      '</div>' +
      '<div class="ags-subbar-ws">' +
        '<span>Workspace</span> <b>' + esc(wsLabel) + '</b>' +
      '</div>' +
    '</div>';
  }

  // ── Edge State Card Builders (12 states matching Edge states.png) ──────────────
  function renderEdgeCard(opts) {
    var boxRows = Array.isArray(opts.rows) && opts.rows.length
      ? '<div class="ags-edge-box">' + opts.rows.map(function (r) {
          return '<div class="ags-edge-box-row">' +
            '<span>' + r.left + '</span>' +
            '<span>' + r.right + '</span>' +
          '</div>';
        }).join('') + '</div>'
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
        code: confirmedCount + ' of ' + targetCount,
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

    return '<div class="ags-preflight-card">' +
      '<div class="ags-pf-top">' +
        '<span class="ags-pf-eyebrow">Pre-flight</span>' +
        '<span class="ags-badge ' + badgeCls + '">' + esc(badgeText) + '</span>' +
      '</div>' +
      '<div class="ags-pf-hero">' +
        '<span class="ags-pf-big ags-num">' + esc(ttCount) + '</span>' +
        '<span class="ags-pf-sub">timetables \u00B7 ' + esc(targetCount) + ' ' + (targetCount === 1 ? 'class' : 'classes') + ' \u00D7 2 options</span>' +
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

  function renderSetupStep() {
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
            var confirmed = isSubjectSetConfirmedForClass(c);
            var metaParts = [];
            if (c.semester) metaParts.push('Sem ' + c.semester);
            metaParts.push(resolveTimingLabel(c));
            var hall = resolveHallLabel(c);
            if (hall) metaParts.push(hall);
            return '<button type="button" class="ags-cls-card ' + (checked ? 'is-checked' : '') + '" data-ags-toggle-class="' + esc(cid) + '" aria-pressed="' + checked + '">' +
              '<div class="ags-cls-top">' +
                '<span class="ags-cls-name">' + esc(c.name || c.code || cid) + '</span>' +
                '<span class="ags-cls-chk">' + (checked ? '\u2713' : '') + '</span>' +
              '</div>' +
              '<div class="ags-cls-meta">' + esc(metaParts.join(' \u00B7 ')) + '</div>' +
              '<div class="ags-cls-state ' + (confirmed ? 'is-ok' : 'is-warn') + '">' +
                (confirmed ? 'Subject set confirmed' : 'Subject set not confirmed') +
              '</div>' +
            '</button>';
          }).join('')
        : '<div style="grid-column:1/-1;font-size:12.5px;color:#6b7280;padding:8px 0;">No classes available for this selection.</div>') +
    '</div>';

    var bottomMetaHtml = '<div class="ags-setup-meta-row">' +
      (_st.wsMode === 'new'
        ? '<div><label class="ags-field-lbl" for="ags-new-name">Workspace name</label>' +
            '<input type="text" id="ags-new-name" class="ags-input" maxlength="120" value="' + esc(_st.newName || suggestedWorkspaceName()) + '" placeholder="' + esc(suggestedWorkspaceName()) + '"></div>'
        : '<div><label class="ags-field-lbl">Selected workspace</label>' +
            '<div class="ags-input" style="display:flex;align-items:center;background:#fafbfa;color:#374151;">' + esc((activeWorkspace() && activeWorkspace().name) || 'Choose a workspace above') + '</div></div>') +
      '<div>' +
        '<span class="ags-field-lbl">Recently opened</span>' +
        '<div class="ags-quick-chips">' +
          quickChipsPool.map(function (c) {
            var cid = String(c._id || c.id);
            return '<button type="button" class="ags-chip-pill" data-ags-only-class="' + esc(cid) + '">Only ' + esc(c.name || c.code) + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
    '</div>';

    var rulesCardHtml = '<div class="ags-card">' +
      '<div class="ags-card-hd" style="margin-bottom:12px;">' +
        '<div>' +
          '<h3 class="ags-card-title">Rules</h3>' +
          '<p class="ags-card-sub ags-num">' + esc(_st.selectedConditions.length) + ' of ' + esc(allSelectableIds.length) + ' optional rules on, plus the ' + esc(coreCount) + ' core rules.</p>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">' +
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
            '<div>' +
              '<h3 class="ags-card-title">Which classes?</h3>' +
              '<p class="ags-card-sub">Each class gets two timetables to choose from.</p>' +
            '</div>' +
            '<div class="ags-seg">' +
              '<button type="button" class="ags-seg-btn ' + (_st.wsMode === 'new' ? 'is-active' : '') + '" data-ags-ws-mode="new">New workspace</button>' +
              '<button type="button" class="ags-seg-btn ' + (_st.wsMode === 'existing' ? 'is-active' : '') + '" data-ags-ws-mode="existing">Open workspace</button>' +
            '</div>' +
          '</div>' +
          classSelectorHtml +
          classesGridHtml +
          (_st.createError ? '<div class="ags-badge ags-badge-danger" style="margin-bottom:10px;">' + esc(_st.createError) + '</div>' : '') +
          bottomMetaHtml +
        '</div>' +

        '<div class="ags-card">' +
          '<div class="ags-card-hd" style="margin-bottom:12px;"><h3 class="ags-card-title">How should it build?</h3></div>' +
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
          '<div class="ags-inline-opts">' +
            '<div class="ags-inline-grp">' +
              '<span class="ags-inline-lbl">Staff</span>' +
              '<div class="ags-seg">' +
                '<button type="button" class="ags-seg-btn ' + (_st.staffingMode === 'keep' ? 'is-active' : '') + '" data-ags-staff="keep">Keep assigned</button>' +
                '<button type="button" class="ags-seg-btn ' + (_st.staffingMode === 'restaff' ? 'is-active' : '') + '" data-ags-staff="restaff">Auto-assign</button>' +
              '</div>' +
            '</div>' +
            '<div class="ags-inline-grp">' +
              '<span class="ags-inline-lbl">Saturday</span>' +
              '<div class="ags-seg">' +
                '<button type="button" class="ags-seg-btn ' + (_st.saturdayMode === 'Mode 1' ? 'is-active' : '') + '" data-ags-sat="Mode 1">Mon\u2013Fri</button>' +
                '<button type="button" class="ags-seg-btn ' + (_st.saturdayMode === 'Mode 2' ? 'is-active' : '') + '" data-ags-sat="Mode 2">Separate Saturday</button>' +
              '</div>' +
            '</div>' +
            '<div class="ags-inline-grp">' +
              '<span class="ags-inline-lbl">Time budget</span>' +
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

        rulesCardHtml +
      '</div>' +

      '<div class="ags-setup-rail">' +
        renderPreFlightRail() +
        renderPendingChoiceCard() +
      '</div>' +
    '</div>';
  }

  // ── Rule Book Sub-View (Rule book.png) ────────────────────────────────────────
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
      var hay = (r.id + ' ' + (r.name || '') + ' ' + (r.summary || '') + ' ' + (r.details || '')).toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    var selectedRule = filtered.find(function (r) { return r.id === _st.ruleBookSelectedId; }) || filtered[0] || allEntries[0] || null;
    if (selectedRule) _st.ruleBookSelectedId = selectedRule.id;

    var lvlClass = function (lvl) {
      var l = String(lvl || 'Hard').toLowerCase();
      if (l === 'warning') return 'is-warn';
      if (l === 'preference') return 'is-pref';
      return 'is-hard';
    };

    var inspectorHtml = selectedRule
      ? '<div class="ags-rb-inspector">' +
          '<div class="ags-rb-insp-top">' +
            '<span class="ags-rb-insp-id">' + esc(selectedRule.id) + '</span>' +
            '<span class="ags-lvl-tag ' + lvlClass(selectedRule.level) + '">' + esc(selectedRule.level || 'Hard') + '</span>' +
          '</div>' +
          '<h3 class="ags-rb-insp-title">' + esc(selectedRule.name || selectedRule.id) + '</h3>' +
          '<p class="ags-rb-insp-body">' + esc(selectedRule.details || selectedRule.summary || '') + '</p>' +
          (selectedRule.example
            ? '<div class="ags-rb-insp-ex">' +
                '<div class="ags-rb-insp-ex-lbl">Example</div>' +
                '<div class="ags-rb-insp-ex-txt">' + esc(selectedRule.example) + '</div>' +
              '</div>'
            : '') +
          '<div class="ags-rb-insp-foot">' +
            (selectedRule.locked
              ? 'Always on \u00B7 core engine check.'
              : (_st.selectedConditions.indexOf(selectedRule.id) !== -1 ? 'On for this run.' : 'Off for this run.')) +
          '</div>' +
        '</div>'
      : '<div class="ags-rb-inspector"><div class="ags-rb-insp-body">Select a rule to inspect details and examples.</div></div>';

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
      '<div class="ags-rb-grid">' +
        '<div class="ags-rb-cats">' +
          RULE_CATS.map(function (cat) {
            var cnt = ruleBookBucketCounts(cat.key);
            return '<button type="button" class="ags-rb-cat-btn ' + (_st.ruleBookCat === cat.key ? 'is-active' : '') + '" data-ags-rb-cat="' + esc(cat.key) + '">' +
              '<span>' + esc(cat.label) + '</span>' +
              '<span class="ags-rb-cat-cnt ags-num">' + esc(cnt.on) + '/' + esc(cnt.total) + '</span>' +
            '</button>';
          }).join('') +
        '</div>' +
        '<div class="ags-rb-table-card">' +
          (filtered.length
            ? filtered.map(function (r) {
                var isSel = selectedRule && selectedRule.id === r.id;
                var checked = r.locked || _st.selectedConditions.indexOf(r.id) !== -1;
                return '<div class="ags-rb-row ' + (isSel ? 'is-selected' : '') + '" data-ags-rb-row="' + esc(r.id) + '" tabindex="0">' +
                  (r.locked
                    ? '<span class="ags-rb-lock" title="Always on"><re-icon icon="lock" size="15"></re-icon></span>'
                    : '<label class="ags-switch" aria-label="Toggle ' + esc(r.id) + '">' +
                        '<input type="checkbox" class="ags-cond-cb" value="' + esc(r.id) + '" ' + (checked ? 'checked' : '') + '>' +
                        '<span class="ags-switch-track"></span>' +
                      '</label>') +
                  '<span class="ags-rb-id">' + esc(r.id) + '</span>' +
                  '<span class="ags-rb-name">' + esc(r.summary || r.name || r.id) + '</span>' +
                  '<span class="ags-lvl-tag ' + lvlClass(r.level) + '">' + esc(r.level || 'Hard') + '</span>' +
                '</div>';
              }).join('')
            : '<div style="padding:28px;text-align:center;color:#6b7280;font-size:13px;">No rules match that filter.</div>') +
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
    var maxAttempts = 12;
    var hardViol = Number(tel.hardViolations || 0);
    var prefScore = Number(tel.prefScore || run.bestScore || 0);
    var bestIter = Number(tel.bestIteration || (iter > 0 ? Math.min(iter, maxAttempts) : 0));
    var hasOptions = Array.isArray(run.classResults) && run.classResults.length > 0;
    var isFailed = status === 'failed';
    var isActive = !isTerminalStatus(status);

    var budgetLabel = (run.timeBudget && run.timeBudget !== 'auto') ? (run.timeBudget === '1m' ? '01:00' : (run.timeBudget === '3m' ? '03:00' : '05:00')) : 'auto budget';
    var classNamesText = (run.classResults && run.classResults.length)
      ? run.classResults.map(function (c) { return c.className || c.classId; }).join(', ')
      : selectedScopeClasses().map(function (c) { return c.name || c.code; }).join(', ');

    var heroTitle = isFailed
      ? 'The engine stopped before finishing'
      : (isActive ? (_st.stopPending ? 'Stopping early\u2026' : 'Building two options per class')
        : (status === 'partial' ? 'Options ready with gaps' : 'Two options are ready'));
    var statusLabel = status.charAt(0).toUpperCase() + status.slice(1);
    var badgeCls = isFailed ? 'ags-badge-danger' : (status === 'partial' ? 'ags-badge-warn' : 'ags-badge-dark');

    var attemptSegs = '';
    for (var i = 1; i <= maxAttempts; i++) {
      var segCls = 'ags-attempt-seg';
      if (i === bestIter && !isActive && bestIter > 0) segCls += ' is-best';
      else if (i <= iter) segCls += ' is-done';
      else if (isActive && i === iter + 1) segCls += ' is-now';
      attemptSegs += '<span class="' + segCls + '"></span>';
    }

    var visualTotal = totalTarget > 0 ? Math.min(totalTarget, 180) : 180;
    var visualPlaced = totalTarget > 0
      ? Math.round((Math.min(totalPlaced, totalTarget) / totalTarget) * visualTotal)
      : 0;
    var unplacedCount = Math.max(0, totalTarget - totalPlaced);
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
        '<div class="ags-gen-body">' +
          '<div>' +
            '<div class="ags-gen-count-line">' +
              '<span class="ags-gen-big ags-num">' + esc(totalPlaced) + '</span>' +
              '<span class="ags-gen-of ags-num">of ' + esc(totalTarget || '—') + ' periods placed</span>' +
            '</div>' +
            '<div class="ags-period-squares">' + squaresHtml + '</div>' +
            '<div class="ags-gen-legend">One square is one period in the latest attempt. Amber squares are still unplaced.</div>' +
          '</div>' +
          '<div class="ags-gen-stats">' +
            '<div class="ags-gen-stat">' +
              '<div class="ags-gen-stat-lbl">Rule gaps</div>' +
              '<div class="ags-gen-stat-val ags-num">' + esc(hardViol) + '</div>' +
            '</div>' +
            '<div class="ags-gen-stat">' +
              '<div class="ags-gen-stat-lbl">Preference score</div>' +
              '<div class="ags-gen-stat-val ags-num">' + esc(prefScore) + '</div>' +
            '</div>' +
            '<div class="ags-gen-stat">' +
              '<div class="ags-gen-stat-lbl">Best attempt so far</div>' +
              '<div class="ags-gen-stat-val is-sm ags-num">Attempt ' + esc(bestIter || 1) + ' \u00B7 ' + esc(hardViol) + ' gaps \u00B7 score ' + esc(prefScore) + '</div>' +
            '</div>' +
          '</div>' +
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
      ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    var dayFull = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };

    var defaultTimes = ['08:30', '09:15', '10:00', '11:00', '11:45', '12:30', '14:00', '14:45', '15:45'];
    var colSeq = [
      { p: 1, time: defaultTimes[0] },
      { p: 2, time: defaultTimes[1] },
      { p: 3, time: defaultTimes[2] },
      { brk: 'Break' },
      { p: 4, time: defaultTimes[3] },
      { p: 5, time: defaultTimes[4] },
      { p: 6, time: defaultTimes[5] },
      { brk: 'Lunch 13:15' },
      { p: 7, time: defaultTimes[6] },
      { p: 8, time: defaultTimes[7] },
      { brk: 'Tea' },
      { p: 9, time: defaultTimes[8] }
    ];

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

    var headHtml = '<tr><th class="ags-week-day"></th>' + colSeq.map(function (c) {
      if (c.brk) return '<th style="width:24px;"></th>';
      return '<th>P' + c.p + '<small>' + c.time + '</small></th>';
    }).join('') + '</tr>';

    var bodyHtml = days.map(function (dShort, rIdx) {
      var full = dayFull[dShort];
      var daySlots = slots.filter(function (s) { return s && s.day === full; });
      var cmpDaySlots = otherSlots.filter(function (s) { return s && s.day === full; });
      var tds = '<td class="ags-week-day">' + dShort + '</td>';

      for (var i = 0; i < colSeq.length; i++) {
        var col = colSeq[i];
        if (col.brk) {
          if (rIdx === 0) {
            tds += '<td class="ags-week-brk-col" rowspan="' + days.length + '">' + esc(col.brk) + '</td>';
          }
          continue;
        }
        var p = col.p;
        var covered = daySlots.find(function (s) {
          var sp = Math.max(1, Number(s.span || 1));
          return Number(s.period) < p && (Number(s.period) + sp - 1) >= p;
        });
        if (covered) continue;

        var found = daySlots.find(function (s) { return Number(s.period) === p; });
        if (found) {
          var span = Math.max(1, Number(found.span || 1));
          var tone = cellTone(found);
          var code = lookupSubjectLabel(found);
          var tName = lookupTeacherName(found);
          var rName = lookupRoomLabel(found);
          var isLab = Boolean(found.isLab || span >= 3);
          var subLine = found.pinned
            ? ((rName ? rName + ' \u00B7 ' : '') + 'pinned')
            : (isLab ? ((tName ? tName + ' \u00B7 ' : '') + (rName || 'Lab')) : tName);

          var diffCls = '';
          if (isDiffMode) {
            var cmpSlot = cmpDaySlots.find(function (s) { return Number(s.period) === p; });
            diffCls = buildSlotSignature(found) === buildSlotSignature(cmpSlot) ? ' is-same' : ' is-diff';
          }
          tds += '<td colspan="' + span + '">' +
            '<div class="ags-week-cell ' + tone + diffCls + '" title="' + esc(code + (subLine ? ' \u2014 ' + subLine : '')) + '">' +
              '<div class="ags-week-code">' + esc(code) + '</div>' +
              (subLine ? '<div class="ags-week-sub">' + esc(subLine) + '</div>' : '') +
            '</div>' +
          '</td>';
        } else {
          tds += '<td><div class="ags-week-cell is-empty">\u2014</div></td>';
        }
      }
      return '<tr>' + tds + '</tr>';
    }).join('');

    return '<div class="ags-week-scroll"><table class="ags-week-tbl"><thead>' + headHtml + '</thead><tbody>' + bodyHtml + '</tbody></table></div>';
  }

  function renderMiniGrid(gridSlots) {
    var slots = Array.isArray(gridSlots) ? gridSlots : [];
    return renderRichWeekGrid(null, { grid: slots }, null, '1');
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

    // Partial result unplaced notice
    var unplacedRows = [];
    (run.classResults || []).forEach(function (cr) {
      var chosen = Number(_st.selections[String(cr.classId)] || 1);
      var opt = (cr.options || []).find(function (o) { return Number(o.option) === chosen; });
      if (opt && Array.isArray(opt.unplaced) && opt.unplaced.length) {
        opt.unplaced.forEach(function (u) {
          unplacedRows.push({
            left: esc((cr.className || 'Class') + ' \u00B7 ' + (u.subjectCode || u.subjectName || 'Subject')),
            right: '<strong style="color:#166534;">' + esc((u.periods || u.count || 1) + ' period') + '</strong>'
          });
        });
      }
    });
    if (unplacedRows.length) {
      blocks.push(renderEdgeCard({
        badge: 'Partial result',
        badgeCls: 'ags-badge-warn',
        title: unplacedRows.length + ' ' + (unplacedRows.length === 1 ? 'period' : 'periods') + ' could not be placed',
        body: 'Both options are usable. Place the rest by hand after saving.',
        rows: unplacedRows.slice(0, 6),
        actions: []
      }));
    }

    var val = _st.validationResult;
    if (val) {
      if (val.staleClasses && val.staleClasses.length) {
        blocks.push(renderEdgeCard({
          badge: 'Drafts changed',
          badgeCls: 'ags-badge-warn',
          title: 'These options are now out of date',
          body: 'The drafts changed after this run took its snapshot. Run again so newer work is not overwritten.',
          actions: [
            '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-run-again-btn">Run again</button>',
            '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-dismiss-val-btn">View options</button>'
          ]
        }));
      }
      if (val.mixedClashes && val.mixedClashes.length) {
        blocks.push(renderEdgeCard({
          badge: 'Clash on save',
          badgeCls: 'ags-badge-danger',
          title: 'Your mixed choices share a teacher',
          body: 'Choose the same option number for both classes, or save and fix the slot in the matrix.',
          rows: val.mixedClashes.slice(0, 4).map(function (m) {
            return {
              left: esc((m.teacherName || m.ruleId || 'Teacher') + ' \u00B7 ' + (m.day || '') + ' P' + (m.periodA || '')),
              right: '<strong style="color:#166534;">' + esc((m.classA || '') + ', ' + (m.classB || '')) + '</strong>'
            };
          }),
          actions: [
            '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-dismiss-val-btn">Change choices</button>',
            '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-force-mixed-apply-btn">Save with clash</button>'
          ]
        }));
      }
    }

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
    var matrix = !slots.length
      ? '<div class="ags-card-sub">This option has no timetable for this class.</div>'
      : (typeof root.renderReadOnlyMatrix === 'function' ? root.renderReadOnlyMatrix(label, slots) : renderMiniGrid(slots));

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
    var activeOptNum = Number(_st.selections[activeCid] || 1);
    var opt1 = (activeCr.options || []).find(function (o) { return Number(o.option) === 1; }) || null;
    var opt2 = (activeCr.options || []).find(function (o) { return Number(o.option) === 2; }) || null;

    var previewKey = _st.previewTab === 'diff'
      ? 'diff'
      : ((_st.previewTab === '1' || _st.previewTab === '2') ? _st.previewTab : String(activeOptNum));

    var isLegacyRun = Boolean(run.legacy || classResults.some(function (c) {
      return (c.options || []).some(function (o) { return o && o.legacy; });
    }));

    var chosenCount = classResults.filter(function (c) { return Boolean(_st.selections[String(c.classId)]); }).length;
    var mdClasses = getMasterData().classes || [];
    var activeClassObj = mdClasses.find(function (c) { return String(c._id || c.id) === activeCid; }) || {};

    var renderCmpCard = function (optObj, num) {
      var isPicked = activeOptNum === num;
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
          '<span class="ags-cmp-title">Option ' + num + (isShowing ? ' \u00B7 showing' : '') + '</span>' +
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
      return (cr.className || cr.classId) + ': ' + (_st.selections[String(cr.classId)] || 1);
    }).join(' \u00B7 ');

    return renderEdgeFeedbackStack() +
      '<div class="ags-choose-grid">' +
        '<div class="ags-choose-rail">' +
          '<div class="ags-choose-cnt ags-num">' + esc(chosenCount) + ' of ' + esc(classResults.length) + ' classes chosen</div>' +
          classResults.map(function (cr) {
            var cid = String(cr.classId);
            var pickedNum = _st.selections[cid] || 1;
            var isAct = cid === activeCid;
            var clsObj = mdClasses.find(function (c) { return String(c._id || c.id) === cid; });
            var hall = resolveHallLabel(clsObj);
            return '<button type="button" class="ags-cls-rail-btn ' + (isAct ? 'is-active' : '') + '" data-ags-pick-class="' + esc(cid) + '">' +
              '<div>' +
                '<div class="ags-cls-rail-name">' + esc(cr.className || cid) + '</div>' +
                '<div class="ags-cls-rail-sub">' + (hall ? esc(hall) + ' \u00B7 ' : '') + 'Option ' + esc(pickedNum) + '</div>' +
              '</div>' +
              '<span class="ags-cls-rail-num ags-num">' + esc(pickedNum) + '</span>' +
            '</button>';
          }).join('') +
          '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-pick-all-1-btn">Option 1 for all</button>' +
          '<button type="button" class="ags-pill ags-pill-out ags-pill-sm" id="ags-pick-all-2-btn">Option 2 for all</button>' +
        '</div>' +

        '<div class="ags-choose-main">' +
          '<div class="ags-cmp-row">' +
            renderCmpCard(opt1, 1) +
            renderCmpCard(opt2, 2) +
          '</div>' +

          '<div class="ags-week-card">' +
            '<div class="ags-card-hd" style="margin-bottom:4px;">' +
              '<h3 class="ags-card-title">' + esc(activeCr.className || 'Class') + ' \u00B7 Option ' + esc(previewKey === 'diff' ? activeOptNum : previewKey) + ' week</h3>' +
              '<div class="ags-seg">' +
                '<button type="button" class="ags-seg-btn ' + (previewKey === '1' ? 'is-active' : '') + '" data-ags-preview-tab="1">Option 1</button>' +
                '<button type="button" class="ags-seg-btn ' + (previewKey === '2' ? 'is-active' : '') + '" data-ags-preview-tab="2">Option 2</button>' +
                '<button type="button" class="ags-seg-btn ' + (previewKey === 'diff' ? 'is-active' : '') + '" data-ags-preview-tab="diff">What differs</button>' +
              '</div>' +
            '</div>' +
            renderRichWeekGrid(activeClassObj, opt1, opt2, previewKey) +
            '<div class="ags-week-foot">' +
              '<span>Solid blocks are labs. Pinned slots stay in both options.</span>' +
              '<span>Timing ' + esc(resolveTimingLabel(activeClassObj)) + (activeClassObj.year ? ' \u00B7 Year ' + esc(activeClassObj.year) : '') + '</span>' +
            '</div>' +
          '</div>' +

          '<div class="ags-save-bar">' +
            '<div>' +
              '<div class="ags-save-title">Ready to save</div>' +
              '<div class="ags-save-sub">' + esc(choiceSummary) + '</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
              '<button type="button" class="ags-pill ags-pill-ghost-dark ags-pill-sm" id="ags-validate-sel-btn" ' + (isLegacyRun ? 'disabled' : '') + '>Check clashes</button>' +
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
      return '<div class="ags-card" style="text-align:center;padding:36px;color:#6b7280;">Loading runs\u2026</div>';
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
          '<button type="button" class="ags-pill ags-pill-pri ags-pill-sm" id="ags-new-run-btn">New run</button>' +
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
  function render() {
    if (!canAccessAutogen()) {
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

    var st = root.state || {};
    var isDev = !st.env || st.env === 'development';
    if (!isDev) {
      return '<div class="ags-root" id="ags-studio-root">' +
        renderSubbar() +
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

    return '<div class="ags-root" id="ags-studio-root">' +
      renderSubbar() +
      body +
    '</div>';
  }

  // ── Delegated Event Handling ───────────────────────────────────────────────────
  function onRootClick(e) {
    var target = e.target;
    if (!target || typeof target.closest !== 'function') return;

    var viewBtn = target.closest('[data-ags-view]');
    if (viewBtn) {
      _st.viewMode = canonicalViewMode(viewBtn.getAttribute('data-ags-view'));
      _st.ruleBookOpen = false;
      if (_st.viewMode !== 'studio') {
        syncRunIdToUrl('');
        loadRunHistory({ silent: true });
        loadDraftWorkspaces({ silent: true });
      } else if (_st.runId) {
        syncRunIdToUrl(_st.runId);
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
        renderAndBind();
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
        renderAndBind();
      }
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

    var rbRow = target.closest('[data-ags-rb-row]');
    if (rbRow && !target.closest('.ags-switch')) {
      _st.ruleBookSelectedId = rbRow.getAttribute('data-ags-rb-row') || '';
      renderAndBind();
      return;
    }

    if (target.closest('#ags-run-test-btn')) {
      runPreflightTest();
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
      _st.validationResult = null;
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
        _st.validationResult = null;
        _st.applyError = '';
        renderAndBind();
      }
      return;
    }

    if (target.closest('#ags-pick-all-1-btn') || target.closest('#ags-pick-all-2-btn')) {
      var allOpt = target.closest('#ags-pick-all-2-btn') ? 2 : 1;
      ((_st.run && _st.run.classResults) || []).forEach(function (cr) {
        var avail = (cr.options || []).find(function (o) { return Number(o.option) === allOpt && o.state !== 'failed'; });
        if (avail) _st.selections[String(cr.classId)] = allOpt;
      });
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
      archiveDraftWorkspace(draftArchiveBtn.getAttribute('data-ws-id') || '');
      return;
    }

    if (target.closest('#ags-validate-sel-btn')) {
      validateCurrentSelection();
      return;
    }
    if (target.closest('#ags-apply-btn')) {
      applySelectedOptions(false, false);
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

  function renderAndBind() {
    if (!_mountEl) return;
    _mountEl.innerHTML = render();
    attachListeners(_mountEl);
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
    bootstrapData(opts && opts.runId ? String(opts.runId) : '');
  }

  function unmount() {
    stopPolling();
    syncRunIdToUrl('');
    _st.runId = '';
    if (_boundEl) {
      _boundEl.removeEventListener('click', onRootClick);
      _boundEl.removeEventListener('change', onRootChange);
      _boundEl.removeEventListener('input', onRootInput);
      _boundEl = null;
    }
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

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('pagehide', unmount);
  }

  var api = {
    render: render,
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
