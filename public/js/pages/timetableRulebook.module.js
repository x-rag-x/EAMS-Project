/**
 * public/js/pages/timetableRulebook.module.js
 * High-class Timetable Rule Book & Settings Console:
 *   - Interactive 15-chapter Rule Book (149 canonical rules + TIM-9/10) with ON/OFF toggles
 *   - Symmetric inter-linked dependency cascading + rich hover popovers (ON vs OFF effects)
 *   - Migrated Designation Workload Limits Policy editor (incl. Seniority Rank STF-11)
 *   - Settings-page saving workflow (Baseline diff, #sync-status, 5s actionToast Undo countdown, BroadcastChannel)
 *   - Paginated SettingHistory timeline & Timing Set / Glossary reference guide
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.TTRulebookView = api;
}(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const DEFAULT_POLICY_RULES = [
    { designation: 'Professor', minPerWeek: 14, maxPerWeek: 18, maxPerDay: 4, maxInRow: 2, floorLoad: 8, rank: null },
    { designation: 'Associate Professor', minPerWeek: 16, maxPerWeek: 20, maxPerDay: 4, maxInRow: 3, floorLoad: 10, rank: null },
    { designation: 'Assistant Professor', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10, rank: null },
    { designation: 'Lecturer', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10, rank: null },
    { designation: 'Default', minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10, rank: null }
  ];

  function getSharedCatalog() {
    if (root && root.MusterTimetableRulebook) return root.MusterTimetableRulebook;
    if (typeof require === 'function') {
      try { return require('../shared/timetableRulebook.shared.js'); } catch (_) {}
    }
    return null;
  }

  function getTTTime() {
    if (root && root.TTTime) return root.TTTime;
    if (typeof require === 'function') {
      try { return require('../shared/ttTime.shared.js'); } catch (_) {}
    }
    return null;
  }

  function esc(str) {
    if (typeof root !== 'undefined' && typeof root.escapeHtml === 'function') {
      return root.escapeHtml(str);
    }
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function icon(name, size) {
    return `<re-icon icon="${esc(name)}"${size ? ` size="${Number(size)}"` : ''}></re-icon>`;
  }

  function cloneJson(v) {
    return JSON.parse(JSON.stringify(v));
  }

  const state = {
    mainTab: 'rulebook',       // 'rulebook' | 'workload' | 'history' | 'reference'
    activeChapter: 'all',      // 'all' | section key ('role', 'env', ...)
    levelFilter: 'all',        // 'all' | 'Hard' | 'Preference' | 'Warning'
    stateFilter: 'all',        // 'all' | 'on' | 'off' | 'linked' | 'locked'
    searchQuery: '',
    pendingFocusRuleId: '',

    loaded: false,
    loading: false,
    loadError: '',
    permissions: { canEdit: false, isSudo: false, isHod: false, isTtc: false, roleBadge: 'Loading…' },
    updatedAt: null,
    updatedBy: '',
    updatedNote: '',

    baselineRules: {},
    workingRules: {},
    pendingRevertRules: null,
    pendingRuleChange: false,
    cascadedIds: new Set(),

    selectedDeptId: '',
    wlSubTab: 'designations',  // 'designations' | 'staff'
    staffWorkloadSearch: '',
    staffWorkloadFilter: 'all', // 'all' | 'custom'
    staffWorkloadByDept: {},   // deptId -> staff array
    staffWorkloadLoading: {},  // deptId -> bool
    staffWorkloadDirty: {},    // deptId -> bool
    staffWorkloadSaving: false,
    baselineWorkload: {},      // deptId -> rules array
    workingWorkload: {},       // deptId -> rules array
    pendingRevertWorkload: null,
    pendingWorkloadDeptId: '',
    pendingWorkloadChange: false,

    baselineTimingSets: [],
    workingTimingSets: [],
    pendingRevertTimingSets: null,
    pendingTimingSetsChange: false,
    timingSetsError: '',

    historyLoaded: false,
    historyLoading: false,
    historyItems: [],
    historyTotal: 0,
    historyFilterKey: '',

    syncState: 'saved',        // 'saved' | 'pending' | 'saving' | 'error'
    syncLabel: 'Saved',
    resetModalOpen: false,

    ctx: null,
    containerEl: null
  };

  let _toastSeq = 0;
  let _wlInputTimer = null;
  let _tsInputTimer = null;
  let _cascadeClearTimer = null;
  let _hoverPopoverEl = null;
  let _hoverBound = false;
  let _broadcastChannel = null;
  let _beforeUnloadBound = false;

  // ── API HELPER ──

  async function requestJson(method, path, body) {
    if (state.ctx && typeof state.ctx.apiCall === 'function') {
      return state.ctx.apiCall(method, path, body);
    }
    if (typeof root !== 'undefined' && typeof root.apiCall === 'function') {
      return root.apiCall(method, path, body);
    }
    const res = await fetch('/api' + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function setSyncStatus(mode, text) {
    state.syncState = mode;
    state.syncLabel = text;
    const pill = document.getElementById('rb-sync-pill');
    if (pill) {
      pill.setAttribute('data-state', mode);
      const lbl = pill.querySelector('.rb-sync-text');
      if (lbl) lbl.textContent = text;
    }
    if (state.ctx && typeof state.ctx.setLiveSyncStatus === 'function') {
      const mapped = mode === 'pending' ? 'saving' : mode;
      state.ctx.setLiveSyncStatus(mapped, text);
    } else if (typeof root !== 'undefined' && typeof root.setLiveSyncStatus === 'function') {
      const mapped = mode === 'pending' ? 'saving' : mode;
      root.setLiveSyncStatus(mapped, text);
    }
  }

  function getBroadcastChannel() {
    if (_broadcastChannel) return _broadcastChannel;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        _broadcastChannel = new BroadcastChannel('muster_settings');
        _broadcastChannel.onmessage = (ev) => {
          const msg = ev && ev.data;
          if (!msg || msg.sourceTabId === _tabInstanceId) return;
          if (msg.type === 'timetable_rulebook_updated' && msg.rules && state.containerEl) {
            const shared = getSharedCatalog();
            const norm = shared ? shared.normalizeRulesMap(msg.rules).rules : msg.rules;
            state.baselineRules = cloneJson(norm);
            if (!state.pendingRuleChange) {
              state.workingRules = cloneJson(norm);
              refreshView();
            }
          }
          if (msg.type === 'timetable_workload_updated' && msg.deptId && msg.designationRules && state.containerEl) {
            state.baselineWorkload[msg.deptId] = cloneJson(msg.designationRules);
            if (!state.pendingWorkloadChange) {
              state.workingWorkload[msg.deptId] = cloneJson(msg.designationRules);
              if (state.mainTab === 'workload') refreshView();
            }
          }
          if (msg.type === 'timetable_timing_sets_updated' && Array.isArray(msg.timingSets) && msg.timingSets.length) {
            const tt = getTTTime();
            if (tt && typeof tt.applyTimingSets === 'function') tt.applyTimingSets(msg.timingSets);
            state.baselineTimingSets = cloneJson(msg.timingSets);
            if (!state.pendingTimingSetsChange) {
              state.workingTimingSets = cloneJson(msg.timingSets);
              if (state.containerEl && state.mainTab === 'reference') refreshView();
            }
          }
        };
      } catch (_) {}
    }
    return _broadcastChannel;
  }
  const _tabInstanceId = 'rb_' + Math.random().toString(36).slice(2, 10);

  function notifyOtherTabs(type, payload) {
    const ch = getBroadcastChannel();
    if (ch) {
      try { ch.postMessage({ type, sourceTabId: _tabInstanceId, ...payload }); } catch (_) {}
    }
    if (root && root.Guard && typeof root.Guard.refreshSettings === 'function') {
      try { root.Guard.refreshSettings({ source: 'timetableRulebook', key: 'timetableRulebook' }); } catch (_) {}
    }
  }

  // ── WORKLOAD POLICY HELPERS ──

  function isInstWideWorkloadViewer() {
    const p = state.permissions || {};
    if (p.isSudo || p.isSudoAdmin || p.isPrincipal) return true;
    const u = (typeof window !== 'undefined' && typeof window.getUser === 'function' ? window.getUser() : null) || {};
    return Boolean(
      u.isSudoAdmin === true ||
      u.isPrincipal === true ||
      ['sudo', 'principal'].includes(String(u.role || '').toLowerCase())
    );
  }

  function resolveWorkloadDepts() {
    const depts = ((state.ctx && Array.isArray(state.ctx.departments)) ? state.ctx.departments : []).filter(Boolean);
    if (isInstWideWorkloadViewer()) {
      return depts.sort((a, b) => String(a.name || a.code || '').localeCompare(String(b.name || b.code || '')));
    }
    const myDeptId = String((state.ctx && state.ctx.userDeptId) || '');
    const u = (typeof window !== 'undefined' && typeof window.getUser === 'function' ? window.getUser() : null) || {};
    const myCode = String(u.deptCode || '').trim().toUpperCase();
    const myName = String(u.department || '').trim().toLowerCase();
    return depts.filter((d) => {
      if (myDeptId && String(d._id) === myDeptId) return true;
      if (!myDeptId && myCode && String(d.code || '').trim().toUpperCase() === myCode) return true;
      if (!myDeptId && myName && String(d.name || '').trim().toLowerCase() === myName) return true;
      return false;
    });
  }

  function getDeptRulesFromMaster(deptId) {
    const list = (state.ctx && Array.isArray(state.ctx.workloadPolicies)) ? state.ctx.workloadPolicies : [];
    const found = list.find((p) => String((p.deptId && (p.deptId._id || p.deptId)) || p.deptId || '') === String(deptId));
    if (found && Array.isArray(found.designationRules) && found.designationRules.length) {
      return found.designationRules.map((r) => ({
        designation: r.designation || 'Default',
        minPerWeek: Number(r.minPerWeek ?? 16),
        maxPerWeek: Number(r.maxPerWeek ?? 24),
        maxPerDay: Number(r.maxPerDay ?? 5),
        maxInRow: Number(r.maxInRow ?? 3),
        floorLoad: Number(r.floorLoad ?? 10),
        rank: (r.rank === null || r.rank === undefined || r.rank === '') ? null : Number(r.rank)
      }));
    }
    return DEFAULT_POLICY_RULES.map((r) => ({ ...r }));
  }

  function ensureDeptWorkloadLoaded(deptId) {
    if (!deptId) return [];
    const key = String(deptId);
    if (!state.baselineWorkload[key]) {
      state.baselineWorkload[key] = getDeptRulesFromMaster(key);
    }
    if (!state.workingWorkload[key]) {
      state.workingWorkload[key] = cloneJson(state.baselineWorkload[key]);
    }
    return state.workingWorkload[key];
  }

  function canEditWorkloadDept(deptId) {
    if (!state.permissions || !state.permissions.canEdit) return false;
    if (state.permissions.isSudo || state.permissions.isSudoAdmin) return true;
    const myDept = String((state.ctx && state.ctx.userDeptId) || '');
    return Boolean((state.permissions.isHod || state.permissions.isTtc) && myDept && String(deptId) === myDept);
  }

  function sanitizeWorkloadPayload(rules) {
    return (Array.isArray(rules) ? rules : [])
      .map((r) => ({
        designation: String(r.designation || '').trim(),
        minPerWeek: Math.max(0, Number(r.minPerWeek || 0)),
        maxPerWeek: Math.max(1, Number(r.maxPerWeek || 1)),
        maxPerDay: Math.max(1, Number(r.maxPerDay || 1)),
        maxInRow: Math.max(1, Number(r.maxInRow || 1)),
        floorLoad: Math.max(0, Number(r.floorLoad || 0)),
        rank: (r.rank === null || r.rank === undefined || r.rank === '') ? null : Math.max(0, Number(r.rank))
      }))
      .filter((r) => r.designation);
  }

  // ── SETTINGS-STYLE SAVE PIPELINE (RULES + WORKLOAD) ──

  async function commitRulebookSave() {
    const shared = getSharedCatalog();
    const diffs = shared ? shared.diffRules(state.baselineRules, state.workingRules) : [];
    state.pendingRuleChange = false;
    state.pendingRevertRules = null;

    if (diffs.length === 0) {
      setSyncStatus('saved', 'Saved');
      refreshHeroControls();
      return true;
    }

    setSyncStatus('saving', 'Saving…');
    try {
      const res = await requestJson('PUT', '/timetable/rulebook', {
        rules: cloneJson(state.workingRules)
      });
      const data = (res && res.data) || res || {};
      const nextRules = data.rules || state.workingRules;
      state.baselineRules = cloneJson(nextRules);
      state.workingRules = cloneJson(nextRules);
      state.updatedAt = data.updatedAt || new Date().toISOString();
      state.updatedBy = data.updatedBy || state.updatedBy;
      state.historyLoaded = false;

      if (state.ctx && typeof state.ctx.onRulebookSaved === 'function') {
        state.ctx.onRulebookSaved(cloneJson(nextRules));
      }
      notifyOtherTabs('timetable_rulebook_updated', { rules: nextRules });

      setSyncStatus('saved', 'Saved');
      if (typeof root.dbToast === 'function') {
        const msg = diffs.length === 1
          ? `${diffs[0].id} turned ${diffs[0].to ? 'ON' : 'OFF'}`
          : `Saved ${diffs.length} Rule Book changes`;
        root.dbToast(msg, 'success');
      }
      refreshHeroControls();
      return true;
    } catch (err) {
      state.pendingRuleChange = true;
      setSyncStatus('error', 'Save failed');
      if (typeof root.dbToast === 'function') {
        root.dbToast((err && err.message) || 'Failed to save Timetable Rule Book changes.', 'error');
      }
      refreshHeroControls();
      return false;
    }
  }

  function revertRulebookChanges() {
    if (state.pendingRevertRules) {
      state.workingRules = cloneJson(state.pendingRevertRules);
    } else {
      state.workingRules = cloneJson(state.baselineRules);
    }
    state.pendingRevertRules = null;
    state.pendingRuleChange = false;
    state.cascadedIds.clear();
    setSyncStatus('saved', 'Saved');
    if (typeof root.showToast === 'function') {
      root.dbToast('Rule changes undone', 'info');
    }
    refreshView();
  }

  function triggerRulebookAutoSave(labelText, cascadedList) {
    if (!state.pendingRuleChange) {
      state.pendingRevertRules = cloneJson(state.baselineRules);
    }
    state.pendingRuleChange = true;
    setSyncStatus('pending', 'Saving in 5s…');
    refreshHeroControls();

    const extra = Array.isArray(cascadedList) && cascadedList.length
      ? ` (+ linked ${cascadedList.map((c) => c.id).join(', ')})`
      : '';
    const subMsg = `${labelText}${extra} · applies across checks & AutoGen`;

    if (typeof root.actionToast === 'function') {
      root.actionToast({
        key: 'rb-rule-' + (++_toastSeq),
        title: esc('Updating Rule Book…'),
        message: esc(subMsg),
        confirmText: 'Undo',
        duration: 5,
        onConfirm: () => { commitRulebookSave(); },
        onCancel: () => { revertRulebookChanges(); }
      });
    } else {
      commitRulebookSave();
    }
  }

  async function commitWorkloadSave(deptId) {
    const targetDeptId = String(deptId || state.pendingWorkloadDeptId || state.selectedDeptId || '');
    state.pendingWorkloadChange = false;
    state.pendingRevertWorkload = null;
    state.pendingWorkloadDeptId = '';
    if (!targetDeptId) {
      setSyncStatus('saved', 'Saved');
      return true;
    }
    const cleaned = sanitizeWorkloadPayload(state.workingWorkload[targetDeptId]);
    if (!cleaned.length) {
      if (typeof root.dbToast === 'function') {
        root.dbToast('At least one valid designation row is required.', 'error');
      }
      setSyncStatus('error', 'Validation error');
      return false;
    }

    setSyncStatus('saving', 'Saving…');
    try {
      const res = await requestJson('PUT', `/workload-policy/${encodeURIComponent(targetDeptId)}`, {
        designationRules: cleaned
      });
      const saved = (res && res.data) || res;
      const savedRules = (saved && Array.isArray(saved.designationRules)) ? cloneJson(saved.designationRules) : cleaned;
      state.baselineWorkload[targetDeptId] = cloneJson(savedRules);
      state.workingWorkload[targetDeptId] = cloneJson(savedRules);
      state.historyLoaded = false;

      if (state.ctx && typeof state.ctx.onWorkloadPolicySaved === 'function') {
        state.ctx.onWorkloadPolicySaved(saved, targetDeptId, savedRules);
      }
      notifyOtherTabs('timetable_workload_updated', { deptId: targetDeptId, designationRules: savedRules });

      setSyncStatus('saved', 'Saved');
      if (typeof root.dbToast === 'function') {
        root.dbToast('Designation workload policy saved.', 'success');
      }
      refreshHeroControls();
      return true;
    } catch (err) {
      state.pendingWorkloadChange = true;
      setSyncStatus('error', 'Save failed');
      if (typeof root.dbToast === 'function') {
        root.dbToast((err && err.message) || 'Failed to save workload policy.', 'error');
      }
      refreshHeroControls();
      return false;
    }
  }

  async function loadDeptStaffWorkloads(deptId, force = false) {
    const key = String(deptId || '');
    if (!key) return;
    if (!force && Array.isArray(state.staffWorkloadByDept[key])) return;
    if (state.staffWorkloadLoading[key]) return;
    state.staffWorkloadLoading[key] = true;
    try {
      const res = await requestJson('GET', `/workload-policy/${encodeURIComponent(key)}/staff?_t=${Date.now()}`);
      const staff = (res && res.data && Array.isArray(res.data.staff)) ? res.data.staff : [];
      state.staffWorkloadByDept[key] = staff.map((s) => ({
        ...s,
        workloadOverride: s.workloadOverride ? { ...s.workloadOverride } : { minPerWeek: null, maxPerWeek: null, maxPerDay: null, maxInRow: null, floorLoad: null }
      }));
      state.staffWorkloadDirty[key] = false;
    } catch (err) {
      if (typeof root.dbToast === 'function') {
        root.dbToast((err && err.message) || 'Failed to load department staff.', 'error');
      }
      state.staffWorkloadByDept[key] = [];
    } finally {
      state.staffWorkloadLoading[key] = false;
      refreshView();
    }
  }

  async function saveDeptStaffWorkloads(deptId) {
    const key = String(deptId || state.selectedDeptId || '');
    if (!key || !canEditWorkloadDept(key)) return false;
    const list = state.staffWorkloadByDept[key] || [];
    if (!list.length) return false;

    const norm = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
    const payload = list.map((s) => {
      const ov = s.workloadOverride || {};
      return {
        teacherId: String(s._id),
        minPerWeek: norm(ov.minPerWeek),
        maxPerWeek: norm(ov.maxPerWeek),
        maxPerDay: norm(ov.maxPerDay),
        maxInRow: norm(ov.maxInRow),
        floorLoad: norm(ov.floorLoad)
      };
    });

    state.staffWorkloadSaving = true;
    setSyncStatus('saving', 'Saving…');
    refreshView();
    try {
      await requestJson('PUT', `/workload-policy/${encodeURIComponent(key)}/staff`, { staffWorkloads: payload });
      state.staffWorkloadDirty[key] = false;
      state.historyLoaded = false;

      if (root._masterData && Array.isArray(root._masterData.teachers)) {
        const byId = new Map(payload.map((p) => [p.teacherId, p]));
        root._masterData.teachers.forEach((t) => {
          const hit = byId.get(String(t._id || t.id));
          if (hit) {
            t.workloadOverride = {
              minPerWeek: hit.minPerWeek,
              maxPerWeek: hit.maxPerWeek,
              maxPerDay: hit.maxPerDay,
              maxInRow: hit.maxInRow,
              floorLoad: hit.floorLoad
            };
          }
        });
      }
      notifyOtherTabs('timetable_staff_workload_updated', { deptId: key });
      setSyncStatus('saved', 'Saved');
      if (typeof root.dbToast === 'function') {
        root.dbToast('Staff workloads saved. AutoGen and workload displays will use these values.', 'success');
      }
      return true;
    } catch (err) {
      setSyncStatus('error', 'Save failed');
      if (typeof root.dbToast === 'function') {
        root.dbToast((err && err.message) || 'Failed to save staff workloads.', 'error');
      }
      return false;
    } finally {
      state.staffWorkloadSaving = false;
      refreshView();
    }
  }

  function revertWorkloadChanges() {
    const targetDeptId = String(state.pendingWorkloadDeptId || state.selectedDeptId || '');
    if (targetDeptId && state.pendingRevertWorkload) {
      state.workingWorkload[targetDeptId] = cloneJson(state.pendingRevertWorkload);
    } else if (targetDeptId && state.baselineWorkload[targetDeptId]) {
      state.workingWorkload[targetDeptId] = cloneJson(state.baselineWorkload[targetDeptId]);
    }
    state.pendingRevertWorkload = null;
    state.pendingWorkloadDeptId = '';
    state.pendingWorkloadChange = false;
    setSyncStatus('saved', 'Saved');
    if (typeof root.showToast === 'function') {
      root.dbToast('Workload policy changes undone', 'info');
    }
    refreshView();
  }

  function triggerWorkloadAutoSave(deptId, fieldDesc) {
    const key = String(deptId || state.selectedDeptId || '');
    if (!key) return;
    if (!state.pendingWorkloadChange) {
      state.pendingRevertWorkload = cloneJson(state.baselineWorkload[key] || ensureDeptWorkloadLoaded(key));
    }
    state.pendingWorkloadChange = true;
    state.pendingWorkloadDeptId = key;
    setSyncStatus('pending', 'Saving in 5s…');
    refreshHeroControls();

    if (typeof root.actionToast === 'function') {
      root.actionToast({
        key: 'rb-wl-' + (++_toastSeq),
        title: esc('Updating Workload Policy…'),
        message: esc(fieldDesc || 'Department designation load bounds'),
        confirmText: 'Undo',
        duration: 5,
        onConfirm: () => { commitWorkloadSave(key); },
        onCancel: () => { revertWorkloadChanges(); }
      });
    } else {
      commitWorkloadSave(key);
    }
  }

  // ── EDITABLE BELL TIMING SETS HELPERS ──

  function resolveInitialTimingSets() {
    const tt = getTTTime();
    const fromCtx = state.ctx && Array.isArray(state.ctx.timingSets) && state.ctx.timingSets.length
      ? state.ctx.timingSets
      : null;
    const raw = fromCtx || (tt && typeof tt.getConfiguredTimingSets === 'function' ? tt.getConfiguredTimingSets() : []) || (tt && tt.DEFAULT_TIMING_SETS) || [];
    return raw.map((s, idx) => (tt && typeof tt.deriveSetMetadata === 'function' ? tt.deriveSetMetadata(s, idx) : cloneJson(s)));
  }

  function ensureTimingSetsLoaded() {
    if (!state.workingTimingSets.length) {
      const initSets = resolveInitialTimingSets();
      state.baselineTimingSets = cloneJson(initSets);
      state.workingTimingSets = cloneJson(initSets);
    }
    return state.workingTimingSets;
  }

  function validateWorkingTimingSets(sets) {
    const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!Array.isArray(sets) || !sets.length) return 'At least one Timing Set is required.';
    const tt = getTTTime();
    for (let sIdx = 0; sIdx < sets.length; sIdx++) {
      const s = sets[sIdx];
      const rows = Array.isArray(s.periods) ? s.periods : [];
      if (!rows.some((r) => !r.isBreak)) return `${s.name || s.code} must have at least one teaching period.`;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!hhmm.test(String(r.start || '').trim()) || !hhmm.test(String(r.end || '').trim())) {
          return `${s.name || s.code}: invalid HH:MM time in row #${i + 1}.`;
        }
        const sMin = tt ? tt.toMinutes(r.start) : 0;
        const eMin = tt ? tt.toMinutes(r.end) : 0;
        if (eMin <= sMin) {
          return `${s.name || s.code}: "${r.label || `Row ${i + 1}`}" end time (${r.end}) must be after start time (${r.start}).`;
        }
      }
      const derived = tt && typeof tt.deriveSetMetadata === 'function' ? tt.deriveSetMetadata(s, sIdx) : s;
      for (let i = 1; i < derived.periods.length; i++) {
        const prev = derived.periods[i - 1];
        const cur = derived.periods[i];
        if (cur.startMin < prev.endMin) {
          return `${derived.name}: ${prev.label} (${prev.start}–${prev.end}) overlaps ${cur.label} (${cur.start}–${cur.end}).`;
        }
      }
    }
    return '';
  }

  function serializeTimingSetsPayload(sets) {
    const tt = getTTTime();
    return (Array.isArray(sets) ? sets : []).map((s, idx) => {
      const d = tt && typeof tt.deriveSetMetadata === 'function' ? tt.deriveSetMetadata(s, idx) : s;
      return {
        code: d.code,
        name: d.name,
        applicableYears: Array.isArray(d.applicableYears) ? d.applicableYears : [],
        morningBreakAfter: d.morningBreakAfter ?? null,
        lunchAfter: d.lunchAfter ?? null,
        teaBreakAfter: d.teaBreakAfter ?? null,
        isDefault: Boolean(d.isDefault),
        periods: (d.periods || []).map((p) => ({
          periodNumber: Number(p.periodNumber || 0),
          number: Number(p.number || 0),
          start: p.start,
          end: p.end,
          label: p.label,
          isBreak: Boolean(p.isBreak),
          type: p.type || (p.isBreak ? 'break' : 'period'),
          breakType: p.breakType || (p.isBreak ? 'Interval' : 'None')
        }))
      };
    });
  }

  async function commitTimingSetsSave() {
    state.pendingTimingSetsChange = false;
    state.pendingRevertTimingSets = null;
    const sets = ensureTimingSetsLoaded();
    const errMsg = validateWorkingTimingSets(sets);
    if (errMsg) {
      state.timingSetsError = errMsg;
      setSyncStatus('error', 'Timing overlap');
      if (typeof root.dbToast === 'function') root.dbToast(errMsg, 'error');
      refreshView();
      return false;
    }
    state.timingSetsError = '';
    setSyncStatus('saving', 'Saving…');
    try {
      const res = await requestJson('PUT', '/timetable/rulebook/timing-sets', {
        timingSets: serializeTimingSetsPayload(sets)
      });
      const data = (res && res.data) || res || {};
      const nextSets = Array.isArray(data.timingSets) ? data.timingSets : sets;
      const tt = getTTTime();
      const applied = tt && typeof tt.applyTimingSets === 'function' ? tt.applyTimingSets(nextSets) : nextSets;
      state.baselineTimingSets = cloneJson(applied);
      state.workingTimingSets = cloneJson(applied);
      state.historyLoaded = false;

      if (state.ctx && typeof state.ctx.onTimingSetsSaved === 'function') {
        state.ctx.onTimingSetsSaved(cloneJson(applied));
      }
      notifyOtherTabs('timetable_timing_sets_updated', { timingSets: applied });
      setSyncStatus('saved', 'Saved');
      if (typeof root.dbToast === 'function') {
        root.dbToast('Bell Timing Sets saved and applied across schedules & checks.', 'success');
      }
      refreshHeroControls();
      refreshStageOnly();
      return true;
    } catch (err) {
      state.pendingTimingSetsChange = true;
      state.timingSetsError = (err && err.message) || 'Failed to save Bell Timing Sets.';
      setSyncStatus('error', 'Save failed');
      if (typeof root.dbToast === 'function') root.dbToast(state.timingSetsError, 'error');
      refreshView();
      return false;
    }
  }

  function revertTimingSetsChanges() {
    if (state.pendingRevertTimingSets) {
      state.workingTimingSets = cloneJson(state.pendingRevertTimingSets);
    } else if (state.baselineTimingSets.length) {
      state.workingTimingSets = cloneJson(state.baselineTimingSets);
    }
    state.pendingRevertTimingSets = null;
    state.pendingTimingSetsChange = false;
    state.timingSetsError = '';
    setSyncStatus('saved', 'Saved');
    if (typeof root.showToast === 'function') {
      root.dbToast('Bell Timing Set changes undone', 'info');
    }
    refreshView();
  }

  function triggerTimingSetsAutoSave(descText) {
    const sets = ensureTimingSetsLoaded();
    const errMsg = validateWorkingTimingSets(sets);
    state.timingSetsError = errMsg;
    if (errMsg) {
      setSyncStatus('error', 'Fix timing error');
      refreshHeroControls();
      return;
    }
    if (!state.pendingTimingSetsChange) {
      state.pendingRevertTimingSets = cloneJson(state.baselineTimingSets.length ? state.baselineTimingSets : sets);
    }
    state.pendingTimingSetsChange = true;
    setSyncStatus('pending', 'Saving in 5s…');
    refreshHeroControls();

    if (typeof root.actionToast === 'function') {
      root.actionToast({
        key: 'rb-ts-' + (++_toastSeq),
        title: esc('Updating Bell Timing Sets…'),
        message: esc((descText || 'Bell schedule modified') + ' · applies across grids, checks & AutoGen'),
        confirmText: 'Undo',
        duration: 5,
        onConfirm: () => { commitTimingSetsSave(); },
        onCancel: () => { revertTimingSetsChanges(); }
      });
    } else {
      commitTimingSetsSave();
    }
  }

  async function flushPendingSaveImmediately() {
    if (_wlInputTimer) {
      clearTimeout(_wlInputTimer);
      _wlInputTimer = null;
    }
    if (_tsInputTimer) {
      clearTimeout(_tsInputTimer);
      _tsInputTimer = null;
    }
    if (typeof root._activeActionToastDismiss === 'function') {
      try { root._activeActionToastDismiss(true); return; } catch (_) {}
    }
    if (state.pendingRuleChange) await commitRulebookSave();
    if (state.pendingWorkloadChange) await commitWorkloadSave(state.pendingWorkloadDeptId || state.selectedDeptId);
    if (state.pendingTimingSetsChange) await commitTimingSetsSave();
  }

  function hasPendingChanges() {
    return Boolean(state.pendingRuleChange || state.pendingWorkloadChange || state.pendingTimingSetsChange);
  }

  // ── DATA LOADING ──

  async function loadRulebookData(force) {
    if (state.loading && !force) return;
    state.loading = true;
    state.loadError = '';
    setSyncStatus('saving', 'Loading…');
    try {
      const res = await requestJson('GET', '/timetable/rulebook');
      const data = (res && res.data) || res || {};
      const shared = getSharedCatalog();
      const norm = shared ? shared.normalizeRulesMap(data.rules || {}).rules : (data.rules || {});
      state.baselineRules = cloneJson(norm);
      if (!state.pendingRuleChange) {
        state.workingRules = cloneJson(norm);
      }
      if (Array.isArray(data.timingSets) && data.timingSets.length) {
        const tt = getTTTime();
        const applied = tt && typeof tt.applyTimingSets === 'function' ? tt.applyTimingSets(data.timingSets) : data.timingSets;
        state.baselineTimingSets = cloneJson(applied);
        if (!state.pendingTimingSetsChange) {
          state.workingTimingSets = cloneJson(applied);
        }
        if (state.ctx && typeof state.ctx.onTimingSetsSaved === 'function') {
          state.ctx.onTimingSetsSaved(cloneJson(applied));
        }
      } else {
        ensureTimingSetsLoaded();
      }
      state.permissions = data.permissions || { canEdit: false, roleBadge: 'Read-Only' };
      state.updatedAt = data.updatedAt || null;
      state.updatedBy = data.updatedBy || '';
      state.updatedNote = data.updatedNote || '';
      state.loaded = true;
      setSyncStatus('saved', 'Saved');
    } catch (err) {
      state.loadError = (err && err.message) || 'Unable to load Timetable Rule Book.';
      setSyncStatus('error', 'Load error');
    } finally {
      state.loading = false;
      refreshView();
    }
  }

  async function loadHistoryData(force) {
    if (state.historyLoading && !force) return;
    state.historyLoading = true;
    refreshStageOnly();
    try {
      const qs = state.historyFilterKey ? `?key=${encodeURIComponent(state.historyFilterKey)}&limit=60` : '?limit=60';
      const res = await requestJson('GET', '/timetable/rulebook/history' + qs);
      const data = (res && res.data) || res || {};
      state.historyItems = Array.isArray(data.items) ? data.items : [];
      state.historyTotal = Number(data.total || state.historyItems.length || 0);
      state.historyLoaded = true;
    } catch (err) {
      if (typeof root.dbToast === 'function') {
        root.dbToast((err && err.message) || 'Failed to load Rule Book history.', 'error');
      }
    } finally {
      state.historyLoading = false;
      refreshView();
    }
  }

  // ── HOVER POPOVER MANAGER ──

  function ensureHoverPopover() {
    if (_hoverPopoverEl && document.body.contains(_hoverPopoverEl)) return _hoverPopoverEl;
    _hoverPopoverEl = document.createElement('div');
    _hoverPopoverEl.id = 'rb-hover-popover';
    _hoverPopoverEl.className = 'rb-hover-popover';
    _hoverPopoverEl.setAttribute('role', 'tooltip');
    document.body.appendChild(_hoverPopoverEl);
    return _hoverPopoverEl;
  }

  function showHoverPopover(triggerEl) {
    if (!triggerEl) return;
    const ruleId = triggerEl.getAttribute('data-rb-pop-id');
    const shared = getSharedCatalog();
    const rule = shared && ruleId ? shared.getRule(ruleId) : null;
    if (!rule) return;

    const el = ensureHoverPopover();
    const isOn = Boolean(state.workingRules[rule.id] !== undefined ? state.workingRules[rule.id] : rule.defaultEnabled);
    const linkedGrp = shared.getLinkedGroup(rule.id);

    let linkedHtml = '';
    if (linkedGrp) {
      const partnersHtml = linkedGrp.rules
        .map((pid) => {
          const pOn = Boolean(state.workingRules[pid] !== undefined ? state.workingRules[pid] : true);
          return `<span class="rb-mono" style="font-weight:700">${esc(pid)} (${pOn ? 'ON' : 'OFF'})</span>`;
        })
        .join(' &harr; ');
      linkedHtml = `
        <div class="rb-pop-block link">
          <strong>Symmetrically Linked Group</strong>
          <div>${partnersHtml}</div>
          <div style="margin-top:3px;opacity:.9">${esc(linkedGrp.reason)} Turning either OFF automatically turns all linked partners OFF.</div>
        </div>`;
    }

    el.innerHTML = `
      <div class="rb-pop-head">
        <span class="rb-pop-title"><span class="rb-mono">${esc(rule.id)}</span> · ${esc(rule.level)}</span>
        <span class="rb-state-chip ${rule.locked ? 'locked' : (isOn ? 'on' : 'off')}">${rule.locked ? 'LOCKED ON' : (isOn ? 'CURRENT: ON' : 'CURRENT: OFF')}</span>
      </div>
      <div style="font-weight:600;margin-bottom:8px;color:var(--td,#0d2612)">${esc(rule.title)}</div>
      <div class="rb-pop-block on">
        <strong>When ON (true)</strong>
        <div>${esc(rule.onEffect)}</div>
      </div>
      <div class="rb-pop-block off">
        <strong>${rule.locked ? 'Protection Guarantee' : 'When OFF (false)'}</strong>
        <div>${esc(rule.offEffect)}</div>
      </div>
      ${linkedHtml}
      <div style="font-size:11px;color:var(--tmu,#5a7a5a);margin-top:4px">
        Enforced in: ${(rule.whereEnforced || []).map((w) => esc(w)).join(' · ')}
      </div>
    `;

    el.style.left = '-9999px';
    el.style.top = '-9999px';
    el.classList.add('visible');

    const rect = triggerEl.getBoundingClientRect();
    const popRect = el.getBoundingClientRect();
    const margin = 12;
    let top = rect.bottom + 8;
    if (top + popRect.height > window.innerHeight - margin) {
      top = Math.max(margin, rect.top - popRect.height - 8);
    }
    let left = Math.min(rect.left, window.innerWidth - popRect.width - margin);
    left = Math.max(margin, left);
    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
  }

  function hideHoverPopover() {
    if (_hoverPopoverEl) {
      _hoverPopoverEl.classList.remove('visible');
    }
  }

  // ── FILTER & SUMMARY COMPUTATION ──

  function filterRulesForView() {
    const shared = getSharedCatalog();
    if (!shared) return [];
    const q = String(state.searchQuery || '').trim().toLowerCase();
    return shared.RULES.filter((r) => {
      if (state.activeChapter !== 'all' && r.section !== state.activeChapter) return false;
      if (state.levelFilter !== 'all' && r.level !== state.levelFilter) return false;
      const isOn = Boolean(state.workingRules[r.id] !== undefined ? state.workingRules[r.id] : r.defaultEnabled);
      if (state.stateFilter === 'on' && !isOn) return false;
      if (state.stateFilter === 'off' && isOn) return false;
      if (state.stateFilter === 'linked' && !r.linkedGroupId) return false;
      if (state.stateFilter === 'locked' && !r.locked) return false;
      if (q) {
        const hay = `${r.id} ${r.title} ${r.ruleText} ${r.onEffect} ${r.offEffect} ${(r.whereEnforced || []).join(' ')} ${r.section}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function computeSummaryStats() {
    const shared = getSharedCatalog();
    if (!shared) return { total: 0, on: 0, off: 0, locked: 0, linkedGroups: 0 };
    let on = 0;
    let off = 0;
    let locked = 0;
    for (const r of shared.RULES) {
      const val = Boolean(state.workingRules[r.id] !== undefined ? state.workingRules[r.id] : r.defaultEnabled);
      if (r.locked) locked++;
      if (val) on++;
      else off++;
    }
    return {
      total: shared.RULES.length,
      on,
      off,
      locked,
      linkedGroups: shared.LINKED_RULE_GROUPS.length
    };
  }

  // ── RENDERERS ──

  function renderHeroSection() {
    const shared = getSharedCatalog();
    const stats = computeSummaryStats();
    const canEdit = Boolean(state.permissions && state.permissions.canEdit);
    const roleBadge = (state.permissions && state.permissions.roleBadge) || 'Viewer';
    const pending = hasPendingChanges();

    return `
      <section class="rb-hero" aria-label="Rule Book Overview and Sync Controls">
        <div class="rb-hero-left">
          <div class="rb-eyebrow-row">
            <span class="rb-eyebrow">${icon('book-open', 13)} Timetable Governance Console</span>
            <span class="rb-role-chip ${canEdit ? '' : 'is-readonly'}">
              ${icon(canEdit ? 'check-circle' : 'lock', 13)}
              <span>${esc(roleBadge)}</span>
            </span>
          </div>
          <h1>Timetable Rule Book &amp; Settings</h1>
          <p class="rb-hero-sub">
            Central policy console governing Timetable validation, AutoGen solver certification, Development &amp; Production gates, Attendance version linking, and Department Designation Workload Limits. Turning any toggleable rule OFF live-updates backend checks and AutoGen immediately after confirmation.
          </p>
          <div class="rb-stat-pills">
            <span class="rb-stat-pill"><span class="rb-stat-dot on"></span><span class="rb-mono">${stats.on}/${stats.total}</span> Active ON</span>
            <span class="rb-stat-pill"><span class="rb-stat-dot off"></span><span class="rb-mono">${stats.off}</span> Turned OFF</span>
            <span class="rb-stat-pill"><span class="rb-stat-dot lock"></span><span class="rb-mono">${stats.locked}</span> Locked Core Invariants</span>
            <span class="rb-stat-pill"><span class="rb-stat-dot link"></span><span class="rb-mono">${stats.linkedGroups}</span> Symmetrically Linked Groups</span>
            ${shared ? `<span class="rb-stat-pill"><span class="rb-mono">${shared.SECTIONS.length}</span> Chapters</span>` : ''}
          </div>
        </div>
        <div class="rb-hero-actions">
          <div class="rb-sync-row">
            <div class="rb-sync-pill" id="rb-sync-pill" data-state="${esc(state.syncState)}" aria-live="polite">
              <span class="rb-sync-dot"></span>
              <span class="rb-sync-text">${esc(state.syncLabel)}</span>
            </div>
          </div>
          <div class="rb-hero-btns">
            ${canEdit && pending ? `
              <button type="button" class="rb-btn rb-btn-sm" id="rb-discard-btn">Discard</button>
              <button type="button" class="rb-btn rb-btn-pri rb-btn-sm" id="rb-save-now-btn">${icon('check-circle', 14)} Save now</button>
            ` : ''}
            ${canEdit ? `
              <button type="button" class="rb-btn rb-btn-warn rb-btn-sm" id="rb-open-reset-btn">Reset to defaults</button>
            ` : ''}
          </div>
        </div>
      </section>
      ${!canEdit && state.loaded ? `
        <div class="rb-readonly-banner" role="status">
          ${icon('lock', 16)}
          <span><strong>Read-only view:</strong> Only Department Timetable Coordinators (TTC), Department HoDs, or Sudo Admins can toggle Rule Book rules or edit Designation Workload Limits.</span>
        </div>
      ` : ''}
    `;
  }

  function renderMainTabsBar() {
    const shared = getSharedCatalog();
    const totalRules = shared ? shared.RULES.length : 139;
    const wlDepts = resolveWorkloadDepts();
    const tabs = [
      { id: 'rulebook', icon: 'book-open', label: 'Rule Book Toggles', badge: String(totalRules) },
      { id: 'workload', icon: 'settings', label: 'Workload Limits Policy', badge: String(wlDepts.length || 0) },
      { id: 'history', icon: 'history', label: 'Change History', badge: state.historyLoaded ? String(state.historyTotal) : 'Log' },
      { id: 'reference', icon: 'clock', label: 'Bell Timings & Glossary', badge: `${(state.workingTimingSets.length || 2)} Sets` }
    ];
    return `
      <div class="rb-tabs-bar">
        <div class="rb-tabs-list" role="tablist" aria-label="Rule Book sections">
          ${tabs.map((t) => `
            <button
              type="button"
              class="rb-tab-btn ${state.mainTab === t.id ? 'is-active' : ''}"
              role="tab"
              aria-selected="${state.mainTab === t.id ? 'true' : 'false'}"
              data-rb-main-tab="${esc(t.id)}">
              ${icon(t.icon, 15)}
              <span>${esc(t.label)}</span>
              <span class="rb-tab-count rb-mono">${esc(t.badge)}</span>
            </button>
          `).join('')}
        </div>
        ${state.updatedBy ? `
          <div style="font-size:11.5px;color:var(--tmu,#5a7a5a)">
            Last saved by <strong>${esc(state.updatedBy)}</strong>${state.updatedAt ? ` · ${esc(new Date(state.updatedAt).toLocaleString())}` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderChapterRail() {
    const shared = getSharedCatalog();
    if (!shared) return '';
    const stats = computeSummaryStats();

    const itemHtml = (sec) => {
      const rules = shared.RULES.filter((r) => r.section === sec.key);
      const onCnt = rules.filter((r) => Boolean(state.workingRules[r.id] !== undefined ? state.workingRules[r.id] : r.defaultEnabled)).length;
      const hasOff = onCnt < rules.length;
      const isAct = state.activeChapter === sec.key;
      return `
        <button type="button" class="rb-rail-item ${isAct ? 'is-active' : ''}" data-rb-chap="${esc(sec.key)}">
          <span class="rb-rail-name">
            <span class="rb-rail-prefix">${esc(sec.prefix)}</span>
            <span class="rb-rail-lbl" title="${esc(sec.label)}">${esc(sec.shortLabel)}</span>
          </span>
          <span class="rb-rail-meta">
            ${hasOff ? '<span class="rb-rail-off-dot" title="Contains disabled rules"></span>' : ''}
            <span class="rb-rail-frac">${onCnt}/${rules.length}</span>
          </span>
        </button>`;
    };

    return `
      <aside class="rb-rail" id="rb-chapter-rail" aria-label="Rule Book Chapters">
        <span class="rb-rail-pill" id="rb-rail-pill" aria-hidden="true"></span>
        <div class="rb-rail-head">
          <span>Chapters (${shared.SECTIONS.length})</span>
          <span class="rb-mono">${stats.on}/${stats.total}</span>
          <span class="rb-rail-progress" aria-hidden="true"><i id="rb-rail-progress-fill"></i></span>
        </div>
        <button type="button" class="rb-rail-item ${state.activeChapter === 'all' ? 'is-active' : ''}" data-rb-chap="all">
          <span class="rb-rail-name">
            <span class="rb-rail-prefix">ALL</span>
            <span class="rb-rail-lbl">All 15 Chapters</span>
          </span>
          <span class="rb-rail-meta"><span class="rb-rail-frac">${stats.on}/${stats.total}</span></span>
        </button>
        ${shared.SECTIONS.map(itemHtml).join('')}
      </aside>
    `;
  }

  function renderRuleRow(rule) {
    const canEdit = Boolean(state.permissions && state.permissions.canEdit);
    const isOn = Boolean(state.workingRules[rule.id] !== undefined ? state.workingRules[rule.id] : rule.defaultEnabled);
    const isDisabled = rule.locked || !canEdit;
    const isCascaded = state.cascadedIds.has(rule.id);

    const linkedChip = rule.linkedPartners && rule.linkedPartners.length
      ? `<button type="button" class="rb-link-pill" data-rb-pop-id="${esc(rule.id)}" aria-label="Inspect linked rules for ${esc(rule.id)}">${icon('link', 11)} Linked &harr; ${esc(rule.linkedPartners.join(', '))}</button>`
      : '';

    const lockChip = rule.locked
      ? `<span class="rb-core-tag" title="${esc(rule.lockedReason || '')}">${icon('lock', 11)} Locked Invariant</span>`
      : '';

    return `
      <article class="rb-rule-row ${!isOn ? 'is-off' : ''} ${isCascaded ? 'is-cascaded' : ''}" data-rb-rule-row="${esc(rule.id)}">
        <div class="rb-rule-body">
          <div class="rb-rule-top">
            <button type="button" class="rb-code-badge" data-rb-pop-id="${esc(rule.id)}" aria-label="Details for rule ${esc(rule.id)}">${esc(rule.id)}</button>
            <span class="rb-lvl-badge rb-lvl-${esc(rule.level)}">${esc(rule.level)}</span>
            ${lockChip}
            ${linkedChip}
            <button type="button" class="rb-info-trigger" data-rb-pop-id="${esc(rule.id)}">ON vs OFF details</button>
          </div>
          <h3 class="rb-rule-title">${esc(rule.title)}</h3>
          <p class="rb-rule-text">${esc(rule.ruleText)}</p>
          <div class="rb-rule-effects">
            <span class="rb-effect-pill ${isOn ? 'is-on' : 'is-off'}">
              <strong>${isOn ? 'Active (true):' : 'Bypassed (false):'}</strong>
              <span>${esc(isOn ? rule.onEffect : rule.offEffect)}</span>
            </span>
            ${(rule.whereEnforced || []).map((w) => `<span class="rb-where-chip">${esc(w)}</span>`).join('')}
          </div>
        </div>
        <div class="rb-rule-ctrl">
          <span class="rb-state-chip ${rule.locked ? 'locked' : (isOn ? 'on' : 'off')}">${rule.locked ? 'LOCKED' : (isOn ? 'ON' : 'OFF')}</span>
          <label class="rb-switch" aria-label="Toggle rule ${esc(rule.id)}">
            <input
              type="checkbox"
              data-rb-toggle-rule="${esc(rule.id)}"
              ${isOn ? 'checked' : ''}
              ${isDisabled ? 'disabled' : ''}>
            <span class="rb-switch-track"></span>
            <span class="rb-switch-thumb"></span>
          </label>
        </div>
      </article>
    `;
  }

  function renderRulebookStage() {
    const shared = getSharedCatalog();
    if (!shared) return '<div class="rb-empty">Rule Book shared catalog not loaded.</div>';
    if (state.loading && !state.loaded) {
      return window.MusterSkeleton ? window.MusterSkeleton.page(4, 4) : '<div class="rb-empty">Loading Timetable Rule Book configuration…</div>';
    }
    if (state.loadError && !state.loaded) {
      return `<div class="rb-empty"><strong>${esc(state.loadError)}</strong><br><button type="button" class="rb-btn rb-btn-sm" id="rb-retry-load-btn" style="margin-top:12px">Retry</button></div>`;
    }

    const canEdit = Boolean(state.permissions && state.permissions.canEdit);
    const activeSec = state.activeChapter !== 'all' ? shared.SECTION_MAP[state.activeChapter] : null;
    const filtered = filterRulesForView();

    // Group filtered rules by chapter preserving canonical order
    const bySec = new Map();
    for (const s of shared.SECTIONS) bySec.set(s.key, []);
    for (const r of filtered) {
      if (bySec.has(r.section)) bySec.get(r.section).push(r);
    }

    const levelChips = [
      { id: 'all', lbl: 'All Levels' },
      { id: 'Hard', lbl: 'Hard' },
      { id: 'Preference', lbl: 'Preference' },
      { id: 'Warning', lbl: 'Warning' }
    ];
    const stateChips = [
      { id: 'all', lbl: 'All States' },
      { id: 'on', lbl: 'ON' },
      { id: 'off', lbl: 'OFF' },
      { id: 'linked', lbl: 'Linked' },
      { id: 'locked', lbl: 'Locked' }
    ];

    const sectionsHtml = shared.SECTIONS
      .filter((s) => (bySec.get(s.key) || []).length > 0)
      .map((s) => {
        const list = bySec.get(s.key);
        const toggleables = list.filter((r) => r.toggleable);
        const allToggleablesOn = toggleables.every((r) => Boolean(state.workingRules[r.id] !== undefined ? state.workingRules[r.id] : r.defaultEnabled));
        return `
          <section class="rb-section-block" data-rb-sec="${esc(s.key)}" aria-label="${esc(s.label)}">
            <div class="rb-section-head">
              <div class="rb-section-title">
                <span class="rb-sec-code">${esc(s.prefix)}</span>
                <span>${esc(s.label)}</span>
                <span style="font-size:11.5px;font-weight:500;color:var(--tmu,#5a7a5a)">(${list.length} rule${list.length === 1 ? '' : 's'})</span>
              </div>
              ${canEdit && toggleables.length > 0 ? `
                <div class="rb-sec-bulk">
                  ${s.key === 'stf' ? `<button type="button" class="rb-btn rb-btn-sm" data-rb-main-tab="workload">Workload Policy &rarr;</button>` : ''}
                  <button
                    type="button"
                    class="rb-btn rb-btn-sm"
                    data-rb-chapter-bulk="${esc(s.key)}"
                    data-rb-bulk-next="${allToggleablesOn ? 'false' : 'true'}">
                    ${allToggleablesOn ? 'Turn chapter OFF' : 'Enable chapter'}
                  </button>
                </div>
              ` : (s.key === 'stf' ? `<button type="button" class="rb-btn rb-btn-sm" data-rb-main-tab="workload">View Workload Policy &rarr;</button>` : '')}
            </div>
            <div>${list.map(renderRuleRow).join('')}</div>
          </section>
        `;
      })
      .join('');

    return `
      <div class="rb-workbench">
        ${renderChapterRail()}
        <div class="rb-stage">
          <div class="rb-toolbar">
            <div class="rb-search-box">
              <span class="rb-search-ico">${icon('search', 15)}</span>
              <input
                type="search"
                class="rb-search-input"
                id="rb-search-input"
                placeholder="Search ID, rule, effect, or module (e.g. lunch, STF-16, double)…"
                value="${esc(state.searchQuery)}"
                aria-label="Search Timetable rules">
            </div>
            <div class="rb-filter-group">
              ${levelChips.map((c) => `
                <button type="button" class="rb-filter-chip ${state.levelFilter === c.id ? 'is-active' : ''}" data-rb-level-filter="${esc(c.id)}">${esc(c.lbl)}</button>
              `).join('')}
            </div>
            <div class="rb-filter-group">
              ${stateChips.map((c) => `
                <button type="button" class="rb-filter-chip ${state.stateFilter === c.id ? 'is-active' : ''}" data-rb-state-filter="${esc(c.id)}">${esc(c.lbl)}</button>
              `).join('')}
            </div>
          </div>

          ${activeSec ? `
            <div class="rb-chapter-banner">
              <div>
                <h2><span class="rb-sec-code">${esc(activeSec.prefix)}</span> ${esc(activeSec.label)}</h2>
                <p>${esc(activeSec.summary)}</p>
              </div>
              <div class="rb-chapter-actions">
                ${activeSec.key === 'stf' ? `<button type="button" class="rb-btn rb-btn-pri rb-btn-sm" data-rb-main-tab="workload">Edit Designation Workload Limits &rarr;</button>` : ''}
                ${activeSec.key === 'tim' || activeSec.key === 'per' ? `<button type="button" class="rb-btn rb-btn-sm" data-rb-main-tab="reference">View Bell Schedules &amp; Windows &rarr;</button>` : ''}
              </div>
            </div>
          ` : ''}

          <div id="rb-rules-list-stage">
            ${sectionsHtml || '<div class="rb-empty">No rules matched your search or filter criteria.</div>'}
          </div>
        </div>
      </div>
    `;
  }

  function renderWorkloadPolicyTab() {
    const depts = resolveWorkloadDepts();
    const canPickAnyDept = isInstWideWorkloadViewer();
    if ((!state.selectedDeptId || !depts.some((d) => String(d._id) === String(state.selectedDeptId))) && depts.length) {
      const preferred = depts.find((d) => String(d._id) === String((state.ctx && state.ctx.userDeptId) || ''));
      state.selectedDeptId = String((preferred || depts[0])._id);
    }
    const rules = ensureDeptWorkloadLoaded(state.selectedDeptId);
    const canEditThisDept = canEditWorkloadDept(state.selectedDeptId);
    const stf9On = Boolean(state.workingRules['STF-9'] !== false);
    const stf16On = Boolean(state.workingRules['STF-16'] !== false);
    const stf11On = Boolean(state.workingRules['STF-11'] !== false);
    const deptKey = String(state.selectedDeptId || '');
    const staffList = state.staffWorkloadByDept[deptKey] || [];
    const customStaffCount = staffList.filter((s) => s.workloadOverride && s.workloadOverride.maxPerWeek !== null && s.workloadOverride.maxPerWeek !== undefined && Number(s.workloadOverride.maxPerWeek) > 0).length;

    if (state.wlSubTab === 'staff' && deptKey && !Array.isArray(state.staffWorkloadByDept[deptKey]) && !state.staffWorkloadLoading[deptKey]) {
      setTimeout(() => loadDeptStaffWorkloads(deptKey), 0);
    }

    const resolveDesigRule = (desig) => {
      const k = String(desig || '').trim().toLowerCase();
      return rules.find((r) => r.designation && r.designation.trim().toLowerCase() === k)
        || rules.find((r) => r.designation && r.designation.trim().toLowerCase() === 'default')
        || rules[0]
        || { minPerWeek: 18, maxPerWeek: 24, maxPerDay: 5, maxInRow: 3, floorLoad: 10 };
    };

    const staffQuery = (state.staffWorkloadSearch || '').toLowerCase().trim();
    const filteredStaff = staffList.filter((s) => {
      const ov = s.workloadOverride || {};
      const hasCustom = ov.maxPerWeek !== null && ov.maxPerWeek !== undefined && Number(ov.maxPerWeek) > 0;
      if (state.staffWorkloadFilter === 'custom' && !hasCustom) return false;
      if (!staffQuery) return true;
      const hay = `${s.fullName || s.name || ''} ${s.employeeNo || ''} ${s.designation || ''}`.toLowerCase();
      return hay.includes(staffQuery);
    });

    const subTabsHtml = `
      <div class="rb-wl-subtabs" role="tablist" aria-label="Workload policy mode">
        <button type="button" role="tab" class="rb-wl-subtab ${state.wlSubTab !== 'staff' ? 'act' : ''}" data-rb-wl-subtab="designations" aria-selected="${state.wlSubTab !== 'staff'}">
          Designation Policy
        </button>
        <button type="button" role="tab" class="rb-wl-subtab ${state.wlSubTab === 'staff' ? 'act' : ''}" data-rb-wl-subtab="staff" aria-selected="${state.wlSubTab === 'staff'}">
          Staff Workloads
          ${customStaffCount > 0 ? `<span class="rb-wl-subtab-badge">${customStaffCount} custom</span>` : ''}
        </button>
      </div>
    `;

    const staffTabBody = `
      <div class="rb-staff-toolbar">
        <div class="rb-search-box" style="max-width:340px;">
          <span class="rb-search-ico" aria-hidden="true">${icon('search', 14)}</span>
          <input type="search" id="rb-staff-wl-search" class="rb-search-input" placeholder="Search staff by name, ID, or designation…" value="${esc(state.staffWorkloadSearch || '')}">
        </div>
        <div class="rb-filter-group">
          <button type="button" class="rb-filter-chip ${state.staffWorkloadFilter !== 'custom' ? 'is-active' : ''}" data-rb-staff-filter="all">All Staff (${staffList.length})</button>
          <button type="button" class="rb-filter-chip ${state.staffWorkloadFilter === 'custom' ? 'is-active' : ''}" data-rb-staff-filter="custom">Custom Overrides (${customStaffCount})</button>
        </div>
      </div>

      ${state.staffWorkloadLoading[deptKey]
        ? (window.MusterSkeleton ? window.MusterSkeleton.table(7, 5) : '<div class="rb-empty">Loading department staff…</div>')
        : !filteredStaff.length
          ? '<div class="rb-empty">No staff found for this department or search filter.</div>'
          : `<div class="rb-wl-table-wrap">
              <table class="rb-wl-table">
                <thead>
                  <tr>
                    <th>Staff Member</th>
                    <th>Designation</th>
                    <th>Effective Load</th>
                    <th>Min / Wk</th>
                    <th>Max / Wk</th>
                    <th>Max / Day</th>
                    <th>Max in Row</th>
                    <th>Floor Load</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredStaff.map((s) => {
                    const tid = String(s._id);
                    const ov = s.workloadOverride || {};
                    const defRule = resolveDesigRule(s.designation);
                    const hasCustom = ov.maxPerWeek !== null && ov.maxPerWeek !== undefined && Number(ov.maxPerWeek) > 0;
                    const effMax = hasCustom ? Number(ov.maxPerWeek) : Number(defRule.maxPerWeek || 24);
                    const numVal = (v) => (v === null || v === undefined ? '' : esc(v));
                    return `
                      <tr data-rb-staff-id="${esc(tid)}">
                        <td>
                          <div class="rb-staff-name">${esc(s.fullName || s.name || 'Staff')}</div>
                          <div class="rb-staff-meta">${esc(s.employeeNo || s.deptCode || '')}</div>
                        </td>
                        <td>
                          <div>${esc(s.designation || 'Default')}</div>
                          <div class="rb-staff-meta">Policy: ${Number(defRule.minPerWeek || 0)}–${Number(defRule.maxPerWeek || 0)}/wk</div>
                        </td>
                        <td>
                          <span class="rb-staff-pill ${hasCustom ? 'custom' : 'default'}">
                            ${hasCustom ? `Custom: ${effMax}/wk` : `Default: ${effMax}/wk`}
                          </span>
                        </td>
                        <td><input type="number" min="0" max="60" class="rb-wl-input rb-wl-input-num" data-rb-staff-wl-field="minPerWeek" value="${numVal(ov.minPerWeek)}" placeholder="${esc(defRule.minPerWeek)}" ${canEditThisDept ? '' : 'disabled'}></td>
                        <td><input type="number" min="1" max="60" class="rb-wl-input rb-wl-input-num" data-rb-staff-wl-field="maxPerWeek" value="${numVal(ov.maxPerWeek)}" placeholder="${esc(defRule.maxPerWeek)}" ${canEditThisDept ? '' : 'disabled'}></td>
                        <td><input type="number" min="1" max="12" class="rb-wl-input rb-wl-input-num" data-rb-staff-wl-field="maxPerDay" value="${numVal(ov.maxPerDay)}" placeholder="${esc(defRule.maxPerDay)}" ${canEditThisDept ? '' : 'disabled'}></td>
                        <td><input type="number" min="1" max="12" class="rb-wl-input rb-wl-input-num" data-rb-staff-wl-field="maxInRow" value="${numVal(ov.maxInRow)}" placeholder="${esc(defRule.maxInRow)}" ${canEditThisDept ? '' : 'disabled'}></td>
                        <td><input type="number" min="0" max="60" class="rb-wl-input rb-wl-input-num" data-rb-staff-wl-field="floorLoad" value="${numVal(ov.floorLoad)}" placeholder="${esc(defRule.floorLoad)}" ${canEditThisDept ? '' : 'disabled'}></td>
                        <td>
                          ${canEditThisDept && hasCustom
                            ? `<button type="button" class="rb-btn rb-btn-sm" data-rb-staff-wl-reset="${esc(tid)}">Reset</button>`
                            : '<span style="font-size:11px;color:var(--tmu,#5a7a5a)">Policy</span>'}
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>`
      }

      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;font-size:12px;color:var(--tmu,#5a7a5a);margin-top:8px;">
        <span>When a staff member's Max / Wk is set here, AutoGen and all workload displays use only that edited workload. Leave blank to use the Designation Policy.</span>
        ${canEditThisDept ? `<button type="button" class="rb-btn rb-btn-pri rb-btn-sm" id="rb-staff-wl-save-btn" ${state.staffWorkloadSaving ? 'disabled' : ''}>${state.staffWorkloadSaving ? 'Saving…' : (state.staffWorkloadDirty[deptKey] ? 'Save staff workloads *' : 'Save staff workloads')}</button>` : ''}
      </div>
    `;

    return `
      <div class="rb-wl-card">
        <div class="rb-wl-header">
          <div>
            <h2 style="margin:0 0 4px;font-size:18px;font-weight:700">Department Designation Workload Policy</h2>
            <p style="margin:0;font-size:12.5px;color:var(--tmu,#5a7a5a)">
              Single source of truth for weekly min/max (STF-5), daily &amp; in-a-row caps (STF-8), responsibility floor (STF-9), and custom designation seniority rank (STF-11).
            </p>
          </div>
          <div class="rb-wl-controls">
            <select id="rb-wl-dept" class="rb-wl-select" aria-label="Select department"${!canPickAnyDept && depts.length <= 1 ? ' disabled data-disabled-title="Locked to your department" data-disabled-reason="You can only view and manage workload policy for your assigned department."' : ''}>
              ${depts.length
                ? depts.map((d) => `<option value="${esc(d._id)}" ${String(d._id) === String(state.selectedDeptId) ? 'selected' : ''}>${esc(d.name || d.code)} ${d.code ? `(${esc(d.code)})` : ''}</option>`).join('')
                : '<option value="">No department assigned</option>'}
            </select>
            ${state.wlSubTab !== 'staff' && canEditThisDept ? `<button type="button" class="rb-btn rb-btn-sm" id="rb-wl-add-row">+ Add designation</button>` : ''}
            ${state.wlSubTab !== 'staff' && canEditThisDept ? `<button type="button" class="rb-btn rb-btn-sm" id="rb-wl-reset-dept">Restore dept defaults</button>` : ''}
          </div>
        </div>

        ${subTabsHtml}

        ${state.wlSubTab === 'staff' ? staffTabBody : `
        <div class="rb-stat-pills" style="margin-bottom:14px">
          <span class="rb-stat-pill"><span class="rb-stat-dot ${stf16On ? 'on' : 'off'}"></span>STF-16 Prep Load (+1/subj): <strong>${stf16On ? 'ON' : 'OFF'}</strong></span>
          <span class="rb-stat-pill"><span class="rb-stat-dot ${stf9On ? 'on' : 'off'}"></span>STF-9 Responsibility Relief Floor: <strong>${stf9On ? 'ON' : 'OFF'}</strong></span>
          <span class="rb-stat-pill"><span class="rb-stat-dot ${stf11On ? 'on' : 'off'}"></span>STF-11 Designation Rank Priority: <strong>${stf11On ? 'ON' : 'OFF'}</strong></span>
        </div>

        <div class="rb-wl-table-wrap">
          <table class="rb-wl-table">
            <thead>
              <tr>
                <th>Designation</th>
                <th>Weekly Band (Min–Max)</th>
                <th>Min / Wk</th>
                <th>Max / Wk</th>
                <th>Max / Day</th>
                <th>Max in Row</th>
                <th>Floor Load (STF-9)</th>
                <th>Seniority Rank (STF-11)</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${rules.map((r, idx) => {
                const minPct = Math.min(100, Math.round((Number(r.minPerWeek || 0) / 36) * 100));
                const maxPct = Math.min(100, Math.max(minPct + 4, Math.round((Number(r.maxPerWeek || 0) / 36) * 100)));
                const widthPct = Math.max(6, maxPct - minPct);
                return `
                  <tr data-rb-wl-idx="${idx}">
                    <td>
                      <input type="text" class="rb-wl-input" data-rb-wl-field="designation" value="${esc(r.designation)}" placeholder="e.g. Professor" ${canEditThisDept ? '' : 'disabled'}>
                    </td>
                    <td>
                      <div class="rb-range-bar">
                        <div class="rb-range-track">
                          <span class="rb-range-fill" style="left:${minPct}%;width:${widthPct}%"></span>
                        </div>
                        <span class="rb-range-lbl">${Number(r.minPerWeek || 0)}–${Number(r.maxPerWeek || 0)} hrs (floor ${Number(r.floorLoad || 0)})</span>
                      </div>
                    </td>
                    <td><input type="number" min="0" max="60" class="rb-wl-input rb-wl-input-num" data-rb-wl-field="minPerWeek" value="${esc(r.minPerWeek)}" ${canEditThisDept ? '' : 'disabled'}></td>
                    <td><input type="number" min="1" max="60" class="rb-wl-input rb-wl-input-num" data-rb-wl-field="maxPerWeek" value="${esc(r.maxPerWeek)}" ${canEditThisDept ? '' : 'disabled'}></td>
                    <td><input type="number" min="1" max="12" class="rb-wl-input rb-wl-input-num" data-rb-wl-field="maxPerDay" value="${esc(r.maxPerDay)}" ${canEditThisDept ? '' : 'disabled'}></td>
                    <td><input type="number" min="1" max="12" class="rb-wl-input rb-wl-input-num" data-rb-wl-field="maxInRow" value="${esc(r.maxInRow)}" ${canEditThisDept ? '' : 'disabled'}></td>
                    <td><input type="number" min="0" max="60" class="rb-wl-input rb-wl-input-num" data-rb-wl-field="floorLoad" value="${esc(r.floorLoad)}" ${canEditThisDept ? '' : 'disabled'}></td>
                    <td><input type="number" min="0" max="999" class="rb-wl-input rb-wl-input-num" data-rb-wl-field="rank" value="${r.rank === null || r.rank === undefined ? '' : esc(r.rank)}" placeholder="Auto" ${canEditThisDept ? '' : 'disabled'}></td>
                    <td>
                      ${canEditThisDept && rules.length > 1
                        ? `<button type="button" class="rb-btn rb-btn-warn rb-btn-sm" data-rb-wl-remove="${idx}">Remove</button>`
                        : '<span style="font-size:11px;color:var(--tmu,#5a7a5a)">Locked</span>'}
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;font-size:12px;color:var(--tmu,#5a7a5a)">
          <span>Edits auto-save after a 5-second countdown with Undo support (matching institutional Settings). Seniority Rank leaves higher numbers more senior when provided; blank uses built-in academic hierarchy.</span>
          ${canEditThisDept ? `<button type="button" class="rb-btn rb-btn-pri rb-btn-sm" id="rb-wl-save-btn">Save department policy now</button>` : ''}
        </div>`}
      </div>
    `;
  }

  function renderHistoryTab() {
    if (state.historyLoading && !state.historyLoaded) {
      return window.MusterSkeleton ? window.MusterSkeleton.list(5) : '<div class="rb-empty">Loading Rule Book &amp; Workload Policy change history…</div>';
    }
    const items = state.historyItems || [];
    return `
      <div class="rb-wl-card">
        <div class="rb-wl-header">
          <div>
            <h2 style="margin:0 0 4px;font-size:18px;font-weight:700">Rule Book &amp; Workload Audit History</h2>
            <p style="margin:0;font-size:12.5px;color:var(--tmu,#5a7a5a)">
              Permanent per-rule diff records backed by encrypted SettingsHistory and ActionLog track IDs.
            </p>
          </div>
          <div class="rb-wl-controls">
            <select id="rb-hist-filter" class="rb-wl-select" style="min-width:190px" aria-label="Filter history domain">
              <option value="" ${state.historyFilterKey === '' ? 'selected' : ''}>All Rule Book &amp; Workload</option>
              <option value="timetableRulebook" ${state.historyFilterKey === 'timetableRulebook' ? 'selected' : ''}>Rule Book Toggles Only</option>
              <option value="timetableWorkload" ${state.historyFilterKey === 'timetableWorkload' ? 'selected' : ''}>Workload Policy Only</option>
              <option value="timetableTimingSets" ${state.historyFilterKey === 'timetableTimingSets' ? 'selected' : ''}>Bell Timing Sets Only</option>
            </select>
            <button type="button" class="rb-btn rb-btn-sm" id="rb-hist-refresh-btn">Refresh log</button>
          </div>
        </div>
        ${items.length === 0 ? '<div class="rb-empty">No Rule Book or Workload changes have been recorded yet.</div>' : `
          <div class="rb-hist-list">
            ${items.map((it) => {
              const isBool = typeof it.previousValue === 'boolean' || typeof it.newValue === 'boolean';
              const actor = (it.updatedBy && (it.updatedBy.name || it.updatedBy.username)) || 'System';
              const actorRole = (it.updatedBy && it.updatedBy.role) || 'staff';
              const when = it.timestamp || it.createdAt;
              return `
                <div class="rb-hist-row">
                  <div>
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
                      <span class="rb-code-badge">${esc(it.field)}</span>
                      <strong style="font-size:13.5px">${esc(it.ruleTitle || it.field)}</strong>
                    </div>
                    <div style="font-size:11.5px;color:var(--tmu,#5a7a5a)">
                      Changed by <strong>${esc(actor)}</strong> (${esc(actorRole)}) · ${when ? esc(new Date(when).toLocaleString()) : ''}
                    </div>
                  </div>
                  <div class="rb-hist-diff">
                    ${isBool
                      ? `<span class="rb-state-chip ${it.previousValue ? 'on' : 'off'}">${it.previousValue ? 'ON' : 'OFF'}</span>
                         <span>&rarr;</span>
                         <span class="rb-state-chip ${it.newValue ? 'on' : 'off'}">${it.newValue ? 'ON' : 'OFF'}</span>`
                      : `<span class="rb-state-chip locked">Updated Policy (${Array.isArray(it.newValue) ? it.newValue.length : '?'} rows)</span>`}
                  </div>
                </div>`;
            }).join('')}
          </div>
        `}
      </div>
    `;
  }

  function fmtPeriodStartsList(starts, span) {
    if (!Array.isArray(starts) || !starts.length) return 'None';
    return starts.map((p) => (span === 2 ? `P${p}–P${p + 1}` : `P${p}–${p + span - 1}`)).join(', ');
  }

  function renderTimingComparisonSummary(derivedSets) {
    return `
      <div style="overflow-x:auto">
        <table class="rb-ref-table">
          <thead>
            <tr>
              <th>Attribute</th>
              ${derivedSets.map((s) => `<th>${esc(s.name || s.code)} (${esc((s.applicableYears || []).filter((y) => ['I', 'II', 'III', 'IV'].includes(String(y).toUpperCase())).join(', ') || 'Custom')})</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Schedule Span</td>
              ${derivedSets.map((s) => `<td class="rb-mono">${esc(s.derived.dayStart)}–${esc(s.derived.dayEnd)} (${s.derived.totalTeachingPeriods} periods)</td>`).join('')}
            </tr>
            <tr>
              <td>Morning Break</td>
              ${derivedSets.map((s) => `<td class="rb-mono">${s.derived.morningBreak ? `After P${s.derived.morningBreak.afterPeriod} (${esc(s.derived.morningBreak.start)}–${esc(s.derived.morningBreak.end)})` : 'None'}</td>`).join('')}
            </tr>
            <tr>
              <td>Lunch Window (STF-14)</td>
              ${derivedSets.map((s) => `<td class="rb-mono">${s.derived.lunchBreak ? `After P${s.derived.lunchBreak.afterPeriod} (${esc(s.derived.lunchBreak.start)}–${esc(s.derived.lunchBreak.end)})` : 'None'}</td>`).join('')}
            </tr>
            <tr>
              <td>Tea Break</td>
              ${derivedSets.map((s) => `<td class="rb-mono">${s.derived.teaBreak ? `After P${s.derived.teaBreak.afterPeriod} (${esc(s.derived.teaBreak.start)}–${esc(s.derived.teaBreak.end)})` : 'None'}</td>`).join('')}
            </tr>
            <tr>
              <td>Allowed Lab 3p Windows</td>
              ${derivedSets.map((s) => `<td class="rb-mono">${esc(fmtPeriodStartsList(s.derived.allowedLabs, 3))}</td>`).join('')}
            </tr>
            <tr>
              <td>Barred Lab (Lunch)</td>
              ${derivedSets.map((s) => `<td class="rb-mono">${esc(fmtPeriodStartsList(s.derived.barredLabs, 3))}</td>`).join('')}
            </tr>
            <tr>
              <td>Doubles Disallowed</td>
              ${derivedSets.map((s) => `<td class="rb-mono">${esc(fmtPeriodStartsList(s.derived.disallowedDoubles, 2))}</td>`).join('')}
            </tr>
          </tbody>
        </table>
      </div>
    `;
  }

  function renderReferenceTab() {
    const shared = getSharedCatalog();
    const tt = getTTTime();
    const terms = shared ? shared.GLOSSARY_TERMS : [];
    const feats = shared ? shared.PAGE_FEATURES : [];
    const canEdit = Boolean(state.permissions && state.permissions.canEdit);
    const sets = ensureTimingSetsLoaded();
    const derivedSets = sets.map((s, idx) => (tt && typeof tt.deriveSetMetadata === 'function' ? tt.deriveSetMetadata(s, idx) : s));
    const YEAR_LABELS = [
      { tok: 'I', label: 'Year I' },
      { tok: 'II', label: 'Year II' },
      { tok: 'III', label: 'Year III' },
      { tok: 'IV', label: 'Year IV' }
    ];

    return `
      <div class="rb-ref-grid">
        <div class="rb-wl-card" style="grid-column:1 / -1">
          <div class="rb-ts-toolbar">
            <div>
              <h2 style="margin:0 0 4px;font-size:17.5px;font-weight:700">Institutional Bell Timing Sets (TIM-1, PER-4, PER-7, STF-14)</h2>
              <p style="margin:0;font-size:12.5px;color:var(--tmu,#5a7a5a)">
                Editable bell schedules followed live across Timetable Matrix, Conflict Engine, Workload Calculations, Free Labs/Teachers, and AutoGen. Changes trigger a 5-second Undo toast matching institutional Settings.
              </p>
            </div>
            ${canEdit ? `
              <div style="display:flex;flex-wrap:wrap;gap:8px">
                ${sets.length < 8 ? `<button type="button" class="rb-btn rb-btn-sm" id="rb-ts-add-set">+ Add timing set</button>` : ''}
                <button type="button" class="rb-btn rb-btn-warn rb-btn-sm" id="rb-ts-reset-btn">Restore default timings</button>
                <button type="button" class="rb-btn rb-btn-pri rb-btn-sm" id="rb-ts-save-btn">Save timing sets now</button>
              </div>
            ` : ''}
          </div>

          ${state.timingSetsError ? `<div class="rb-ts-err" role="alert">${icon('alert-circle', 15)} <span>${esc(state.timingSetsError)}</span></div>` : ''}

          <div id="rb-ts-summary-wrap">
            ${renderTimingComparisonSummary(derivedSets)}
          </div>

          <div class="rb-ts-cards">
            ${sets.map((rawSet, sIdx) => {
              const dSet = derivedSets[sIdx] || rawSet;
              const rows = Array.isArray(rawSet.periods) ? rawSet.periods : [];
              const normYears = new Set((rawSet.applicableYears || []).map((y) => String(y).trim().toUpperCase()));
              return `
                <div class="rb-ts-card" data-rb-ts-idx="${sIdx}">
                  <div class="rb-ts-card-head">
                    <div style="flex:1;min-width:210px">
                      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
                        <span class="rb-code-badge">${esc(rawSet.code || `SET_${sIdx + 1}`)}</span>
                        <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--tmu,#5a7a5a);cursor:pointer">
                          <input type="radio" name="rb-ts-default-radio" data-rb-ts-default="${sIdx}" ${rawSet.isDefault ? 'checked' : ''} ${canEdit ? '' : 'disabled'}>
                          Default set
                        </label>
                      </div>
                      <input type="text" class="rb-wl-input" style="width:100%" data-rb-ts-field="name" data-rb-ts-idx="${sIdx}" value="${esc(rawSet.name || '')}" placeholder="Timing Set Name" ${canEdit ? '' : 'disabled'}>
                    </div>
                    ${canEdit && sets.length > 1 ? `<button type="button" class="rb-btn rb-btn-warn rb-btn-sm" data-rb-ts-remove-set="${sIdx}">Delete set</button>` : ''}
                  </div>

                  <div>
                    <div style="font-size:11px;font-weight:700;color:var(--tmu,#5a7a5a);text-transform:uppercase;letter-spacing:0.4px;margin-bottom:6px">Applicable Years (TIM-1)</div>
                    <div class="rb-ts-years">
                      ${YEAR_LABELS.map((yr) => {
                        const checked = normYears.has(yr.tok) || normYears.has(String({ I: 1, II: 2, III: 3, IV: 4 }[yr.tok]));
                        return `
                          <label class="rb-ts-year-pill ${checked ? 'is-active' : ''}">
                            <input type="checkbox" style="display:none" data-rb-ts-year="${yr.tok}" data-rb-ts-idx="${sIdx}" ${checked ? 'checked' : ''} ${canEdit ? '' : 'disabled'}>
                            <span>${esc(yr.label)}</span>
                          </label>`;
                      }).join('')}
                    </div>
                  </div>

                  <div style="overflow-x:auto">
                    <table class="rb-ts-table">
                      <thead>
                        <tr>
                          <th>Type</th>
                          <th>Label</th>
                          <th>Start</th>
                          <th>End</th>
                          <th>Dur</th>
                          ${canEdit ? '<th></th>' : ''}
                        </tr>
                      </thead>
                      <tbody>
                        ${(() => {
                          let pCounter = 0;
                          return rows.map((row, rIdx) => {
                            const isBrk = Boolean(row.isBreak);
                            if (!isBrk) pCounter += 1;
                            const rowKind = isBrk ? (row.type === 'lunch' || String(row.breakType || '').toLowerCase() === 'lunch' ? 'lunch' : (row.type === 'tea' || String(row.breakType || '').toLowerCase() === 'tea' ? 'tea' : 'break')) : 'period';
                            const sMin = tt ? tt.toMinutes(row.start) : 0;
                            const eMin = tt ? tt.toMinutes(row.end) : 0;
                            const dur = eMin - sMin;
                            const validDur = dur > 0;
                            return `
                              <tr class="${isBrk ? 'is-break' : ''}" data-rb-ts-row-idx="${rIdx}" data-rb-ts-idx="${sIdx}">
                                <td>
                                  <select class="rb-ts-row-select" data-rb-ts-row-field="rowKind" data-rb-ts-idx="${sIdx}" data-rb-ts-row-idx="${rIdx}" ${canEdit ? '' : 'disabled'}>
                                    <option value="period" ${rowKind === 'period' ? 'selected' : ''}>Period ${isBrk ? '' : pCounter}</option>
                                    <option value="break" ${rowKind === 'break' ? 'selected' : ''}>Morning Break</option>
                                    <option value="lunch" ${rowKind === 'lunch' ? 'selected' : ''}>Lunch Break</option>
                                    <option value="tea" ${rowKind === 'tea' ? 'selected' : ''}>Tea Break</option>
                                  </select>
                                </td>
                                <td>
                                  <input type="text" class="rb-wl-input" style="min-width:95px" data-rb-ts-row-field="label" data-rb-ts-idx="${sIdx}" data-rb-ts-row-idx="${rIdx}" value="${esc(row.label || (isBrk ? 'Break' : `Period ${pCounter}`))}" ${canEdit ? '' : 'disabled'}>
                                </td>
                                <td>
                                  <input type="time" class="rb-ts-time-input" data-rb-ts-row-field="start" data-rb-ts-idx="${sIdx}" data-rb-ts-row-idx="${rIdx}" value="${esc(row.start || '')}" ${canEdit ? '' : 'disabled'}>
                                </td>
                                <td>
                                  <input type="time" class="rb-ts-time-input" data-rb-ts-row-field="end" data-rb-ts-idx="${sIdx}" data-rb-ts-row-idx="${rIdx}" value="${esc(row.end || '')}" ${canEdit ? '' : 'disabled'}>
                                </td>
                                <td>
                                  <span class="rb-ts-dur-pill ${!validDur ? 'is-invalid' : (isBrk ? 'is-break' : '')}">${validDur ? `${dur}m` : 'Err'}</span>
                                </td>
                                ${canEdit ? `
                                  <td>
                                    <button type="button" class="rb-btn rb-btn-warn rb-btn-sm" style="height:28px;padding:0 8px" data-rb-ts-remove-row="${rIdx}" data-rb-ts-idx="${sIdx}" title="Remove slot">&times;</button>
                                  </td>
                                ` : ''}
                              </tr>`;
                          }).join('');
                        })()}
                      </tbody>
                    </table>
                  </div>

                  ${canEdit ? `
                    <div class="rb-ts-foot">
                      <div style="display:flex;gap:6px;flex-wrap:wrap">
                        <button type="button" class="rb-btn rb-btn-sm" data-rb-ts-add-period="${sIdx}">+ Add period (45m)</button>
                        <button type="button" class="rb-btn rb-btn-sm" data-rb-ts-add-break="${sIdx}">+ Add break</button>
                      </div>
                      <span class="rb-mono" style="font-size:11px;color:var(--tmu,#5a7a5a)">${dSet.derived.totalTeachingPeriods} teaching · ${rows.filter((x) => x.isBreak).length} breaks</span>
                    </div>
                  ` : ''}
                </div>`;
            }).join('')}
          </div>
        </div>

        <div class="rb-wl-card">
          <h2 style="margin:0 0 8px;font-size:16.5px;font-weight:700">Rule Book Glossary &amp; Core Concepts</h2>
          <table class="rb-ref-table">
            <thead><tr><th>Term</th><th>Official Meaning</th></tr></thead>
            <tbody>
              ${terms.map((t) => `<tr><td style="font-weight:700;white-space:nowrap">${esc(t.term)}</td><td>${esc(t.def)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>

        <div class="rb-wl-card">
          <h2 style="margin:0 0 8px;font-size:16.5px;font-weight:700">Key Timetable Capabilities (FEAT Catalog)</h2>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;margin-top:10px">
            ${feats.map((f) => `
              <div style="padding:10px 12px;border-radius:10px;border:1px solid var(--brl,#e2eee3);background:#fafdfb">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">
                  <span class="rb-code-badge">${esc(f.id)}</span>
                  <span class="rb-where-chip">${esc(f.area)}</span>
                </div>
                <div style="font-size:12.5px;color:var(--td,#0d2612)">${esc(f.name)}</div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  }

  function renderResetModal() {
    if (!state.resetModalOpen) return '';
    const shared = getSharedCatalog();
    const totalRules = shared && Array.isArray(shared.RULES) ? shared.RULES.length : 139;
    return `
      <div class="rb-modal-bg" id="rb-reset-modal-bg" role="dialog" aria-modal="true" aria-labelledby="rb-reset-title">
        <div class="rb-modal">
          <h3 id="rb-reset-title" style="margin:0 0 8px;font-size:17px;font-weight:700;color:var(--td,#0d2612)">Reset Rule Book to Defaults?</h3>
          <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:var(--tmu,#5a7a5a)">
            Restores all ${totalRules} rules back to Muster institutional defaults (canonical Hard, Preference &amp; Warning rules active; opt-in AutoGen fill rule TIM-9 OFF). All changes are logged cleanly to Change History.
          </p>
          <div style="display:flex;justify-content:flex-end;gap:10px">
            <button type="button" class="rb-btn" id="rb-reset-cancel-btn">Cancel</button>
            <button type="button" class="rb-btn rb-btn-pri" id="rb-reset-confirm-btn">Confirm Reset</button>
          </div>
        </div>
      </div>
    `;
  }

  function render(ctx) {
    if (ctx) state.ctx = ctx;
    let body = '';
    if (state.mainTab === 'workload') {
      body = renderWorkloadPolicyTab();
    } else if (state.mainTab === 'history') {
      body = renderHistoryTab();
    } else if (state.mainTab === 'reference') {
      body = renderReferenceTab();
    } else {
      body = renderRulebookStage();
    }

    return `
      <div class="rb-shell" id="tt-rulebook-root">
        ${renderHeroSection()}
        ${renderMainTabsBar()}
        <div id="rb-main-stage">${body}</div>
        ${renderResetModal()}
      </div>
    `;
  }

  function refreshHeroControls() {
    const heroEl = document.querySelector('#tt-rulebook-root .rb-hero');
    if (heroEl) {
      const tmp = document.createElement('div');
      tmp.innerHTML = renderHeroSection();
      const nextHero = tmp.querySelector('.rb-hero');
      if (nextHero) heroEl.replaceWith(nextHero);
    }
  }

  function refreshRulesListOnly() {
    const listStage = document.getElementById('rb-rules-list-stage');
    if (!listStage) {
      refreshStageOnly();
      return;
    }
    const shared = getSharedCatalog();
    if (!shared) return;
    const filtered = filterRulesForView();
    const bySec = new Map();
    for (const s of shared.SECTIONS) bySec.set(s.key, []);
    for (const r of filtered) {
      if (bySec.has(r.section)) bySec.get(r.section).push(r);
    }
    const canEdit = Boolean(state.permissions && state.permissions.canEdit);
    const sectionsHtml = shared.SECTIONS
      .filter((s) => (bySec.get(s.key) || []).length > 0)
      .map((s) => {
        const list = bySec.get(s.key);
        const toggleables = list.filter((r) => r.toggleable);
        const allToggleablesOn = toggleables.every((r) => Boolean(state.workingRules[r.id] !== undefined ? state.workingRules[r.id] : r.defaultEnabled));
        return `
          <section class="rb-section-block" data-rb-sec="${esc(s.key)}" aria-label="${esc(s.label)}">
            <div class="rb-section-head">
              <div class="rb-section-title">
                <span class="rb-sec-code">${esc(s.prefix)}</span>
                <span>${esc(s.label)}</span>
                <span style="font-size:11.5px;font-weight:500;color:var(--tmu,#5a7a5a)">(${list.length} rule${list.length === 1 ? '' : 's'})</span>
              </div>
              ${canEdit && toggleables.length > 0 ? `
                <div class="rb-sec-bulk">
                  ${s.key === 'stf' ? `<button type="button" class="rb-btn rb-btn-sm" data-rb-main-tab="workload">Workload Policy &rarr;</button>` : ''}
                  <button
                    type="button"
                    class="rb-btn rb-btn-sm"
                    data-rb-chapter-bulk="${esc(s.key)}"
                    data-rb-bulk-next="${allToggleablesOn ? 'false' : 'true'}">
                    ${allToggleablesOn ? 'Turn chapter OFF' : 'Enable chapter'}
                  </button>
                </div>
              ` : (s.key === 'stf' ? `<button type="button" class="rb-btn rb-btn-sm" data-rb-main-tab="workload">View Workload Policy &rarr;</button>` : '')}
            </div>
            <div>${list.map(renderRuleRow).join('')}</div>
          </section>
        `;
      })
      .join('');
    listStage.innerHTML = sectionsHtml || '<div class="rb-empty">No rules matched your search or filter criteria.</div>';
    if (state.containerEl) attachChapterScrollSpy(state.containerEl);
  }

  function refreshStageOnly() {
    const stageEl = document.getElementById('rb-main-stage');
    if (!stageEl) return;
    if (state.mainTab === 'workload') stageEl.innerHTML = renderWorkloadPolicyTab();
    else if (state.mainTab === 'history') stageEl.innerHTML = renderHistoryTab();
    else if (state.mainTab === 'reference') stageEl.innerHTML = renderReferenceTab();
    else stageEl.innerHTML = renderRulebookStage();
    if (state.containerEl) attachChapterScrollSpy(state.containerEl);
  }

  let _spyCleanup = null;

  function detachChapterScrollSpy() {
    if (typeof _spyCleanup === 'function') {
      _spyCleanup();
      _spyCleanup = null;
    }
  }

  function moveRailPill(rail, item, animatePop) {
    const pill = rail && rail.querySelector('#rb-rail-pill');
    if (!rail || !pill || !item) return;
    rail.classList.add('has-spy-pill');
    const y = item.offsetTop;
    const h = item.offsetHeight;
    pill.style.opacity = '1';
    pill.style.height = h + 'px';
    pill.style.transform = 'translate3d(0,' + y + 'px,0)';

    if (animatePop) {
      const prefix = item.querySelector('.rb-rail-prefix');
      if (prefix) {
        prefix.classList.remove('is-spy-pop');
        void prefix.offsetWidth;
        prefix.classList.add('is-spy-pop');
      }
    }

    const viewTop = rail.scrollTop;
    const viewBot = viewTop + rail.clientHeight;
    const pad = 42;
    if (y < viewTop + pad) {
      rail.scrollTo({ top: Math.max(0, y - pad), behavior: 'smooth' });
    } else if (y + h > viewBot - pad) {
      rail.scrollTo({ top: Math.max(0, y + h - rail.clientHeight + pad), behavior: 'smooth' });
    }
  }

  function attachChapterScrollSpy(container) {
    detachChapterScrollSpy();
    if (!container || state.mainTab !== 'rulebook') return;
    const rail = container.querySelector('#rb-chapter-rail');
    if (!rail) return;

    const initialBtn = rail.querySelector('.rb-rail-item.is-active') || rail.querySelector('.rb-rail-item');
    if (initialBtn) {
      const pill = rail.querySelector('#rb-rail-pill');
      if (pill) pill.style.transition = 'none';
      moveRailPill(rail, initialBtn, false);
      void rail.offsetHeight;
      if (pill) pill.style.transition = '';
    }

    if (state.activeChapter !== 'all') return;
    const sections = Array.from(container.querySelectorAll('.rb-section-block[data-rb-sec]'));
    if (!sections.length) return;

    let currentKey = 'all';
    let rafId = 0;

    function updateActiveOnScroll() {
      rafId = 0;
      if (!rail.isConnected) { detachChapterScrollSpy(); return; }

      const listStage = container.querySelector('#rb-rules-list-stage');
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      const readingLine = Math.min(260, Math.max(140, vh * 0.28));

      const fill = rail.querySelector('#rb-rail-progress-fill');
      if (fill && listStage) {
        const stageRect = listStage.getBoundingClientRect();
        const scrollable = Math.max(1, stageRect.height - vh + readingLine);
        const passed = Math.max(0, Math.min(scrollable, readingLine - stageRect.top));
        fill.style.transform = 'scaleX(' + (passed / scrollable).toFixed(3) + ')';
      }

      const firstRect = sections[0].getBoundingClientRect();
      let nextKey = 'all';
      if (firstRect.top <= readingLine + 24) {
        nextKey = sections[0].getAttribute('data-rb-sec');
        for (let i = 0; i < sections.length; i++) {
          const r = sections[i].getBoundingClientRect();
          if (r.top <= readingLine) {
            nextKey = sections[i].getAttribute('data-rb-sec');
          } else {
            break;
          }
        }
        const lastRect = sections[sections.length - 1].getBoundingClientRect();
        if (lastRect.bottom <= vh + 24) {
          nextKey = sections[sections.length - 1].getAttribute('data-rb-sec');
        }
      }

      if (nextKey === currentKey) return;
      currentKey = nextKey;

      rail.querySelectorAll('.rb-rail-item').forEach((btn) => {
        const isHit = btn.getAttribute('data-rb-chap') === nextKey;
        btn.classList.toggle('is-active', isHit);
        if (isHit) {
          btn.setAttribute('aria-current', 'location');
          moveRailPill(rail, btn, true);
        } else {
          btn.removeAttribute('aria-current');
        }
      });
    }

    function scheduleUpdate(e) {
      if (e && e.target === rail) return;
      if (!rafId) rafId = requestAnimationFrame(updateActiveOnScroll);
    }

    window.addEventListener('scroll', scheduleUpdate, { passive: true, capture: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    updateActiveOnScroll();

    _spyCleanup = () => {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      window.removeEventListener('scroll', scheduleUpdate, true);
      window.removeEventListener('resize', scheduleUpdate);
    };
  }

  function refreshView() {
    const container = state.containerEl;
    if (!container) return;
    const activeEl = document.activeElement;
    const activeId = activeEl ? activeEl.id : '';
    const selStart = activeEl && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;

    container.innerHTML = render(state.ctx);
    bind(container, state.ctx);
    attachChapterScrollSpy(container);

    if (activeId) {
      const restored = document.getElementById(activeId);
      if (restored) {
        restored.focus();
        if (selStart !== null && typeof restored.setSelectionRange === 'function') {
          try { restored.setSelectionRange(selStart, selStart); } catch (_) {}
        }
      }
    }
    if (state.pendingFocusRuleId && state.loaded) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => applyPendingFocus());
      } else {
        setTimeout(() => applyPendingFocus(), 0);
      }
    }
  }

  function applyPendingFocus() {
    const ruleId = state.pendingFocusRuleId;
    if (!ruleId || !state.containerEl) return;
    const row = state.containerEl.querySelector(`[data-rb-rule-row="${ruleId}"]`);
    if (!row) return;
    state.pendingFocusRuleId = '';
    try {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (_) {
      row.scrollIntoView();
    }
    row.classList.remove('is-rule-flash');
    void row.offsetWidth;
    row.classList.add('is-rule-flash');
    const clearFlash = (e) => {
      if (e && e.target !== row) return;
      row.classList.remove('is-rule-flash');
    };
    row.addEventListener('animationend', clearFlash);
    setTimeout(() => row.classList.remove('is-rule-flash'), 3000);
  }

  function focusRule(ruleId) {
    const norm = String(ruleId || '').trim().toUpperCase();
    if (!norm) return;
    state.mainTab = 'rulebook';
    state.activeChapter = 'all';
    state.levelFilter = 'all';
    state.stateFilter = 'all';
    state.searchQuery = '';
    state.pendingFocusRuleId = norm;
    if (state.containerEl) {
      refreshView();
      if (state.loaded) {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => applyPendingFocus());
        } else {
          setTimeout(() => applyPendingFocus(), 0);
        }
      }
    }
  }

  // ── INTERACTIVE EVENT BINDING ──

  async function confirmResetToDefaults() {
    state.resetModalOpen = false;
    state.pendingRuleChange = false;
    state.pendingRevertRules = null;
    if (typeof root._activeActionToastDismiss === 'function') {
      try { root._activeActionToastDismiss(false); } catch (_) {}
    }
    setSyncStatus('saving', 'Resetting…');
    try {
      const res = await requestJson('POST', '/timetable/rulebook/reset', { reason: 'User initiated restore defaults' });
      const data = (res && res.data) || res || {};
      const shared = getSharedCatalog();
      const next = data.rules || (shared ? shared.DEFAULT_RULES_MAP : {});
      state.baselineRules = cloneJson(next);
      state.workingRules = cloneJson(next);
      state.historyLoaded = false;
      notifyOtherTabs('timetable_rulebook_updated', { rules: next });
      setSyncStatus('saved', 'Saved');
      if (typeof root.dbToast === 'function') {
        root.dbToast('Timetable Rule Book restored to defaults.', 'success');
      }
    } catch (err) {
      setSyncStatus('error', 'Reset error');
      if (typeof root.dbToast === 'function') {
        root.dbToast((err && err.message) || 'Failed to reset Rule Book.', 'error');
      }
    } finally {
      refreshView();
    }
  }

  function bindGlobalListenersOnce() {
    if (!_hoverBound && typeof document !== 'undefined') {
      _hoverBound = true;
      document.addEventListener('pointerover', (e) => {
        if (e.pointerType !== 'mouse') return;
        const trg = e.target && e.target.closest ? e.target.closest('#tt-rulebook-root [data-rb-pop-id]') : null;
        if (trg) showHoverPopover(trg);
      });
      document.addEventListener('pointerout', (e) => {
        const trg = e.target && e.target.closest ? e.target.closest('#tt-rulebook-root [data-rb-pop-id]') : null;
        const related = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('#tt-rulebook-root [data-rb-pop-id]') : null;
        if (trg && related !== trg) hideHoverPopover();
      });
      document.addEventListener('pointerdown', hideHoverPopover, true);
      document.addEventListener('click', hideHoverPopover, true);
      document.addEventListener('scroll', hideHoverPopover, true);
      window.addEventListener('resize', hideHoverPopover);
      window.addEventListener('blur', hideHoverPopover);
      document.addEventListener('visibilitychange', () => { if (document.hidden) hideHoverPopover(); });
      document.documentElement.addEventListener('pointerleave', hideHoverPopover);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          hideHoverPopover();
          if (state.resetModalOpen) {
            state.resetModalOpen = false;
            refreshView();
          }
        }
      });
    }

    if (!_beforeUnloadBound && typeof window !== 'undefined') {
      _beforeUnloadBound = true;
      window.addEventListener('beforeunload', () => {
        if (typeof root._activeActionToastDismiss === 'function' && hasPendingChanges()) {
          try { root._activeActionToastDismiss(true); } catch (_) {}
        }
      });
    }
  }

  function bind(container, ctx) {
    if (ctx) state.ctx = ctx;
    state.containerEl = container;
    bindGlobalListenersOnce();
    getBroadcastChannel();

    const rootEl = container ? container.querySelector('#tt-rulebook-root') : null;
    if (!rootEl || rootEl.dataset.rbBound === '1') return;
    rootEl.dataset.rbBound = '1';

    rootEl.addEventListener('click', (e) => {
      const target = e.target;
      if (!target) return;

      const mainTabBtn = target.closest('[data-rb-main-tab]');
      if (mainTabBtn) {
        const nextTab = mainTabBtn.getAttribute('data-rb-main-tab') || 'rulebook';
        state.mainTab = nextTab;
        if (nextTab === 'history' && !state.historyLoaded) {
          loadHistoryData(true);
        }
        refreshView();
        return;
      }

      const chapBtn = target.closest('[data-rb-chap]');
      if (chapBtn) {
        state.activeChapter = chapBtn.getAttribute('data-rb-chap') || 'all';
        refreshView();
        return;
      }

      const lvlBtn = target.closest('[data-rb-level-filter]');
      if (lvlBtn) {
        state.levelFilter = lvlBtn.getAttribute('data-rb-level-filter') || 'all';
        refreshView();
        return;
      }

      const stBtn = target.closest('[data-rb-state-filter]');
      if (stBtn) {
        state.stateFilter = stBtn.getAttribute('data-rb-state-filter') || 'all';
        refreshView();
        return;
      }

      const bulkBtn = target.closest('[data-rb-chapter-bulk]');
      if (bulkBtn && state.permissions.canEdit) {
        const chapKey = bulkBtn.getAttribute('data-rb-chapter-bulk');
        const nextBool = bulkBtn.getAttribute('data-rb-bulk-next') === 'true';
        const shared = getSharedCatalog();
        if (shared && chapKey) {
          const rulesInSec = shared.RULES.filter((r) => r.section === chapKey && r.toggleable);
          let draftMap = { ...state.workingRules };
          const allCascaded = [];
          for (const r of rulesInSec) {
            draftMap[r.id] = nextBool;
            const normRes = shared.normalizeRulesMap(draftMap, { changedId: r.id, nextValue: nextBool });
            draftMap = normRes.rules;
            for (const c of normRes.cascaded) {
              if (!allCascaded.some((x) => x.id === c.id)) allCascaded.push(c);
            }
          }
          state.workingRules = draftMap;
          state.cascadedIds = new Set(allCascaded.map((c) => c.id));
          clearTimeout(_cascadeClearTimer);
          _cascadeClearTimer = setTimeout(() => { state.cascadedIds.clear(); }, 2200);
          triggerRulebookAutoSave(`${chapKey.toUpperCase()} chapter -> ${nextBool ? 'ON' : 'OFF'}`, allCascaded);
          refreshView();
        }
        return;
      }

      if (target.closest('#rb-save-now-btn')) {
        flushPendingSaveImmediately();
        return;
      }

      if (target.closest('#rb-discard-btn')) {
        if (typeof root._activeActionToastDismiss === 'function') {
          try { root._activeActionToastDismiss(false); } catch (_) {}
        }
        if (state.pendingRuleChange) revertRulebookChanges();
        if (state.pendingWorkloadChange) revertWorkloadChanges();
        if (state.pendingTimingSetsChange) revertTimingSetsChanges();
        return;
      }

      if (target.closest('#rb-open-reset-btn')) {
        state.resetModalOpen = true;
        refreshView();
        return;
      }

      if (target.closest('#rb-reset-cancel-btn')) {
        state.resetModalOpen = false;
        refreshView();
        return;
      }

      if (target.closest('#rb-reset-confirm-btn')) {
        confirmResetToDefaults();
        return;
      }

      if (target.closest('#rb-retry-load-btn')) {
        loadRulebookData(true);
        return;
      }

      if (target.closest('#rb-hist-refresh-btn')) {
        loadHistoryData(true);
        return;
      }

      // Workload Policy buttons
      if (target.closest('#rb-wl-add-row') && canEditWorkloadDept(state.selectedDeptId)) {
        const list = ensureDeptWorkloadLoaded(state.selectedDeptId);
        list.push({ designation: '', minPerWeek: 16, maxPerWeek: 22, maxPerDay: 5, maxInRow: 3, floorLoad: 10, rank: null });
        triggerWorkloadAutoSave(state.selectedDeptId, 'Added designation row');
        refreshView();
        return;
      }

      if (target.closest('#rb-wl-reset-dept') && canEditWorkloadDept(state.selectedDeptId)) {
        state.workingWorkload[state.selectedDeptId] = DEFAULT_POLICY_RULES.map((r) => ({ ...r }));
        triggerWorkloadAutoSave(state.selectedDeptId, 'Restored default designation limits');
        refreshView();
        return;
      }

      const rmBtn = target.closest('[data-rb-wl-remove]');
      if (rmBtn && canEditWorkloadDept(state.selectedDeptId)) {
        const idx = Number(rmBtn.getAttribute('data-rb-wl-remove'));
        const list = ensureDeptWorkloadLoaded(state.selectedDeptId);
        if (list.length > 1 && idx >= 0 && idx < list.length) {
          const removedName = list[idx].designation || 'Row';
          list.splice(idx, 1);
          triggerWorkloadAutoSave(state.selectedDeptId, `Removed ${removedName}`);
          refreshView();
        }
        return;
      }

      if (target.closest('#rb-wl-save-btn') && canEditWorkloadDept(state.selectedDeptId)) {
        flushPendingSaveImmediately();
        return;
      }

      const subTabBtn = target.closest('[data-rb-wl-subtab]');
      if (subTabBtn) {
        state.wlSubTab = subTabBtn.getAttribute('data-rb-wl-subtab') || 'designations';
        if (state.wlSubTab === 'staff' && state.selectedDeptId) {
          loadDeptStaffWorkloads(state.selectedDeptId);
        }
        refreshView();
        return;
      }

      const staffFilterBtn = target.closest('[data-rb-staff-filter]');
      if (staffFilterBtn) {
        state.staffWorkloadFilter = staffFilterBtn.getAttribute('data-rb-staff-filter') || 'all';
        refreshView();
        return;
      }

      const staffResetBtn = target.closest('[data-rb-staff-wl-reset]');
      if (staffResetBtn && canEditWorkloadDept(state.selectedDeptId)) {
        const tid = staffResetBtn.getAttribute('data-rb-staff-wl-reset');
        const list = state.staffWorkloadByDept[String(state.selectedDeptId)] || [];
        const staff = list.find((s) => String(s._id) === String(tid));
        if (staff) {
          staff.workloadOverride = { minPerWeek: null, maxPerWeek: null, maxPerDay: null, maxInRow: null, floorLoad: null };
          state.staffWorkloadDirty[String(state.selectedDeptId)] = true;
          refreshView();
        }
        return;
      }

      if (target.closest('#rb-staff-wl-save-btn') && canEditWorkloadDept(state.selectedDeptId)) {
        saveDeptStaffWorkloads(state.selectedDeptId);
        return;
      }

      // Editable Bell Timing Sets buttons
      if (target.closest('#rb-ts-add-set') && state.permissions.canEdit) {
        const tt = getTTTime();
        const sets = ensureTimingSetsLoaded();
        if (sets.length < 8) {
          const nextIdx = sets.length + 1;
          const template = sets[0] ? cloneJson(sets[0]) : cloneJson((tt && tt.DEFAULT_TIMING_SETS && tt.DEFAULT_TIMING_SETS[0]) || {});
          template.code = `SET_${nextIdx}`;
          template.name = `Timing Set ${nextIdx}`;
          template.applicableYears = [];
          template.isDefault = false;
          sets.push(tt && typeof tt.deriveSetMetadata === 'function' ? tt.deriveSetMetadata(template, sets.length) : template);
          triggerTimingSetsAutoSave(`Added ${template.name}`);
          refreshView();
        }
        return;
      }

      const rmSetBtn = target.closest('[data-rb-ts-remove-set]');
      if (rmSetBtn && state.permissions.canEdit) {
        const sIdx = Number(rmSetBtn.getAttribute('data-rb-ts-remove-set'));
        const sets = ensureTimingSetsLoaded();
        if (sets.length > 1 && sIdx >= 0 && sIdx < sets.length) {
          const removed = sets.splice(sIdx, 1)[0];
          if (!sets.some((s) => s.isDefault)) sets[0].isDefault = true;
          triggerTimingSetsAutoSave(`Removed ${removed.name || removed.code}`);
          refreshView();
        }
        return;
      }

      const addPeriodBtn = target.closest('[data-rb-ts-add-period]');
      if (addPeriodBtn && state.permissions.canEdit) {
        const sIdx = Number(addPeriodBtn.getAttribute('data-rb-ts-add-period'));
        const sets = ensureTimingSetsLoaded();
        const tt = getTTTime();
        const targetSet = sets[sIdx];
        if (targetSet) {
          const rows = targetSet.periods || [];
          const last = rows[rows.length - 1];
          const startMin = last && tt ? tt.toMinutes(last.end) : 990;
          const endMin = Math.min(23 * 60 + 55, startMin + 45);
          const teachingCount = rows.filter((r) => !r.isBreak).length + 1;
          rows.push({
            periodNumber: teachingCount,
            number: teachingCount,
            start: tt ? tt.fromMinutes(startMin) : '16:30',
            end: tt ? tt.fromMinutes(endMin) : '17:15',
            label: `Period ${teachingCount}`,
            isBreak: false,
            type: 'period',
            breakType: 'None'
          });
          triggerTimingSetsAutoSave(`Added Period ${teachingCount} to ${targetSet.name || targetSet.code}`);
          refreshView();
        }
        return;
      }

      const addBreakBtn = target.closest('[data-rb-ts-add-break]');
      if (addBreakBtn && state.permissions.canEdit) {
        const sIdx = Number(addBreakBtn.getAttribute('data-rb-ts-add-break'));
        const sets = ensureTimingSetsLoaded();
        const tt = getTTTime();
        const targetSet = sets[sIdx];
        if (targetSet) {
          const rows = targetSet.periods || [];
          const last = rows[rows.length - 1];
          const startMin = last && tt ? tt.toMinutes(last.end) : 990;
          const endMin = Math.min(23 * 60 + 55, startMin + 15);
          rows.push({
            periodNumber: 0,
            number: 0,
            start: tt ? tt.fromMinutes(startMin) : '16:30',
            end: tt ? tt.fromMinutes(endMin) : '16:45',
            label: 'Break',
            isBreak: true,
            type: 'break',
            breakType: 'Interval'
          });
          triggerTimingSetsAutoSave(`Added Break to ${targetSet.name || targetSet.code}`);
          refreshView();
        }
        return;
      }

      const rmRowBtn = target.closest('[data-rb-ts-remove-row]');
      if (rmRowBtn && state.permissions.canEdit) {
        const sIdx = Number(rmRowBtn.getAttribute('data-rb-ts-idx'));
        const rIdx = Number(rmRowBtn.getAttribute('data-rb-ts-remove-row'));
        const sets = ensureTimingSetsLoaded();
        const targetSet = sets[sIdx];
        if (targetSet && Array.isArray(targetSet.periods)) {
          const isTeaching = targetSet.periods[rIdx] && !targetSet.periods[rIdx].isBreak;
          const teachingLeft = targetSet.periods.filter((r, i) => i !== rIdx && !r.isBreak).length;
          if (!isTeaching || teachingLeft >= 1) {
            targetSet.periods.splice(rIdx, 1);
            triggerTimingSetsAutoSave(`Removed row from ${targetSet.name || targetSet.code}`);
            refreshView();
          }
        }
        return;
      }

      if (target.closest('#rb-ts-save-btn') && state.permissions.canEdit) {
        flushPendingSaveImmediately();
        return;
      }

      if (target.closest('#rb-ts-reset-btn') && state.permissions.canEdit) {
        const tt = getTTTime();
        state.workingTimingSets = cloneJson((tt && tt.DEFAULT_TIMING_SETS) || []);
        state.timingSetsError = '';
        triggerTimingSetsAutoSave('Restored default institutional Bell Timing Sets');
        refreshView();
      }
    });

    rootEl.addEventListener('change', (e) => {
      const target = e.target;
      if (!target) return;

      const ruleId = target.getAttribute('data-rb-toggle-rule');
      if (ruleId && state.permissions.canEdit) {
        const nextVal = Boolean(target.checked);
        const shared = getSharedCatalog();
        if (shared) {
          const nextMap = { ...state.workingRules, [ruleId]: nextVal };
          const norm = shared.normalizeRulesMap(nextMap, { changedId: ruleId, nextValue: nextVal });
          state.workingRules = norm.rules;
          state.cascadedIds = new Set(norm.cascaded.map((c) => c.id));
          clearTimeout(_cascadeClearTimer);
          _cascadeClearTimer = setTimeout(() => { state.cascadedIds.clear(); }, 2200);
          triggerRulebookAutoSave(`${ruleId} -> ${nextVal ? 'ON' : 'OFF'}`, norm.cascaded);
          refreshView();
        }
        return;
      }

      if (target.id === 'rb-wl-dept') {
        state.selectedDeptId = target.value || '';
        ensureDeptWorkloadLoaded(state.selectedDeptId);
        if (state.wlSubTab === 'staff' && state.selectedDeptId) {
          loadDeptStaffWorkloads(state.selectedDeptId);
        }
        refreshView();
        return;
      }

      if (target.id === 'rb-hist-filter') {
        state.historyFilterKey = target.value || '';
        loadHistoryData(true);
        return;
      }

      const wlField = target.getAttribute('data-rb-wl-field');
      if (wlField && canEditWorkloadDept(state.selectedDeptId)) {
        const rowEl = target.closest('[data-rb-wl-idx]');
        const idx = rowEl ? Number(rowEl.getAttribute('data-rb-wl-idx')) : -1;
        const list = ensureDeptWorkloadLoaded(state.selectedDeptId);
        if (idx >= 0 && list[idx]) {
          if (wlField === 'designation') list[idx][wlField] = target.value;
          else if (wlField === 'rank') list[idx][wlField] = target.value === '' ? null : Number(target.value);
          else list[idx][wlField] = Number(target.value || 0);
          triggerWorkloadAutoSave(state.selectedDeptId, `${list[idx].designation || 'Designation'} ${wlField}`);
          refreshView();
        }
        return;
      }

      if (state.permissions.canEdit) {
        const defaultRadioIdx = target.getAttribute('data-rb-ts-default');
        if (defaultRadioIdx !== null) {
          const sIdx = Number(defaultRadioIdx);
          const sets = ensureTimingSetsLoaded();
          sets.forEach((s, i) => { s.isDefault = i === sIdx; });
          triggerTimingSetsAutoSave(`${sets[sIdx]?.name || 'Set'} set as Default`);
          refreshView();
          return;
        }

        const yrTok = target.getAttribute('data-rb-ts-year');
        if (yrTok) {
          const sIdx = Number(target.getAttribute('data-rb-ts-idx'));
          const sets = ensureTimingSetsLoaded();
          const numTok = String({ I: 1, II: 2, III: 3, IV: 4 }[yrTok] || yrTok);
          const targetSet = sets[sIdx];
          if (targetSet) {
            // Assign/unassign year token cleanly across sets
            sets.forEach((s, i) => {
              const cur = Array.isArray(s.applicableYears) ? s.applicableYears : [];
              const filtered = cur.filter((y) => String(y).trim().toUpperCase() !== yrTok && String(y).trim() !== numTok);
              if (i === sIdx && target.checked) {
                filtered.push(numTok, yrTok);
              }
              s.applicableYears = filtered;
            });
            triggerTimingSetsAutoSave(`Updated applicable years for ${targetSet.name || targetSet.code}`);
            refreshView();
          }
          return;
        }

        const tsField = target.getAttribute('data-rb-ts-field');
        if (tsField) {
          const sIdx = Number(target.getAttribute('data-rb-ts-idx'));
          const sets = ensureTimingSetsLoaded();
          if (sets[sIdx]) {
            sets[sIdx][tsField] = target.value;
            triggerTimingSetsAutoSave(`${sets[sIdx].name || sets[sIdx].code} renamed`);
            refreshView();
          }
          return;
        }

        const rowField = target.getAttribute('data-rb-ts-row-field');
        if (rowField) {
          const sIdx = Number(target.getAttribute('data-rb-ts-idx'));
          const rIdx = Number(target.getAttribute('data-rb-ts-row-idx'));
          const sets = ensureTimingSetsLoaded();
          const row = sets[sIdx] && sets[sIdx].periods && sets[sIdx].periods[rIdx];
          if (row) {
            if (rowField === 'rowKind') {
              const rk = target.value;
              row.isBreak = rk !== 'period';
              row.type = rk;
              row.breakType = rk === 'lunch' ? 'Lunch' : (rk === 'tea' ? 'Tea' : (rk === 'break' ? 'Interval' : 'None'));
              if (row.isBreak && /^Period\s+\d+$/i.test(String(row.label || ''))) {
                row.label = rk === 'lunch' ? 'Lunch Break' : (rk === 'tea' ? 'Tea Break' : 'Morning Break');
              } else if (!row.isBreak && /break|lunch|tea/i.test(String(row.label || ''))) {
                row.label = 'Period';
              }
            } else {
              row[rowField] = target.value;
            }
            triggerTimingSetsAutoSave(`${sets[sIdx].name || sets[sIdx].code} bell schedule`);
            refreshView();
          }
        }
      }
    });

    rootEl.addEventListener('input', (e) => {
      const target = e.target;
      if (!target) return;

      if (target.id === 'rb-search-input') {
        state.searchQuery = target.value || '';
        refreshRulesListOnly();
        return;
      }

      if (target.id === 'rb-staff-wl-search') {
        state.staffWorkloadSearch = target.value || '';
        refreshView();
        return;
      }

      const staffWlField = target.getAttribute('data-rb-staff-wl-field');
      if (staffWlField && canEditWorkloadDept(state.selectedDeptId)) {
        const rowEl = target.closest('[data-rb-staff-id]');
        const tid = rowEl ? rowEl.getAttribute('data-rb-staff-id') : '';
        const deptKey = String(state.selectedDeptId || '');
        const list = state.staffWorkloadByDept[deptKey] || [];
        const staff = list.find((s) => String(s._id) === String(tid));
        if (staff) {
          if (!staff.workloadOverride) staff.workloadOverride = {};
          staff.workloadOverride[staffWlField] = target.value === '' ? null : Number(target.value);
          state.staffWorkloadDirty[deptKey] = true;
        }
        return;
      }

      const wlField = target.getAttribute('data-rb-wl-field');
      if (wlField && canEditWorkloadDept(state.selectedDeptId)) {
        const rowEl = target.closest('[data-rb-wl-idx]');
        const idx = rowEl ? Number(rowEl.getAttribute('data-rb-wl-idx')) : -1;
        const list = ensureDeptWorkloadLoaded(state.selectedDeptId);
        if (idx >= 0 && list[idx]) {
          if (wlField === 'designation') list[idx][wlField] = target.value;
          else if (wlField === 'rank') list[idx][wlField] = target.value === '' ? null : Number(target.value);
          else list[idx][wlField] = Number(target.value || 0);

          clearTimeout(_wlInputTimer);
          _wlInputTimer = setTimeout(() => {
            triggerWorkloadAutoSave(state.selectedDeptId, `${list[idx].designation || 'Designation'} ${wlField}`);
          }, 500);
        }
        return;
      }

      if (state.permissions.canEdit) {
        const tsField = target.getAttribute('data-rb-ts-field');
        const rowField = target.getAttribute('data-rb-ts-row-field');
        if (tsField || (rowField && rowField !== 'rowKind')) {
          const sIdx = Number(target.getAttribute('data-rb-ts-idx'));
          const sets = ensureTimingSetsLoaded();
          if (tsField && sets[sIdx]) {
            sets[sIdx][tsField] = target.value;
          } else if (rowField && sets[sIdx] && sets[sIdx].periods) {
            const rIdx = Number(target.getAttribute('data-rb-ts-row-idx'));
            const row = sets[sIdx].periods[rIdx];
            if (row) row[rowField] = target.value;
          }
          clearTimeout(_tsInputTimer);
          _tsInputTimer = setTimeout(() => {
            const tt = getTTTime();
            const sumEl = document.getElementById('rb-ts-summary-wrap');
            if (sumEl && tt) {
              const derivedSets = sets.map((s, idx) => tt.deriveSetMetadata(s, idx));
              sumEl.innerHTML = renderTimingComparisonSummary(derivedSets);
            }
            triggerTimingSetsAutoSave(`${sets[sIdx]?.name || 'Bell Timing Set'} updated`);
          }, 500);
        }
      }
    });
  }

  let ruleParamTimer = null;

  function scheduleClearRuleParam() {
    if (ruleParamTimer) {
      clearTimeout(ruleParamTimer);
      ruleParamTimer = null;
    }
    ruleParamTimer = setTimeout(() => {
      ruleParamTimer = null;
      try {
        const u = new URL(window.location.href);
        if (u.searchParams.has('rule')) {
          u.searchParams.delete('rule');
          window.history.replaceState(null, '', u.pathname + u.search + u.hash);
        }
      } catch (_) {}
    }, 10000);
  }

  function mount(container, ctx) {
    if (!container) return;
    if (ctx) state.ctx = ctx;
    if (ctx && ctx.initialMainTab) {
      state.mainTab = ctx.initialMainTab;
    }
    try {
      const qRule = new URLSearchParams(window.location.search).get('rule');
      if (qRule) {
        state.mainTab = 'rulebook';
        state.activeChapter = 'all';
        state.levelFilter = 'all';
        state.stateFilter = 'all';
        state.searchQuery = '';
        state.pendingFocusRuleId = String(qRule).trim().toUpperCase();
        scheduleClearRuleParam();
      }
    } catch (_) {}
    state.containerEl = container;
    container.innerHTML = render(state.ctx);
    bind(container, state.ctx);
    attachChapterScrollSpy(container);
    if (!state.loaded && !state.loading) {
      loadRulebookData(false);
    } else if (state.pendingFocusRuleId && state.loaded) {
      requestAnimationFrame(() => applyPendingFocus());
    }
    if (state.mainTab === 'history' && !state.historyLoaded) {
      loadHistoryData(false);
    }
  }

  function unmount() {
    if (ruleParamTimer) {
      clearTimeout(ruleParamTimer);
      ruleParamTimer = null;
    }
    detachChapterScrollSpy();
    hideHoverPopover();
    state.containerEl = null;
  }

  function openMainTab(tabName) {
    state.mainTab = tabName || 'rulebook';
    if (state.containerEl) {
      refreshView();
      if (state.mainTab === 'history' && !state.historyLoaded) {
        loadHistoryData(true);
      }
    }
  }

  return {
    DEFAULT_POLICY_RULES,
    render,
    bind,
    mount,
    unmount,
    openMainTab,
    focusRule,
    loadRulebookData,
    flushPendingSaveImmediately,
    _getState: () => state
  };
}));
