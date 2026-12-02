/**
 * public/js/pages/timetableAutogen.module.js
 * AutoGen Studio v2 — 5-Step Flow (scope -> strategy -> test -> autogen -> pick)
 * Supports two timetables per selected class, live worker telemetry polling,
 * cross-class mix clash validation, and zero Web Storage usage.
 */
(function (root) {
  'use strict';

  var Shared = root.AutoGenShared || (typeof require === 'function' ? require('../shared/autogen.shared') : null);
  var STEPS = (Shared && Shared.AUTOGEN_STEPS) || ['scope', 'strategy', 'test', 'autogen', 'pick'];
  var TIME_BUDGETS = (Shared && Shared.TIME_BUDGETS) || ['auto', '1m', '3m', '5m'];
  var LOCKED_DEFAULTS = (Shared && Shared.LOCKED_CONDITION_IDS) || ['TIM-3', 'STF-2', 'STF-5', 'STF-8', 'HALL-2'];
  var SELECTABLE_DEFAULTS = (Shared && Shared.SELECTABLE_CONDITION_IDS) || [];

  var STEP_META = {
    scope: { num: 1, title: 'Scope', subtitle: 'Whole batch or separate class' },
    strategy: { num: 2, title: 'Strategy', subtitle: 'Overwrite or test & fix draft' },
    test: { num: 3, title: 'Test Rules', subtitle: 'Select conditions & verify' },
    autogen: { num: 4, title: 'AutoGen Run', subtitle: 'Async solver execution' },
    pick: { num: 5, title: 'Pick & Save', subtitle: 'Choose 1 of 2 per class' }
  };

  var SECTION_LABELS = {
    periods: 'Periods & Block Structure',
    staffing: 'Staffing & Workload Rules',
    halls: 'Hall & Lab Constraints',
    coordination: 'Cross-Draft & Multi-Department Rules',
    completeness: 'Completeness & Integrity',
    general: 'Cross-Workspace & Schedule Policies'
  };

  var PHASE_SEQUENCE = ['queued', 'snapshotting', 'fixing', 'placing', 'checking', 'reassigning', 'diversifying', 'finalizing', 'done'];

  var _mountEl = null;
  var _pollTimer = null;
  var _boundEl = null;
  var _loadingBoot = false;

  var _st = {
    viewMode: 'studio', // 'studio' | 'drafts' | 'history'
    step: 'scope',
    workspaces: [],
    workspaceId: '',
    wsIsNew: false,       // created here, so its drafts are still empty
    deptClassIds: [],
    newBatch: '',
    newName: '',
    creating: false,
    createError: '',
    matrixView: null,     // { classId, option } while an option is shown as a matrix
    editedClasses: [],
    scope: 'batch',
    targetClassId: '',
    saturdayMode: 'Mode 1',
    strategy: 'overwrite',
    staffingMode: 'keep',
    conditionsCatalog: null,
    selectedConditions: SELECTABLE_DEFAULTS.slice(),
    timeBudget: 'auto',
    subjectSetConfirmed: false,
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
    runStarting: false,
    stopPending: false,
    activePickClassId: '',
    selections: {},
    validationResult: null,
    confirmMixedClashes: false,
    applying: false,
    applyResult: null,
    applyError: '',
    showGridPreview: { 1: true, 2: true }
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
    for (var i = 0; i < _st.workspaces.length; i++) {
      if (String(_st.workspaces[i]._id) === String(_st.workspaceId)) return _st.workspaces[i];
    }
    return null;
  }

  function classesForActiveWorkspace() {
    var md = getMasterData();
    var allClasses = Array.isArray(md.classes) ? md.classes : [];
    var ws = activeWorkspace();
    if (!ws) return allClasses;
    if (Array.isArray(ws.classIds) && ws.classIds.length) {
      var idSet = new Set(ws.classIds.map(String));
      var matched = allClasses.filter(function (c) { return idSet.has(String(c._id || c.id)); });
      if (matched.length) return matched;
    }
    return allClasses.filter(function (c) {
      var sameDept = !ws.deptId || String(c.deptId && c.deptId._id ? c.deptId._id : (c.deptId || '')) === String(ws.deptId);
      var sameBatch = !ws.academicYear || !c.academicYear || String(c.academicYear) === String(ws.academicYear);
      return sameDept && sameBatch;
    });
  }

  function stepIndex(step) {
    var idx = STEPS.indexOf(step);
    return idx >= 0 ? idx : 0;
  }

  function canJumpToStep(step) {
    var targetIdx = stepIndex(step);
    var curIdx = stepIndex(_st.step);
    if (step === 'scope') return true;
    if (step === 'strategy' || step === 'test') return Boolean(_st.workspaceId);
    if (step === 'autogen') return Boolean(_st.runId || curIdx >= 3);
    if (step === 'pick') return Boolean(_st.run && Array.isArray(_st.run.classResults) && _st.run.classResults.length);
    return targetIdx <= curIdx;
  }

  function normalizedPayload() {
    var conditions = (Shared && typeof Shared.normalizeConditions === 'function')
      ? Shared.normalizeConditions(_st.selectedConditions)
      : LOCKED_DEFAULTS.concat(_st.selectedConditions);
    var payload = {
      workspaceId: _st.workspaceId,
      scope: _st.scope,
      strategy: _st.strategy,
      staffingMode: _st.strategy === 'fix' ? 'keep' : (_st.staffingMode || 'keep'),
      saturdayMode: _st.saturdayMode || 'Mode 1',
      conditions: conditions
    };
    if (_st.scope === 'single_class' && _st.targetClassId) {
      payload.targetClassId = _st.targetClassId;
    }
    return payload;
  }

  function lookupTeacherName(slot) {
    if (slot.teacherName) return slot.teacherName;
    if (slot.teacher) return slot.teacher;
    var md = getMasterData();
    var found = (md.teachers || []).find(function (t) { return String(t._id) === String(slot.teacherId || ''); });
    return found ? (found.fullName || found.name || found.username || 'Staff') : '';
  }

  function lookupRoomLabel(slot) {
    if (slot.hallName) return slot.hallName;
    if (slot.room) return slot.room;
    var md = getMasterData();
    var found = (md.rooms || []).find(function (r) { return String(r._id) === String(slot.hallId || slot.roomId || ''); });
    return found ? (found.hallNo || found.name || '') : '';
  }

  function lookupSubjectLabel(slot) {
    if (slot.subjectCode && slot.subjectName) return slot.subjectCode + ' · ' + slot.subjectName;
    return slot.subjectCode || slot.subjectName || slot.subject || slot.activityLabel || 'Subject';
  }

  function buildSelectionsArray() {
    var classResults = (_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : [];
    var out = [];
    for (var i = 0; i < classResults.length; i++) {
      var cr = classResults[i];
      var cid = String(cr.classId);
      var picked = Number(_st.selections[cid] || 1);
      if (picked !== 1 && picked !== 2) picked = 1;
      out.push({ classId: cid, option: picked });
    }
    return out;
  }

  function formatDurationMs(ms) {
    var n = Math.max(0, Number(ms || 0));
    var sec = Math.floor(n / 1000);
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m > 0 ? (m + 'm ' + s + 's') : (s + 's');
  }

  function stopPolling() {
    if (_pollTimer) {
      clearTimeout(_pollTimer);
      _pollTimer = null;
    }
  }

  function isTerminalStatus(status) {
    return ['completed', 'partial', 'stopped', 'failed'].indexOf(String(status || '')) !== -1;
  }

  async function apiReq(method, path, body, opts) {
    if (typeof root.apiCall === 'function') {
      return root.apiCall(method, path, body, opts);
    }
    throw new Error('API client unavailable');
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

      if (wsRes && Array.isArray(wsRes.workspaces)) {
        _st.workspaces = wsRes.workspaces.filter(function (w) { return w && w.status === 'open' && w.kind !== 'production'; });
      }
      var mainRes = results[2];
      if (mainRes && Array.isArray(mainRes.drafts)) {
        _st.deptClassIds = mainRes.drafts.map(function (d) { return String(d.classId); });
      }
      if (_st.workspaceId && !activeWorkspace()) _st.workspaceId = '';

      var wsClasses = _st.workspaceId ? classesForActiveWorkspace() : departmentClasses();
      var validTarget = wsClasses.some(function (c) {
        return String(c._id || c.id) === String(_st.targetClassId);
      });
      if (!validTarget) {
        _st.targetClassId = _st.workspaceId && wsClasses.length ? String(wsClasses[0]._id || wsClasses[0].id) : '';
      }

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

      {
        apiReq('GET', '/autogen/runs?' + (_st.workspaceId ? 'workspaceId=' + encodeURIComponent(_st.workspaceId) + '&' : '') + 'limit=12')
          .then(function (r) {
            _st.recentRuns = (r && Array.isArray(r.data)) ? r.data : [];
            if (!_st.historyRuns.length) _st.historyRuns = _st.recentRuns.slice();
            renderAndBind();
          })
          .catch(function () {});
        loadDraftWorkspaces({ silent: true });
      }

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
      if (!silent) _st.draftsError = (err && err.message) || 'Failed to load AutoGen draft workspaces.';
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
      if (_st.workspaceId) sp.set('workspaceId', _st.workspaceId);
      if (_st.historyFilterStatus) sp.set('status', _st.historyFilterStatus);
      if (_st.historySearch && _st.historySearch.trim()) sp.set('q', _st.historySearch.trim());
      sp.set('limit', '50');
      var res = await apiReq('GET', '/autogen/runs?' + sp.toString());
      _st.historyRuns = (res && Array.isArray(res.data)) ? res.data : [];
    } catch (err) {
      if (!silent) _st.historyError = (err && err.message) || 'Failed to load AutoGen run history.';
    } finally {
      _st.historyLoading = false;
      if (!silent) renderAndBind();
    }
  }

  // Shows one option as a read-only Timetable Matrix inside this tab.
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
    _st.step = 'pick';
    _st.activePickClassId = String(found.classId);
    _st.matrixView = { classId: String(found.classId), option: Number(optNum) === 2 ? 2 : 1 };
    renderAndBind();
  }

  async function archiveDraftWorkspace(wsId) {
    if (!wsId) return;
    try {
      await apiReq('POST', '/autogen/draft-workspaces/' + encodeURIComponent(wsId) + '/archive', {});
      showMsg('AutoGen draft workspace archived.', 'info');
      await loadDraftWorkspaces();
    } catch (err) {
      showMsg((err && err.message) || 'Archive failed.', 'error');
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
      if (run.workspaceId) _st.workspaceId = String(run.workspaceId);
      _st.wsIsNew = false;
      _st.matrixView = null;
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
      _st.step = (Array.isArray(run.classResults) && run.classResults.length && isTerminalStatus(run.status)) ? 'pick' : 'autogen';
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
              _st.step = 'pick';
              showMsg('AutoGen finished. Review Option 1 and Option 2.', 'success');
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

  async function runPreflightTest() {
    if (!_st.workspaceId) {
      showMsg('Select the classes first.', 'warn');
      return;
    }
    _st.testLoading = true;
    _st.testError = '';
    _st.testResult = null;
    renderAndBind();
    try {
      var res = await apiReq('POST', '/autogen/test', normalizedPayload(), { timeout: 120000 });
      _st.testResult = (res && res.data) ? res.data : null;
    } catch (err) {
      _st.testError = (err && err.message) || 'Pre-flight test failed.';
    } finally {
      _st.testLoading = false;
      renderAndBind();
    }
  }

  async function startAutoGenRun() {
    if (!_st.workspaceId || _st.runStarting) return;
    _st.runStarting = true;
    _st.applyResult = null;
    _st.applyError = '';
    _st.validationResult = null;
    _st.selections = {};
    _st.activePickClassId = '';
    renderAndBind();
    try {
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
        queuePosition: d.queuePosition || 0,
        optionWorkspaces: d.optionWorkspaces || null,
        telemetry: { phase: 'queued', iteration: 0, totalPlaced: 0, totalTarget: 0, hardViolations: 0, prefScore: 0, elapsedMs: 0, message: 'Queued for solver worker…', recentEvents: [] },
        classResults: []
      };
      _st.viewMode = 'studio';
      _st.step = 'autogen';
      syncRunIdToUrl(_st.runId);
      loadDraftWorkspaces({ silent: true });
      renderAndBind();
      schedulePoll(_st.runId);
    } catch (err) {
      var code = err && err.data && err.data.code;
      showMsg((err && err.message) || 'Could not start AutoGen.', code === 'AUTOGEN_CONCURRENCY_LIMIT' ? 'warn' : 'error');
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
      showMsg('Stop signal sent — saving best valid options found so far.', 'info');
      schedulePoll(_st.runId);
    } catch (err) {
      _st.stopPending = false;
      showMsg((err && err.message) || 'Failed to stop run.', 'error');
      renderAndBind();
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
      renderAndBind();
      return _st.validationResult;
    } catch (err) {
      _st.applyError = (err && err.message) || 'Validation check failed.';
      renderAndBind();
      return null;
    }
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
      showMsg('Saved as the workspace drafts.', 'success');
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
        _st.applyError = (err.message || 'Cross-class clashes detected across selected options.') + ' Review clashes below or confirm mixed override.';
      } else if (err && err.status === 409 && d.code === 'AUTOGEN_STALE') {
        _st.validationResult = {
          ok: false,
          staleClasses: details.staleClasses || [],
          mixedClashes: [],
          externalClashes: []
        };
        _st.applyError = (err.message || 'Drafts changed after AutoGen ran.') + ' Re-run Test & AutoGen on the updated drafts.';
      } else {
        _st.applyError = (err && err.message) || 'Failed to apply timetables.';
      }
    } finally {
      _st.applying = false;
      renderAndBind();
    }
  }

  function renderHeader() {
    var st = root.state || {};
    var isDev = st.env === 'development';
    var headWs = activeWorkspace();

    var recentHtml = _st.recentRuns.length
      ? '<select id="ags-recent-run" class="ags-ws-select" aria-label="Load Recent Run">' +
          '<option value="">Recent AutoGen Runs (' + _st.recentRuns.length + ')</option>' +
          _st.recentRuns.map(function (r) {
            var lbl = (r.trackId || String(r._id).slice(-6)) + ' · ' + (r.strategy || 'overwrite') + ' · ' + (r.status || 'pending');
            return '<option value="' + esc(r._id) + '" ' + (String(r._id) === String(_st.runId) ? 'selected' : '') + '>' + esc(lbl) + '</option>';
          }).join('') +
        '</select>'
      : '';

    var stepperHtml = STEPS.map(function (stepKey) {
      var meta = STEP_META[stepKey];
      var isAct = _st.step === stepKey;
      var isDone = stepIndex(stepKey) < stepIndex(_st.step);
      var disabledAttr = canJumpToStep(stepKey) ? '' : 'disabled';
      return '<button type="button" class="ags-step-pill ' + (isAct ? 'is-active' : (isDone ? 'is-done' : '')) + '" data-ags-step="' + esc(stepKey) + '" ' + disabledAttr + '>' +
        '<span class="ags-step-num">' + esc(meta.num) + '</span>' +
        '<div><div>' + esc(meta.title) + '</div><div style="font-size:10.5px;opacity:0.85;">' + esc(meta.subtitle) + '</div></div>' +
      '</button>';
    }).join('');

    var envBanner = isDev ? '' :
      '<div class="ags-banner is-warn" style="margin:12px 18px 0;">' +
        '<div><strong>Production mode is active.</strong> AutoGen writes only to <strong>Development</strong> drafts (Rule GEN-1).</div>' +
        '<button type="button" class="btn-pri" id="ags-switch-dev-btn" style="padding:5px 12px;font-size:12px;">Switch to Development</button>' +
      '</div>';

    var subnavHtml = '<div class="ags-subnav" role="navigation" aria-label="AutoGen Views">' +
      '<button type="button" class="ags-subnav-btn ' + (_st.viewMode === 'studio' ? 'is-active' : '') + '" data-ags-view="studio">' +
        '<re-icon icon="sparkles" size="14"></re-icon> <span>Studio</span>' +
      '</button>' +
      '<button type="button" class="ags-subnav-btn ' + (_st.viewMode === 'drafts' ? 'is-active' : '') + '" data-ags-view="drafts">' +
        '<re-icon icon="layers" size="14"></re-icon> <span>Generated Options</span>' +
        (_st.draftWorkspaces.length ? '<span class="ags-subnav-count">' + esc(_st.draftWorkspaces.length) + '</span>' : '') +
      '</button>' +
      '<button type="button" class="ags-subnav-btn ' + (_st.viewMode === 'history' ? 'is-active' : '') + '" data-ags-view="history">' +
        '<re-icon icon="clock" size="14"></re-icon> <span>History</span>' +
        (_st.recentRuns.length ? '<span class="ags-subnav-count">' + esc(_st.historyRuns.length || _st.recentRuns.length) + '</span>' : '') +
      '</button>' +
    '</div>';

    return '<div class="ags-hero">' +
      '<div class="ags-hero-top">' +
        '<div class="ags-hero-brand">' +
          '<span class="ags-hero-ico"><re-icon icon="sparkles" size="22"></re-icon></span>' +
          '<div>' +
            '<h2 class="ags-hero-title">Timetable AutoGen Studio</h2>' +
            '<p class="ags-hero-sub">Builds two timetable options per class in a workspace of its own. Save one as the workspace draft; the other stays here.</p>' +
          '</div>' +
        '</div>' +
        '<div class="ags-hero-controls">' +
          (headWs ? '<span class="ags-stat-chip">Workspace: ' + esc(headWs.name) + '</span>' : '') +
          recentHtml +
        '</div>' +
      '</div>' +
      envBanner +
      subnavHtml +
      (_st.viewMode === 'studio' ? '<div class="ags-stepper" role="tablist" aria-label="AutoGen Steps">' + stepperHtml + '</div>' : '') +
    '</div>';
  }

  // ── Step 1: the classes. One class or a whole batch starts a new workspace with empty drafts; opened
  // from a workspace, AutoGen runs in that one. ──
  function departmentClasses() {
    var md = getMasterData();
    var all = Array.isArray(md.classes) ? md.classes : [];
    if (!_st.deptClassIds.length) return all;
    var ids = new Set(_st.deptClassIds);
    return all.filter(function (c) { return ids.has(String(c._id || c.id)); });
  }

  function departmentBatches() {
    var out = [];
    departmentClasses().forEach(function (c) { if (c.batch && out.indexOf(c.batch) === -1) out.push(c.batch); });
    return out.sort();
  }

  function classesToCreate() {
    var list = departmentClasses();
    if (_st.scope === 'single_class') {
      return list.filter(function (c) { return String(c._id || c.id) === String(_st.targetClassId); });
    }
    return list.filter(function (c) { return c.batch === _st.newBatch; });
  }

  function suggestedWorkspaceName() {
    var picked = classesToCreate();
    if (_st.scope === 'single_class') return picked[0] ? 'AutoGen · ' + picked[0].name : 'AutoGen';
    return _st.newBatch ? 'AutoGen · Batch ' + _st.newBatch : 'AutoGen';
  }

  function classChips(list) {
    return list.length
      ? list.map(function (c) { return '<span class="ags-stat-chip" style="margin:2px 4px 2px 0;">' + esc(c.name || c.code) + '</span>'; }).join('')
      : '<span style="color:var(--tmu);">No classes found.</span>';
  }

  function satModeField() {
    return '<div><label class="ags-label" for="ags-sat-mode">Saturday Policy</label>' +
      '<select id="ags-sat-mode" class="form-control">' +
        '<option value="Mode 1" ' + (_st.saturdayMode === 'Mode 1' ? 'selected' : '') + '>Mode 1 · Mon–Fri Generation (Day Order)</option>' +
        '<option value="Mode 2" ' + (_st.saturdayMode === 'Mode 2' ? 'selected' : '') + '>Mode 2 · Separate Saturday Revision Schedule</option>' +
      '</select>' +
    '</div>';
  }

  function classOptions(list) {
    return list.map(function (c) {
      var cid = String(c._id || c.id);
      return '<option value="' + esc(cid) + '" ' + (cid === String(_st.targetClassId) ? 'selected' : '') + '>' + esc(c.name || c.code || cid) + '</option>';
    }).join('');
  }

  function scopeCards(batchTitle, batchDesc, classTitle, classDesc) {
    return '<div class="ags-choice-grid">' +
      '<button type="button" class="ags-choice-card ' + (_st.scope === 'batch' ? 'is-selected' : '') + '" data-ags-scope="batch">' +
        '<div class="ags-choice-title"><re-icon icon="layers" size="17"></re-icon> ' + batchTitle + '</div>' +
        '<div class="ags-choice-desc">' + batchDesc + '</div>' +
      '</button>' +
      '<button type="button" class="ags-choice-card ' + (_st.scope === 'single_class' ? 'is-selected' : '') + '" data-ags-scope="single_class">' +
        '<div class="ags-choice-title"><re-icon icon="grid" size="17"></re-icon> ' + classTitle + '</div>' +
        '<div class="ags-choice-desc">' + classDesc + '</div>' +
      '</button>' +
    '</div>';
  }

  function renderScopeStep() {
    return _st.workspaceId ? renderWorkspaceScopeStep() : renderNewWorkspaceStep();
  }

  function renderNewWorkspaceStep() {
    var list = departmentClasses();
    var batches = departmentBatches();
    var picked = classesToCreate();
    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div><h3 class="ags-card-title">Step 1 · Select Classes</h3>' +
        '<p class="ags-card-sub">AutoGen works in a new workspace. Every class gets a new empty draft there; the main drafts and Production are not touched.</p></div>' +
      '</div>' +
      scopeCards('Whole Batch', 'A new workspace with every class of one batch, generated together.', 'One Class', 'A new workspace with one class.') +
      '<div class="ags-field-row">' +
        (_st.scope === 'single_class'
          ? '<div><label class="ags-label" for="ags-target-class">Class</label>' +
              '<select id="ags-target-class" class="form-control"><option value="">Select a class</option>' + classOptions(list) + '</select></div>'
          : '<div><label class="ags-label" for="ags-new-batch">Batch</label>' +
              '<select id="ags-new-batch" class="form-control"><option value="">Select a batch</option>' +
                batches.map(function (b) { return '<option value="' + esc(b) + '" ' + (b === _st.newBatch ? 'selected' : '') + '>' + esc(b) + '</option>'; }).join('') +
              '</select></div>') +
        '<div><label class="ags-label" for="ags-new-name">Workspace name</label>' +
          '<input type="text" id="ags-new-name" class="form-control" maxlength="120" value="' + esc(_st.newName) + '" placeholder="' + esc(suggestedWorkspaceName()) + '"></div>' +
        satModeField() +
      '</div>' +
      (_st.scope === 'batch' && _st.newBatch ? '<div style="font-size:12.5px;padding:8px 0;">' + classChips(picked) + '</div>' : '') +
      (_st.createError ? '<div class="ags-banner is-danger"><div>' + esc(_st.createError) + '</div></div>' : '') +
      '<div class="ags-footer-bar">' +
        '<button type="button" class="btn-out" id="ags-back-matrix-btn"><re-icon icon="arrow-left" size="14"></re-icon> Back to Matrix</button>' +
        '<button type="button" class="btn-pri" id="ags-create-ws-btn" ' + (!picked.length || _st.creating ? 'disabled' : '') + '>' +
          (_st.creating ? 'Creating workspace…' : 'Create Workspace &amp; Continue') + ' <re-icon icon="arrow-right" size="14"></re-icon></button>' +
      '</div>' +
    '</div>';
  }

  function renderWorkspaceScopeStep() {
    var classes = classesForActiveWorkspace();
    var ws = activeWorkspace();
    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div><h3 class="ags-card-title">Step 1 · Select Classes</h3>' +
        '<p class="ags-card-sub">AutoGen runs in the workspace <strong>' + esc((ws && ws.name) || 'Workspace') + '</strong> ' + esc((ws && ws.trackId) || '') + '.</p></div>' +
        '<button type="button" class="btn-out" id="ags-other-classes-btn" style="padding:6px 12px;font-size:12px;">Start with other classes</button>' +
      '</div>' +
      scopeCards(
        'Whole Batch (' + classes.length + (classes.length === 1 ? ' class' : ' classes') + ')', 'Every class of this workspace, generated together.',
        'One Class', 'One class of this workspace; its other drafts are respected.') +
      '<div class="ags-field-row">' +
        (_st.scope === 'single_class'
          ? '<div><label class="ags-label" for="ags-target-class">Class</label>' +
            '<select id="ags-target-class" class="form-control">' + (classOptions(classes) || '<option value="">No classes available</option>') + '</select></div>'
          : '<div><span class="ags-label">Classes</span><div style="font-size:12.5px;padding:8px 0;">' + classChips(classes) + '</div></div>') +
        satModeField() +
      '</div>' +
      '<div class="ags-footer-bar">' +
        '<button type="button" class="btn-out" id="ags-open-ws-btn"><re-icon icon="arrow-left" size="14"></re-icon> Open Workspace</button>' +
        '<button type="button" class="btn-pri" id="ags-to-strategy-btn">Next: Strategy <re-icon icon="arrow-right" size="14"></re-icon></button>' +
      '</div>' +
    '</div>';
  }

  async function createWorkspaceAndContinue() {
    var picked = classesToCreate();
    if (!picked.length || _st.creating) return;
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
      _st.testResult = null;
      _st.step = 'strategy';
      showMsg('Workspace created.', 'success');
    } catch (err) {
      _st.createError = (err && err.message) || 'The workspace could not be created.';
    } finally {
      _st.creating = false;
      renderAndBind();
    }
  }

  function startWithOtherClasses() {
    stopPolling();
    Object.assign(_st, {
      workspaceId: '', wsIsNew: false, step: 'scope', scope: 'batch', newName: '', newBatch: '', createError: '',
      runId: '', run: null, testResult: null, testError: '', selections: {}, activePickClassId: '',
      validationResult: null, applyResult: null, applyError: '', editedClasses: [], matrixView: null, recentRuns: []
    });
    syncRunIdToUrl('');
    renderAndBind();
  }

  function renderStrategyStep() {
    var isOverwrite = _st.strategy === 'overwrite';
    var isFix = _st.strategy === 'fix';
    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div><h3 class="ags-card-title">Step 2 · Choose Generation Strategy</h3>' +
        '<p class="ags-card-sub">Decide whether to rebuild from a clean unpinned slate or run tests on the current draft and fix issues.</p></div>' +
      '</div>' +
      (_st.wsIsNew ? '<div class="ags-banner is-info" style="margin-bottom:12px;"><div>The drafts of this workspace are empty, so both options are built from scratch.</div></div>' : '') +
      '<div class="ags-choice-grid">' +
        '<button type="button" class="ags-choice-card ' + (isOverwrite ? 'is-selected' : '') + '" data-ags-strategy="overwrite">' +
          '<div class="ags-choice-title"><re-icon icon="refresh" size="17"></re-icon> Overwrite Current Class Draft</div>' +
          '<div class="ags-choice-desc">Keeps coordinator-pinned slots untouched (Rule GEN-9) and generates two fresh, rule-compliant timetable options from scratch.</div>' +
        '</button>' +
        '<button type="button" class="ags-choice-card ' + (isFix ? 'is-selected' : '') + '" data-ags-strategy="fix" ' + (_st.wsIsNew ? 'disabled' : '') + '>' +
          '<div class="ags-choice-title"><re-icon icon="check-circle" size="17"></re-icon> Run Tests on Current Draft &amp; Fix It</div>' +
          '<div class="ags-choice-desc">Audits existing draft slots against active rules, preserves valid non-conflicting blocks, and repairs or fills remaining gaps.</div>' +
        '</button>' +
      '</div>' +
      (isOverwrite
        ? '<div class="ags-field-row">' +
            '<div>' +
              '<label class="ags-label">Staffing Choice (Rule GEN-12)</label>' +
              '<div class="ags-radio-pair">' +
                '<label class="ags-radio-opt"><input type="radio" name="ags-staff-mode" value="keep" ' + (_st.staffingMode === 'keep' ? 'checked' : '') + '> <span><strong>Keep Existing Staff Assignments</strong> — Respect current teacher mappings from Assignments.</span></label>' +
                '<label class="ags-radio-opt"><input type="radio" name="ags-staff-mode" value="restaff" ' + (_st.staffingMode === 'restaff' ? 'checked' : '') + '> <span><strong>Auto-Assign Eligible Staff</strong> — Balance faculty load according to department Workload Policy.</span></label>' +
              '</div>' +
            '</div>' +
          '</div>'
        : '<div class="ags-banner is-info" style="margin-top:14px;">' +
            '<div>Existing teacher allocations and valid draft blocks are preserved wherever possible; conflicting or incomplete periods are reassigned automatically.</div>' +
          '</div>'
      ) +
      '<div class="ags-footer-bar">' +
        '<button type="button" class="btn-out" data-ags-nav="scope"><re-icon icon="arrow-left" size="14"></re-icon> Back: Scope</button>' +
        '<button type="button" class="btn-pri" id="ags-to-test-btn">Next: Test &amp; Conditions <re-icon icon="arrow-right" size="14"></re-icon></button>' +
      '</div>' +
    '</div>';
  }

  function levelBadgeClass(level) {
    var l = String(level || 'Hard').toLowerCase();
    if (l === 'warning') return 'is-warn';
    if (l === 'preference') return 'is-pref';
    return 'is-hard';
  }

  function renderRulePopover(c, isLocked) {
    var lvl = c.level || 'Hard';
    var enf = c.enforcement || (isLocked ? 'Mandatory Core Rule' : 'Selectable Condition');
    var summary = c.details || c.summary || c.name || c.id;
    var exHtml = c.example
      ? '<div class="ags-rule-pop-ex"><strong>Example:</strong> ' + esc(c.example) + '</div>'
      : '';
    return '<div class="ags-rule-popover" role="tooltip">' +
      '<div class="ags-rule-pop-hd">' +
        '<span class="ags-cond-id">' + esc(c.id) + '</span>' +
        '<span class="ags-lvl-pill ' + levelBadgeClass(lvl) + '">' + esc(lvl) + '</span>' +
      '</div>' +
      '<div class="ags-rule-pop-title">' + esc(c.name || c.id) + '</div>' +
      '<div class="ags-rule-pop-body">' + esc(summary) + '</div>' +
      exHtml +
      '<div class="ags-rule-pop-meta">' + esc(enf) + '</div>' +
    '</div>';
  }

  function renderConditionGroup(items, isLocked) {
    return items.map(function (c) {
      var id = c.id;
      var checked = isLocked || _st.selectedConditions.indexOf(id) !== -1;
      var name = c.name || id;
      var lvl = c.level || 'Hard';
      var shortDesc = c.summary || '';
      var innerHtml = '<input type="checkbox" ' + (isLocked ? 'checked disabled' : 'class="ags-cond-cb" value="' + esc(id) + '" ' + (checked ? 'checked' : '')) + '>' +
        '<div style="flex:1 1 auto;min-width:0;">' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
            '<span class="ags-cond-id">' + esc(id) + '</span>' +
            '<span class="ags-lvl-pill ' + levelBadgeClass(lvl) + '">' + esc(lvl) + '</span>' +
            (isLocked ? '<span style="font-size:10px;color:var(--tmu);font-weight:600;">Locked</span>' : '') +
            '<span class="ags-cond-info-ico" aria-hidden="true">?</span>' +
          '</div>' +
          '<div style="margin-top:4px;font-weight:700;line-height:1.3;">' + esc(name) + '</div>' +
          (shortDesc ? '<div class="ags-cond-summary">' + esc(shortDesc) + '</div>' : '') +
        '</div>' +
        renderRulePopover(c, isLocked);

      if (isLocked) {
        return '<div class="ags-cond-chip is-locked" tabindex="0">' + innerHtml + '</div>';
      }
      return '<label class="ags-cond-chip">' + innerHtml + '</label>';
    }).join('');
  }

  function renderPreflightReport() {
    if (_st.testLoading) {
      return '<div class="ags-banner is-info" style="margin-top:14px;">Running read-only rule &amp; capacity verification across target classes…</div>';
    }
    if (_st.testError) {
      return '<div class="ags-banner is-danger" style="margin-top:14px;"><div>' + esc(_st.testError) + '</div></div>';
    }
    if (!_st.testResult) return '';

    var res = _st.testResult;
    var blockers = Array.isArray(res.blockers) ? res.blockers : [];
    var warnings = Array.isArray(res.warnings) ? res.warnings : [];
    var sum = res.summary || {};
    var statusCls = blockers.length ? 'is-danger' : (warnings.length ? 'is-warn' : 'is-ok');
    var statusMsg = blockers.length
      ? ('Blocked: ' + blockers.length + ' hard prerequisite(s) must be fixed before AutoGen can start.')
      : ('Pre-flight checks passed (' + warnings.length + ' advisory warning(s)). Current draft audit: ' +
        Number(sum.draftHardViolations || 0) + ' hard issue(s), ' +
        Number(sum.draftWarnings || 0) + ' warning(s), ' +
        Number(sum.draftPreferenceGaps || 0) + ' preference gap(s).');

    var hasUnconfirmedSubjSet = warnings.some(function (w) { return w && w.code === 'SUBJECT_SET_UNCONFIRMED'; }) ||
      (res.targetClasses || []).some(function (tc) { return tc && tc.subjectSetConfirmed === false; });

    var blockerHtml = blockers.map(function (b) {
      var needSubj = /SUBJECT|CURRICULUM|LAB/i.test(String(b.code || '') + ' ' + String(b.message || ''));
      var actionBtn = needSubj
        ? '<button type="button" class="btn-out ags-goto-view-btn" data-view="subjects" style="padding:3px 9px;font-size:11px;">Review Subjects</button>'
        : '<button type="button" class="btn-out ags-goto-view-btn" data-view="grid" style="padding:3px 9px;font-size:11px;">Open Matrix</button>';
      return '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 10px;background:#ffffff;border:1px solid #fecaca;border-radius:8px;">' +
        '<div><strong>' + esc(b.code || 'BLOCKER') + '</strong> · ' + esc(b.className ? (b.className + ': ') : '') + esc(b.message || '') + '</div>' +
        actionBtn +
      '</div>';
    }).join('');

    var warningHtml = warnings.slice(0, 12).map(function (w) {
      return '<li style="margin:3px 0;"><strong>' + esc(w.code || 'WARN') + '</strong>: ' + esc(w.message || '') + '</li>';
    }).join('');

    return '<div style="margin-top:16px;display:flex;flex-direction:column;gap:10px;">' +
      '<div class="ags-banner ' + statusCls + '"><div>' + esc(statusMsg) + '</div></div>' +
      (blockers.length ? '<div style="display:flex;flex-direction:column;gap:6px;">' + blockerHtml + '</div>' : '') +
      (warnings.length ? '<div class="ags-banner is-info"><ul style="margin:0;padding-left:18px;font-size:12px;">' + warningHtml + '</ul></div>' : '') +
      (hasUnconfirmedSubjSet
        ? '<label class="ags-cond-chip" style="border-color:#fde68a;background:#fffbeb;">' +
            '<input type="checkbox" id="ags-confirm-subjset-cb" ' + (_st.subjectSetConfirmed ? 'checked' : '') + '>' +
            '<span><strong>Proceed with unconfirmed subject set (D6):</strong> Acknowledge pending subject set verification before launching solver.</span>' +
          '</label>'
        : ''
      ) +
    '</div>';
  }

  function renderTestStep() {
    var cat = _st.conditionsCatalog || {};
    var lockedList = Array.isArray(cat.locked) && cat.locked.length
      ? cat.locked
      : LOCKED_DEFAULTS.map(function (id) { return { id: id, name: id, level: 'Hard', locked: true }; });
    var invariantList = Array.isArray(cat.invariants) ? cat.invariants : [];
    var policyList = Array.isArray(cat.policies) ? cat.policies : [];
    var selectableList = Array.isArray(cat.selectable) ? cat.selectable : [];

    var grouped = { periods: [], staffing: [], halls: [], coordination: [], completeness: [], general: [] };
    selectableList.forEach(function (c) {
      var sec = grouped[c.section] ? c.section : 'general';
      grouped[sec].push(c);
    });

    var canStart = Boolean(_st.testResult && _st.testResult.canStart && !_st.testLoading && !_st.runStarting && _st.workspaceId);
    var totalRuleCount = lockedList.length + invariantList.length + policyList.length + selectableList.length;

    var budgetBtns = TIME_BUDGETS.map(function (tb) {
      var lbl = tb === 'auto' ? 'Auto (Adaptive)' : tb.toUpperCase();
      return '<button type="button" class="ags-budget-btn ' + (_st.timeBudget === tb ? 'is-selected' : '') + '" data-ags-budget="' + esc(tb) + '">' + esc(lbl) + '</button>';
    }).join('');

    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div><h3 class="ags-card-title">Step 3 · Select Rule Conditions &amp; Run Pre-Flight Test</h3>' +
        '<p class="ags-card-sub">Showing all ' + esc(totalRuleCount) + ' solver rules &amp; guarantees. Hover or focus any rule card for full details and examples before testing.</p></div>' +
        '<div style="display:flex;gap:8px;align-items:center;">' +
          '<button type="button" class="btn-out" id="ags-select-all-conds" style="padding:5px 10px;font-size:11.5px;">Enable All (' + esc(selectableList.length) + ')</button>' +
          '<button type="button" class="btn-out" id="ags-clear-conds" style="padding:5px 10px;font-size:11.5px;">Core Only</button>' +
        '</div>' +
      '</div>' +
      Object.keys(grouped).map(function (secKey) {
        if (!grouped[secKey].length) return '';
        return '<div class="ags-cond-section">' +
          '<div class="ags-cond-head"><span class="ags-label" style="margin:0;">' + esc(SECTION_LABELS[secKey] || secKey) + ' (' + esc(grouped[secKey].length) + ')</span></div>' +
          '<div class="ags-cond-grid">' + renderConditionGroup(grouped[secKey], false) + '</div>' +
        '</div>';
      }).join('') +
      '<div class="ags-cond-section">' +
        '<div class="ags-cond-head"><span class="ags-label" style="margin:0;"><re-icon icon="lock" size="13"></re-icon> Mandatory GEN-5 Core Rules (Locked · ' + esc(lockedList.length) + ')</span></div>' +
        '<div class="ags-cond-grid">' + renderConditionGroup(lockedList, true) + '</div>' +
      '</div>' +
      (invariantList.length
        ? '<div class="ags-cond-section">' +
            '<div class="ags-cond-head"><span class="ags-label" style="margin:0;"><re-icon icon="shield" size="13"></re-icon> Structural Engine Invariants (Always Enforced · ' + esc(invariantList.length) + ')</span></div>' +
            '<div class="ags-cond-grid">' + renderConditionGroup(invariantList, true) + '</div>' +
          '</div>'
        : '') +
      (policyList.length
        ? '<div class="ags-cond-section">' +
            '<div class="ags-cond-head"><span class="ags-label" style="margin:0;"><re-icon icon="sparkles" size="13"></re-icon> AutoGen Architecture Guarantees (' + esc(policyList.length) + ')</span></div>' +
            '<div class="ags-cond-grid">' + renderConditionGroup(policyList, true) + '</div>' +
          '</div>'
        : '') +
      '<div class="ags-field-row">' +
        '<div>' +
          '<label class="ags-label">Server Time Budget</label>' +
          '<div class="ags-budget-bar">' + budgetBtns + '</div>' +
        '</div>' +
        '<div style="display:flex;align-items:flex-end;justify-content:flex-end;gap:10px;">' +
          '<button type="button" class="btn-out" id="ags-run-test-btn" ' + (_st.testLoading ? 'disabled' : '') + '>' +
            (_st.testLoading ? 'Testing…' : 'Run Pre-Flight Test') +
          '</button>' +
        '</div>' +
      '</div>' +
      renderPreflightReport() +
      '<div class="ags-footer-bar">' +
        '<button type="button" class="btn-out" data-ags-nav="strategy"><re-icon icon="arrow-left" size="14"></re-icon> Back: Strategy</button>' +
        '<button type="button" class="btn-pri" id="ags-start-run-btn" ' + (canStart ? '' : 'disabled') + '>' +
          '<re-icon icon="play" size="14"></re-icon> ' + (_st.runStarting ? 'Starting Worker…' : 'Start AutoGen') +
        '</button>' +
      '</div>' +
    '</div>';
  }

  function renderRunStep() {
    var run = _st.run || {};
    var tel = run.telemetry || {};
    var status = String(run.status || 'queued');
    var phase = String(tel.phase || status);
    var totalTarget = Number(tel.totalTarget || 0);
    var totalPlaced = Number(tel.totalPlaced || 0);
    var pct = totalTarget > 0 ? Math.min(100, Math.round((totalPlaced / totalTarget) * 100)) : (isTerminalStatus(status) ? 100 : 12);
    var activeRun = !isTerminalStatus(status);
    var recentEvents = Array.isArray(tel.recentEvents) ? tel.recentEvents.slice().reverse() : [];

    var phasePills = PHASE_SEQUENCE.map(function (ph) {
      return '<span class="ags-phase-pill ' + (ph === phase ? 'is-now' : '') + '">' + esc(ph) + '</span>';
    }).join('');

    var eventsHtml = recentEvents.length
      ? recentEvents.map(function (ev) {
          return '<div class="ags-event-row">' +
            '<span class="ags-event-tag">' + esc(ev.phase || 'solver') + '</span>' +
            '<span>' + esc(ev.msg || '') + '</span>' +
          '</div>';
        }).join('')
      : '<div style="font-size:12px;color:var(--tmu);">Waiting for solver worker events…</div>';

    var hasOptions = Array.isArray(run.classResults) && run.classResults.length > 0;

    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div>' +
          '<h3 class="ags-card-title">Step 4 · Server Solver Progress</h3>' +
          '<p class="ags-card-sub">Run ' + esc(run.trackId || _st.runId) + ' · Status: <strong>' + esc(status.toUpperCase()) + '</strong>' +
            (status === 'queued' ? (' · Queue position #' + esc(run.queuePosition || 1)) : '') +
          '</p>' +
        '</div>' +
        (activeRun
          ? '<button type="button" class="btn-out" id="ags-stop-run-btn" ' + (_st.stopPending ? 'disabled' : '') + ' style="color:#dc2626;border-color:#fecaca;">' +
              '<re-icon icon="square" size="13"></re-icon> ' + (_st.stopPending ? 'Stopping…' : 'Stop Early &amp; Keep Best') +
            '</button>'
          : ''
        ) +
      '</div>' +
      '<div class="ags-phase-strip">' + phasePills + '</div>' +
      '<div class="ags-kpi-row">' +
        '<div class="ags-kpi"><div class="ags-kpi-lbl">Placed / Target</div><div class="ags-kpi-val">' + esc(totalPlaced) + ' / ' + esc(totalTarget || '—') + '</div></div>' +
        '<div class="ags-kpi"><div class="ags-kpi-lbl">Iterations</div><div class="ags-kpi-val">' + esc(tel.iteration || run.attempts || 0) + '</div></div>' +
        '<div class="ags-kpi"><div class="ags-kpi-lbl">Hard Violations</div><div class="ags-kpi-val">' + esc(tel.hardViolations || 0) + '</div></div>' +
        '<div class="ags-kpi"><div class="ags-kpi-lbl">Pref Score</div><div class="ags-kpi-val">' + esc(tel.prefScore || 0) + '</div></div>' +
        '<div class="ags-kpi"><div class="ags-kpi-lbl">Elapsed Time</div><div class="ags-kpi-val">' + esc(formatDurationMs(tel.elapsedMs)) + '</div></div>' +
      '</div>' +
      '<div class="ags-progress-track"><div class="ags-progress-fill" style="width:' + pct + '%;"></div></div>' +
      '<div style="font-size:12px;color:var(--tmu);margin-bottom:12px;">' + esc(tel.message || 'Solver running…') + '</div>' +
      (status === 'failed'
        ? '<div class="ags-banner is-danger" style="margin-bottom:12px;"><div>AutoGen run failed. Review your conditions or strategy in Step 3 and try again.</div></div>'
        : ''
      ) +
      '<div class="ags-events-box" aria-live="polite">' + eventsHtml + '</div>' +
      '<div class="ags-footer-bar">' +
        '<button type="button" class="btn-out" data-ags-nav="test"><re-icon icon="arrow-left" size="14"></re-icon> Back: Test &amp; Conditions</button>' +
        (hasOptions
          ? '<button type="button" class="btn-pri" data-ags-nav="pick">Review 2 Generated Options <re-icon icon="arrow-right" size="14"></re-icon></button>'
          : '<span style="font-size:12px;color:var(--tmu);">You will also receive an in-app notification &amp; email once finished.</span>'
        ) +
      '</div>' +
    '</div>';
  }

  function renderMiniGrid(gridSlots) {
    var slots = Array.isArray(gridSlots) ? gridSlots : [];
    var hasSat = slots.some(function (s) { return s && s.day === 'Saturday'; }) || _st.saturdayMode === 'Mode 2';
    var days = hasSat ? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    var maxP = 9;
    slots.forEach(function (s) {
      var p = Number(s && s.period);
      var span = Math.max(1, Number((s && s.span) || 1));
      if (p + span - 1 > maxP) maxP = p + span - 1;
    });

    var headCells = '<th>Day</th>';
    for (var p = 1; p <= maxP; p++) headCells += '<th>P' + p + '</th>';

    var rows = days.map(function (day) {
      var daySlots = slots.filter(function (s) { return s && s.day === day; });
      var tds = '<th style="text-align:left;padding-left:8px;">' + esc(day.slice(0, 3)) + '</th>';
      for (var p = 1; p <= maxP; p++) {
        var found = daySlots.find(function (s) { return Number(s.period) === p; });
        var covered = daySlots.find(function (s) {
          var sp = Math.max(1, Number(s.span || 1));
          return Number(s.period) < p && (Number(s.period) + sp - 1) >= p;
        });
        if (covered) continue;
        if (found) {
          var span = Math.max(1, Number(found.span || 1));
          var isLab = Boolean(found.isLab || span >= 3);
          var clsName = 'ags-slot-pill' + (isLab ? ' is-lab' : '') + (found.pinned ? ' is-pinned' : '');
          var tName = lookupTeacherName(found);
          var rName = lookupRoomLabel(found);
          tds += '<td colspan="' + span + '">' +
            '<div class="' + clsName + '">' +
              '<div class="ags-slot-subj">' + (found.pinned ? '[Pin] ' : '') + esc(lookupSubjectLabel(found)) + '</div>' +
              (tName ? '<div class="ags-slot-meta">' + esc(tName) + '</div>' : '') +
              (rName ? '<div class="ags-slot-meta">' + esc(rName) + '</div>' : '') +
            '</div>' +
          '</td>';
        } else {
          tds += '<td style="color:#94a3b8;">—</td>';
        }
      }
      return '<tr>' + tds + '</tr>';
    }).join('');

    return '<div class="ags-mini-grid-wrap"><table class="ags-mini-grid"><thead><tr>' + headCells + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function renderOptionCard(cr, optNum) {
    var cid = String(cr.classId);
    var opts = Array.isArray(cr.options) ? cr.options : [];
    var optObj = opts.find(function (o) { return Number(o.option) === optNum; }) || null;
    if (!optObj) {
      return '<div class="ags-option-card"><div class="ags-banner is-warn">Option ' + optNum + ' was not produced for this class.</div></div>';
    }
    var picked = Number(_st.selections[cid] || 1) === optNum;
    var isFailed = optObj.state === 'failed';
    var isIdentical = Boolean(optObj.identicalToOption1 || optObj.state === 'identical');
    var unplaced = Array.isArray(optObj.unplaced) ? optObj.unplaced : [];
    var warnings = Array.isArray(optObj.warnings) ? optObj.warnings : [];

    var identBanner = (optNum === 2 && isIdentical)
      ? '<div class="ags-banner is-info">Option 2 is identical to Option 1 (no distinct >=20% valid alternative was possible within budget).</div>'
      : '';

    var unplacedNote = unplaced.length
      ? '<div class="ags-banner is-warn">' + esc(unplaced.length + ' unplaced item(s): ' + unplaced.map(function (u) { return (u.subjectCode || u.subjectName || u.reason || 'item'); }).slice(0, 4).join(', ')) + '</div>'
      : '';

    var warnNote = warnings.length
      ? '<div class="ags-banner is-info">' + esc(warnings.length + ' advisory warning(s): ' + warnings.map(function (w) { return w.id || w.message; }).slice(0, 3).join(', ')) + '</div>'
      : '';

    var editedBadge = optObj.editedInMatrix
      ? '<span class="ags-stat-chip" style="background:var(--gLt,#e8f5e9);color:var(--gD,#1b5e20);">Edited in Matrix (Rev ' + esc(optObj.draftRevision || 2) + ')</span>'
      : '';

    return '<div class="ags-option-card ' + (picked ? 'is-picked' : '') + '">' +
      '<div class="ags-option-hd">' +
        '<div>' +
          '<strong style="font-size:14.5px;color:var(--td);">Timetable Option ' + optNum + '</strong>' +
          '<div style="font-size:11.5px;color:var(--tmu);">' + esc(cr.className || 'Class') + ' · State: ' + esc(optObj.state || 'valid') + '</div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          (!isFailed
            ? '<button type="button" class="btn-out ags-open-opt-matrix-btn" data-class-id="' + esc(cid) + '" data-option="' + optNum + '" style="padding:6px 11px;font-size:12px;">' +
                '<re-icon icon="eye" size="13"></re-icon> View matrix' +
              '</button>'
            : '') +
          '<button type="button" class="' + (picked ? 'btn-pri' : 'btn-out') + ' ags-pick-opt-btn" data-class-id="' + esc(cid) + '" data-option="' + optNum + '" ' + (isFailed ? 'disabled' : '') + ' style="padding:6px 14px;font-size:12px;">' +
            (picked ? '<re-icon icon="check" size="13"></re-icon> Chosen' : ('Choose Option ' + optNum)) +
          '</button>' +
        '</div>' +
      '</div>' +
      identBanner +
      '<div class="ags-stat-chips">' +
        '<span class="ags-stat-chip">Hard Issues: ' + esc(optObj.hardViolationCount || 0) + '</span>' +
        '<span class="ags-stat-chip">Unplaced: ' + esc(optObj.unplacedCount || 0) + '</span>' +
        '<span class="ags-stat-chip">Pref Score: ' + esc(optObj.prefScore || 0) + '</span>' +
        '<span class="ags-stat-chip">Draft Changes: ' + esc(optObj.changesCount || 0) + '</span>' +
        (optNum === 2 ? '<span class="ags-stat-chip">Diversity: ' + esc(Math.round(Number(optObj.diversityPct || 0))) + '%</span>' : '') +
        editedBadge +
        (isApplied() ? '<span class="ags-stat-chip" style="font-weight:700;">' + esc(Number(cr.chosenOption) === optNum ? 'Saved in workspace' : 'Kept in AutoGen') + '</span>' : '') +
      '</div>' +
      unplacedNote +
      warnNote +
      renderMiniGrid(optObj.grid) +
    '</div>';
  }

  function renderMatrixView() {
    var results = (_st.run && _st.run.classResults) || [];
    var v = _st.matrixView;
    var cr = results.find(function (c) { return String(c.classId) === String(v.classId); }) || results[0];
    var opt = (cr.options || []).find(function (o) { return Number(o.option) === Number(v.option); }) || null;
    var label = cr.className || 'Class';
    var slots = (opt && Array.isArray(opt.grid)) ? opt.grid : [];
    var matrix = !slots.length
      ? '<div class="ags-banner is-info">This option has no timetable for this class.</div>'
      : (typeof root.renderReadOnlyMatrix === 'function' ? root.renderReadOnlyMatrix(label, slots) : renderMiniGrid(slots));
    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div><h3 class="ags-card-title">' + esc(label) + ' · Option ' + esc(v.option) + '</h3>' +
        '<p class="ags-card-sub">View only. ' + esc(optionPlace(cr, v.option)) + '</p></div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
          [1, 2].map(function (n) {
            return '<button type="button" class="' + (n === Number(v.option) ? 'btn-pri' : 'btn-out') + '" data-ags-matrix-option="' + n + '" aria-pressed="' + (n === Number(v.option)) + '" style="padding:6px 12px;font-size:12px;">Option ' + n + '</button>';
          }).join('') +
          '<button type="button" class="btn-out" id="ags-matrix-close-btn" style="padding:6px 12px;font-size:12px;"><re-icon icon="arrow-left" size="13"></re-icon> Back to options</button>' +
        '</div>' +
      '</div>' +
      (results.length > 1
        ? '<div class="ags-class-pills">' + results.map(function (c) {
            var cid = String(c.classId);
            return '<button type="button" class="ags-class-pill ' + (cid === String(cr.classId) ? 'is-active' : '') + '" data-ags-matrix-class="' + esc(cid) + '"><span>' + esc(c.className || cid) + '</span></button>';
          }).join('') + '</div>'
        : '') +
      '<div class="ags-matrix-view">' + matrix + '</div>' +
    '</div>';
  }

  function isApplied() {
    return Boolean(_st.run && _st.run.applyState && (_st.run.applyState.status === 'applied' || _st.run.applyState.appliedAt));
  }

  // Where an option is now: saved as the workspace draft, or kept in AutoGen.
  function optionPlace(cr, optNum) {
    if (!isApplied() || (cr.chosenOption !== 1 && cr.chosenOption !== 2)) return 'Not saved yet.';
    return Number(cr.chosenOption) === Number(optNum) ? 'Saved as the workspace draft.' : 'Kept in AutoGen. It can replace the saved option later.';
  }

  function selectionChanged() {
    var results = (_st.run && _st.run.classResults) || [];
    return results.some(function (cr) { return Number(_st.selections[String(cr.classId)] || 1) !== Number(cr.chosenOption || 0); });
  }

  function renderValidationOrApplyFeedback() {
    var blocks = [];
    var val = _st.validationResult;
    if (val) {
      if (val.staleClasses && val.staleClasses.length) {
        blocks.push('<div class="ags-banner is-danger"><div><strong>Changed since AutoGen started:</strong> ' +
          esc(val.staleClasses.map(function (s) { return s.className || s.classId; }).join(', ')) +
          '. Run AutoGen again before saving.</div></div>');
      }
      if (val.mixedClashes && val.mixedClashes.length) {
        blocks.push('<div class="ags-banner is-warn"><div><strong>Cross-class mix clashes (' + val.mixedClashes.length + '):</strong> ' +
          esc(val.mixedClashes.slice(0, 4).map(function (m) {
            return (m.ruleId || '') + ' ' + (m.classA || '') + ' vs ' + (m.classB || '') + ' (' + (m.day || '') + ' P' + (m.periodA || '') + ')';
          }).join('; ')) +
          '</div>' +
          '<button type="button" class="btn-out" id="ags-force-mixed-apply-btn" style="padding:5px 12px;font-size:12px;">Save with these clashes</button>' +
        '</div>');
      }
      if (val.externalClashes && val.externalClashes.length) {
        blocks.push('<div class="ags-banner is-warn"><div><strong>Production / External Overlaps (' + val.externalClashes.length + '):</strong> ' +
          esc(val.externalClashes.slice(0, 4).map(function (e) {
            return (e.ruleId || '') + ' ' + (e.className || '') + ' vs ' + (e.externalClass || '') + ' (' + (e.day || '') + ')';
          }).join('; ')) +
        '</div></div>');
      }
      if (val.ok && !_st.applyError && !_st.applyResult) {
        blocks.push('<div class="ags-banner is-ok"><div>Compatibility verified: all selected options are free of stale drafts and cross-class clashes.</div></div>');
      }
    }
    if (_st.editedClasses.length) {
      blocks.push('<div class="ags-banner is-warn"><div><strong>Edited after it was saved:</strong> ' +
        esc(_st.editedClasses.map(function (c) { return c.className || c.classId; }).join(', ')) +
        '. Saving again replaces those edits (they stay in the history).</div>' +
        '<button type="button" class="btn-out" id="ags-replace-edits-btn" style="padding:5px 12px;font-size:12px;">Replace the edits</button></div>');
    }
    if (_st.applyError) {
      blocks.push('<div class="ags-banner is-danger"><div>' + esc(_st.applyError) + '</div></div>');
    }
    if (isApplied() && !_st.applyError) {
      var ws = activeWorkspace();
      blocks.push('<div class="ags-banner is-ok">' +
        '<div><strong>Saved as the drafts of ' + esc((ws && ws.name) || 'the workspace') + '.</strong> The other option stays here and can replace it later. Publish from the workspace.</div>' +
        '<button type="button" class="btn-pri" id="ags-open-ws-btn" style="padding:6px 14px;font-size:12px;">Open Workspace</button>' +
      '</div>');
    }
    return blocks.join('');
  }

  function renderPickStep() {
    var run = _st.run || {};
    var classResults = Array.isArray(run.classResults) ? run.classResults : [];
    if (!classResults.length) {
      return '<div class="ags-card"><div class="ags-banner is-warn">No class options available for this run yet.</div>' +
        '<div class="ags-footer-bar"><button type="button" class="btn-out" data-ags-nav="autogen">Back to Run Status</button></div></div>';
    }

    if (_st.matrixView) return renderMatrixView();

    var activeCr = classResults.find(function (c) { return String(c.classId) === String(_st.activePickClassId); }) || classResults[0];
    var classPills = classResults.map(function (cr) {
      var cid = String(cr.classId);
      var optNum = _st.selections[cid] || 1;
      var isAct = String(activeCr.classId) === cid;
      return '<button type="button" class="ags-class-pill ' + (isAct ? 'is-active' : '') + '" data-ags-pick-class="' + esc(cid) + '">' +
        '<span>' + esc(cr.className || cid) + '</span>' +
        '<span style="opacity:0.85;font-size:11px;">Opt ' + esc(optNum) + '</span>' +
      '</button>';
    }).join('');

    var notifs = run.notifications || {};
    var inAppLbl = (notifs.inApp && notifs.inApp.status) || 'pending';
    var emailLbl = (notifs.email && notifs.email.status) || 'pending';
    var isLegacyRun = Boolean(run.legacy || (run.classResults || []).some(function (c) {
      return (c.options || []).some(function (o) { return o && o.legacy; });
    }));

    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div>' +
          '<h3 class="ags-card-title">Step 5 · Choose 1 of 2 Timetables Per Class</h3>' +
          '<p class="ags-card-sub">Run ' + esc(run.trackId || _st.runId) + ' (' + esc(run.status) + ') · In-app alert: ' + esc(inAppLbl) + ' · Email: ' + esc(emailLbl) + '</p>' +
        '</div>' +
        '<button type="button" class="btn-out" id="ags-validate-sel-btn" ' + (isLegacyRun ? 'disabled' : '') + ' style="padding:6px 12px;font-size:12px;">Check Cross-Class Compatibility</button>' +
      '</div>' +
      (isLegacyRun ? '<div class="ags-banner is-info" style="margin-bottom:12px;"><div>Archived legacy AutoGen run — read-only preview only (cannot be applied).</div></div>' : '') +
      '<div class="ags-class-pills">' + classPills + '</div>' +
      '<div class="ags-options-grid">' +
        renderOptionCard(activeCr, 1) +
        renderOptionCard(activeCr, 2) +
      '</div>' +
      '<div style="margin-top:14px;display:flex;flex-direction:column;gap:8px;">' +
        renderValidationOrApplyFeedback() +
      '</div>' +
      '<div class="ags-footer-bar">' +
        '<button type="button" class="btn-out" data-ags-nav="autogen"><re-icon icon="arrow-left" size="14"></re-icon> Back: Solver Log</button>' +
        '<button type="button" class="btn-pri" id="ags-apply-btn" ' + ((_st.applying || isLegacyRun || (isApplied() && !selectionChanged())) ? 'disabled' : '') + '>' +
          '<re-icon icon="check" size="14"></re-icon> ' + (isLegacyRun ? 'Legacy Run (Read-Only)' : (_st.applying ? 'Saving…' : (!isApplied() ? 'Save as Workspace Draft' : (selectionChanged() ? 'Replace Saved Option' : 'Saved')))) +
        '</button>' +
      '</div>' +
    '</div>';
  }

  function renderDraftWorkspacesView() {
    var list = Array.isArray(_st.draftWorkspaces) ? _st.draftWorkspaces : [];
    var cardsHtml = '';
    if (_st.draftsLoading) {
      cardsHtml = '<div class="ags-banner is-info">Loading AutoGen generated draft workspaces…</div>';
    } else if (_st.draftsError) {
      cardsHtml = '<div class="ags-banner is-danger"><div>' + esc(_st.draftsError) + '</div></div>';
    } else if (!list.length) {
      cardsHtml = '<div class="ags-banner is-info"><div>No generated options yet. Start an AutoGen run in the Studio tab.</div><button type="button" class="btn-pri" data-ags-view="studio" style="padding:6px 14px;font-size:12px;">Go to Studio</button></div>';
    } else {
      cardsHtml = '<div class="ags-draft-ws-grid">' + list.map(function (ws) {
        var meta = ws.autogenMeta || {};
        var runInfo = ws.run || {};
        var optNum = Number(meta.optionNumber || 1);
        var applyStatus = (runInfo.applyState && runInfo.applyState.status) || 'idle';
        var classes = Array.isArray(ws.classes) ? ws.classes : [];
        var metricMap = {};
        (ws.optionMetrics || []).forEach(function (m) { metricMap[String(m.classId)] = m; });

        var classRowsHtml = classes.length
          ? classes.map(function (cls) {
              var m = metricMap[String(cls.classId)] || {};
              return '<div class="ags-draft-class-row">' +
                '<div>' +
                  '<strong>' + esc(cls.className || cls.classId) + '</strong>' +
                  '<div style="font-size:11px;color:var(--tmu);">' +
                    esc(cls.slotCount || 0) + ' slots · Rev ' + esc(cls.revision || 1) +
                    (cls.editedInMatrix ? ' · Edited' : '') +
                    (m.prefScore !== undefined ? (' · Score ' + esc(m.prefScore)) : '') +
                  '</div>' +
                '</div>' +
                '<button type="button" class="btn-out ags-draft-open-class-btn" ' +
                  'data-run-id="' + esc(meta.runId || (runInfo._id || '')) + '" ' +
                  'data-option="' + esc(optNum) + '" ' +
                  'data-class-id="' + esc(cls.classId) + '" ' +
                  'style="padding:5px 11px;font-size:11.5px;">View matrix</button>' +
              '</div>';
            }).join('')
          : '<div style="font-size:12px;color:var(--tmu);padding:6px 0;">Waiting for class draft grids…</div>';

        return '<div class="ags-draft-ws-card ' + (ws.editedCount > 0 ? 'is-edited' : '') + '">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">' +
            '<div>' +
              '<div style="font-weight:800;font-size:14.5px;color:var(--td);">' + esc(ws.name || ws.trackId) + '</div>' +
              '<div style="font-size:11.5px;color:var(--tmu);margin-top:2px;">' +
                'Option ' + esc(optNum) + ' · ' + esc(meta.strategy || runInfo.strategy || 'overwrite') +
                ' · Target: ' + esc(meta.targetWorkspaceName || 'Development Workspace') +
              '</div>' +
            '</div>' +
            '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
              (applyStatus === 'applied' ? '<span class="ags-stat-chip" style="background:#f0fdf4;color:#166534;">Applied</span>' : '') +
              (ws.editedCount > 0 ? '<span class="ags-stat-chip" style="background:var(--gLt,#e8f5e9);color:var(--gD,#1b5e20);">' + esc(ws.editedCount) + ' Edited</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="ags-draft-class-list">' + classRowsHtml + '</div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--br);">' +
            '<button type="button" class="btn-out ags-draft-archive-btn" data-ws-id="' + esc(ws._id) + '" style="padding:5px 10px;font-size:11.5px;color:#b91c1c;">Archive</button>' +
            '<div style="display:flex;gap:6px;">' +
              (meta.runId ? '<button type="button" class="btn-out ags-history-open-run-btn" data-run-id="' + esc(meta.runId) + '" style="padding:5px 10px;font-size:11.5px;">Open Run</button>' : '') +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('') + '</div>';
    }

    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div>' +
          '<h3 class="ags-card-title">Generated Options (Option 1 &amp; Option 2)</h3>' +
          '<p class="ags-card-sub">Both options of every run are kept here, view only. Open a run to save one as its workspace draft, or to replace the one saved.</p>' +
        '</div>' +
        '<button type="button" class="btn-out" id="ags-refresh-drafts-btn" style="padding:6px 12px;font-size:12px;">Refresh</button>' +
      '</div>' +
      cardsHtml +
    '</div>';
  }

  function renderHistoryView() {
    var rows = Array.isArray(_st.historyRuns) ? _st.historyRuns : [];
    var bodyHtml = '';
    if (_st.historyLoading) {
      bodyHtml = '<div class="ags-banner is-info">Loading AutoGen run history…</div>';
    } else if (_st.historyError) {
      bodyHtml = '<div class="ags-banner is-danger"><div>' + esc(_st.historyError) + '</div></div>';
    } else if (!rows.length) {
      bodyHtml = '<div class="ags-banner is-info"><div>No AutoGen runs recorded for this workspace yet.</div><button type="button" class="btn-pri" data-ags-view="studio" style="padding:6px 14px;font-size:12px;">Start First Run</button></div>';
    } else {
      bodyHtml = '<div class="ags-history-table-wrap"><table class="ags-history-table"><thead><tr>' +
        '<th>Run</th><th>Scope &amp; Strategy</th><th>Status</th><th>Apply State</th><th>Actions</th>' +
      '</tr></thead><tbody>' +
      rows.map(function (r) {
        var applySt = (r.applyState && r.applyState.status) || 'idle';
        var optWs = r.optionWorkspaces || {};
        var canOpenOpts = ['completed', 'partial', 'stopped'].indexOf(String(r.status || '')) !== -1 && !r.legacy;
        var dtStr = r.createdAt ? new Date(r.createdAt).toLocaleString() : '—';
        return '<tr>' +
          '<td><strong>' + esc(r.trackId || String(r._id).slice(-6)) + '</strong><div style="font-size:11px;color:var(--tmu);">' + esc(dtStr) + ' · ' + esc(r.startedBy || 'Coordinator') + '</div></td>' +
          '<td>' + esc(r.scope === 'single_class' ? 'Single Class' : 'Whole Batch') + ' · ' + esc(r.strategy || 'overwrite') + '</td>' +
          '<td><span class="ags-stat-chip">' + esc(r.status || 'pending') + '</span></td>' +
          '<td><span class="ags-stat-chip">' + esc(applySt) + '</span></td>' +
          '<td><div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button type="button" class="btn-out ags-history-open-run-btn" data-run-id="' + esc(r._id) + '" style="padding:4px 10px;font-size:11.5px;">Open in Studio</button>' +
            (canOpenOpts && optWs.option1WorkspaceId ? '<button type="button" class="btn-out ags-history-open-matrix-btn" data-run-id="' + esc(r._id) + '" data-ws-id="' + esc(optWs.option1WorkspaceId) + '" data-option="1" style="padding:4px 10px;font-size:11.5px;">Opt 1 Matrix</button>' : '') +
            (canOpenOpts && optWs.option2WorkspaceId ? '<button type="button" class="btn-out ags-history-open-matrix-btn" data-run-id="' + esc(r._id) + '" data-ws-id="' + esc(optWs.option2WorkspaceId) + '" data-option="2" style="padding:4px 10px;font-size:11.5px;">Opt 2 Matrix</button>' : '') +
          '</div></td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
    }

    return '<div class="ags-card">' +
      '<div class="ags-card-hd">' +
        '<div>' +
          '<h3 class="ags-card-title">AutoGen Run History</h3>' +
          '<p class="ags-card-sub">Open a previous run, or view its options.</p>' +
        '</div>' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
          '<input type="search" id="ags-history-search" class="form-control" value="' + esc(_st.historySearch) + '" placeholder="Search Track ID…" style="width:180px;height:34px;font-size:12px;">' +
          '<select id="ags-history-status" class="form-control" style="width:140px;height:34px;font-size:12px;">' +
            '<option value="">All Statuses</option>' +
            '<option value="completed" ' + (_st.historyFilterStatus === 'completed' ? 'selected' : '') + '>Completed</option>' +
            '<option value="partial" ' + (_st.historyFilterStatus === 'partial' ? 'selected' : '') + '>Partial</option>' +
            '<option value="running" ' + (_st.historyFilterStatus === 'running' ? 'selected' : '') + '>Running</option>' +
            '<option value="stopped" ' + (_st.historyFilterStatus === 'stopped' ? 'selected' : '') + '>Stopped</option>' +
            '<option value="failed" ' + (_st.historyFilterStatus === 'failed' ? 'selected' : '') + '>Failed</option>' +
          '</select>' +
          '<button type="button" class="btn-out" id="ags-refresh-history-btn" style="padding:6px 12px;font-size:12px;">Refresh</button>' +
        '</div>' +
      '</div>' +
      bodyHtml +
    '</div>';
  }

  function render() {
    if (!canAccessAutogen()) {
      return '<div class="ags-root">' +
        '<div class="ags-card">' +
          '<div class="ags-banner is-danger"><div><strong>Coordinator Access Required (Rule ROLE-3):</strong> Only the department Timetable Coordinator or Admin may run AutoGen Studio.</div>' +
          '<button type="button" class="btn-pri" id="ags-back-matrix-btn">Back to Matrix</button></div>' +
        '</div>' +
      '</div>';
    }

    var body = '';
    if (_st.viewMode === 'drafts') {
      body = renderDraftWorkspacesView();
    } else if (_st.viewMode === 'history') {
      body = renderHistoryView();
    } else {
      if (_st.step === 'scope') body = renderScopeStep();
      else if (_st.step === 'strategy') body = renderStrategyStep();
      else if (_st.step === 'test') body = renderTestStep();
      else if (_st.step === 'autogen') body = renderRunStep();
      else body = renderPickStep();
    }

    return '<div class="ags-root" id="ags-studio-root">' +
      renderHeader() +
      body +
    '</div>';
  }

  function onRootClick(e) {
    var target = e.target;
    if (!target || typeof target.closest !== 'function') return;

    var viewBtn = target.closest('[data-ags-view]');
    if (viewBtn) {
      var nextMode = viewBtn.getAttribute('data-ags-view') || 'studio';
      _st.viewMode = nextMode;
      if (nextMode !== 'studio') {
        syncRunIdToUrl('');
      } else if (_st.runId) {
        syncRunIdToUrl(_st.runId);
      }
      renderAndBind();
      if (nextMode === 'drafts') loadDraftWorkspaces();
      else if (nextMode === 'history') loadRunHistory();
      return;
    }

    var openOptMatrixBtn = target.closest('.ags-open-opt-matrix-btn');
    if (openOptMatrixBtn) {
      viewOptionMatrix(_st.runId, Number(openOptMatrixBtn.getAttribute('data-option') || 1), openOptMatrixBtn.getAttribute('data-class-id') || '');
      return;
    }

    var draftOpenClassBtn = target.closest('.ags-draft-open-class-btn');
    if (draftOpenClassBtn) {
      viewOptionMatrix(draftOpenClassBtn.getAttribute('data-run-id') || '', Number(draftOpenClassBtn.getAttribute('data-option') || 1), draftOpenClassBtn.getAttribute('data-class-id') || '');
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
    if (target.closest('#ags-create-ws-btn')) {
      createWorkspaceAndContinue();
      return;
    }
    if (target.closest('#ags-other-classes-btn')) {
      startWithOtherClasses();
      return;
    }
    if (target.closest('#ags-open-ws-btn')) {
      var openWs = (_st.run && _st.run.workspaceId) || _st.workspaceId;
      if (openWs && typeof root.openWorkspacePage === 'function') root.openWorkspacePage(String(openWs));
      return;
    }
    if (target.closest('#ags-replace-edits-btn')) {
      applySelectedOptions(false, true);
      return;
    }

    var draftArchiveBtn = target.closest('.ags-draft-archive-btn');
    if (draftArchiveBtn) {
      archiveDraftWorkspace(draftArchiveBtn.getAttribute('data-ws-id') || '');
      return;
    }

    var histOpenBtn = target.closest('.ags-history-open-run-btn');
    if (histOpenBtn) {
      _st.viewMode = 'studio';
      openRun(histOpenBtn.getAttribute('data-run-id') || '');
      return;
    }

    var histMatrixBtn = target.closest('.ags-history-open-matrix-btn');
    if (histMatrixBtn) {
      viewOptionMatrix(histMatrixBtn.getAttribute('data-run-id') || '', Number(histMatrixBtn.getAttribute('data-option') || 1), '');
      return;
    }

    if (target.closest('#ags-refresh-drafts-btn')) {
      loadDraftWorkspaces();
      return;
    }
    if (target.closest('#ags-refresh-history-btn')) {
      loadRunHistory();
      return;
    }

    var stepBtn = target.closest('[data-ags-step]');
    if (stepBtn && !stepBtn.disabled) {
      var stp = stepBtn.getAttribute('data-ags-step');
      if (canJumpToStep(stp)) {
        _st.matrixView = null;
        _st.step = stp;
        renderAndBind();
      }
      return;
    }

    var navBtn = target.closest('[data-ags-nav]');
    if (navBtn) {
      var nextStep = navBtn.getAttribute('data-ags-nav');
      if (canJumpToStep(nextStep)) {
        _st.step = nextStep;
        renderAndBind();
      }
      return;
    }

    var scopeCard = target.closest('[data-ags-scope]');
    if (scopeCard) {
      _st.scope = scopeCard.getAttribute('data-ags-scope');
      _st.testResult = null;
      renderAndBind();
      return;
    }

    var stratCard = target.closest('[data-ags-strategy]');
    if (stratCard) {
      _st.strategy = stratCard.getAttribute('data-ags-strategy');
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

    var classPill = target.closest('[data-ags-pick-class]');
    if (classPill) {
      _st.activePickClassId = classPill.getAttribute('data-ags-pick-class') || '';
      renderAndBind();
      return;
    }

    var optBtn = target.closest('.ags-pick-opt-btn');
    if (optBtn && !optBtn.disabled) {
      var cid = optBtn.getAttribute('data-class-id');
      var opt = Number(optBtn.getAttribute('data-option'));
      if (cid && (opt === 1 || opt === 2)) {
        _st.selections[cid] = opt;
        _st.validationResult = null;
        _st.applyError = '';
        renderAndBind();
      }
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
      if (typeof root.switchTab === 'function') {
        root.switchTab('grid');
      }
      return;
    }
    if (target.closest('#ags-to-strategy-btn')) {
      _st.step = 'strategy';
      renderAndBind();
      return;
    }
    if (target.closest('#ags-to-test-btn')) {
      _st.step = 'test';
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
    if (target.closest('#ags-run-test-btn')) {
      runPreflightTest();
      return;
    }
    if (target.closest('#ags-start-run-btn')) {
      startAutoGenRun();
      return;
    }
    if (target.closest('#ags-stop-run-btn')) {
      stopActiveRun();
      return;
    }
    if (target.closest('#ags-validate-sel-btn')) {
      validateCurrentSelection();
      return;
    }
    if (target.closest('#ags-apply-btn')) {
      applySelectedOptions(false);
      return;
    }
    if (target.closest('#ags-force-mixed-apply-btn')) {
      applySelectedOptions(true);
    }
  }

  function onRootChange(e) {
    var target = e.target;
    if (!target) return;
    if (target.id === 'ags-new-batch') {
      _st.newBatch = target.value || '';
      _st.createError = '';
      renderAndBind();
      return;
    }
    if (target.id === 'ags-new-name') {
      _st.newName = target.value || '';
      return;
    }
    if (target.id === 'ags-recent-run' && target.value) {
      openRun(target.value);
      return;
    }
    if (target.id === 'ags-target-class') {
      _st.targetClassId = target.value || '';
      _st.testResult = null;
      if (!_st.workspaceId) renderAndBind();
      return;
    }
    if (target.id === 'ags-sat-mode') {
      _st.saturdayMode = target.value || 'Mode 1';
      _st.testResult = null;
      return;
    }
    if (target.name === 'ags-staff-mode') {
      _st.staffingMode = target.value || 'keep';
      _st.testResult = null;
      return;
    }
    if (target.id === 'ags-history-status') {
      _st.historyFilterStatus = target.value || '';
      loadRunHistory();
      return;
    }
    if (target.id === 'ags-history-search') {
      _st.historySearch = target.value || '';
      loadRunHistory();
      return;
    }
    if (target.id === 'ags-confirm-subjset-cb') {
      _st.subjectSetConfirmed = Boolean(target.checked);
      return;
    }
    if (target.classList && target.classList.contains('ags-cond-cb')) {
      var id = target.value;
      var idx = _st.selectedConditions.indexOf(id);
      if (target.checked && idx === -1) _st.selectedConditions.push(id);
      else if (!target.checked && idx !== -1) _st.selectedConditions.splice(idx, 1);
      _st.testResult = null;
    }
  }

  function attachListeners(el) {
    if (!el || _boundEl === el) return;
    if (_boundEl) {
      _boundEl.removeEventListener('click', onRootClick);
      _boundEl.removeEventListener('change', onRootChange);
    }
    el.addEventListener('click', onRootClick);
    el.addEventListener('change', onRootChange);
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
      startWithOtherClasses();
      _st.viewMode = 'studio';
      _st.workspaceId = opts.workspaceId ? String(opts.workspaceId) : '';
      if (opts.classId) {
        _st.targetClassId = String(opts.classId);
        _st.scope = 'single_class';
      }
    } else {
      if (opts && opts.workspaceId) {
        _st.workspaceId = String(opts.workspaceId);
      } else if (!_st.workspaceId) {
        var fallbackWs = (typeof root.activeTabWorkspaceId === 'function' ? root.activeTabWorkspaceId() : '') ||
          (root.state && root.state.workspace ? root.state.workspace._id : '');
        if (fallbackWs) _st.workspaceId = String(fallbackWs);
      }
      if (opts && opts.classId) {
        _st.targetClassId = String(opts.classId);
      } else if (!_st.targetClassId) {
        var fallbackClass = (typeof root.getSelectedClassId === 'function' ? root.getSelectedClassId() : '') ||
          (root.state ? root.state.selectedClassId : '');
        if (fallbackClass) _st.targetClassId = String(fallbackClass);
      }
    }
    if (_mountEl) {
      attachListeners(_mountEl);
    }
    bootstrapData(opts && opts.runId ? String(opts.runId) : '');
  }

  function unmount() {
    stopPolling();
    syncRunIdToUrl('');
    _st.runId = '';
    if (_boundEl) {
      _boundEl.removeEventListener('click', onRootClick);
      _boundEl.removeEventListener('change', onRootChange);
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
