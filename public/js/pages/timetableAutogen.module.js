/**
 * public/js/pages/timetableAutogen.module.js
 * Muster · AutoGen Studio & Run History — Weft Dual-Tone 5-Step Redesign
 *   Step 1: Select Classes (batch picker, staged Advisors & Home Halls, Build strategy, Engine settings)
 *   Step 2: Fix Freezed Classes (all departments grouped by batch, Faculty workload / Free room slots)
 *   Step 3: Subjects & Rules (read-only subject set & live Rule Book)
 *   Step 4: AutoGen (dark loom weaving progress -> Two options matrix view)
 *   Step 5: Saving (2-pass real auto-tests, auto-fix, 1s hold, Save to workspace, direct ExcelJS .xlsx download)
 *   History: Run history KPIs, filters, conic score rings, last-8 score chart
 *
 * No framework, no build step, zero Web Storage usage.
 */
(function (root) {
  'use strict';

  var Shared = root.AutoGenShared || (typeof require === 'function' ? require('../shared/autogen.shared') : null);
  var LOCKED_DEFAULTS = (Shared && Shared.LOCKED_CONDITION_IDS) || ['TIM-3', 'STF-2', 'STF-5', 'STF-8', 'HALL-2'];
  var SELECTABLE_DEFAULTS = (Shared && Shared.SELECTABLE_CONDITION_IDS) || [];

  var PASTEL_PALETTE = ['#d3d0ee', '#ffd9cf', '#cfe3f5', '#e4e1f6', '#d6efe2', '#fbe5c8', '#f5d6e6', '#d7ecec'];
  var LAB_BG = '#ffcbbd';

  var PHASE_LABELS = {
    queued: 'Loading subjects and rules',
    snapshotting: 'Accounting fixed classes',
    fixing: 'Placing lab blocks',
    placing: 'Placing doubles and singles',
    checking: 'Checking teacher and hall clashes',
    reassigning: 'Choosing teachers',
    diversifying: 'Scoring two options',
    finalizing: 'Finalizing options',
    done: 'Completed',
    stopped: 'Stopped',
    failed: 'Failed'
  };

  var TT_WM_PALETTE = [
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

  var _mountEl = null;
  var _pollTimer = null;
  var _loomTickTimer = null;
  var _sessionSaveTimer = null;
  var _lastSavedSig = '';
  var _step5Timers = [];
  var _boundEl = null;
  var _loadingBoot = false;
  var _verifySeq = 0;

  var _st = createInitialState();

  function createInitialState() {
    return {
      viewMode: 'studio',       // 'studio' | 'runs'
      step: 1,                  // 1..5
      batch: '',
      selectedClassIds: [],
      wsMode: 'new',            // 'new' | 'existing'
      workspaces: [],
      workspaceId: '',
      refWorkspaceId: '',       // read-only reference ws while wsMode === 'new' (created at Step 5 only)
      sessionTrackId: '',       // TR-AGSN-XXXX persisted in DB + hashed sessionStorage
      sessionHash: '',
      runTrackId: '',
      newName: '',
      strategy: 'overwrite',    // 'overwrite' (New Matrix) | 'fix' (Fix Clashes)
      staffingMode: 'keep',     // 'keep' | 'restaff'
      saturdayMode: 'Mode 1',   // 'Mode 1' (Mon-Fri) | 'Mode 2' (Mon-Sat)
      conditionsCatalog: null,
      selectedConditions: SELECTABLE_DEFAULTS.slice(),
      // Deferred workspace class meta (staged via POST /api/autogen/class-meta)
      pendingClassMetaMap: {},  // classId -> staged meta object
      metaDrafts: {},           // classId -> unsaved local edits before workspace exists
      metaSaving: false,
      metaError: '',
      metaStatusNote: '',
      openDdKey: '',            // '<classId>:<field>' for searchable Weft dropdown
      ddSearch: '',
      provisionedNewWsId: '',
      // Step 3.5: Subject -> Teacher Assignment (shown only when staffingMode === 'keep')
      staffAssignCi: 0,
      staffLinkDrafts: {},      // '<classId>|<subjectId>|<part>' -> teacherId
      staffLinkSaving: false,
      staffLinkError: '',
      navBusy: false,
      navBusyDir: '',           // 'fwd' | 'back'
      navBusyLabel: '',
      // Step 2: Fix Freezed Classes (all departments)
      verifyData: null,
      verifyLoading: false,
      verifyError: '',
      accountedClassIds: null,  // null = default all saved Production classes
      ftab: 'wl',               // 'wl' | 'rm'
      // Step 4: AutoGen Run
      runId: '',
      run: null,
      runStarting: false,
      stopPending: false,
      runError: '',
      vo: 1,                    // viewed option: 1 | 2
      ci: 0,                    // viewed class index
      selections: {},           // classId -> 1 | 2
      bulkPickMode: 'best',     // 'best' | '1' | '2' | 'custom'
      // Step 5: Saving & 2-pass auto tests
      s5Phase: 'idle',          // 'idle' | 'pass1' | 'autofix' | 'hold' | 'pass2' | 'done'
      s5ActiveIdx: -1,
      s5Tests: [],
      s5Validation: null,
      s5ClashFixed: false,
      s5RepairUsed: false,
      s5Repairing: false,
      s5RepairError: '',
      s5Error: '',
      s5Applying: false,
      s5Saved: false,
      s5Exporting: false,
      s5Exported: false,
      // History
      historyRuns: [],
      historyLoading: false,
      historyError: '',
      rf: 'All',                // 'All' | 'Whole batch' | 'Fill gaps' | 'Improve' | 'Repair'
      mainDrafts: [],
      deptClassIds: [],
      createError: ''
    };
  }

  // ── Utilities ────────────────────────────────────────────────────────────────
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
    if (typeof root.dbToast === 'function') {
      root.dbToast(msg, type || 'info');
    } else if (typeof root.showToast === 'function') {
      root.showToast(msg, type || 'info');
    }
  }

  function getMasterData() {
    if (typeof root.getTimetableMasterData === 'function') {
      var d = root.getTimetableMasterData();
      if (d && typeof d === 'object') return d;
    }
    if (root._masterData && typeof root._masterData === 'object') return root._masterData;
    return { departments: [], classes: [], subjects: [], teachers: [], rooms: [] };
  }

  function getCurrentUser() {
    var st = root.state || {};
    return st.user || (typeof root.getUser === 'function' ? root.getUser() : null);
  }

  function normalizeBatch(val) {
    return String(val || '').replace(/[\u2012\u2013\u2014\u2015]/g, '-').trim();
  }

  function formatBatchRange(b) {
    var s = normalizeBatch(b);
    var m = s.match(/^(\d{4})\s*-\s*(\d{4})$/);
    if (m) return m[1].slice(2) + '-' + m[2].slice(2);
    return s || 'General';
  }

  function formatSubjectSetTrackId(raw) {
    var s = String(raw || '').trim().toUpperCase();
    if (!s) return '';
    if (/^SBS-\d{2}-\d{6,}$/.test(s)) return s;
    if (s.indexOf('TR-SBST-') === 0) return s;
    if (s.indexOf('TR-SUBS-') === 0) return 'SBS-' + s.slice(8);
    var leg = s.match(/^TR-SET-\d+-([A-Z0-9]+)$/);
    if (leg) return 'SBS-' + leg[1];
    if (s.indexOf('TR-SET-') === 0) return 'SBS-' + s.slice(7);
    return s;
  }

  function shortClassLabel(cls, batch) {
    var nm = String((cls && (cls.name || cls.code)) || 'Class').trim();
    if (/^\d{2,4}\s*-\s*\d{2,4}\b/.test(nm)) return nm;
    var br = formatBatchRange(batch || (cls && cls.batch));
    if (br && br !== 'General' && nm.indexOf(br) === -1) return br + ' ' + nm;
    return nm;
  }

  function tileClassLabel(cls, batch) {
    var full = shortClassLabel(cls, batch);
    var dept = deptCodeForClass(cls);
    var stripped = full.replace(new RegExp('\\b' + dept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-', 'i'), '').trim();
    return stripped || full;
  }

  function deptCodeForClass(cls) {
    if (!cls) return 'DEPT';
    if (cls.deptCode) return String(cls.deptCode).toUpperCase();
    var md = getMasterData();
    var depts = Array.isArray(md.departments) ? md.departments : [];
    var d = depts.find(function (x) { return String(x._id || x.id) === String(cls.deptId || ''); });
    if (d) return String(d.code || d.shortName || d.name || 'DEPT').toUpperCase();
    return String(cls.deptName || 'DEPT').slice(0, 6).toUpperCase();
  }

  function isTerminalStatus(status) {
    var s = String(status || '').toLowerCase();
    return s === 'completed' || s === 'partial' || s === 'stopped' || s === 'failed';
  }

  function teacherInitials(rawName) {
    var cleaned = String(rawName || '').replace(/\b(dr|mr|ms|mrs|prof|ap|asp|hod|lect)\.?\s*/gi, ' ').trim();
    if (!cleaned) return '—';
    var parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function subjectBgColor(code, isLab) {
    if (isLab) return LAB_BG;
    var s = String(code || '');
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return PASTEL_PALETTE[h % PASTEL_PALETTE.length];
  }

  function buildSubjectById(md) {
    var map = {};
    var list = (md && Array.isArray(md.subjects)) ? md.subjects : [];
    list.forEach(function (s) {
      if (!s) return;
      var sid = String(s._id || s.id || '');
      if (sid) map[sid] = s;
    });
    return map;
  }

  function ttWmBaseSubjectKey(subjectOrEntry, subjectById) {
    var raw = '';
    if (subjectOrEntry && typeof subjectOrEntry === 'object') {
      var sDoc = null;
      if (typeof root.resolveMasterSubject === 'function') {
        try { sDoc = root.resolveMasterSubject(subjectOrEntry); } catch (_) { sDoc = null; }
      }
      if (!sDoc && subjectById && subjectOrEntry.subjectId) {
        sDoc = subjectById[String(subjectOrEntry.subjectId)] || null;
      }
      if (sDoc) {
        raw = String(sDoc.name || sDoc.shortName || sDoc.code || '').trim();
        if (typeof root.formatSubjectDisplay === 'function') {
          try { raw = root.formatSubjectDisplay(raw); } catch (_) {}
        }
      } else {
        raw = String(subjectOrEntry.subject || subjectOrEntry.name || subjectOrEntry.subjectCode || subjectOrEntry.shortName || subjectOrEntry.code || '').trim();
      }
    } else {
      var str = String(subjectOrEntry || '').trim();
      var sDocStr = null;
      if (typeof root.resolveMasterSubject === 'function') {
        try { sDocStr = root.resolveMasterSubject(str); } catch (_) { sDocStr = null; }
      }
      raw = sDocStr ? String(sDocStr.name || sDocStr.shortName || sDocStr.code || '').trim() : str;
    }
    return raw
      .trim()
      .toLowerCase()
      .replace(/\s*\(lab\)\s*$/i, '')
      .replace(/\s+lab\s*$/i, '')
      .replace(/-l$/i, '')
      .trim();
  }

  function ttWmGetColorMap(entries, extraNames, subjectById) {
    var keySet = new Set();
    (entries || []).forEach(function (x) {
      if (!x) return;
      if (typeof x === 'object' && (x.kind === 'activity' || x.type === 'activity' || x.activityId)) return;
      var k = ttWmBaseSubjectKey(typeof x === 'object' ? x : { subject: x }, subjectById);
      if (k) keySet.add(k);
    });
    (extraNames || []).forEach(function (x) {
      var k = ttWmBaseSubjectKey(x, subjectById);
      if (k) keySet.add(k);
    });
    var keys = Array.from(keySet).sort();
    var out = new Map();
    keys.forEach(function (k, idx) { out.set(k, idx); });
    return out;
  }

  function ttWmSubjectStyle(subjectOrEntry, isLab, colorMap, subjectById) {
    var baseKey = ttWmBaseSubjectKey(subjectOrEntry, subjectById);
    var fullKey = (subjectOrEntry && typeof subjectOrEntry === 'object'
      ? String(subjectOrEntry.subject || subjectOrEntry.name || subjectOrEntry.subjectCode || '')
      : String(subjectOrEntry || '')).trim().toLowerCase();
    var idx = 0;
    if (colorMap && colorMap.has(baseKey)) {
      idx = colorMap.get(baseKey);
    } else if (colorMap && colorMap.has(fullKey)) {
      idx = colorMap.get(fullKey);
    } else {
      var h = 2166136261;
      for (var i = 0; i < baseKey.length; i++) {
        h ^= baseKey.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      idx = (h >>> 0) % TT_WM_PALETTE.length;
    }
    var pal = TT_WM_PALETTE[idx % TT_WM_PALETTE.length];
    return { t: isLab ? pal.lt : pal.t, b: pal.b };
  }

  function optionPlacedPeriods(opt) {
    if (!opt || !Array.isArray(opt.grid)) return 0;
    return opt.grid.reduce(function (acc, s) {
      return acc + Math.max(1, Number((s && (s.span || s.duration)) || 1));
    }, 0);
  }

  function optionUnplacedPeriods(opt) {
    if (!opt) return 0;
    if (Array.isArray(opt.unplaced) && opt.unplaced.length) {
      return opt.unplaced.reduce(function (acc, u) {
        return acc + Math.max(1, Number((u && (u.shortfall || u.periods || u.count)) || 1));
      }, 0);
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
    var hasCustom = false;
    run.classResults.forEach(function (cr) {
      var cid = String(cr.classId);
      if (!_st.selections[cid]) {
        var defaultPick = (cr.chosenOption === 1 || cr.chosenOption === 2)
          ? Number(cr.chosenOption)
          : pickBestOptionForClass(cr);
        _st.selections[cid] = defaultPick;
      }
      if (_st.selections[cid] !== pickBestOptionForClass(cr)) hasCustom = true;
    });
    if (!hasCustom) _st.bulkPickMode = 'best';
  }

  function selectionSummaryInfo() {
    var results = (_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : [];
    if (!results.length) return { mode: 'best', label: 'Option 1', fwd: 'Continue' };
    var picks = results.map(function (cr) {
      return Number(_st.selections[String(cr.classId)] || pickBestOptionForClass(cr));
    });
    var all1 = picks.every(function (p) { return p === 1; });
    var all2 = picks.every(function (p) { return p === 2; });
    var allBest = results.every(function (cr, idx) { return picks[idx] === pickBestOptionForClass(cr); });
    if (all1) return { mode: '1', label: 'Option 1 for all', fwd: 'Use Option 1' };
    if (all2) return { mode: '2', label: 'Option 2 for all', fwd: 'Use Option 2' };
    if (allBest || _st.bulkPickMode === 'best') return { mode: 'best', label: 'Best of both options', fwd: 'Use best options' };
    return { mode: 'custom', label: 'Selected Option 1 & 2 mix', fwd: 'Use selected mix' };
  }

  function formatDuration(run) {
    var ms = Number((run && run.telemetry && run.telemetry.elapsedMs) || 0);
    if (!ms && run && run.startedAt && run.completedAt) {
      ms = Math.max(0, new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime());
    }
    if (!ms && run && run.startedAt && !isTerminalStatus(run.status)) {
      ms = Math.max(0, Date.now() - new Date(run.startedAt).getTime());
    }
    if (!ms) return '0 s';
    var sec = Math.max(1, Math.round(ms / 1000));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    if (m <= 0) return s + ' s';
    return m + ' min ' + String(s).padStart(2, '0') + ' s';
  }

  function formatWhen(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    var now = new Date();
    var sameDay = d.toDateString() === now.toDateString();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    if (sameDay) return 'Today ' + hh + ':' + mm;
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return d.getDate() + ' ' + months[d.getMonth()] + ' ' + hh + ':' + mm;
  }

  function runModeLabel(run) {
    var m = String((run && run.mode) || '').toLowerCase();
    if (m === 'fill_gaps') return 'Fill gaps';
    if (m === 'improve') return 'Improve';
    if (m === 'repair' || (run && run.strategy === 'fix')) return 'Repair';
    if (m === 'single_class' || m === 'single' || (run && run.scope === 'single_class')) return 'Single class';
    return 'Whole batch';
  }

  function runScore(run) {
    if (!run) return 0;
    if (run.bestScore != null && Number.isFinite(Number(run.bestScore))) {
      return Math.max(0, Math.min(100, Math.round(Number(run.bestScore))));
    }
    if (run.telemetry && run.telemetry.prefScore != null) {
      return Math.max(0, Math.min(100, Math.round(Number(run.telemetry.prefScore))));
    }
    return 0;
  }

  function isReducedMotion() {
    return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // ── API helper ───────────────────────────────────────────────────────────────
  async function apiReq(method, path, body) {
    var apiPath = path.indexOf('/api/') === 0 ? path : ('/api' + path);
    if (typeof root.apiCall === 'function') {
      return await root.apiCall(method, apiPath, body);
    }
    var token = (root.sessionStorage && typeof root.sessionStorage.getItem === 'function')
      ? root.sessionStorage.getItem('eams_token')
      : '';
    var headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    var res = await root.fetch(apiPath, {
      method: method,
      headers: headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      var err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
      err.status = res.status;
      err.code = data && data.code;
      err.details = data && data.details;
      throw err;
    }
    return data;
  }

  // ── Hashed sessionStorage + normal DB session persistence ──────────────────
  var SESSION_PREFIX = 'muster_autogen_session:';
  var LAST_TRACK_KEY = 'muster_autogen_last_track';

  function computeProgressHash(str) {
    var s = String(str || '');
    var h1 = 0xdeadbeef ^ s.length;
    var h2 = 0x41c6ce57 ^ s.length;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0') + '_' + s.length.toString(36);
  }

  function b64EncodeUtf8(str) {
    try {
      if (typeof root.btoa === 'function') {
        return root.btoa(unescape(encodeURIComponent(String(str || ''))));
      }
      if (typeof root.Buffer === 'function') {
        return root.Buffer.from(String(str || ''), 'utf8').toString('base64');
      }
    } catch (_) {}
    return '';
  }

  function b64DecodeUtf8(b64) {
    try {
      if (typeof root.atob === 'function') {
        return decodeURIComponent(escape(root.atob(String(b64 || ''))));
      }
      if (typeof root.Buffer === 'function') {
        return root.Buffer.from(String(b64 || ''), 'base64').toString('utf8');
      }
    } catch (_) {}
    return '';
  }

  function buildSessionSnapshot() {
    return {
      viewMode: _st.viewMode || 'studio',
      step: Number(_st.step || 1),
      batch: _st.batch || '',
      selectedClassIds: Array.isArray(_st.selectedClassIds) ? _st.selectedClassIds.slice() : [],
      wsMode: _st.wsMode || 'new',
      workspaceId: _st.workspaceId || '',
      provisionedNewWsId: _st.provisionedNewWsId || '',
      newName: _st.newName || '',
      strategy: _st.strategy || 'overwrite',
      staffingMode: _st.staffingMode || 'keep',
      saturdayMode: _st.saturdayMode || 'Mode 1',
      accountedClassIds: Array.isArray(_st.accountedClassIds) ? _st.accountedClassIds.slice() : null,
      ftab: _st.ftab || 'wl',
      metaDrafts: _st.metaDrafts && typeof _st.metaDrafts === 'object' ? _st.metaDrafts : {},
      staffLinkDrafts: _st.staffLinkDrafts && typeof _st.staffLinkDrafts === 'object' ? _st.staffLinkDrafts : {},
      staffAssignCi: Number(_st.staffAssignCi || 0),
      runId: _st.runId || '',
      runTrackId: _st.runTrackId || (_st.run && _st.run.trackId) || '',
      vo: Number(_st.vo || 1),
      ci: Number(_st.ci || 0),
      selections: _st.selections && typeof _st.selections === 'object' ? _st.selections : {},
      bulkPickMode: _st.bulkPickMode || 'best',
      s5Saved: Boolean(_st.s5Saved),
      s5Exported: Boolean(_st.s5Exported)
    };
  }

  function hasMeaningfulProgress() {
    return Boolean(
      _st.sessionTrackId ||
      _st.step > 1 ||
      _st.runId ||
      (_st.selectedClassIds && _st.selectedClassIds.length > 0) ||
      (_st.metaDrafts && Object.keys(_st.metaDrafts).length > 0) ||
      (_st.staffLinkDrafts && Object.keys(_st.staffLinkDrafts).length > 0)
    );
  }

  function getSessionStorageRef() {
    try {
      if (root.sessionStorage && typeof root.sessionStorage.getItem === 'function') return root.sessionStorage;
    } catch (_) {}
    return null;
  }

  function writeSessionStorageLocal(trackId, snapObj) {
    var ss = getSessionStorageRef();
    if (!ss || !trackId) return '';
    try {
      var raw = JSON.stringify(snapObj || {});
      var hash = computeProgressHash(raw);
      var env = {
        v: 1,
        trackId: String(trackId),
        hash: hash,
        savedAt: new Date().toISOString(),
        payload: b64EncodeUtf8(raw)
      };
      ss.setItem(SESSION_PREFIX + String(trackId), JSON.stringify(env));
      ss.setItem(LAST_TRACK_KEY, String(trackId));
      if (_st.runTrackId && String(_st.runTrackId) !== String(trackId)) {
        ss.setItem(SESSION_PREFIX + String(_st.runTrackId), JSON.stringify(env));
      }
      _st.sessionHash = hash;
      return hash;
    } catch (_) {
      return '';
    }
  }

  function readSessionStorageLocal(trackId) {
    var ss = getSessionStorageRef();
    if (!ss || !trackId) return null;
    try {
      var txt = ss.getItem(SESSION_PREFIX + String(trackId));
      if (!txt) return null;
      var env = JSON.parse(txt);
      if (!env || !env.payload || !env.hash) return null;
      var decoded = b64DecodeUtf8(env.payload);
      if (!decoded || computeProgressHash(decoded) !== env.hash) return null;
      var state = JSON.parse(decoded);
      if (!state || typeof state !== 'object') return null;
      return { trackId: String(env.trackId || trackId), hash: env.hash, savedAt: env.savedAt || '', state: state };
    } catch (_) {
      return null;
    }
  }

  function clearLastSessionTrack() {
    var ss = getSessionStorageRef();
    if (!ss) return;
    try { ss.removeItem(LAST_TRACK_KEY); } catch (_) {}
  }

  function getLastSessionTrack() {
    var ss = getSessionStorageRef();
    if (!ss) return '';
    try { return String(ss.getItem(LAST_TRACK_KEY) || '').trim(); } catch (_) { return ''; }
  }

  function applyRestoredSessionState(stObj, sessionTrackId) {
    if (!stObj || typeof stObj !== 'object') return;
    if (sessionTrackId) _st.sessionTrackId = String(sessionTrackId);
    if (stObj.batch) _st.batch = String(stObj.batch);
    if (Array.isArray(stObj.selectedClassIds)) _st.selectedClassIds = stObj.selectedClassIds.map(String);
    if (stObj.wsMode === 'new' || stObj.wsMode === 'existing') _st.wsMode = stObj.wsMode;
    if (stObj.workspaceId) _st.workspaceId = String(stObj.workspaceId);
    if (stObj.provisionedNewWsId) _st.provisionedNewWsId = String(stObj.provisionedNewWsId);
    if (stObj.newName) _st.newName = String(stObj.newName);
    if (stObj.strategy === 'fix' || stObj.strategy === 'overwrite') _st.strategy = stObj.strategy;
    if (stObj.staffingMode === 'keep' || stObj.staffingMode === 'restaff') _st.staffingMode = stObj.staffingMode;
    if (stObj.saturdayMode) _st.saturdayMode = String(stObj.saturdayMode);
    if (Array.isArray(stObj.accountedClassIds)) _st.accountedClassIds = stObj.accountedClassIds.map(String);
    if (stObj.ftab === 'wl' || stObj.ftab === 'rm') _st.ftab = stObj.ftab;
    if (stObj.metaDrafts && typeof stObj.metaDrafts === 'object') _st.metaDrafts = stObj.metaDrafts;
    if (stObj.staffLinkDrafts && typeof stObj.staffLinkDrafts === 'object') _st.staffLinkDrafts = stObj.staffLinkDrafts;
    if (Number.isFinite(Number(stObj.staffAssignCi))) _st.staffAssignCi = Math.max(0, Number(stObj.staffAssignCi));
    if (stObj.runId) _st.runId = String(stObj.runId);
    if (stObj.runTrackId) _st.runTrackId = String(stObj.runTrackId);
    if (stObj.vo === 1 || stObj.vo === 2) _st.vo = stObj.vo;
    if (Number.isFinite(Number(stObj.ci))) _st.ci = Math.max(0, Number(stObj.ci));
    if (stObj.selections && typeof stObj.selections === 'object') _st.selections = stObj.selections;
    if (stObj.bulkPickMode) _st.bulkPickMode = String(stObj.bulkPickMode);
    if (stObj.s5Saved) _st.s5Saved = Boolean(stObj.s5Saved);
    if (stObj.s5Exported) _st.s5Exported = Boolean(stObj.s5Exported);
    var stepNum = Number(stObj.step || 1);
    if (stepNum >= 1 && stepNum <= 5) _st.step = stepNum;
    if (stObj.viewMode === 'runs' || stObj.viewMode === 'studio') _st.viewMode = stObj.viewMode;
  }

  function readUrlParams() {
    try {
      if (!root.location) return { session: '', runId: '' };
      var sp = new URLSearchParams(root.location.search || '');
      return {
        session: String(sp.get('session') || '').trim(),
        runId: String(sp.get('runId') || '').trim()
      };
    } catch (_) {
      return { session: '', runId: '' };
    }
  }

  function syncRunIdToUrl(runId, sessionTrackId) {
    try {
      if (!root.location || !root.history || typeof root.history.replaceState !== 'function') return;
      var effRun = runId === undefined ? (_st.runTrackId || (_st.run && _st.run.trackId) || _st.runId || '') : String(runId || '');
      var effSess = sessionTrackId === undefined ? (_st.sessionTrackId || '') : String(sessionTrackId || '');
      var sp = new URLSearchParams(root.location.search || '');
      if (effSess) sp.set('session', effSess);
      else sp.delete('session');
      if (effRun) sp.set('runId', effRun);
      else sp.delete('runId');
      var qs = sp.toString();
      root.history.replaceState({}, '', root.location.pathname + (qs ? '?' + qs : '') + (root.location.hash || ''));
    } catch (_) {}
  }

  async function persistSessionDb(forceStatus) {
    if (!hasMeaningfulProgress()) return;
    var snap = buildSessionSnapshot();
    var effStatus = forceStatus || (_st.s5Saved ? 'saved' : 'active');
    if (_st.sessionTrackId) writeSessionStorageLocal(_st.sessionTrackId, snap);
    try {
      var res = await apiReq('POST', '/autogen/sessions', {
        trackId: _st.sessionTrackId || undefined,
        step: Math.max(1, Math.min(5, Math.round(Number(snap.step || 1)))),
        runTrackId: snap.runTrackId || undefined,
        runId: snap.runId && /^[0-9a-f]{24}$/i.test(snap.runId) ? snap.runId : undefined,
        status: effStatus,
        state: snap
      });
      var d = (res && res.data) || null;
      if (d && d.trackId) {
        var prevTrack = _st.sessionTrackId;
        _st.sessionTrackId = String(d.trackId);
        if (d.stateHash) _st.sessionHash = String(d.stateHash);
        writeSessionStorageLocal(_st.sessionTrackId, snap);
        if (prevTrack !== _st.sessionTrackId) {
          syncRunIdToUrl(undefined, _st.sessionTrackId);
          var chipEl = _mountEl && _mountEl.querySelector('.awf-session-chip-lbl');
          if (chipEl) chipEl.textContent = _st.sessionTrackId;
        }
      }
    } catch (_) {}
  }

  function scheduleSessionSave() {
    if (_loadingBoot || !hasMeaningfulProgress()) return;
    var snap = buildSessionSnapshot();
    var sig = JSON.stringify(snap);
    if (sig === _lastSavedSig) return;
    _lastSavedSig = sig;
    if (_st.sessionTrackId) {
      writeSessionStorageLocal(_st.sessionTrackId, snap);
    }
    if (_sessionSaveTimer) clearTimeout(_sessionSaveTimer);
    _sessionSaveTimer = setTimeout(function () {
      _sessionSaveTimer = null;
      persistSessionDb();
    }, 350);
  }

  function resolveWorkingWorkspaceId() {
    if (_st.wsMode === 'existing' && _st.workspaceId) return _st.workspaceId;
    if (_st.provisionedNewWsId && _st.workspaceId === _st.provisionedNewWsId) return _st.provisionedNewWsId;
    return _st.refWorkspaceId || (_st.workspaces[0] && String(_st.workspaces[0]._id || _st.workspaces[0].id)) || _st.workspaceId || '';
  }

  function buildDraftStaffLinksPayload() {
    var selClasses = getSelectedClasses();
    var subjects = getStaffStepSubjects();
    var links = [];
    selClasses.forEach(function (c) {
      var cid = String(c._id || c.id);
      subjects.forEach(function (s) {
        var tid = effectiveStaffLinkTeacher(cid, s.subjectId, s.part);
        if (tid) links.push({ classId: cid, subjectId: s.subjectId, part: s.part, teacherId: tid });
      });
    });
    return links;
  }

  function renderSkeleton(kind) {
    if (kind === 'boot') {
      return '<div class="pg" data-awf-key="skel-boot" aria-busy="true" aria-label="Loading AutoGen Studio">' +
        '<div class="ldb"></div>' +
        '<div class="awf-pg-hd"><div class="awf-pg-hd-left"><div class="sk" style="width:90px;height:12px;margin-bottom:8px"></div><div class="sk" style="width:220px;height:28px"></div></div><div class="sk" style="width:128px;height:42px;border-radius:999px"></div></div>' +
        '<div class="awf-s1-top">' +
          '<div class="cd"><div class="sk" style="width:160px;height:18px;margin-bottom:14px"></div><div class="awf-skel-tiles">' +
            [1,2,3,4,5,6].map(function () { return '<div class="sk" style="width:131px;height:124px;border-radius:18px"></div>'; }).join('') +
          '</div></div>' +
          '<div class="cd"><div class="sk" style="width:180px;height:18px;margin-bottom:14px"></div>' +
            [1,2,3,4].map(function () { return '<div class="awf-skel-row"><div class="sk" style="width:32%;height:14px"></div><div class="sk" style="flex:1;height:34px;border-radius:10px"></div></div>'; }).join('') +
          '</div>' +
        '</div>' +
      '</div>';
    }
    if (kind === 's2') {
      return '<div class="cd" aria-busy="true" aria-label="Loading frozen classes">' +
        '<div class="ldb"></div>' +
        '<div class="sk" style="width:150px;height:16px;margin-bottom:14px"></div>' +
        '<div class="awf-skel-tiles">' +
          [1,2,3,4,5,6].map(function () { return '<div class="sk" style="width:138px;height:96px;border-radius:16px"></div>'; }).join('') +
        '</div>' +
      '</div>';
    }
    if (kind === 'table') {
      return '<div class="cd" aria-busy="true" aria-label="Loading rows">' +
        '<div class="ldb"></div>' +
        [1,2,3,4,5,6].map(function () {
          return '<div class="awf-skel-row"><div class="sk" style="width:68px;height:14px"></div><div class="sk" style="flex:1;height:14px"></div><div class="sk" style="width:74px;height:24px;border-radius:999px"></div><div class="sk" style="width:48px;height:14px"></div></div>';
        }).join('') +
      '</div>';
    }
    if (kind === 'run') {
      return '<div class="pg" data-awf-key="skel-run" aria-busy="true" aria-label="Loading AutoGen run">' +
        '<div class="ldb"></div>' +
        '<div class="cd"><div class="sk" style="width:240px;height:24px;margin-bottom:10px"></div><div class="sk" style="width:100%;height:340px;border-radius:18px"></div></div>' +
      '</div>';
    }
    return '<div class="cd" aria-busy="true" aria-label="Loading history">' +
      '<div class="ldb"></div>' +
      [1,2,3,4].map(function () {
        return '<div class="awf-skel-row"><div class="sk" style="width:64px;height:64px;border-radius:50%"></div><div style="flex:1"><div class="sk" style="width:48%;height:16px;margin-bottom:8px"></div><div class="sk" style="width:32%;height:12px"></div></div><div class="sk" style="width:92px;height:32px;border-radius:999px"></div></div>';
      }).join('') +
    '</div>';
  }

  // ── Data selectors ───────────────────────────────────────────────────────────
  function getUserDeptClasses() {
    var md = getMasterData();
    var all = Array.isArray(md.classes) ? md.classes : [];
    var ws = activeWorkspace();
    if (ws && ws.deptId) {
      var byDept = all.filter(function (c) { return String(c.deptId || '') === String(ws.deptId); });
      if (byDept.length) return byDept;
    }
    if (_st.deptClassIds && _st.deptClassIds.length) {
      var allow = new Set(_st.deptClassIds.map(String));
      var scoped = all.filter(function (c) { return allow.has(String(c._id || c.id)); });
      if (scoped.length) return scoped;
    }
    var u = getCurrentUser();
    if (u && u.deptId) {
      var uScoped = all.filter(function (c) { return String(c.deptId || '') === String(u.deptId); });
      if (uScoped.length) return uScoped;
    }
    return all;
  }

  function isTeacherHod(t) {
    if (!t) return false;
    if (t.isHod === true || t.role === 'hod') return true;
    var desig = String(t.designation || '').toLowerCase();
    if (/\bhod\b|head of\s+(the\s+)?dept|head of\s+(the\s+)?department/.test(desig)) return true;
    var specs = Array.isArray(t.specials) ? t.specials : [];
    return specs.some(function (s) { return s && (s.option === 'isHod' || s.option === 'isHOD') && s.value !== false; });
  }

  function teacherDeptCode(t) {
    if (!t) return '';
    if (t.deptCode) return String(t.deptCode).toUpperCase();
    var md = getMasterData();
    var depts = Array.isArray(md.departments) ? md.departments : [];
    var d = depts.find(function (x) { return String(x._id || x.id) === String(t.deptId || ''); });
    if (d) return String(d.code || d.shortName || d.name || '').toUpperCase();
    return String(t.department || t.deptName || '').slice(0, 8).toUpperCase();
  }

  function getDeptTeachers(priorityDeptId) {
    var md = getMasterData();
    var all = Array.isArray(md.teachers) ? md.teachers.slice() : [];
    var ws = activeWorkspace();
    var u = getCurrentUser();
    var pDeptId = String(priorityDeptId || (ws && ws.deptId) || (u && u.deptId) || '');
    var depts = Array.isArray(md.departments) ? md.departments : [];
    var pDeptDoc = pDeptId ? depts.find(function (x) { return String(x._id || x.id) === pDeptId; }) : null;
    var pCode = pDeptDoc ? String(pDeptDoc.code || pDeptDoc.shortName || '').toUpperCase() : 'CSE';

    return all.sort(function (a, b) {
      var aCode = teacherDeptCode(a);
      var bCode = teacherDeptCode(b);
      var aInDept = (pDeptId && String(a.deptId || '') === pDeptId) || (!pDeptId && aCode === 'CSE') || (pCode && aCode === pCode);
      var bInDept = (pDeptId && String(b.deptId || '') === pDeptId) || (!pDeptId && bCode === 'CSE') || (pCode && bCode === pCode);
      if (aInDept !== bInDept) return aInDept ? -1 : 1;
      if (!aInDept && aCode !== bCode) return aCode.localeCompare(bCode);
      var aHod = isTeacherHod(a);
      var bHod = isTeacherHod(b);
      if (aHod !== bHod) return aHod ? 1 : -1;
      return String(a.fullName || a.name || '').localeCompare(String(b.fullName || b.name || ''));
    });
  }

  function getTheoryRooms() {
    var md = getMasterData();
    var all = Array.isArray(md.rooms) ? md.rooms : [];
    var ws = activeWorkspace();
    var u = getCurrentUser();
    var deptId = (ws && ws.deptId) || (u && u.deptId) || '';
    return all.filter(function (r) {
      if (!r) return false;
      if (String(r.type || '').toLowerCase() === 'lab') return false;
      if (!deptId) return true;
      return !r.deptId || String(r.deptId) === String(deptId) || r.shared || r.type === 'Shared';
    }).sort(function (a, b) {
      return String(a.hallNo || a.name || '').localeCompare(String(b.hallNo || b.name || ''), undefined, { numeric: true });
    });
  }

  function getAvailableBatches() {
    var classes = getUserDeptClasses();
    var seen = {};
    var out = [];
    classes.forEach(function (c) {
      var raw = normalizeBatch(c.batch) || 'General';
      if (!seen[raw]) {
        seen[raw] = true;
        out.push(raw);
      }
    });
    out.sort(function (a, b) { return b.localeCompare(a, undefined, { numeric: true }); });
    return out;
  }

  function getBatchClasses(batchVal) {
    var target = normalizeBatch(batchVal);
    return getUserDeptClasses().filter(function (c) {
      return (normalizeBatch(c.batch) || 'General') === target;
    }).sort(function (a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
    });
  }

  function getSelectedClasses() {
    var md = getMasterData();
    var byId = {};
    (md.classes || []).forEach(function (c) { byId[String(c._id || c.id)] = c; });
    return _st.selectedClassIds.map(function (id) { return byId[String(id)]; }).filter(Boolean);
  }

  function activeWorkspace() {
    if (!_st.workspaceId) return null;
    return (_st.workspaces || []).find(function (w) { return String(w._id || w.id) === String(_st.workspaceId); }) || null;
  }

  function suggestedWorkspaceName() {
    var md = getMasterData();
    var first = getSelectedClasses()[0] || getUserDeptClasses()[0];
    var dept = first ? deptCodeForClass(first) : ((md.departments && md.departments[0] && (md.departments[0].code || md.departments[0].shortName)) || 'DEPT');
    var now = new Date();
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return dept + ' · AutoGen · ' + now.getDate() + ' ' + months[now.getMonth()];
  }

  function getEffectiveMeta(cls) {
    var cid = String(cls._id || cls.id);
    var staged = _st.pendingClassMetaMap[cid] || null;
    var local = _st.metaDrafts[cid] || null;
    var advId = (local && local.hasAdvisor) ? local.advisorTeacherId
      : (staged && staged.hasAdvisorChange ? staged.advisorTeacherId : (cls.advisorTeacherId ? String(cls.advisorTeacherId) : ''));
    var secId = (local && local.hasSecondary) ? local.secondaryAdvisorTeacherId
      : (staged && staged.hasSecondaryAdvisorChange ? staged.secondaryAdvisorTeacherId : (cls.secondaryAdvisorTeacherId ? String(cls.secondaryAdvisorTeacherId) : ''));
    var roomId = (local && local.hasRoom) ? local.roomId
      : (staged && staged.hasRoomChange ? staged.roomId : (cls.roomId ? String(cls.roomId) : ''));
    return {
      advisorTeacherId: advId || '',
      secondaryAdvisorTeacherId: secId || '',
      roomId: roomId || '',
      isStaged: Boolean((staged && (staged.hasAdvisorChange || staged.hasSecondaryAdvisorChange || staged.hasRoomChange)) || local)
    };
  }

  function periodLimitPerDay() {
    return 9;
  }

  function activeWorkingDays() {
    return _st.saturdayMode === 'Mode 2'
      ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  }

  function timingHeadersForClass(cls) {
    var fallback = [
      { p: 1, t: 'P1', s: '08:30' }, { p: 2, t: 'P2', s: '09:15' }, { p: 3, t: 'P3', s: '10:00' },
      { brk: true, t: '', s: 'BREAK' },
      { p: 4, t: 'P4', s: '11:00' }, { p: 5, t: 'P5', s: '11:45' }, { p: 6, t: 'P6', s: '12:30' },
      { brk: true, t: '', s: 'LUNCH' },
      { p: 7, t: 'P7', s: '14:00' }, { p: 8, t: 'P8', s: '14:45' },
      { brk: true, t: '', s: 'TEA' },
      { p: 9, t: 'P9', s: '15:45' }
    ];
    try {
      if (root.TTTime && typeof root.TTTime.timingSetForYear === 'function' && cls) {
        var ts = root.TTTime.timingSetForYear(cls.year);
        if (ts && Array.isArray(ts.periods) && ts.periods.length) {
          var out = [];
          ts.periods.forEach(function (pr, idx) {
            var pNum = Number(pr.period || pr.p || (idx + 1));
            out.push({ p: pNum, t: 'P' + pNum, s: String(pr.start || pr.from || '').slice(0, 5) });
            if (pNum === 3) out.push({ brk: true, t: '', s: 'BREAK' });
            if (pNum === 6) out.push({ brk: true, t: '', s: 'LUNCH' });
            if (pNum === 8 && ts.periods.length >= 9) out.push({ brk: true, t: '', s: 'TEA' });
          });
          return { headers: out, label: ts.label || ts.name || 'Timing Set 1' };
        }
      }
    } catch (_) {}
    return { headers: fallback, label: 'Timing Set 1' };
  }

  // ── Timers cleanup ───────────────────────────────────────────────────────────
  function stopPolling() {
    if (_pollTimer) {
      clearTimeout(_pollTimer);
      _pollTimer = null;
    }
    if (_loomTickTimer) {
      clearInterval(_loomTickTimer);
      _loomTickTimer = null;
    }
  }

  function ensureLoomTick() {
    if (_loomTickTimer || typeof setInterval !== 'function') return;
    _loomTickTimer = setInterval(function () {
      if (!_mountEl || _st.step !== 4 || _st.viewMode !== 'studio' || !_st.run || isTerminalStatus(_st.run.status)) {
        if (_loomTickTimer) {
          clearInterval(_loomTickTimer);
          _loomTickTimer = null;
        }
        return;
      }
      var el = _mountEl.querySelector('.awf-loom-elapsed');
      if (el) el.textContent = formatDuration(_st.run);
      var dockEl = _mountEl.querySelector('.awf-dock-elapsed');
      if (dockEl) dockEl.textContent = formatDuration(_st.run);
    }, 1000);
  }

  function clearStep5Timers() {
    while (_step5Timers.length) {
      clearTimeout(_step5Timers.pop());
    }
  }

  function schedulePoll(runId) {
    if (_pollTimer) {
      clearTimeout(_pollTimer);
      _pollTimer = null;
    }
    if (!runId || !_mountEl) return;
    ensureLoomTick();
    _pollTimer = setTimeout(function () { pollRunOnce(runId); }, 850);
  }

  // ── Bootstrap & Data Loaders ─────────────────────────────────────────────────
  async function bootstrapData(initialRunId, initialSessionId, skipAutoRestore) {
    _loadingBoot = true;
    var urlP = readUrlParams();
    var targetSessionTrack = skipAutoRestore ? '' : String(initialSessionId || urlP.session || '').trim();
    var targetRunParam = skipAutoRestore ? '' : String(initialRunId || urlP.runId || '').trim();
    if (!skipAutoRestore && !targetSessionTrack && !targetRunParam) {
      targetSessionTrack = getLastSessionTrack();
    }

    // Fast path: restore verified hashed sessionStorage snapshot immediately so refresh feels instant
    var localRestored = null;
    if (targetSessionTrack) {
      localRestored = readSessionStorageLocal(targetSessionTrack);
      if (localRestored) {
        applyRestoredSessionState(localRestored.state, localRestored.trackId);
      }
    } else if (targetRunParam) {
      localRestored = readSessionStorageLocal(targetRunParam);
      if (localRestored) {
        applyRestoredSessionState(localRestored.state, localRestored.trackId);
      }
    }

    renderAndBind();
    try {
      var results = await Promise.allSettled([
        apiReq('GET', '/autogen/conditions'),
        apiReq('GET', '/timetable/workspaces'),
        apiReq('GET', '/autogen/runs?limit=50')
      ]);

      if (results[0].status === 'fulfilled' && results[0].value && results[0].value.data) {
        _st.conditionsCatalog = results[0].value.data;
        if (Array.isArray(results[0].value.data.selectable)) {
          _st.selectedConditions = results[0].value.data.selectable
            .filter(function (r) { return r.defaultOn !== false && r.rulebookEnabled !== false; })
            .map(function (r) { return r.id; });
        }
      }
      if (results[1].status === 'fulfilled' && results[1].value) {
        var wsList = (results[1].value.data && results[1].value.data.workspaces) || results[1].value.workspaces || results[1].value.data || [];
        _st.workspaces = Array.isArray(wsList) ? wsList.filter(function (w) { return w && !w.isAutogenOnly && w.status !== 'archived'; }) : [];
        if (_st.workspaces.length) {
          var defWs = _st.workspaces.find(function (w) { return w.isDefault; }) || _st.workspaces[0];
          _st.refWorkspaceId = String(defWs._id || defWs.id);
          if (!_st.workspaceId && _st.wsMode === 'existing') {
            _st.workspaceId = _st.refWorkspaceId;
          }
        }
      }
      if (results[2].status === 'fulfilled' && results[2].value) {
        var runList = results[2].value.data || [];
        _st.historyRuns = Array.isArray(runList) ? runList : [];
      }

      // Hydrate normal DB progress for this trackId (authoritative fallback if sessionStorage cleared/stale)
      var lookupId = targetSessionTrack || targetRunParam;
      if (lookupId) {
        try {
          var sRes = await apiReq('GET', '/autogen/sessions/' + encodeURIComponent(lookupId));
          var dbSess = (sRes && sRes.data) || null;
          if (dbSess && dbSess.state) {
            applyRestoredSessionState(dbSess.state, dbSess.trackId);
            if (dbSess.runTrackId) _st.runTrackId = String(dbSess.runTrackId);
            if (dbSess.runId && !_st.runId) _st.runId = String(dbSess.runId);
            writeSessionStorageLocal(dbSess.trackId, buildSessionSnapshot());
          }
        } catch (_) {}
      }

      var batches = getAvailableBatches();
      if (_st.selectedClassIds.length) {
        var preSel = getSelectedClasses()[0];
        if (preSel) {
          var preBatch = normalizeBatch(preSel.batch) || 'General';
          if (!_st.batch && batches.indexOf(preBatch) > -1) _st.batch = preBatch;
        } else {
          _st.selectedClassIds = [];
        }
      }
      if (!_st.batch && batches.length) {
        _st.batch = batches[0];
      }
      if (_st.batch) {
        var bCls = getBatchClasses(_st.batch);
        var bSet = new Set(bCls.map(function (c) { return String(c._id || c.id); }));
        _st.selectedClassIds = _st.selectedClassIds.filter(function (id) { return bSet.has(String(id)); });
      }
      if (!_st.newName) _st.newName = suggestedWorkspaceName();

      if (_st.wsMode === 'existing' && _st.workspaceId) {
        await loadPendingClassMeta(_st.workspaceId);
      }

      var openTargetRun = targetRunParam || _st.runTrackId || _st.runId || '';
      if (openTargetRun && (_st.step >= 4 || targetRunParam)) {
        var targetStepAfterOpen = (_st.step === 5) ? 5 : 4;
        await openRun(openTargetRun, { preserveSelections: true, targetStep: targetStepAfterOpen });
      } else if (_st.step >= 2 && _st.step < 4 && _st.selectedClassIds.length > 0) {
        runVerifyMatrices();
      }
      if (_st.sessionTrackId || openTargetRun) {
        syncRunIdToUrl(_st.runTrackId || (_st.run && _st.run.trackId) || _st.runId || '', _st.sessionTrackId || '');
      }
      _lastSavedSig = JSON.stringify(buildSessionSnapshot());
    } catch (err) {
      showMsg(err.message || 'Could not load AutoGen data', 'error');
    } finally {
      _loadingBoot = false;
      renderAndBind();
    }
  }

  async function loadPendingClassMeta(workspaceId) {
    if (!workspaceId) return;
    try {
      var res = await apiReq('GET', '/autogen/class-meta?workspaceId=' + encodeURIComponent(workspaceId));
      var map = {};
      var list = (res && res.data && Array.isArray(res.data.pendingClassMeta)) ? res.data.pendingClassMeta : [];
      list.forEach(function (pm) { map[String(pm.classId)] = pm; });
      _st.pendingClassMetaMap = map;
    } catch (_) {}
  }

  async function loadHistoryRuns() {
    _st.historyLoading = true;
    renderAndBind();
    try {
      var res = await apiReq('GET', '/autogen/runs?limit=50');
      _st.historyRuns = (res && Array.isArray(res.data)) ? res.data : [];
      _st.historyError = '';
    } catch (err) {
      _st.historyError = err.message || 'Could not load run history.';
    } finally {
      _st.historyLoading = false;
      renderAndBind();
    }
  }

  async function ensureWorkspaceProvisioned() {
    if (_st.wsMode === 'existing' && _st.workspaceId) {
      return _st.workspaceId;
    }
    if (_st.provisionedNewWsId && _st.wsMode === 'new' && _st.workspaceId === _st.provisionedNewWsId) {
      return _st.workspaceId;
    }
    var name = String(_st.newName || '').trim() || suggestedWorkspaceName();
    var targetCls = getSelectedClasses();
    var first = targetCls[0];
    // Backend requires consecutive academic years in YYYY-YYYY format (not 4-year batch range like 2025-2029)
    var existingAcad = ((_st.workspaces || []).find(function (w) { return w && /^\d{4}-\d{4}$/.test(String(w.academicYear || '')); }) || {}).academicYear || '';
    var acadParts = String(existingAcad).match(/^(\d{4})-(\d{4})$/);
    var validAcademicYear = (acadParts && Number(acadParts[2]) === Number(acadParts[1]) + 1)
      ? existingAcad
      : (new Date().getFullYear() + '-' + (new Date().getFullYear() + 1));
    var res = await apiReq('POST', '/timetable/workspaces', {
      name: name,
      academicYear: validAcademicYear,
      classIds: targetCls.map(function (c) { return String(c._id || c.id); }),
      forkFrom: { kind: 'production' }
    });
    var ws = (res && res.data && (res.data.workspace || res.data)) || res.workspace || null;
    if (!ws || !ws._id) {
      // Fallback to default dept workspace if workspace creation returns existing conflict
      var defWs = (_st.workspaces || []).find(function (w) { return w.isDefault; }) || _st.workspaces[0];
      if (defWs && defWs._id) {
        _st.workspaceId = String(defWs._id);
        return _st.workspaceId;
      }
      throw new Error('Could not create saving workspace.');
    }
    _st.workspaces.unshift(ws);
    _st.workspaceId = String(ws._id);
    _st.provisionedNewWsId = String(ws._id);
    if (first && !_st.batch) _st.batch = normalizeBatch(first.batch);
    // Flush any local staged class-meta drafts into the newly created workspace
    await flushLocalMetaDrafts();
    return _st.workspaceId;
  }

  async function flushLocalMetaDrafts() {
    var cids = Object.keys(_st.metaDrafts || {});
    if (!cids.length || !_st.workspaceId) return;
    var updates = cids.map(function (cid) {
      var d = _st.metaDrafts[cid];
      var payload = { classId: cid };
      if (d.hasAdvisor) payload.advisorTeacherId = d.advisorTeacherId || null;
      if (d.hasSecondary) payload.secondaryAdvisorTeacherId = d.secondaryAdvisorTeacherId || null;
      if (d.hasRoom) payload.roomId = d.roomId || null;
      return payload;
    });
    var res = await apiReq('POST', '/autogen/class-meta', {
      workspaceId: _st.workspaceId,
      updates: updates
    });
    var map = {};
    ((res && res.data && res.data.pendingClassMeta) || []).forEach(function (pm) { map[String(pm.classId)] = pm; });
    _st.pendingClassMetaMap = map;
    _st.metaDrafts = {};
    _st.metaStatusNote = 'Staged in workspace · takes effect on Production deploy';
  }

  async function stageClassMetaField(classId, field, value) {
    var cid = String(classId);
    var cur = _st.metaDrafts[cid] || {};
    if (field === 'advisorTeacherId') { cur.hasAdvisor = true; cur.advisorTeacherId = value || null; }
    if (field === 'secondaryAdvisorTeacherId') { cur.hasSecondary = true; cur.secondaryAdvisorTeacherId = value || null; }
    if (field === 'roomId') { cur.hasRoom = true; cur.roomId = value || null; }
    _st.metaDrafts[cid] = cur;
    _st.metaError = '';

    // Only persist immediately if user picked an existing workspace (new workspaces are created ONLY at Step 5 Save!)
    var canPersistNow = Boolean(_st.wsMode === 'existing' && _st.workspaceId) || Boolean(_st.provisionedNewWsId && _st.workspaceId === _st.provisionedNewWsId);
    if (!canPersistNow) {
      _st.metaStatusNote = 'Saved in session · applied when workspace is created at Step 5';
      renderAndBind();
      return;
    }

    _st.metaSaving = true;
    renderAndBind();
    try {
      var updateObj = { classId: cid };
      updateObj[field] = value || null;
      var res = await apiReq('POST', '/autogen/class-meta', {
        workspaceId: _st.workspaceId,
        updates: [updateObj]
      });
      var map = {};
      ((res && res.data && res.data.pendingClassMeta) || []).forEach(function (pm) { map[String(pm.classId)] = pm; });
      _st.pendingClassMetaMap = map;
      delete _st.metaDrafts[cid];
      _st.metaStatusNote = 'Saved in workspace · takes effect globally on Production deploy';
      showMsg('Staged in workspace (effective on Production deploy)', 'success');
    } catch (err) {
      _st.metaError = err.message || 'Could not stage advisor/hall update.';
      showMsg(_st.metaError, 'error');
    } finally {
      _st.metaSaving = false;
      renderAndBind();
    }
  }

  async function runVerifyMatrices() {
    var wsId = resolveWorkingWorkspaceId();
    if (!wsId) return;
    var seq = ++_verifySeq;
    _st.verifyLoading = true;
    _st.verifyError = '';
    renderAndBind();
    try {
      var body = {
        workspaceId: wsId,
        scope: _st.selectedClassIds.length === 1 ? 'single_class' : 'batch',
        targetClassIds: _st.selectedClassIds.slice(),
        saturdayMode: _st.saturdayMode,
        conditions: _st.selectedConditions.slice()
      };
      if (Array.isArray(_st.accountedClassIds)) {
        body.accountedClassIds = _st.accountedClassIds.slice();
      }
      var res = await apiReq('POST', '/autogen/verify-matrices', body);
      if (seq !== _verifySeq) return;
      _st.verifyData = (res && res.data) || null;
      if (_st.verifyData && Array.isArray(_st.verifyData.accountedClassIds) && _st.accountedClassIds === null) {
        _st.accountedClassIds = _st.verifyData.accountedClassIds.slice();
      }
    } catch (err) {
      if (seq !== _verifySeq) return;
      _st.verifyError = err.message || 'Could not verify frozen classes.';
    } finally {
      if (seq === _verifySeq) {
        _st.verifyLoading = false;
        renderAndBind();
      }
    }
  }

  async function startAutoGenRun(overrideOpts) {
    if (_st.runStarting) return { ok: false, error: 'A run is already starting.' };
    _st.runStarting = true;
    _st.runError = '';
    renderAndBind();
    try {
      var opts = overrideOpts || {};
      var effClassIds = (Array.isArray(opts.targetClassIds) && opts.targetClassIds.length)
        ? opts.targetClassIds.map(String)
        : (_st.selectedClassIds.length
            ? _st.selectedClassIds.slice()
            : ((_st.run && Array.isArray(_st.run.classResults))
                ? _st.run.classResults.map(function (cr) { return String(cr.classId); }).filter(Boolean)
                : []));
      if (!effClassIds.length) {
        throw new Error('Select at least one class before running AutoGen.');
      }
      var wsId = String(opts.workspaceId || resolveWorkingWorkspaceId() || (_st.run && _st.run.workspaceId) || '');
      if (!wsId) throw new Error('No reference workspace found for this department.');
      _st.selectedClassIds = effClassIds.slice();
      var effStrategy = opts.strategy === 'fix' ? 'fix' : (_st.strategy === 'fix' ? 'fix' : 'overwrite');
      var effStaffing = opts.staffingMode === 'restaff' ? 'restaff' : (_st.staffingMode === 'restaff' ? 'restaff' : 'keep');
      var isDeferredNew = Boolean(!opts.isRepair && _st.wsMode === 'new' && !_st.provisionedNewWsId);
      var draftStaffLinks = isDeferredNew && effStaffing === 'keep' ? buildDraftStaffLinksPayload() : [];
      var res = await apiReq('POST', '/autogen/runs', {
        workspaceId: wsId,
        scope: effClassIds.length === 1 ? 'single_class' : 'batch',
        targetClassId: effClassIds.length === 1 ? effClassIds[0] : null,
        targetClassIds: effClassIds,
        referenceClassIds: Array.isArray(_st.accountedClassIds) ? _st.accountedClassIds.slice() : undefined,
        verifyMatrices: false,
        strategy: effStrategy,
        staffingMode: effStaffing,
        saturdayMode: (_st.run && _st.run.saturdayMode && opts.isRepair) ? _st.run.saturdayMode : _st.saturdayMode,
        timeBudget: 'auto', // Backend keeps 5-minute default safety cap
        conditions: _st.selectedConditions.slice(),
        subjectSetConfirmed: true,
        ...(draftStaffLinks.length ? { draftStaffLinks: draftStaffLinks } : {})
      });
      var d = (res && res.data) || {};
      _st.runId = String(d.runId || '');
      _st.runTrackId = String(d.trackId || '');
      _st.run = {
        _id: _st.runId,
        trackId: _st.runTrackId,
        workspaceId: wsId,
        status: d.status || 'queued',
        startedAt: d.startedAt || new Date().toISOString(),
        telemetry: { phase: 'queued', totalPlaced: 0, totalTarget: 45, message: opts.isRepair ? 'Repair run queued' : 'Queued' },
        classResults: []
      };
      _st.vo = 1;
      _st.ci = 0;
      _st.selections = {};
      _st.bulkPickMode = 'best';
      _st.s5Saved = false;
      _st.s5Exported = false;
      _st.s5Phase = 'idle';
      _st.step = 4;
      syncRunIdToUrl(_st.runTrackId || _st.runId, _st.sessionTrackId);
      persistSessionDb('active');
      renderAndBind();
      if (_st.runId) schedulePoll(_st.runId);
      return { ok: true };
    } catch (err) {
      var errMsg = (err && err.message) || 'Could not start AutoGen run.';
      _st.runError = errMsg;
      showMsg(errMsg, 'error');
      return { ok: false, error: errMsg };
    } finally {
      _st.runStarting = false;
      renderAndBind();
    }
  }

  async function pollRunOnce(runId) {
    if (!runId || String(_st.runId) !== String(runId)) return;
    try {
      var res = await apiReq('GET', '/autogen/runs/' + encodeURIComponent(runId));
      var run = (res && res.data) || null;
      if (!run) return;
      _st.run = run;
      if (isTerminalStatus(run.status)) {
        stopPolling();
        seedDefaultSelectionsFromRun(run);
        var firstCr = (run.classResults || [])[0];
        if (firstCr) _st.vo = Number(_st.selections[String(firstCr.classId)] || pickBestOptionForClass(firstCr));
        loadHistoryRunsQuietly();
      } else {
        schedulePoll(runId);
      }
      if (_st.step === 4 && _st.viewMode === 'studio') renderAndBind();
    } catch (_) {
      schedulePoll(runId);
    }
  }

  async function loadHistoryRunsQuietly() {
    try {
      var res = await apiReq('GET', '/autogen/runs?limit=50');
      if (res && Array.isArray(res.data)) _st.historyRuns = res.data;
    } catch (_) {}
  }

  async function stopActiveRun() {
    if (!_st.runId || _st.stopPending) return;
    _st.stopPending = true;
    renderAndBind();
    try {
      await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/stop', {});
      showMsg('Stopping run and preserving best option…', 'info');
    } catch (err) {
      showMsg(err.message || 'Could not stop run', 'error');
    } finally {
      _st.stopPending = false;
      renderAndBind();
    }
  }

  async function openRun(runId, opts) {
    if (!runId) return;
    stopPolling();
    clearStep5Timers();
    var preserveSel = Boolean(opts && opts.preserveSelections && _st.selections && Object.keys(_st.selections).length > 0);
    var tgtStep = (opts && opts.targetStep) ? Number(opts.targetStep) : 4;
    _st.viewMode = 'studio';
    _st.runId = String(runId);
    _st.step = tgtStep;
    if (!preserveSel) {
      _st.vo = 1;
      _st.ci = 0;
      _st.s5Saved = false;
      _st.s5Exported = false;
    }
    renderAndBind();
    try {
      var res = await apiReq('GET', '/autogen/runs/' + encodeURIComponent(runId));
      var run = (res && res.data) || null;
      if (run) {
        _st.run = run;
        _st.runId = String(run._id || runId);
        _st.runTrackId = String(run.trackId || _st.runTrackId || '');
        if (run.workspaceId && _st.wsMode === 'existing') _st.workspaceId = String(run.workspaceId);
        syncRunIdToUrl(_st.runTrackId || _st.runId, _st.sessionTrackId);
        if (!preserveSel) {
          _st.selections = {};
          _st.bulkPickMode = 'best';
        }
        seedDefaultSelectionsFromRun(run);
        var firstOpenCr = (run.classResults || [])[0];
        if (!preserveSel && firstOpenCr) _st.vo = Number(_st.selections[String(firstOpenCr.classId)] || pickBestOptionForClass(firstOpenCr));
        if (!isTerminalStatus(run.status)) {
          _st.step = 4;
          schedulePoll(_st.runId);
        } else if (tgtStep === 5 && !_st.s5Saved) {
          startStep5Tests();
        }
      }
    } catch (err) {
      showMsg(err.message || 'Could not open run', 'error');
    }
    renderAndBind();
  }

  // ── Step 5: Real 2-Pass Auto Tests + Auto-fix + 1s Hold ──────────────────────
  function buildDefaultTests() {
    return [
      { id: 'teacher', n: 'Teacher clash', d: 'No teacher in two sessions at one time', st: 'w' },
      { id: 'hall', n: 'Hall clash', d: 'No hall holds two sessions at once', st: 'w' },
      { id: 'count', n: 'Period count', d: 'Every subject within its minimum and maximum', st: 'w' },
      { id: 'workload', n: 'Workload limits', d: 'Total load, daily caps, lunch window', st: 'w' },
      { id: 'doubles', n: 'Doubles and labs', d: 'Doubles and 3-period labs placed correctly', st: 'w' },
      { id: 'staffing', n: 'Staffing', d: 'One teacher per subject', st: 'w' }
    ];
  }

  function currentSelectionPayload() {
    var results = (_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : [];
    return results.map(function (cr) {
      var cid = String(cr.classId);
      return { classId: cid, option: Number(_st.selections[cid] || pickBestOptionForClass(cr)) };
    });
  }

  function applyValidationToTests(val, isPass2, autoFixedIds) {
    var mixed = (val && Array.isArray(val.mixedClashes)) ? val.mixedClashes : [];
    var ext = (val && Array.isArray(val.externalClashes)) ? val.externalClashes : [];
    var wsClashes = (val && Array.isArray(val.workspaceClashes)) ? val.workspaceClashes : [];
    var allClashes = mixed.concat(ext);
    var teacherCnt = allClashes.filter(function (c) { return c.type === 'teacher' || c.ruleId === 'STF-4'; }).length;
    var hallCnt = allClashes.filter(function (c) { return c.type === 'room' || c.type === 'hall' || c.ruleId === 'HALL-2'; }).length;
    var countCnt = wsClashes.filter(function (c) { return /quota|count|min|max|PER-1/i.test(String(c.ruleId || '') + ' ' + String(c.message || '')); }).length;
    var wlCnt = wsClashes.filter(function (c) { return /workload|load|cap|lunch|STF-5|STF-8|TIM-3/i.test(String(c.ruleId || '') + ' ' + String(c.message || '')); }).length;
    var dblCnt = wsClashes.filter(function (c) { return /double|lab|PER-2|PER-4/i.test(String(c.ruleId || '') + ' ' + String(c.message || '')); }).length;
    var stfCnt = wsClashes.filter(function (c) { return /STF-2|assign|staff/i.test(String(c.ruleId || '') + ' ' + String(c.message || '')); }).length;

    var tests = buildDefaultTests();
    var map = {
      teacher: { cnt: teacherCnt, msg: teacherCnt ? (teacherCnt + ' teacher clash' + (teacherCnt > 1 ? 'es' : '') + ' detected') : '' },
      hall: { cnt: hallCnt, msg: hallCnt ? (hallCnt + ' hall clash' + (hallCnt > 1 ? 'es' : '') + ' detected') : '' },
      count: { cnt: countCnt, msg: countCnt ? (countCnt + ' period-count issue' + (countCnt > 1 ? 's' : '')) : '' },
      workload: { cnt: wlCnt, msg: wlCnt ? (wlCnt + ' workload issue' + (wlCnt > 1 ? 's' : '')) : '' },
      doubles: { cnt: dblCnt, msg: dblCnt ? (dblCnt + ' double/lab issue' + (dblCnt > 1 ? 's' : '')) : '' },
      staffing: { cnt: stfCnt, msg: stfCnt ? (stfCnt + ' staffing issue' + (stfCnt > 1 ? 's' : '')) : '' }
    };
    tests.forEach(function (t) {
      var info = map[t.id];
      if (info && info.cnt > 0) {
        t.st = 'f';
        t.d = info.msg;
      } else if (!isPass2 && autoFixedIds && autoFixedIds[t.id]) {
        t.st = 'x';
        t.d = 'Fixed automatically';
      } else {
        t.st = 'p';
      }
    });
    return tests;
  }

  function countOpenClashes(val) {
    if (!val) return 0;
    return ((val.mixedClashes && val.mixedClashes.length) || 0) +
      ((val.externalClashes && val.externalClashes.length) || 0);
  }

  async function startStep5Tests() {
    clearStep5Timers();
    _st.s5Error = '';
    _st.s5Saved = false;
    _st.s5Exported = false;
    _st.s5ClashFixed = false;
    _st.s5Tests = buildDefaultTests();
    _st.s5Phase = 'pass1';
    _st.s5ActiveIdx = 0;
    renderAndBind();

    var selPayload = currentSelectionPayload();
    if (!_st.runId || !selPayload.length) {
      _st.s5Phase = 'done';
      _st.s5Tests.forEach(function (t) { t.st = 'p'; });
      renderAndBind();
      return;
    }

    var delay = isReducedMotion() ? 20 : 280;
    var val1 = null;
    try {
      var res1 = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/validate-selection', {
        selections: selPayload
      });
      val1 = (res1 && res1.data) || res1 || null;
      _st.s5Validation = val1;
    } catch (err) {
      _st.s5Error = err.message || 'Validation failed.';
    }

    // Animate Pass 1 rows
    var pass1Targets = applyValidationToTests(val1, false, {});
    for (var i = 0; i < pass1Targets.length; i++) {
      await new Promise(function (resolve) {
        var t = setTimeout(resolve, delay);
        _step5Timers.push(t);
      });
      _st.s5ActiveIdx = i;
      _st.s5Tests[i] = pass1Targets[i];
      renderAndBind();
    }

    var hadClashes = countOpenClashes(val1) > 0;
    if (hadClashes) {
      _st.s5Phase = 'autofix';
      renderAndBind();
      var autofixStart = Date.now();
      try {
        await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/resolve-clashes', {
          selections: selPayload,
          previewOnly: false
        });
        var minAutofixMs = isReducedMotion() ? 20 : 750;
        var remAutofixMs = minAutofixMs - (Date.now() - autofixStart);
        if (remAutofixMs > 0) {
          await new Promise(function (resolve) {
            var t = setTimeout(resolve, remAutofixMs);
            _step5Timers.push(t);
          });
        }
        _st.s5ClashFixed = true;
        _st.s5Tests.forEach(function (t) {
          if (t.st === 'f') { t.st = 'x'; t.d = 'Fixed automatically'; }
        });
        renderAndBind();
      } catch (_) {
        // Keep failed rows intact if auto-fix couldn't resolve
      }
    }

    // Hold for 1 second before Pass 2
    _st.s5Phase = 'hold';
    renderAndBind();
    await new Promise(function (resolve) {
      var t = setTimeout(resolve, isReducedMotion() ? 50 : 950);
      _step5Timers.push(t);
    });

    // Pass 2 real re-validation
    _st.s5Phase = 'pass2';
    _st.s5ActiveIdx = 0;
    renderAndBind();
    var val2 = val1;
    try {
      var res2 = await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/validate-selection', {
        selections: selPayload
      });
      val2 = (res2 && res2.data) || res2 || val1;
      _st.s5Validation = val2;
    } catch (_) {}

    var pass2Targets = applyValidationToTests(val2, true, {});
    for (var j = 0; j < pass2Targets.length; j++) {
      _st.s5ActiveIdx = j;
      _st.s5Tests[j] = pass2Targets[j];
      renderAndBind();
      await new Promise(function (resolve) {
        var t = setTimeout(resolve, isReducedMotion() ? 10 : 180);
        _step5Timers.push(t);
      });
    }

    _st.s5Phase = 'done';
    _st.s5ActiveIdx = 6;
    renderAndBind();
  }

  async function saveToWorkspace() {
    if (!_st.runId || _st.s5Applying || _st.s5Saved) return;
    _st.s5Applying = true;
    _st.s5Error = '';
    renderAndBind();
    try {
      // Create new workspace ONLY at this final Step 5 Save (never at Step 1 Select Classes!)
      var targetWsId = '';
      if (_st.wsMode === 'new' && !_st.provisionedNewWsId) {
        targetWsId = await ensureWorkspaceProvisioned();
        await saveDraftStaffLinks(true);
      } else {
        targetWsId = _st.workspaceId || _st.provisionedNewWsId || '';
      }
      var allowClashes = countOpenClashes(_st.s5Validation) > 0;
      await apiReq('POST', '/autogen/runs/' + encodeURIComponent(_st.runId) + '/apply', {
        selections: currentSelectionPayload(),
        confirmMixedClashes: allowClashes,
        ...(targetWsId ? { targetWorkspaceId: targetWsId } : {})
      });
      _st.s5Saved = true;
      persistSessionDb('saved');
      showMsg('Saved generated timetable to workspace.', 'success');
      loadHistoryRunsQuietly();
    } catch (err) {
      _st.s5Error = err.message || 'Could not save to workspace.';
      showMsg(_st.s5Error, 'error');
    } finally {
      _st.s5Applying = false;
      renderAndBind();
    }
  }

  async function repairWithAutoGen() {
    if (_st.s5Repairing || _st.runStarting) return;
    _st.s5Repairing = true;
    _st.s5RepairError = '';
    _st.strategy = 'fix';
    if (_st.provisionedNewWsId) _st.wsMode = 'existing';
    renderAndBind();
    try {
      var repairWsId = String((_st.run && _st.run.workspaceId) || resolveWorkingWorkspaceId() || '');
      var repairClassIds = (_st.run && Array.isArray(_st.run.classResults) && _st.run.classResults.length)
        ? _st.run.classResults.map(function (cr) { return String(cr.classId); }).filter(Boolean)
        : _st.selectedClassIds.slice();
      var res = await startAutoGenRun({
        workspaceId: repairWsId,
        targetClassIds: repairClassIds,
        strategy: 'fix',
        staffingMode: (_st.run && _st.run.staffingMode) || _st.staffingMode || 'keep',
        isRepair: true
      });
      if (res && res.ok) {
        _st.s5RepairUsed = true;
        _st.s5RepairError = '';
        showMsg('Repair run started in AutoGen.', 'success');
      } else {
        _st.s5RepairError = (res && res.error) || 'Could not start repair run. Try again.';
      }
    } finally {
      _st.s5Repairing = false;
      renderAndBind();
    }
  }

  // ── Direct Sharable Copy .xlsx download (reuses normal TimetableExport) ─────
  function _addMinutesHHMM(hhmm, mins) {
    var m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return '';
    var total = parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + mins;
    var hh = Math.floor(total / 60) % 24;
    var mm = total % 60;
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }

  function _timingForSharableExport(cr) {
    var headerInfo = timingHeadersForClass(cr);
    var cols = Array.isArray(headerInfo.headers) ? headerInfo.headers : [];
    var periods = [];
    var breaksAfter = [];
    var lunch = false;
    var lastPeriodNo = 0;
    cols.forEach(function (c, idx) {
      if (c && c.brk) {
        if (lastPeriodNo > 0) {
          if (/lunch/i.test(String(c.s || ''))) {
            var nextCol = cols[idx + 1];
            var lStart = String(c.start || '13:15').slice(0, 5);
            var lEnd = String(c.end || (nextCol && nextCol.s) || '14:00').slice(0, 5);
            lunch = { after: lastPeriodNo, start: lStart, end: lEnd, label: lStart + ' – ' + lEnd };
          } else {
            breaksAfter.push(lastPeriodNo);
          }
        }
        return;
      }
      var pNo = Number(c && c.p) || (periods.length + 1);
      var start = String((c && c.s) || '').slice(0, 5);
      var next = cols[idx + 1];
      var end = (next && !next.brk && next.s) ? String(next.s).slice(0, 5) : _addMinutesHHMM(start, 45);
      periods.push({ no: pNo, start: start, end: end });
      lastPeriodNo = pNo;
    });
    return { periods: periods, lunch: lunch, breaksAfter: breaksAfter };
  }

  function _buildSharableExportItems(results) {
    var md = getMasterData();
    var allDepts = Array.isArray(md.departments) ? md.departments : [];
    var allClasses = Array.isArray(md.classes) ? md.classes : [];
    var allSubjects = Array.isArray(md.subjects) ? md.subjects : [];
    var allTeachers = Array.isArray(md.teachers) ? md.teachers : [];
    var allRooms = Array.isArray(md.rooms) ? md.rooms : [];
    var semSets = Array.isArray(md.semesterSets) ? md.semesterSets : [];

    var pub = root._publicSettings || {};
    var acad = pub.academic || {};
    var inst = pub.institution || {};
    var nowYr = new Date().getFullYear();
    var academicYear = acad.academicYear || (nowYr + '-' + String(nowYr + 1).slice(-2));
    var curUser = getCurrentUser() || {};
    var coordinatorName = curUser.fullName || curUser.name || '';
    var principalName = inst.principalName || '';
    var fullDayMap = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
    var days = activeWorkingDays().map(function (d) { return fullDayMap[d] || d; });
    var run = _st.run || {};

    var idOf = function (v) {
      if (!v) return '';
      if (typeof v === 'object') return String(v._id || v.id || '');
      return String(v);
    };
    var codeOf = function (v) {
      if (!v || typeof v !== 'object') return '';
      return String(v.code || v.courseCode || '').trim();
    };
    var findByIdOrName = function (list, id, nameKeys, nameVal) {
      var sid = String(id || '');
      if (sid) {
        var byId = list.find(function (x) { return idOf(x) === sid; });
        if (byId) return byId;
      }
      var nv = String(nameVal || '').trim().toLowerCase();
      if (nv) {
        var byName = list.find(function (x) {
          return nameKeys.some(function (k) { return String(x[k] || '').trim().toLowerCase() === nv; });
        });
        if (byName) return byName;
      }
      return null;
    };

    var ordered = results.slice().sort(function (a, b) {
      return String(a.className || '').localeCompare(String(b.className || ''), undefined, { numeric: true, sensitivity: 'base' });
    });

    return ordered.map(function (cr) {
      var cId = String(cr.classId || '');
      var secName = String(cr.className || 'Class');
      var classDoc = findByIdOrName(allClasses, cId, ['name', 'className', 'code'], secName);
      var deptDoc = classDoc && classDoc.deptId
        ? allDepts.find(function (d) { return idOf(d) === idOf(classDoc.deptId); })
        : findByIdOrName(allDepts, cr.deptId, ['name', 'code'], cr.deptName);
      var homeRoomObj = classDoc && classDoc.roomId
        ? allRooms.find(function (r) { return idOf(r) === idOf(classDoc.roomId); })
        : null;
      var homeRoom = (homeRoomObj && (homeRoomObj.hallNo || homeRoomObj.name)) || (classDoc && classDoc.hallNo) || '';

      var blendSetSubjIds = new Set();
      semSets.forEach(function (set) {
        if (cId && Array.isArray(set.classIds) && set.classIds.length) {
          var ids = set.classIds.map(idOf);
          if (ids.indexOf(cId) === -1) return;
        }
        (set.subjects || set.items || []).forEach(function (it) {
          if (it && it.isBlend && it.subjectId) blendSetSubjIds.add(idOf(it.subjectId));
        });
      });

      var optNum = Number(_st.selections[cId] || pickBestOptionForClass(cr));
      var optObj = (cr.options || []).find(function (o) { return Number(o.option) === optNum; }) || (cr.options || [])[0];
      var rawGrid = (optObj && Array.isArray(optObj.grid))
        ? optObj.grid.filter(function (g) { return g && !g.isSpanContinuation; })
        : [];

      var slots = rawGrid.map(function (x) {
        var sDoc = findByIdOrName(allSubjects, x.subjectId, ['code', 'courseCode', 'shortName', 'name'], x.subjectCode || x.subject || '');
        var tDoc = findByIdOrName(allTeachers, x.teacherId, ['fullName', 'name', 'displayName'], x.teacher || x.teacherName || '');
        var rDoc = findByIdOrName(allRooms, x.roomId, ['hallNo', 'name'], x.room || x.hallNo || '');
        var dRaw = String(x.day || '').trim();
        var dKey = dRaw.slice(0, 3);
        var dFull = fullDayMap[dKey.charAt(0).toUpperCase() + dKey.slice(1).toLowerCase()] || dRaw;
        var pNum = parseInt(String(x.period || '1').replace(/\D/g, ''), 10) || 1;
        var span = Math.max(1, Number(x.duration || x.span || 1));
        var isLabSlot = Boolean(x.isLab || x.type === 'Lab' || x.kind === 'lab' || x.part === 'lab' || (sDoc && (sDoc.type === 'Lab' || sDoc.component === 'lab')));
        var isComb = Boolean((Array.isArray(x.combinedWith) && x.combinedWith.length) || x.kind === 'combined' || x.type === 'Combined');
        var subjectId = sDoc ? idOf(sDoc) : idOf(x.subjectId);
        var labComponentId = sDoc ? idOf(sDoc.labComponentId) : '';
        var theoryComponentId = sDoc ? idOf(sDoc.theoryComponentId) : '';
        var isBlend = Boolean(
          (sDoc && (sDoc.isBlend === true || sDoc.component === 'both' || labComponentId || theoryComponentId)) ||
          (subjectId && blendSetSubjIds.has(subjectId)) ||
          x.isBlend === true
        );
        return {
          day: dFull,
          period: pNum,
          span: span,
          subjectId: subjectId,
          code: (sDoc && (sDoc.code || sDoc.courseCode)) || x.subjectCode || '',
          name: (sDoc && (sDoc.shortName || sDoc.shortForm || sDoc.name)) || x.shortName || x.subject || x.activityLabel || 'Subject',
          title: (sDoc && sDoc.name) || x.subject || x.activityLabel || '',
          credits: sDoc && sDoc.credits != null ? sDoc.credits : undefined,
          type: isLabSlot ? 'Lab' : 'Theory',
          courseType: isBlend ? 'Blended' : (isLabSlot ? 'Lab' : 'Theory'),
          isBlend: isBlend,
          part: x.part || '',
          labComponentId: labComponentId,
          theoryComponentId: theoryComponentId,
          labComponentCode: sDoc ? codeOf(sDoc.labComponentId) : '',
          theoryComponentCode: sDoc ? codeOf(sDoc.theoryComponentId) : '',
          blendGroupId: labComponentId || theoryComponentId || '',
          faculty: (tDoc && (tDoc.fullName || tDoc.name)) || x.teacher || x.teacherName || '',
          facultyDisplayName: (tDoc && tDoc.displayName) || '',
          facultyDesignation: (tDoc && (tDoc.designation || tDoc.desig)) || '',
          facultyDept: (tDoc && (tDoc.deptCode || tDoc.department || tDoc.dept)) || '',
          room: (rDoc && (rDoc.hallNo || rDoc.name)) || x.room || x.hallNo || '',
          section: x.section || x.className || secName,
          combined: isComb,
        };
      });

      var timing = _timingForSharableExport(cr);
      return {
        kind: 'class',
        title: secName,
        section: secName,
        classId: cId,
        department: (deptDoc && deptDoc.name) || (classDoc && classDoc.department) || cr.deptName || '',
        year: (classDoc && (classDoc.yearLabel || classDoc.year)) || cr.year || '',
        semester: (classDoc && (classDoc.sem || classDoc.semester)) || acad.semester || '',
        homeRoom: homeRoom,
        advisor: (classDoc && classDoc.advisorTeacherName) || '',
        academicYear: academicYear,
        status: 'draft',
        effectiveDate: '',
        ref: run.trackId || _st.sessionTrackId || '',
        hodName: (deptDoc && deptDoc.hodName) || '',
        coordinatorName: coordinatorName,
        principalName: principalName,
        periods: timing.periods,
        lunch: timing.lunch,
        breaksAfter: timing.breaksAfter,
        days: days,
        slots: slots,
      };
    });
  }

  async function exportGeneratedXlsx() {
    if (_st.s5Exporting) return;
    if (!root.TimetableExport || typeof root.TimetableExport.exportBulkTimetable !== 'function') {
      showMsg('Export library is still loading. Please try again in a second.', 'warn');
      return;
    }
    var run = _st.run || {};
    var results = Array.isArray(run.classResults) ? run.classResults : [];
    if (!results.length) {
      showMsg('No generated timetable available to export yet.', 'warn');
      return;
    }
    _st.s5Exporting = true;
    renderAndBind();
    try {
      var items = _buildSharableExportItems(results);
      var firstDept = (items[0] && items[0].department) || '';
      var trackTag = String(run.trackId || _st.sessionTrackId || 'Draft').replace(/[^A-Za-z0-9_-]/g, '');
      var res = await root.TimetableExport.exportBulkTimetable({
        bulkType: 'batch',
        copy: 'sharable',
        format: 'xlsx',
        skipAuthPipeline: true,
        items: items,
        title: 'AutoGen_' + trackTag,
        department: firstDept,
        settings: root._publicSettings || {},
      });
      _st.s5Exported = true;
      var fname = (res && res.fileName) || ('AutoGen_' + trackTag + '_Sharable.xlsx');
      showMsg('Downloaded ' + fname, 'success');
    } catch (err) {
      showMsg((err && err.message) || 'Could not export Excel workbook.', 'error');
    } finally {
      _st.s5Exporting = false;
      renderAndBind();
    }
  }

  // ── Render Helpers ───────────────────────────────────────────────────────────
  function renderViewToggleHtml() {
    var isRuns = _st.viewMode === 'runs';
    return '<div class="vp ' + (isRuns ? 'rn' : '') + '">' +
      '<button type="button" class="' + (!isRuns ? 'on' : '') + '" data-awf-view="studio">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19L17 7M14 4l1-2 1 2 2 1-2 1-1 2-1-2-2-1z"></path></svg>Studio' +
      '</button>' +
      '<button type="button" class="' + (isRuns ? 'on' : '') + '" data-awf-view="runs">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4M12 8v4l3 2"></path></svg>History' +
      '</button>' +
    '</div>';
  }

  function syncTopbarViewsSlot() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    var slot = document.getElementById('ags-topbar-views-slot');
    if (!slot) return;
    slot.innerHTML = '';
    slot.style.display = 'none';
  }

  function renderStrategyThumb(isFix) {
    var cells = [];
    for (var i = 0; i < 24; i++) {
      var dl = i * 28;
      var pins = isFix ? [2, 7, 14, 20] : [1, 8, 15];
      var cls = 'cx-nw';
      var bg = '#d3d0ee';
      var bd = '#8a87bf';
      if (pins.indexOf(i) > -1) {
        cls = 'cx-pn'; bg = '#1d1b3a'; bd = '#1d1b3a';
      } else if (isFix && [3, 10, 17].indexOf(i) > -1) {
        cls = 'cx-cl'; bg = '#ff6b4a'; bd = '#b3361b';
      } else if (isFix && [5, 12, 19, 22].indexOf(i) > -1) {
        cls = 'cx-gp'; bg = '#fff'; bd = '#d3d0ee';
      }
      cells.push('<i class="' + cls + '" style="background:' + bg + ';border-color:' + bd + ';--d:' + dl + 'ms"></i>');
    }
    return '<div class="mt ' + (isFix ? 'cxb' : 'cxa') + '">' + cells.join('') + '</div>';
  }

  function renderBackHoverBtn() {
    var isBackBusy = Boolean(_st.navBusy && _st.navBusyDir === 'back');
    var backText = isBackBusy ? (_st.navBusyLabel || 'Going back…') : 'Back';
    var disabled = _st.step <= 1 || _st.navBusy || _st.runStarting;
    return '<button type="button" class="awf-back-pill' + (isBackBusy ? ' is-busy' : '') + '" id="awf-back-btn" ' +
      (disabled ? 'disabled' : '') + ' title="' + esc(backText) + '" aria-label="' + esc(backText) + '">' +
      '<span class="awf-back-ic">' +
        (isBackBusy
          ? '<span class="awf-btn-sp is-dark" aria-hidden="true"></span>'
          : '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"></path></svg>') +
      '</span>' +
      '<span class="awf-back-clip"><span class="awf-back-lbl">' + esc(backText) + '</span></span>' +
    '</button>';
  }

  function renderHeaderFwdBtn() {
    var canFwd = _st.step === 1 ? _st.selectedClassIds.length > 0
      : _st.step === 4 ? Boolean(_st.run && isTerminalStatus(_st.run.status) && Array.isArray(_st.run.classResults) && _st.run.classResults.length > 0)
      : true;
    var isFwdBusy = Boolean((_st.navBusy && _st.navBusyDir === 'fwd') || ((_st.step === 3 || _st.step === 3.5) && _st.runStarting));
    var isRunStep = _st.step === 3.5 || (_st.step === 3 && _st.staffingMode === 'restaff');
    var s4Fwd = _st.step === 4 ? selectionSummaryInfo().fwd : 'Continue';
    var fwdText = isFwdBusy
      ? (_st.navBusyLabel || (isRunStep ? 'Starting AutoGen…' : 'Loading…'))
      : (isRunStep ? 'Run AutoGen' : (_st.step === 4 ? s4Fwd : 'Continue'));
    return '<button type="button" class="bn pr awf-hdr-fwd" id="awf-fwd-btn" ' +
      (!canFwd || _st.navBusy || _st.runStarting ? 'disabled' : '') + '>' +
      (isFwdBusy ? '<span class="awf-btn-sp" aria-hidden="true"></span>' : '') +
      '<span>' + esc(fwdText) + '</span>' +
      (isFwdBusy ? '' : '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg>') +
    '</button>';
  }

  function renderStepper() {
    var names = ['Select Classes', 'Fix Freezed Classes', 'Subjects & Rules', 'AutoGen', 'Saving'];
    var checkSvg = '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" style="stroke-width:2.8"><path d="M5 12.5l4.5 4.5L19 7"></path></svg>';
    return '<div class="awf-steps-ep" role="navigation" aria-label="AutoGen steps">' + names.map(function (t, i) {
      var num = i + 1;
    var done = _st.step > num && !(num === 3 && _st.step === 3.5);
    var cur = _st.step === num || (num === 3 && _st.step === 3.5);
      var canJump = num <= 1 || (num <= 3 && _st.selectedClassIds.length > 0) || (num === 4 && _st.runId) || (num === 5 && _st.run && isTerminalStatus(_st.run.status));
      var cls = 'awf-ep-pill' + (done ? ' dn' : (cur ? ' cu' : ''));
      var pill = '<button type="button" class="' + cls + '" data-awf-jump="' + num + '" ' + (canJump ? '' : 'disabled') +
        (cur ? ' aria-current="step"' : '') + ' title="' + esc(t) + '" aria-label="Step ' + num + ' of 5: ' + esc(t) + '">' +
        '<span class="awf-ep-nb">' + (done ? checkSvg : num) + '</span>' +
        '<span class="awf-ep-lbl-clip"><span class="awf-ep-lbl">' + esc(t) + '</span></span>' +
      '</button>';
      if (i < names.length - 1) {
        return pill + '<span class="awf-ep-conn' + (done ? ' is-done' : '') + '" aria-hidden="true"><i></i></span>';
      }
      return pill;
    }).join('') + '</div>';
  }

  function renderSearchableDropdown(cfg) {
    var isOpen = _st.openDdKey === cfg.key;
    var q = isOpen ? String(_st.ddSearch || '').trim().toLowerCase() : '';
    var selectedItem = cfg.items.find(function (it) { return String(it.id) === String(cfg.value); }) || null;
    var dispLabel = selectedItem ? selectedItem.label : (cfg.emptyLabel || 'Unassigned');
    var filtered = q
      ? cfg.items.filter(function (it) {
          var hay = (it.label + ' ' + (it.search || '') + ' ' + (it.dept || '') + ' ' + (it.isHod ? 'hod head' : '')).toLowerCase();
          return hay.indexOf(q) > -1;
        })
      : cfg.items;

    var popHtml = isOpen
      ? '<div class="awf-dd-pop' + (cfg.alignRight ? ' align-right' : '') + '" role="listbox">' +
          '<input type="search" class="awf-dd-search" data-awf-dd-search="' + esc(cfg.key) + '" value="' + esc(_st.ddSearch || '') + '" placeholder="' + esc(cfg.placeholder || 'Search…') + '" autocomplete="off">' +
          '<div class="awf-dd-list">' +
            '<button type="button" class="awf-dd-opt' + (!cfg.value ? ' is-sel' : '') + '" data-awf-dd-pick="' + esc(cfg.key) + '" data-awf-dd-val="" role="option">' +
              '<span>' + esc(cfg.emptyLabel || 'Unassigned') + '</span>' +
            '</button>' +
            (filtered.length
              ? filtered.map(function (it) {
                  var sel = String(it.id) === String(cfg.value);
                  return '<button type="button" class="awf-dd-opt' + (sel ? ' is-sel' : '') + '" data-awf-dd-pick="' + esc(cfg.key) + '" data-awf-dd-val="' + esc(it.id) + '" role="option">' +
                    '<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(it.label) + '</span>' +
                    '<span class="awf-dd-opt-meta">' +
                      (it.dept ? '<span class="awf-dd-tag">' + esc(it.dept) + '</span>' : '') +
                      (it.isHod ? '<span class="awf-dd-tag is-hod">HOD</span>' : '') +
                    '</span>' +
                  '</button>';
                }).join('')
              : '<div class="awf-dd-empty">No matches</div>') +
          '</div>' +
        '</div>'
      : '';

    return '<div class="awf-dd' + (isOpen ? ' is-open' : '') + '">' +
      '<button type="button" class="awf-dd-btn" data-awf-dd-toggle="' + esc(cfg.key) + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '" aria-label="' + esc(cfg.ariaLabel || cfg.placeholder || 'Select') + '">' +
        '<span class="awf-dd-lbl' + (selectedItem ? '' : ' is-empty') + '">' + esc(dispLabel) + '</span>' +
        '<svg class="awf-dd-chev" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>' +
      '</button>' +
      popHtml +
    '</div>';
  }

  // ── Step 1: Select Classes ───────────────────────────────────────────────────
  function renderStep1() {
    var batches = getAvailableBatches();
    if (!_st.batch && batches.length) _st.batch = batches[0];
    var bClasses = getBatchClasses(_st.batch);
    var bIdSet = new Set(bClasses.map(function (c) { return String(c._id || c.id); }));
    var selClasses = getSelectedClasses().filter(function (c) { return bIdSet.has(String(c._id || c.id)); });
    var allBatchSelected = bClasses.length > 0 && bClasses.every(function (c) { return _st.selectedClassIds.indexOf(String(c._id || c.id)) > -1; });
    var priDeptId = (bClasses[0] && bClasses[0].deptId) || (selClasses[0] && selClasses[0].deptId) || '';
    var teachers = getDeptTeachers(priDeptId);
    var rooms = getTheoryRooms();
    var isNew = _st.strategy !== 'fix';
    var hasOpenWs = (_st.workspaces || []).length > 0;
    var daySat = _st.saturdayMode === 'Mode 2';

    var teacherItemsAll = teachers.map(function (t) {
      return {
        id: String(t._id || t.id),
        label: t.fullName || t.name || String(t._id || t.id),
        dept: teacherDeptCode(t),
        isHod: isTeacherHod(t),
        search: (t.designation || '') + ' ' + (t.employeeNo || '') + ' ' + (t.trackId || '')
      };
    });
    var roomItems = rooms.map(function (r) {
      return {
        id: String(r._id || r.id),
        label: r.hallNo || r.name || String(r._id || r.id),
        dept: r.shared ? 'Shared' : '',
        isHod: false,
        search: (r.name || '') + ' ' + (r.type || '')
      };
    });

    var batchPillsHtml = batches.length
      ? batches.map(function (b) {
          var on = b === _st.batch;
          return '<button type="button" class="ch batch ' + (on ? 'on' : '') + '" data-awf-batch="' + esc(b) + '">' + esc(formatBatchRange(b)) + '</button>';
        }).join('')
      : '<span class="mu sm">No batches found in master data.</span>';

    var classTilesHtml = bClasses.length
      ? bClasses.map(function (c) {
          var cid = String(c._id || c.id);
          var on = _st.selectedClassIds.indexOf(cid) > -1;
          var dept = deptCodeForClass(c);
          var fillCap = periodLimitPerDay() * (daySat ? 6 : 5);
          var filled = Number(c.filledPeriods || c.slotCount || 0);
          return '<button type="button" class="sq s1-tile ' + (on ? 'on' : '') + '" data-awf-pick-cls="' + esc(cid) + '">' +
            '<span style="display:flex;justify-content:space-between;align-items:flex-start;width:100%">' +
              '<span class="ch" style="background:#fff;height:28px;padding:0 12px;font-size:12px">' + esc(dept) + '</span>' +
              '<span class="sq-ck">' +
                '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" style="stroke-width:3;opacity:' + (on ? 1 : 0) + '"><path d="M5 12.5l4.5 4.5L19 7"></path></svg>' +
              '</span>' +
            '</span>' +
            '<span style="height:66px;display:flex;flex-direction:column;justify-content:flex-end">' +
              '<b style="font-size:22px;display:block;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(tileClassLabel(c, _st.batch)) + '</b>' +
              '<span class="mu sm num">' + (filled > 0 ? (filled + ' / ' + fillCap) : fillCap) + ' periods</span>' +
            '</span>' +
          '</button>';
        }).join('')
      : '<p class="mu sm">No classes configured for this batch yet.</p>';

    var advisorRowsHtml = selClasses.length
      ? selClasses.map(function (c) {
          var cid = String(c._id || c.id);
          var meta = getEffectiveMeta(c);
          // Remove main advisor from second advisor list when selected
          var secItems = meta.advisorTeacherId
            ? teacherItemsAll.filter(function (it) { return String(it.id) !== String(meta.advisorTeacherId); })
            : teacherItemsAll;
          return '<div class="awf-adv-row">' +
            '<span class="awf-adv-name" title="' + esc(c.name || cid) + '">' + esc(shortClassLabel(c, _st.batch)) + (meta.isStaged ? ' •' : '') + '</span>' +
            renderSearchableDropdown({
              key: cid + ':advisorTeacherId',
              value: meta.advisorTeacherId,
              items: teacherItemsAll,
              emptyLabel: 'Unassigned',
              placeholder: 'Search advisor…',
              ariaLabel: 'Advisor for ' + (c.name || cid)
            }) +
            renderSearchableDropdown({
              key: cid + ':secondaryAdvisorTeacherId',
              value: meta.secondaryAdvisorTeacherId,
              items: secItems,
              emptyLabel: 'Unassigned',
              placeholder: 'Search second advisor…',
              ariaLabel: 'Second advisor for ' + (c.name || cid)
            }) +
            renderSearchableDropdown({
              key: cid + ':roomId',
              value: meta.roomId,
              items: roomItems,
              emptyLabel: 'Unassigned',
              placeholder: 'Search hall…',
              alignRight: true,
              ariaLabel: 'Home hall for ' + (c.name || cid)
            }) +
          '</div>';
        }).join('')
      : '<p class="mu sm" style="padding:34px 0;text-align:center">Pick a class to see and edit its advisors and home hall.</p>';

    var wsControlHtml = isNew
      ? '<input type="text" class="fi" id="awf-ws-name" maxlength="120" value="' + esc(_st.newName || suggestedWorkspaceName()) + '" placeholder="' + esc(suggestedWorkspaceName()) + '">'
      : '<select class="fi" id="awf-ws-select">' +
          (_st.workspaces || []).map(function (w) {
            var wid = String(w._id || w.id);
            return '<option value="' + esc(wid) + '" ' + (wid === _st.workspaceId ? 'selected' : '') + '>' + esc(w.name || wid) + '</option>';
          }).join('') +
        '</select>';

    return '<div class="pg" data-awf-key="s1">' +
      '<div class="awf-pg-hd">' +
        '<div class="awf-pg-hd-left"><p class="lb">Step 1 of 5</p><h1>Select Classes</h1></div>' +
        renderHeaderFwdBtn() +
      '</div>' +
      '<div class="awf-s1-top">' +
        '<div class="cd bs">' +
          '<div class="bsh" style="height:96px"><div><div class="bht"><h2>Select a batch</h2><span class="ch ok">Classes</span></div><p class="mu sm" style="margin-top:4px">Only classes of the chosen batch can be picked.</p></div></div>' +
          '<div class="bsb" style="gap:16px">' +
            '<div class="awf-s1-batch-bar">' +
              '<div class="awf-s1-batch-row">' + batchPillsHtml + '</div>' +
              (bClasses.length ? '<button type="button" class="awf-selall-btn' + (allBatchSelected ? ' on' : '') + '" id="awf-selall-btn">' + (allBatchSelected ? 'Clear all' : 'Select all') + '</button>' : '') +
            '</div>' +
            '<span class="lb">Classes in ' + esc(formatBatchRange(_st.batch)) + '</span>' +
            '<div class="awf-s1-cls-grid">' + classTilesHtml + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="cd bs awf-adv-card">' +
          '<div class="bsh" style="height:106px"><div><div class="bht"><h2>Advisors and home halls</h2><span class="ch ok">Advisors</span></div><p class="mu sm" style="margin-top:4px">Pick a class to edit its advisors and hall.&nbsp;<br><span style="color:rgb(179,54,27);font-size:12px;font-weight:600;background-color:rgb(255,240,236)">Advisor and Hall changes take effect globally once saved to Production.</span></p></div></div>' +
          '<div class="bsb" style="gap:8px">' +
            '<div class="awf-adv-hd lb"><span>Class</span><span>Advisor</span><span>Second advisor</span><span>Home hall</span></div>' +
            advisorRowsHtml +
            (_st.metaError ? '<span class="ch er" style="width:fit-content">' + esc(_st.metaError) + '</span>' : '') +
            ((_st.metaSaving || _st.metaStatusNote || Object.keys(_st.pendingClassMetaMap).length || Object.keys(_st.metaDrafts).length)
              ? '<div class="awf-meta-status is-staged"><span>' + esc(_st.metaSaving ? 'Saving workspace edits…' : (_st.metaStatusNote || 'Staged in workspace · effective on Production deploy.')) + '</span></div>'
              : '') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="sgrid">' +
        '<div class="cd bs">' +
          '<div class="bsh"><div><div class="bht"><h2>Select AutoGen Modes</h2><span class="ch ok">Build strategy</span></div><p class="mu sm" style="margin-top:4px">Pick a strategy, then tune how the engine runs.</p></div></div>' +
          '<div class="bsb">' +
            '<div class="b2" role="radiogroup" aria-label="Build strategy">' +
              '<button type="button" role="radio" aria-checked="' + isNew + '" class="op ' + (isNew ? 'on' : '') + '" data-awf-strategy="overwrite">' +
                '<div class="oh">' +
                  '<span class="ic ' + (isNew ? 'on' : '') + '"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4"></path></svg></span>' +
                  '<div style="flex:1;min-width:0"><b style="font-size:16px">New Matrix</b><p class="mu" style="font-size:12px;line-height:1.45">Keeps pinned slots and builds everything else again, in a new workspace.</p></div>' +
                  (isNew ? '<span class="ch co" style="height:24px">Selected</span>' : '') +
                '</div>' +
                renderStrategyThumb(false) +
                '<div class="lg"><span><i style="background:#1d1b3a"></i>Pinned</span><span><i style="background:#d3d0ee;border:1px solid #8a87bf"></i>Built new</span></div>' +
              '</button>' +
              '<button type="button" role="radio" aria-checked="' + (!isNew) + '" class="op ' + (!isNew ? 'on' : '') + '" data-awf-strategy="fix" ' + (hasOpenWs ? '' : 'disabled') + '>' +
                '<div class="oh">' +
                  '<span class="ic ' + (!isNew ? 'on' : '') + '"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"></path></svg></span>' +
                  '<div style="flex:1;min-width:0"><b style="font-size:16px">Fix Clashes</b><p class="mu" style="font-size:12px;line-height:1.45">Keeps valid blocks, fixes clashes and fills the gaps, in an open workspace.</p></div>' +
                  (!isNew ? '<span class="ch co" style="height:24px">Selected</span>' : '<span class="ch er" style="height:24px">Needs drafts</span>') +
                '</div>' +
                renderStrategyThumb(true) +
                '<div class="lg"><span><i style="background:#1d1b3a"></i>Pinned</span><span><i style="background:#d3d0ee;border:1px solid #8a87bf"></i>Kept</span><span><i style="background:#ff6b4a"></i>Clash</span><span><i style="background:#fff;border:1px solid #d3d0ee"></i>Gap</span></div>' +
              '</button>' +
            '</div>' +
            '<div><span class="lb">Saving workspace</span>' +
              '<div class="wsx">' +
                '<div><span class="lb" style="display:block;font-size:11px">' + (isNew ? 'Workspace name' : 'Workspace to open') + '</span>' + wsControlHtml + '</div>' +
                '<div><span class="ch ok">' + (isNew ? 'New workspace' : 'Open workspace') + '</span><p class="mu sm" style="margin-top:8px">' + (isNew ? 'Each class gets two timetables to choose from. Production is never touched.' : 'Clashes are fixed inside this workspace using its saved drafts. Production is never touched.') + '</p></div>' +
              '</div>' +
            '</div>' +
            '<div><span class="lb">Engine settings</span>' +
              '<div class="b3">' +
                '<div class="tn"><span class="tk">1</span><b style="font-size:13px">Staff</b><p class="mu" style="font-size:11.5px;line-height:1.4">Keep the teachers already assigned, or let the engine pick.</p>' +
                  '<div class="tgl">' +
                    '<button type="button" class="' + (_st.staffingMode === 'keep' ? 'on' : '') + '" data-awf-staff="keep">Keep assigned</button>' +
                    '<button type="button" class="' + (_st.staffingMode === 'restaff' ? 'on' : '') + '" data-awf-staff="restaff">Auto-assign</button>' +
                  '</div>' +
                '</div>' +
                '<div class="tn"><span class="tk">2</span><b style="font-size:13px">Day order</b><p class="mu" style="font-size:11.5px;line-height:1.4">Whether Saturday is a teaching day, currently ' + (daySat ? 'Monday to Saturday' : 'Monday to Friday') + '.</p>' +
                  '<button type="button" role="switch" aria-checked="' + daySat + '" aria-label="Saturday is a teaching day" class="tsw ' + (daySat ? 'on' : '') + '" data-awf-day-toggle="1"><span class="trk"><i></i></span><span class="tv"><span class="v1">Mon–Fri</span><span class="v2">Mon–Sat</span></span></button>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ── Step 2: Fix Freezed Classes (ALL departments, grouped by batch) ──────────
  function renderStep2() {
    var vd = _st.verifyData;
    var depts = (vd && Array.isArray(vd.departments)) ? vd.departments : [];
    var md = getMasterData();
    var clsById = {};
    (md.classes || []).forEach(function (c) { clsById[String(c._id || c.id)] = c; });

    // Flatten all non-target classes across ALL departments and group into batch lanes
    var lanesMap = {};
    var tot = 0;
    var fxn = 0;
    depts.forEach(function (d) {
      (d.classes || []).forEach(function (c) {
        var cid = String(c.classId);
        var full = clsById[cid] || {};
        var bKey = 'Batch ' + formatBatchRange(full.batch || c.batch || 'General');
        if (!lanesMap[bKey]) lanesMap[bKey] = [];
        var isFixed = Array.isArray(_st.accountedClassIds)
          ? _st.accountedClassIds.indexOf(cid) > -1
          : c.mode === 'account';
        tot++;
        if (isFixed) fxn++;
        lanesMap[bKey].push({
          classId: cid,
          className: c.className || full.name || cid,
          dept: d.deptCode || d.deptName || deptCodeForClass(full),
          filled: Number(c.filled || 0),
          isFixed: isFixed
        });
      });
    });

    var laneKeys = Object.keys(lanesMap).sort(function (a, b) { return b.localeCompare(a, undefined, { numeric: true }); });
    var lanesHtml = _st.verifyLoading && !vd
      ? renderSkeleton('s2')
      : (!laneKeys.length
          ? '<div class="cd"><p class="mu sm">No other saved Production classes found across departments.</p></div>'
          : '<div class="awf-lanes' + (laneKeys.length === 1 ? ' is-single' : '') + '">' + laneKeys.map(function (lk) {
              var list = lanesMap[lk];
              var onCount = list.filter(function (x) { return x.isFixed; }).length;
              var allOn = onCount === list.length;
              return '<div class="cd awf-lane-card">' +
                '<div class="awf-lane-hd">' +
                  '<div><b>' + esc(lk) + '</b><p class="mu sm num">' + onCount + ' of ' + list.length + ' fixed</p></div>' +
                  '<button type="button" class="awf-lane-bulk" data-awf-lane-bulk="' + esc(lk) + '" data-awf-lane-next="' + (allOn ? '0' : '1') + '">' + (allOn ? 'Unfix all' : 'Fix all') + '</button>' +
                '</div>' +
                '<div class="awf-lane-tiles">' + list.map(function (t) {
                  var lockPath = t.isFixed
                    ? 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z'
                    : 'M7 11V8a5 5 0 0 1 9.6-2M5 11h14v9H5z';
                  return '<button type="button" class="sq s2-tile ' + (t.isFixed ? 'fixed' : 'open') + '" data-awf-fix-cid="' + esc(t.classId) + '">' +
                    '<span class="s2-top">' +
                      '<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"><path d="' + lockPath + '"></path></svg>' +
                      '<span class="sm" style="font-weight:700">' + (t.isFixed ? 'Fixed' : 'Open') + '</span>' +
                    '</span>' +
                    '<span style="width:100%;min-width:0">' +
                      '<span style="font-size:10.5px;font-weight:700;opacity:0.78;display:block;letter-spacing:0.04em">' + esc(t.dept) + '</span>' +
                      '<b class="s2-name" title="' + esc(t.className) + '">' + esc(t.className) + '</b>' +
                      '<span class="num" style="font-size:12px;color:' + (t.isFixed ? '#d3d0ee' : '#5c5a80') + '">' + t.filled + ' periods</span>' +
                    '</span>' +
                  '</button>';
                }).join('') + '</div>' +
              '</div>';
            }).join('') + '</div>');

    var rem = (vd && vd.remainingWorkload) || {};
    var fac = Array.isArray(rem.byFaculty) ? rem.byFaculty : [];
    var rooms = Array.isArray(rem.byRoom) ? rem.byRoom : [];
    var maxCap = _st.saturdayMode === 'Mode 2' ? 54 : 45;
    var ver = (vd && vd.verification) || { errorCount: 0, facultyClashes: [], roomClashes: [], missingAssignments: [] };
    var feas = (vd && vd.feasibility) || { blockers: [] };

    var rightTabHtml = _st.ftab === 'wl'
      ? '<p class="mu sm" style="margin-bottom:10px">Periods per week already taken by fixed classes</p>' +
        (fac.length
          ? fac.slice(0, 12).map(function (f) {
              var denom = Math.max(18, Number(f.need || 0) + 2);
              var fw = Math.min(100, (Number(f.fixed || 0) / denom) * 100);
              var pw = Math.min(100 - fw, (Number(f.toPlace || 0) / denom) * 100);
              return '<div style="margin-bottom:12px">' +
                '<div class="kv"><span>' + esc(f.name) + '</span><b>' + Number(f.fixed || 0) + ' fixed · ' + Number(f.toPlace || 0) + ' open</b></div>' +
                '<div class="pb static" style="height:9px;margin-top:5px">' +
                  '<i style="width:' + fw + '%;background:#3b3770;border-radius:0"></i>' +
                  '<i style="width:' + pw + '%;background:#ff6b4a;border-radius:0"></i>' +
                '</div>' +
              '</div>';
            }).join('')
          : '<p class="mu sm">No faculty load data yet.</p>')
      : '<p class="mu sm" style="margin-bottom:10px">Free periods per week, after fixed classes</p>' +
        (rooms.length
          ? rooms.slice(0, 12).map(function (rm) {
              var cap = Number(rm.capacity || maxCap);
              var free = Number(rm.free != null ? rm.free : cap);
              var w = Math.max(0, Math.min(100, (free / Math.max(1, cap)) * 100));
              return '<div style="margin-bottom:12px">' +
                '<div class="kv"><span>' + esc(rm.name) + '</span><b>' + free + ' of ' + cap + ' free</b></div>' +
                '<div class="pb static" style="height:9px;margin-top:5px"><i style="width:' + w + '%;background:#3b3770"></i></div>' +
              '</div>';
            }).join('')
          : '<p class="mu sm">No room occupancy data yet.</p>');

    var issueItems = [].concat(ver.facultyClashes || [], ver.roomClashes || [], ver.missingAssignments || [], feas.blockers || []);
    var alertHtml = issueItems.length
      ? '<div class="awf-verify-alert"><b>' + issueItems.length + ' issue(s) found across fixed classes</b><ul>' +
          issueItems.slice(0, 4).map(function (it) { return '<li>' + esc(it.message || it.code || 'Conflict') + '</li>'; }).join('') +
        '</ul></div>'
      : '';

    return '<div class="pg" data-awf-key="s2">' +
      '<div class="awf-pg-hd">' +
        '<div class="awf-pg-hd-left"><p class="lb">Step 2 of 5</p><h1>Fix Freezed Classes</h1><p class="mu sm" style="margin-top:4px">Every saved Production class across all departments, grouped by batch. A fixed class keeps its faculty and room matrix. AutoGen uses the remaining slots only.</p></div>' +
        renderHeaderFwdBtn() +
      '</div>' +
      (_st.verifyError ? '<div class="awf-verify-alert" style="margin-bottom:14px">' + esc(_st.verifyError) + '</div>' : '') +
      '<div class="awf-s2-grid">' +
        '<div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><b>Saved classes by batch</b><span class="ch num">' + fxn + ' of ' + tot + ' fixed</span></div>' +
          lanesHtml +
          '<div style="margin-top:12px" class="mu sm">Dark tiles are fixed: their teachers and rooms stay as they are in Production. Tap a tile to open it for AutoGen.</div>' +
        '</div>' +
        '<div class="cd">' +
          '<div class="tgl" style="margin-bottom:14px">' +
            '<button type="button" class="' + (_st.ftab === 'wl' ? 'on' : '') + '" data-awf-ftab="wl">Faculty workload</button>' +
            '<button type="button" class="' + (_st.ftab === 'rm' ? 'on' : '') + '" data-awf-ftab="rm">Free room slots</button>' +
          '</div>' +
          rightTabHtml +
          alertHtml +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ── Step 3: Subjects & Rules (strictly read-only) ────────────────────────────
  function renderStep3() {
    var vd = _st.verifyData;
    var bySub = (vd && vd.remainingWorkload && Array.isArray(vd.remainingWorkload.bySubject)) ? vd.remainingWorkload.bySubject : [];
    var rows = bySub.map(function (s) {
      var codeStr = String(s.courseCode || s.code || s.shortName || 'SUB');
      var nameStr = String(s.name || s.shortName || codeStr);
      var isLab = Boolean(s.isLab === true || String(s.type || '').toLowerCase() === 'lab');
      var clsCount = Math.max(1, _st.selectedClassIds.length || 1);
      var fallbackTarget = s.target != null ? Number(s.target) : Math.max(1, Math.round(Number(s.need || 0) / clsCount));
      return {
        c: codeStr,
        n: nameStr,
        t: isLab ? 'Lab' : 'Theory',
        mn: s.min != null ? s.min : (s.slotsMin != null ? s.slotsMin : fallbackTarget),
        tg: fallbackTarget,
        mx: s.max != null ? s.max : (s.slotsMax != null ? s.slotsMax : fallbackTarget),
        bg: isLab ? '#ffd9cf' : '#ecebf7'
      };
    });

    if (!rows.length) {
      var md = getMasterData();
      var deptIds = new Set(getSelectedClasses().map(function (c) { return String(c.deptId || ''); }));
      rows = (md.subjects || []).filter(function (s) {
        return !deptIds.size || deptIds.has(String(s.deptId || ''));
      }).slice(0, 12).map(function (s) {
        var codeStr = String(s.code || s.shortName || 'SUB');
        var nameStr = String(s.name || codeStr);
        var isLab = Boolean(s.isLab || String(s.type || '').toLowerCase() === 'lab' || /laboratory|\blab\b/i.test(nameStr) || /-l$/i.test(codeStr));
        return {
          c: codeStr,
          n: nameStr,
          t: isLab ? 'Lab' : 'Theory',
          mn: s.slotsMin != null ? s.slotsMin : (s.hoursPerWeek || 0),
          tg: s.slotsTarget != null ? s.slotsTarget : (s.hoursPerWeek || 0),
          mx: s.slotsMax != null ? s.slotsMax : (s.hoursPerWeek || 0),
          bg: isLab ? '#ffd9cf' : '#ecebf7'
        };
      });
    }

    var cat = _st.conditionsCatalog || {};
    var locked = Array.isArray(cat.locked) ? cat.locked : LOCKED_DEFAULTS.map(function (id) { return { id: id, summary: 'Core invariant rule', level: 'Hard' }; });
    var selectable = Array.isArray(cat.selectable) ? cat.selectable : [];
    var rules = [];
    locked.forEach(function (r) {
      rules.push({ id: r.id, t: r.summary || r.name || r.details || r.label || r.description || r.id, hard: true });
    });
    selectable.filter(function (r) { return r.rulebookEnabled !== false; }).forEach(function (r) {
      rules.push({ id: r.id, t: r.summary || r.name || r.details || r.label || r.description || r.id, hard: String(r.level || '').toLowerCase() === 'hard' });
    });

    var rawTrackIds = (vd && Array.isArray(vd.subjectSetTrackIds)) ? vd.subjectSetTrackIds : [];
    var dispTrackIds = rawTrackIds.map(formatSubjectSetTrackId).filter(Boolean);
    var trackText = dispTrackIds.join(', ');
    var rawTrackText = rawTrackIds.join(', ');
    var grievTrackNote = trackText
      ? (trackText === rawTrackText ? (' [Track ID: ' + trackText + ']') : (' [Track ID: ' + trackText + ' · DB: ' + rawTrackText + ']'))
      : '';
    var grievSubject = 'Subject set correction needed' + (trackText ? (' (' + trackText + ')') : '');
    var grievDetail = 'Hi Manage team, there is a mistake/missing/change needed in the Subject Set' +
      grievTrackNote +
      ' for Batch ' + formatBatchRange(_st.batch) + '. Details: ';
    var grievUrl = '/teacher/grievance?pop=csk3f3&gcat=timetable&gpriority=Normal&gsubj=' +
      encodeURIComponent(grievSubject) + '&gdetail=' + encodeURIComponent(grievDetail);

    return '<div class="pg" data-awf-key="s3">' +
      '<div class="awf-pg-hd">' +
        '<div class="awf-pg-hd-left"><p class="lb">Step 3 of 5</p><h1>Subjects &amp; Rules</h1><p class="mu sm" style="margin-top:4px">Read only. Subjects come from the Manage page for batch ' + esc(formatBatchRange(_st.batch)) + '. Rules come from the Settings &amp; Rule Book tab.</p></div>' +
        renderHeaderFwdBtn() +
      '</div>' +
      '<div class="awf-s3-grid">' +
        '<div class="cd">' +
          '<div class="awf-s3-hd">' +
            '<div class="awf-s3-hd-top">' +
              '<b>Subject set</b>' +
              '<a class="awf-griev-btn" href="' + esc(grievUrl) + '" title="Report a mistake, missing subject, or change to Manage users">' +
                '<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path></svg>' +
                'Report mistake' +
              '</a>' +
            '</div>' +
            '<div class="awf-s3-hd-sub">' +
              '<span class="ch ln">From Manage page · slots per week</span>' +
              (trackText ? '<span class="awf-track-pill" title="' + esc(rawTrackText) + '">' + esc(trackText) + '</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="awf-sub-row hd lb"><span>Code</span><span>Subject</span><span>Type</span><span>Min</span><span>Target</span><span>Max</span></div>' +
          (rows.length
            ? rows.map(function (s) {
                return '<div class="awf-sub-row">' +
                  '<b>' + esc(s.c) + '</b>' +
                  '<span>' + esc(s.n) + '</span>' +
                  '<span class="ch" style="width:fit-content;background:' + s.bg + '">' + esc(s.t) + '</span>' +
                  '<b class="num">' + esc(s.mn) + '</b>' +
                  '<b class="num">' + esc(s.tg) + '</b>' +
                  '<b class="num">' + esc(s.mx) + '</b>' +
                '</div>';
              }).join('')
            : (_st.verifyLoading && !_st.verifyData
                ? renderSkeleton('table')
                : '<p class="mu sm" style="padding:20px 0">No subject assignments found for the selected batch.</p>')) +
        '</div>' +
        '<div class="cd">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px"><b>Rulebook</b><span class="ch ln">Read only</span></div>' +
          '<div class="awf-rules-scroll">' +
            rules.map(function (r) {
              return '<div class="awf-rule-row">' +
                '<span class="ch" style="background:' + (r.hard ? '#1d1b3a' : '#ecebf7') + ';color:' + (r.hard ? '#fff' : '#3b3770') + ';min-width:78px;justify-content:center">' + esc(r.id) + '</span>' +
                '<span class="sm" style="flex:1">' + esc(r.t) + '</span>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ── Step 3.5: Subject -> Teacher Assignment (not in pills; skipped if Auto-assign) ──
  function getStaffStepSubjects() {
    var vd = _st.verifyData;
    var bySub = (vd && vd.remainingWorkload && Array.isArray(vd.remainingWorkload.bySubject)) ? vd.remainingWorkload.bySubject : [];
    return bySub.map(function (s) {
      var isLab = Boolean(s.isLab === true || String(s.type || '').toLowerCase() === 'lab');
      return {
        subjectId: String(s.subjectId || s.id || ''),
        code: String(s.courseCode || s.code || s.shortName || 'SUB'),
        name: String(s.name || s.shortName || s.code || 'Subject'),
        type: isLab ? 'Lab' : 'Theory',
        part: isLab ? 'lab' : 'theory',
        isLab: isLab,
        min: Number(s.min != null ? s.min : (s.slotsMin != null ? s.slotsMin : 0)) || 0,
        target: Number(s.target != null ? s.target : (s.slotsTarget != null ? s.slotsTarget : 0)) || 0
      };
    }).filter(function (s) { return Boolean(s.subjectId); });
  }

  function effectiveStaffLinkTeacher(classId, subjectId, part) {
    var key = String(classId) + '|' + String(subjectId) + '|' + String(part || 'theory').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(_st.staffLinkDrafts, key)) {
      return _st.staffLinkDrafts[key] || '';
    }
    var links = (_st.verifyData && Array.isArray(_st.verifyData.currentStaffLinks)) ? _st.verifyData.currentStaffLinks : [];
    var found = links.find(function (l) {
      return String(l.classId) === String(classId) && String(l.subjectId) === String(subjectId) &&
        String(l.part || 'theory').toLowerCase() === String(part || 'theory').toLowerCase();
    }) || links.find(function (l) {
      return String(l.classId) === String(classId) && String(l.subjectId) === String(subjectId);
    });
    return (found && found.teacherId) ? String(found.teacherId) : '';
  }

  function computeTeacherMinLoadMap(selClasses, subjects) {
    var vd = _st.verifyData;
    var facList = (vd && vd.remainingWorkload && Array.isArray(vd.remainingWorkload.byFaculty)) ? vd.remainingWorkload.byFaculty : [];
    var fixedMap = {};
    var maxMap = {};
    facList.forEach(function (f) {
      var tid = String(f.teacherId);
      fixedMap[tid] = Number(f.fixed || 0);
      maxMap[tid] = Number(f.maxLoad || 18);
    });
    var assignedMinMap = {};
    selClasses.forEach(function (c) {
      var cid = String(c._id || c.id);
      subjects.forEach(function (s) {
        var tid = effectiveStaffLinkTeacher(cid, s.subjectId, s.part);
        if (!tid) return;
        assignedMinMap[tid] = (assignedMinMap[tid] || 0) + Math.max(0, Number(s.min || s.target || 0));
      });
    });
    return { fixedMap: fixedMap, maxMap: maxMap, assignedMinMap: assignedMinMap };
  }

  async function saveDraftStaffLinks(forceWrite) {
    // Do NOT create or mutate a workspace until Step 5 Save when wsMode === 'new'
    var isDeferredNew = Boolean(_st.wsMode === 'new' && !_st.provisionedNewWsId && !forceWrite);
    if (isDeferredNew) return;
    var targetWs = _st.provisionedNewWsId || _st.workspaceId;
    if (!targetWs) return;
    var selClasses = getSelectedClasses();
    var subjects = getStaffStepSubjects();
    var links = [];
    selClasses.forEach(function (c) {
      var cid = String(c._id || c.id);
      subjects.forEach(function (s) {
        var tid = effectiveStaffLinkTeacher(cid, s.subjectId, s.part);
        links.push({ classId: cid, subjectId: s.subjectId, part: s.part, teacherId: tid || null });
      });
    });
    if (!links.length) return;
    await apiReq('POST', '/autogen/draft-staff-links', {
      workspaceId: targetWs,
      links: links
    });
  }

  function renderStepStaffAssign() {
    var selClasses = getSelectedClasses();
    var subjects = getStaffStepSubjects();
    var ci = Math.min(_st.staffAssignCi || 0, Math.max(0, selClasses.length - 1));
    var curCls = selClasses[ci] || null;
    var priDeptId = (curCls && curCls.deptId) || '';
    var teachers = getDeptTeachers(priDeptId);
    var teacherItems = teachers.map(function (t) {
      return {
        id: String(t._id || t.id),
        label: t.fullName || t.name || String(t._id || t.id),
        dept: teacherDeptCode(t),
        isHod: isTeacherHod(t),
        search: (t.designation || '') + ' ' + (t.employeeNo || '') + ' ' + (t.trackId || '')
      };
    });
    var loads = computeTeacherMinLoadMap(selClasses, subjects);
    var totalPairs = selClasses.length * subjects.length;
    var assignedPairs = 0;
    var overCapCount = 0;
    selClasses.forEach(function (c) {
      var cid = String(c._id || c.id);
      subjects.forEach(function (s) {
        var tid = effectiveStaffLinkTeacher(cid, s.subjectId, s.part);
        if (tid) {
          assignedPairs++;
          var used = (loads.fixedMap[tid] || 0) + (loads.assignedMinMap[tid] || 0);
          var cap = loads.maxMap[tid] || 18;
          if (used > cap) overCapCount++;
        }
      });
    });

    var rowsHtml = curCls && subjects.length
      ? subjects.map(function (s, sIdx) {
          var cid = String(curCls._id || curCls.id);
          var tid = effectiveStaffLinkTeacher(cid, s.subjectId, s.part);
          var ddKey = 'staff|' + cid + '|' + s.subjectId + '|' + s.part;
          var loadHtml = '<span class="ch ln" style="font-size:11.5px;height:26px">Unassigned</span>';
          if (tid) {
            var used = (loads.fixedMap[tid] || 0) + (loads.assignedMinMap[tid] || 0);
            var cap = loads.maxMap[tid] || 18;
            var over = used - cap;
            if (over > 0) {
              loadHtml = '<span class="ch er num" style="font-size:11.5px;height:26px">Over cap (+' + over + ') · ' + used + '/' + cap + '</span>';
            } else {
              loadHtml = '<span class="ch num" style="font-size:11.5px;height:26px;background:#e6f4ea;color:#166534;border:1px solid #bbf7d0">OK · ' + used + '/' + cap + '</span>';
            }
          }
          return '<div class="awf-staff-row">' +
            '<span class="mu num" style="font-weight:700">' + (sIdx + 1) + '</span>' +
            '<b>' + esc(s.code) + '</b>' +
            '<span>' + esc(s.name) + '</span>' +
            '<span class="ch" style="width:fit-content;background:' + (s.isLab ? '#ffd9cf' : '#ecebf7') + '">' + esc(s.type) + '</span>' +
            '<b class="num">' + esc(s.min) + '</b>' +
            renderSearchableDropdown({
              key: ddKey,
              value: tid,
              items: teacherItems,
              emptyLabel: 'Select teacher…',
              placeholder: 'Search teacher…',
              ariaLabel: 'Teacher for ' + s.name
            }) +
            '<div>' + loadHtml + '</div>' +
          '</div>';
        }).join('')
      : (_st.verifyLoading && !_st.verifyData
          ? renderSkeleton('table')
          : '<p class="mu sm" style="padding:24px 0;text-align:center">No subjects found for this class.</p>');

    return '<div class="pg" data-awf-key="s3-5">' +
      '<div class="awf-pg-hd">' +
        '<div class="awf-pg-hd-left"><p class="lb">Step 3 · Staff Assignment</p><h1>Assign Staff to Subjects</h1><p class="mu sm" style="margin-top:4px">Keep assigned is ON. Pick each subject’s teacher below — load is checked automatically using each subject’s Min slots.</p></div>' +
        '<div class="awf-pg-hd-right">' +
          '<span class="ch num">' + assignedPairs + ' of ' + totalPairs + ' assigned</span>' +
          (overCapCount > 0 ? '<span class="ch er num">' + overCapCount + ' over load cap</span>' : '') +
          renderHeaderFwdBtn() +
        '</div>' +
      '</div>' +
      '<div class="cd awf-adv-card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:12px;flex-wrap:wrap">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            selClasses.map(function (c, idx) {
              var on = idx === ci;
              return '<button type="button" class="ch ' + (on ? 'dk' : 'ln') + '" style="height:34px;padding:0 16px" data-awf-staff-ci="' + idx + '">' + esc(shortClassLabel(c, _st.batch)) + '</button>';
            }).join('') +
          '</div>' +
          '<span class="mu sm">Saved to workspace draft · used directly by AutoGen</span>' +
        '</div>' +
        (_st.staffLinkError ? '<div class="awf-verify-alert" style="margin-bottom:12px">' + esc(_st.staffLinkError) + '</div>' : '') +
        '<div class="awf-staff-row hd lb"><span>S.No</span><span>Code</span><span>Subject</span><span>Type</span><span>Min</span><span>Teacher</span><span>Load check</span></div>' +
        rowsHtml +
      '</div>' +
    '</div>';
  }

  // ── Step 4: AutoGen (loom hero -> two options matrix) ────────────────────────
  function renderStep4() {
    if (!_st.run && _st.runId) {
      return renderSkeleton('run');
    }
    var run = _st.run || {};
    var running = !isTerminalStatus(run.status);

    if (running) {
      var tel = run.telemetry || {};
      var totalTarget = Math.max(1, Number(tel.totalTarget || 45));
      var placed = Math.min(totalTarget, Number(tel.totalPlaced || 0));
      var pct = Math.max(0, Math.min(100, Math.round((placed / totalTarget) * 100)));
      var phaseKey = String(tel.phase || 'placing');
      var phaseLabel = PHASE_LABELS[phaseKey] || 'Weaving';
      var phaseTxt = tel.message || phaseLabel;
      var bestVal = runScore(run) || (placed > 0 ? Math.round(60 + (placed / totalTarget) * 34) : 0);
      var attemptMatch = String(tel.message || '').match(/attempt\s+(\d+)/i);
      var attemptRaw = attemptMatch
        ? Number(attemptMatch[1])
        : (Number(tel.iteration || tel.attempt || tel.attempts || 0) || 0);
      var attemptKey = attemptRaw > 0 ? String(attemptRaw) : 'init';
      var attemptDisplay = attemptRaw > 0 ? String(attemptRaw) : '—';
      var gapMatch = String(tel.message || '').match(/(\d+)\s*hard\s*rule\s*gaps?/i);
      var gapText = gapMatch
        ? (gapMatch[1] + ' hard rule gap' + (Number(gapMatch[1]) === 1 ? '' : 's') + ' left')
        : (tel.hardViolations === 0 ? 'Zero hard clashes' : 'Balancing constraints');

      var warpLinesSvg = '';
      for (var wc = 0; wc < 24; wc++) {
        var wx = 26 + wc * (948 / 23);
        var wColor = wc % 4 === 0 ? 'rgba(255,154,122,0.34)' : (wc % 2 === 0 ? 'rgba(211,208,238,0.28)' : 'rgba(138,135,191,0.2)');
        warpLinesSvg += '<line class="awf-w-thread" x1="' + wx.toFixed(1) + '" y1="0" x2="' + wx.toFixed(1) + '" y2="250" stroke="' + wColor + '" stroke-width="' + (wc % 4 === 0 ? '1.6' : '1.1') + '" style="--wd:' + ((wc % 6) * 0.25).toFixed(2) + 's"/>';
      }

      var weftSpecs = [
        { y: 26, c: '#ff6b4a', dir: 'l', w: 3.4, dur: '3.2s', op: 0.92, amp: 5 },
        { y: 50, c: '#9b94e8', dir: 'r', w: 2.2, dur: '4.1s', op: 0.68, amp: 4 },
        { y: 74, c: '#ff9a7a', dir: 'l', w: 2.6, dur: '3.6s', op: 0.82, amp: 5 },
        { y: 98, c: '#ecebf7', dir: 'r', w: 1.8, dur: '4.5s', op: 0.56, amp: 4 },
        { y: 122, c: '#ff6b4a', dir: 'l', w: 3.6, dur: '2.9s', op: 0.95, amp: 6 },
        { y: 146, c: '#7e6bd8', dir: 'r', w: 2.6, dur: '3.8s', op: 0.78, amp: 5 },
        { y: 170, c: '#ffd2c6', dir: 'l', w: 2.2, dur: '4.2s', op: 0.7, amp: 4 },
        { y: 194, c: '#ff6b4a', dir: 'r', w: 3.1, dur: '3.4s', op: 0.86, amp: 5 },
        { y: 218, c: '#8a87bf', dir: 'l', w: 2.1, dur: '4.7s', op: 0.62, amp: 4 }
      ];
      var weftPathsSvg = weftSpecs.map(function (ws, idx) {
        var d = 'M -20 ' + ws.y;
        for (var seg = 0; seg < 16; seg++) {
          var sx = -20 + (seg + 0.5) * 65;
          var ex = -20 + (seg + 1) * 65;
          var cy = ws.y + ((seg + idx) % 2 === 0 ? -ws.amp : ws.amp);
          d += ' Q ' + sx.toFixed(1) + ' ' + cy.toFixed(1) + ', ' + ex.toFixed(1) + ' ' + ws.y;
        }
        return '<path class="awf-weft-wave is-' + ws.dir + '" d="' + d + '" stroke="' + ws.c + '" stroke-width="' + ws.w + '" stroke-opacity="' + ws.op + '" fill="none" stroke-linecap="round" stroke-dasharray="62 36" style="animation-duration:' + ws.dur + ';animation-delay:-' + (idx * 0.4).toFixed(1) + 's"/>';
      }).join('');

      var pegsHtml = '';
      for (var pg = 0; pg < 24; pg++) {
        pegsHtml += '<span class="awf-peg' + (pg % 4 === 0 ? ' is-coral' : '') + '"></span>';
      }

      var shuttleHtml = [
        { top: '18%', dir: 'ltr', dur: '3.1s', delay: '0s' },
        { top: '49%', dir: 'rtl', dur: '2.5s', delay: '-0.9s' },
        { top: '80%', dir: 'ltr', dur: '3.7s', delay: '-1.7s' }
      ].map(function (sh) {
        return '<div class="awf-shuttle-lane is-' + sh.dir + '" style="top:' + sh.top + '" aria-hidden="true">' +
          '<span class="awf-ribbon" style="animation-duration:' + sh.dur + ';animation-delay:' + sh.delay + '"></span>' +
          '<span class="awf-shuttle" style="animation-duration:' + sh.dur + ';animation-delay:' + sh.delay + '">' +
            '<svg width="46" height="16" viewBox="0 0 46 16"><path d="M2 8Q13 1 23 1Q33 1 44 8Q33 15 23 15Q13 15 2 8Z" fill="#ff6b4a" stroke="#fff" stroke-width="1.2"/><rect x="15" y="5.4" width="16" height="5.2" rx="2.6" fill="#1d1b3a"/><rect x="19" y="6.6" width="8" height="2.8" rx="1.4" fill="#ffd2c6"/></svg>' +
          '</span>' +
        '</div>';
      }).join('');

      return '<div class="pg" data-awf-key="s4-loom">' +
        '<section class="awf-loom-v2" aria-live="polite">' +
          '<div class="awf-loom-selvedge" aria-hidden="true"></div>' +
          '<header class="awf-loom-hd">' +
            '<div class="awf-loom-title">' +
              '<div class="awf-loom-eyebrow">' +
                '<span class="awf-live-dot"></span>' +
                '<span>Step 4 of 5 · Weft Loom</span>' +
                (run.trackId ? '<span class="awf-loom-tid">' + esc(run.trackId) + '</span>' : '') +
              '</div>' +
              '<h2>Weaving your timetable</h2>' +
              '<p>Live warp and weft threads interlace continuously while the solver explores every feasible combination.</p>' +
            '</div>' +
            '<div class="awf-loom-badges">' +
              '<span class="awf-loom-phase">' + esc(phaseLabel) + '</span>' +
              '<span class="awf-loom-elapsed num">' + esc(formatDuration(run)) + '</span>' +
            '</div>' +
          '</header>' +

          '<div class="awf-weave-stage">' +
            '<div class="awf-loom-beam is-top" aria-hidden="true">' + pegsHtml + '</div>' +
            '<div class="awf-weave-canvas">' +
              '<svg class="awf-weave-svg" viewBox="0 0 1000 250" preserveAspectRatio="none" aria-hidden="true">' +
                warpLinesSvg +
                weftPathsSvg +
              '</svg>' +
              shuttleHtml +
              '<div class="awf-attempt-hero">' +
                '<div class="awf-attempt-ring" data-awf-key="ring-' + esc(attemptKey) + '" aria-hidden="true"></div>' +
                '<span class="awf-attempt-eyebrow"><i class="awf-live-dot"></i>' + (attemptRaw > 0 ? 'Live attempt' : 'Preparing loom') + '</span>' +
                '<div class="awf-attempt-num num" data-awf-key="att-' + esc(attemptKey) + '">' + esc(attemptDisplay) + '</div>' +
                '<div class="awf-attempt-gap">' + esc(gapText) + '</div>' +
                '<div class="awf-attempt-meta num">' + placed + ' / ' + totalTarget + ' periods · ' + pct + '%</div>' +
              '</div>' +
            '</div>' +
            '<div class="awf-loom-beam is-bottom">' +
              '<div class="awf-cloth-fill" style="width:' + pct + '%"></div>' +
            '</div>' +
          '</div>' +

          '<div class="awf-loom-dock">' +
            '<div class="awf-dock-card">' +
              '<span class="awf-dock-lbl">Woven fabric</span>' +
              '<div class="awf-dock-main"><b class="num">' + pct + '%</b><span class="num">' + placed + ' / ' + totalTarget + ' periods</span></div>' +
              '<div class="awf-dock-bar"><i style="width:' + pct + '%"></i></div>' +
            '</div>' +
            '<div class="awf-dock-card is-ring-card">' +
              '<span class="awf-loom-ring" style="background:conic-gradient(#ff6b4a ' + (bestVal * 3.6) + 'deg, rgba(255,255,255,0.12) 0)"><b class="num">' + (bestVal || '—') + '</b></span>' +
              '<div><span class="awf-dock-lbl">Best score</span><div class="awf-dock-sub">Top candidate so far</div></div>' +
            '</div>' +
            '<div class="awf-dock-card">' +
              '<span class="awf-dock-lbl">Current pass</span>' +
              '<div class="awf-dock-main"><b class="num">' + (attemptRaw > 0 ? ('Attempt #' + attemptRaw) : 'Warming up') + '</b><span class="num awf-dock-elapsed">' + esc(formatDuration(run)) + '</span></div>' +
              '<div class="awf-dock-sub">' + esc(phaseLabel) + '</div>' +
            '</div>' +
          '</div>' +

          '<footer class="awf-loom-foot">' +
            '<div class="awf-bobbin-log">' +
              '<span class="awf-bobbin-sp" aria-hidden="true"></span>' +
              '<span>' + esc(phaseTxt) + '</span>' +
            '</div>' +
            '<button type="button" class="awf-loom-stop" id="awf-stop-btn" ' + (_st.stopPending ? 'disabled' : '') + '>' +
              '<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none"></rect></svg>' +
              esc(_st.stopPending ? 'Stopping…' : 'Stop run') +
            '</button>' +
          '</footer>' +
        '</section>' +
      '</div>';
    }

    var results = Array.isArray(run.classResults) ? run.classResults : [];
    if (!results.length) {
      return '<div class="pg" data-awf-key="s4-empty"><div class="cd" style="text-align:center;padding:48px 24px">' +
        '<span class="ch er">' + esc(run.status || 'No options') + '</span>' +
        '<h2 style="margin-top:12px">AutoGen could not produce a timetable</h2>' +
        '<p class="mu sm" style="margin-top:6px">' + esc((run.telemetry && run.telemetry.message) || 'Check conflicts in Step 2 or rules in Rule Book and try again.') + '</p>' +
        '<button type="button" class="bn pr" style="margin-top:16px" data-awf-jump="1">Back to Setup</button>' +
      '</div></div>';
    }

    // Ensure every class has a default best selection
    results.forEach(function (cr) {
      var rCid = String(cr.classId);
      if (!_st.selections[rCid]) _st.selections[rCid] = pickBestOptionForClass(cr);
    });

    var ci = Math.min(_st.ci, results.length - 1);
    var curClass = results[ci];
    var curCid = String(curClass.classId);
    var curBestNum = pickBestOptionForClass(curClass);
    var curPickedNum = Number(_st.selections[curCid] || curBestNum || 1);
    var opt1 = (curClass.options || []).find(function (o) { return Number(o.option) === 1; }) || null;
    var opt2 = (curClass.options || []).find(function (o) { return Number(o.option) === 2; }) || null;
    var viewOptNum = (_st.vo === 2 && opt2) ? 2 : 1;
    var activeOpt = viewOptNum === 2 ? (opt2 || opt1) : (opt1 || opt2);
    var unplacedCnt = optionUnplacedPeriods(activeOpt);
    var hardCnt = Number((activeOpt && activeOpt.hardViolationCount) || 0);
    var chosenCount = results.filter(function (c) { return Boolean(_st.selections[String(c.classId)]); }).length;

    var md = getMasterData();
    var subjectById = buildSubjectById(md);
    var clsDoc = (md.classes || []).find(function (c) { return String(c._id || c.id) === curCid; }) || curClass;
    var thInfo = timingHeadersForClass(clsDoc);
    var teachingHeaders = thInfo.headers.filter(function (h) { return !h.brk; });
    var breakCols = [];
    var seenBrk = false;
    var tColIdx = 0;
    thInfo.headers.forEach(function (h) {
      if (h.brk) { seenBrk = true; return; }
      if (tColIdx > 0 && seenBrk) breakCols.push(tColIdx + 2);
      seenBrk = false;
      tColIdx += 1;
    });
    var slots = (activeOpt && Array.isArray(activeOpt.grid)) ? activeOpt.grid : [];
    var days = activeWorkingDays();
    var wmRows = days.length + 1;

    // Exact Timetable Matrix tab color map (TT_WM_PALETTE + sorted base keys -> 1 unique color per subject)
    var extraSubjectRefs = [];
    if (_st.verifyData && _st.verifyData.remainingWorkload && Array.isArray(_st.verifyData.remainingWorkload.bySubject)) {
      _st.verifyData.remainingWorkload.bySubject.forEach(function (bs) {
        if (bs) extraSubjectRefs.push({ subjectId: bs.subjectId, subject: bs.name || bs.shortName || bs.code || '' });
      });
    }
    var curClassDeptId = String(clsDoc.deptId || '');
    (md.subjects || []).forEach(function (ms) {
      if (ms && (!curClassDeptId || String(ms.deptId || '') === curClassDeptId)) {
        extraSubjectRefs.push({ subjectId: ms._id || ms.id, subject: ms.name || ms.code || '' });
      }
    });
    var wmColorMap = ttWmGetColorMap(slots, extraSubjectRefs, subjectById);

    var breakLinesHtml = breakCols.map(function (col) {
      return '<div class="tt-wm-break-line" style="grid-column:' + col + ';grid-row:1/' + (wmRows + 1) + ';"></div>';
    }).join('');

    var cornerHtml = '<div class="tt-wm-corner" style="grid-column:1;grid-row:1;"><b>' + esc(curClass.className || 'Weekly') + '</b></div>';
    var periodHeadersHtml = teachingHeaders.map(function (h, idx) {
      return '<div class="ph" style="grid-column:' + (idx + 2) + ';grid-row:1;">' +
        '<b>' + esc(h.t) + '</b>' +
        '<span>' + esc(h.s || '') + '</span>' +
      '</div>';
    }).join('');

    var cellsHtml = '';
    days.forEach(function (dShort, dIdx) {
      var gridRow = dIdx + 2;
      cellsHtml += '<div class="dd" style="grid-column:1;grid-row:' + gridRow + ';--r:' + (dIdx + 1) + ';">' +
        '<b>' + esc(dShort) + '</b>' +
        '<span>' + esc(thInfo.label) + '</span>' +
      '</div>';

      var colIdx = 0;
      while (colIdx < teachingHeaders.length) {
        var h = teachingHeaders[colIdx];
        var found = slots.find(function (sl) {
          var sDay = String(sl.day || '').slice(0, 3).toLowerCase();
          var pStart = Number(sl.period || 0);
          return sDay === dShort.toLowerCase() && pStart === h.p;
        });
        if (found) {
          var rawSpan = Math.max(1, Number(found.span || found.duration || 1));
          var span = Math.min(rawSpan, teachingHeaders.length - colIdx);
          var isLab = Boolean(found.isLab || found.part === 'lab' || found.kind === 'lab' || String(found.type || '').toLowerCase() === 'lab');
          var isCombined = Boolean(found.type === 'Combined' || (Array.isArray(found.combinedWith) && found.combinedWith.length > 0));
          var code = found.subjectCode || found.shortName || found.subject || 'SUB';
          var teacherFull = found.teacher || found.teacherName || '—';
          var hall = found.room || found.hallNo || clsDoc.hallNo || '—';
          var pal = ttWmSubjectStyle(found, isLab, wmColorMap, subjectById);
          var startCol = colIdx + 2;
          var endCol = startCol + span;
          var animDir = colIdx >= 3 ? -1 : 1;
          var tagHtml = !isLab && span === 2 ? '<i>Double</i>' : (isCombined ? '<i>Combined</i>' : (isLab ? '<i>Lab</i>' : ''));
          var slotCls = 'slot pc' + (isLab ? ' lab' : '') + (isCombined ? ' combined' : '');
          cellsHtml += '<div class="' + slotCls + '" style="grid-column:' + startCol + '/' + endCol + ';grid-row:' + gridRow + ';--t:' + pal.t + ';--b:' + pal.b + ';--c:' + colIdx + ';--d:' + animDir + ';">' +
            '<div class="cd slot-subject">' + esc(code) + '</div>' +
            '<div class="tc slot-staff">' + esc(teacherFull) + '</div>' +
            '<div class="hl slot-room-row">' + (isCombined ? 'C · ' : '') + esc(hall) + tagHtml + '</div>' +
          '</div>';
          colIdx += span;
          continue;
        }
        var covered = slots.find(function (sl) {
          var sDay = String(sl.day || '').slice(0, 3).toLowerCase();
          var pStart = Number(sl.period || 0);
          var pEnd = pStart + Math.max(1, Number(sl.span || sl.duration || 1)) - 1;
          return sDay === dShort.toLowerCase() && h.p > pStart && h.p <= pEnd;
        });
        if (!covered) {
          cellsHtml += '<div class="awf-wm-empty" style="grid-column:' + (colIdx + 2) + ';grid-row:' + gridRow + ';"></div>';
        }
        colIdx += 1;
      }
    });

    var wmGridHtml = '<div class="tt-wm awf-wm-embed">' +
      '<div style="overflow-x:auto;padding-bottom:4px">' +
        '<div class="tt-wm-grid" style="--wm-cols:' + teachingHeaders.length + ';--wm-days:' + days.length + ';">' +
          cornerHtml + periodHeadersHtml + breakLinesHtml + cellsHtml +
        '</div>' +
      '</div>' +
    '</div>';

    var renderCmpCard = function (optObj, num) {
      var isPicked = curPickedNum === num;
      var isBest = num === curBestNum && Boolean(optObj && optObj.state !== 'failed');
      var isFailed = !optObj || optObj.state === 'failed';
      var gaps = optObj ? Number(optObj.hardViolationCount || 0) : 0;
      var warns = optObj ? Number((optObj.warnings && optObj.warnings.length) || 0) : 0;
      var pref = optObj ? Math.round(Number(optObj.prefScore || 0)) : 0;
      var placed = optionPlacedPeriods(optObj);
      var isShowing = viewOptNum === num;
      return '<div class="awf-cmp-card' + (isPicked ? ' is-chosen' : '') + '">' +
        '<div class="awf-cmp-hd">' +
          '<div class="awf-cmp-tw">' +
            '<span class="awf-cmp-title">Option ' + num + (isShowing ? ' · viewing' : '') + '</span>' +
            (isBest ? '<span class="awf-best-badge">Best</span>' : '') +
          '</div>' +
          '<button type="button" class="awf-pick-opt-btn' + (isPicked ? ' is-picked' : '') + '" data-awf-pick-cls-opt="' + esc(curCid) + '" data-awf-opt-num="' + num + '" data-awf-ci-sync="' + ci + '" ' + (isFailed ? 'disabled' : '') + '>' +
            (isPicked ? '✓ Chosen' : 'Choose') +
          '</button>' +
        '</div>' +
        ((num === 2 && optObj && (optObj.identicalToOption1 || optObj.state === 'identical'))
          ? '<span class="ch ln" style="height:24px;font-size:11px;align-self:flex-start">Matches Option 1 cleanly</span>'
          : '') +
        '<div class="awf-cmp-metrics">' +
          '<div><div class="awf-cmp-mv num ' + (gaps === 0 ? 'is-ok' : 'is-bad') + '">' + gaps + '</div><div class="awf-cmp-ml">Rule gaps</div></div>' +
          '<div><div class="awf-cmp-mv num ' + (warns === 0 ? 'is-ok' : 'is-warn') + '">' + warns + '</div><div class="awf-cmp-ml">Warnings</div></div>' +
          '<div><div class="awf-cmp-mv num">' + pref + '</div><div class="awf-cmp-ml">Preference</div></div>' +
          '<div><div class="awf-cmp-mv num">' + placed + '</div><div class="awf-cmp-ml">Periods</div></div>' +
        '</div>' +
      '</div>';
    };

    var classPickerCardsHtml = results.map(function (cr, idx) {
      var rCid = String(cr.classId);
      var bestNum = pickBestOptionForClass(cr);
      var pickedNum = Number(_st.selections[rCid] || bestNum || 1);
      var isAct = idx === ci;
      var o1 = (cr.options || []).find(function (o) { return Number(o.option) === 1; }) || null;
      var o2 = (cr.options || []).find(function (o) { return Number(o.option) === 2; }) || null;
      var o1Fail = !o1 || o1.state === 'failed';
      var o2Fail = !o2 || o2.state === 'failed';
      var o1Best = bestNum === 1 && !o1Fail;
      var o2Best = bestNum === 2 && !o2Fail;
      var isPickedBest = pickedNum === bestNum;
      return '<div class="awf-cls-tab' + (isAct ? ' is-active' : '') + '">' +
        '<button type="button" class="awf-cls-tab-top" data-awf-ci="' + idx + '">' +
          '<span class="awf-cls-tab-name" title="' + esc(cr.className || ('Class ' + (idx + 1))) + '">' + esc(cr.className || ('Class ' + (idx + 1))) + '</span>' +
          '<span class="awf-cls-tab-badge' + (isPickedBest ? ' is-best' : '') + '">' + (isPickedBest ? 'Best' : ('Opt ' + pickedNum)) + '</span>' +
        '</button>' +
        '<div class="awf-cls-seg" role="group" aria-label="Option for ' + esc(cr.className || ('Class ' + (idx + 1))) + '">' +
          '<button type="button" class="awf-cls-seg-btn' + (pickedNum === 1 ? ' is-picked' : '') + '" data-awf-pick-cls-opt="' + esc(rCid) + '" data-awf-opt-num="1" data-awf-ci-sync="' + idx + '" ' + (o1Fail ? 'disabled' : '') + '>' +
            'Opt 1' + (o1Best ? '<i class="awf-seg-dot" title="Best option"></i>' : '') +
          '</button>' +
          '<button type="button" class="awf-cls-seg-btn' + (pickedNum === 2 ? ' is-picked' : '') + '" data-awf-pick-cls-opt="' + esc(rCid) + '" data-awf-opt-num="2" data-awf-ci-sync="' + idx + '" ' + (o2Fail ? 'disabled' : '') + '>' +
            'Opt 2' + (o2Best ? '<i class="awf-seg-dot" title="Best option"></i>' : '') +
          '</button>' +
        '</div>' +
      '</div>';
    }).join('');

    var sumInfo = selectionSummaryInfo();
    return '<div class="pg" data-awf-key="s4-opts">' +
      '<div class="awf-pg-hd">' +
        '<div class="awf-pg-hd-left"><p class="lb">Step 4 of 5 · AutoGen</p><h1>Two options are ready</h1><p class="mu sm" style="margin-top:4px">Pick the best option per class, or apply one option across all classes. Currently: <b>' + esc(sumInfo.label) + '</b>.</p></div>' +
        renderHeaderFwdBtn() +
      '</div>' +
      '<div class="cd awf-choose-bar">' +
        '<div class="awf-choose-top">' +
          '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<b style="font-size:14.5px">Select option per class</b>' +
            '<span class="ch ok num" style="height:26px;font-size:12px">' + chosenCount + ' of ' + results.length + ' chosen</span>' +
          '</div>' +
          '<div class="awf-bulk-seg" role="group" aria-label="Apply option to all classes">' +
            '<button type="button" class="awf-bulk-btn' + (_st.bulkPickMode === 'best' ? ' is-act' : '') + '" id="awf-pick-best-all-btn">Best for all</button>' +
            '<button type="button" class="awf-bulk-btn' + (_st.bulkPickMode === '1' ? ' is-act' : '') + '" id="awf-pick-all-1-btn">All Opt 1</button>' +
            '<button type="button" class="awf-bulk-btn' + (_st.bulkPickMode === '2' ? ' is-act' : '') + '" id="awf-pick-all-2-btn">All Opt 2</button>' +
          '</div>' +
        '</div>' +
        '<div class="awf-cls-rail" style="--cls-cnt:' + Math.min(6, Math.max(1, results.length)) + '">' + classPickerCardsHtml + '</div>' +
      '</div>' +
      '<div class="cd" style="margin-top:16px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:12px;flex-wrap:wrap">' +
          '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<b style="font-size:16px">' + esc(curClass.className || 'Class') + ' · Option ' + viewOptNum + ' matrix</b>' +
            '<span class="ch num">' + esc(hardCnt === 0 ? 'Hard rules met' : (hardCnt + ' rule clash(es)')) + '</span>' +
            '<span class="ch ' + (unplacedCnt > 0 ? 'er' : '') + ' num">' + unplacedCnt + ' not placed</span>' +
            '<span class="ch ln">' + esc(thInfo.label) + '</span>' +
          '</div>' +
          '<div class="tgl' + (viewOptNum === 2 ? ' r' : '') + '">' +
            '<button type="button" class="' + (viewOptNum === 1 ? 'on' : '') + '" data-awf-vo="1">Preview Opt 1</button>' +
            '<button type="button" class="' + (viewOptNum === 2 ? 'on' : '') + '" data-awf-vo="2">Preview Opt 2</button>' +
          '</div>' +
        '</div>' +
        '<div class="awf-cmp-row">' + renderCmpCard(opt1, 1) + renderCmpCard(opt2, 2) + '</div>' +
        wmGridHtml +
        '<p class="mu sm" style="margin-top:12px">Matches Timetable Matrix tab colors — one distinct hue per subject. Labs show deeper tint with a thick left edge.</p>' +
      '</div>' +
    '</div>';
  }

  // ── Step 5: Saving & 2-pass auto tests ───────────────────────────────────────
  function renderStep5() {
    var okPath = 'M5 12.5l4.5 4.5L19 7';
    var noPath = 'M6 6l12 12M18 6L6 18';
    var wtPath = 'M12 7v5l3 2';
    var fin = _st.s5Phase === 'done';
    var curPhaseIdx = _st.s5Phase === 'pass1' ? 0 : (_st.s5Phase === 'autofix' ? 1 : (_st.s5Phase === 'hold' ? 2 : (_st.s5Phase === 'pass2' ? 3 : 4)));
    var openClashes = countOpenClashes(_st.s5Validation);
    var failLeft = fin && openClashes > 0;
    var tests = _st.s5Tests.length ? _st.s5Tests : buildDefaultTests();
    var tp = fin ? 100 : (_st.s5Phase === 'hold' || _st.s5Phase === 'autofix' ? 100 : Math.min(100, Math.round((Math.max(0, _st.s5ActiveIdx + 1) / 6) * 100)));

    var tphaseText = _st.s5Phase === 'pass1' ? 'Running auto tests, pass 1'
      : _st.s5Phase === 'autofix' ? 'Clashes found. Fixing them automatically'
      : _st.s5Phase === 'hold' ? 'Holding for 1 second, then testing again'
      : _st.s5Phase === 'pass2' ? 'Running auto tests, pass 2'
      : (failLeft ? ('Tests finished with ' + openClashes + ' clash' + (openClashes > 1 ? 'es' : '') + '. Repair, or save as it is') : 'All tests passed');

    var phsHtml = ['Pass 1', 'Auto-fix', 'Hold 1 s', 'Pass 2', 'Result'].map(function (t, i) {
      var bg = (i < curPhaseIdx || (fin && i === 4)) ? '#1d1b3a' : (i === curPhaseIdx ? '#ff6b4a' : '#e4e3ee');
      var fg = i <= curPhaseIdx ? '#1d1b3a' : '#5c5a80';
      return '<div style="flex:1"><div style="height:6px;border-radius:6px;background:' + bg + ';transition:background .3s;margin-bottom:5px"></div><span style="font-size:12px;font-weight:600;color:' + fg + '">' + t + '</span></div>';
    }).join('');

    var rowsHtml = tests.map(function (t, i) {
      var st = t.st;
      if ((_st.s5Phase === 'pass1' || _st.s5Phase === 'pass2') && i === _st.s5ActiveIdx + 1) st = 'r';
      var isFixingRow = _st.s5Phase === 'autofix' && st === 'f';
      var meta = isFixingRow
        ? ['Fixing…', '#ffe0d6', '#b3361b', wtPath, 'run fixing']
        : ({
            p: ['Passed', '#ecebf7', '#3b3770', okPath, ''],
            f: ['Failed', '#fff0eb', '#b3361b', noPath, 'fail'],
            r: ['Running', '#ffd9cf', '#1d1b3a', wtPath, 'run'],
            w: ['Waiting', '#f6f5fb', '#5c5a80', wtPath, ''],
            x: ['Auto-fixed', '#ecebf7', '#3b3770', okPath, '']
          }[st] || ['Waiting', '#f6f5fb', '#5c5a80', wtPath, '']);
      return '<div class="tr tt ' + meta[4] + '" style="animation-delay:' + (i * 70) + 'ms">' +
        '<span class="ti ' + (st === 'p' ? 'pop' : (st === 'x' ? 'pop rot' : '')) + '" style="background:' + meta[1] + ';color:' + meta[2] + '">' +
          ((st === 'r' || isFixingRow) ? '<span class="sp"></span>' : '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" style="stroke-width:2.6"><path d="' + meta[3] + '"></path></svg>') +
        '</span>' +
        '<div style="flex:1"><b style="font-size:13.5px">' + esc(t.n) + '</b><p class="mu sm">' + esc(isFixingRow ? 'Auto-fix is reassigning conflicting slots…' : t.d) + '</p></div>' +
        '<span class="ch" style="background:' + meta[1] + ';color:' + meta[2] + '">' + meta[0] + '</span>' +
      '</div>';
    }).join('');

    var ws = activeWorkspace();
    var wsName = (ws && ws.name) || _st.newName || 'Workspace';
    var firstClash = (_st.s5Validation && ((_st.s5Validation.mixedClashes && _st.s5Validation.mixedClashes[0]) || (_st.s5Validation.externalClashes && _st.s5Validation.externalClashes[0]))) || null;

    var s5SumInfo = selectionSummaryInfo();
    var s5ClassSummary = ((_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : []).map(function (cr) {
      var cid = String(cr.classId);
      return (cr.className || cid) + ': Opt ' + (_st.selections[cid] || pickBestOptionForClass(cr));
    }).join(' · ');

    return '<div class="pg" data-awf-key="s5">' +
      '<div class="awf-pg-hd">' +
        '<div class="awf-pg-hd-left"><p class="lb">Step 5 of 5</p><h1>Saving</h1><p class="mu sm" style="margin-top:4px">' + esc(tphaseText) + (s5ClassSummary ? ' — ' + esc(s5ClassSummary) : '') + '</p></div>' +
      '</div>' +
      '<div class="awf-s5-grid">' +
        '<div class="cd">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><b>Auto tests on ' + esc(s5SumInfo.label) + '</b><span class="ch">' + (curPhaseIdx <= 2 ? 'Pass 1' : 'Pass 2') + '</span></div>' +
          '<div style="display:flex;gap:6px;margin:14px 0 10px">' + phsHtml + '</div>' +
          '<div class="pb"><i style="width:' + tp + '%"></i></div>' +
          (_st.s5Phase === 'autofix'
            ? '<div class="awf-autofix-banner" role="status" aria-live="polite">' +
                '<span class="awf-autofix-sp" aria-hidden="true"></span>' +
                '<div style="flex:1;min-width:0">' +
                  '<b>Auto-fix is running…</b>' +
                  '<p>Automatically reassigning conflicting teacher and hall slots (' + openClashes + ' clash' + (openClashes === 1 ? '' : 'es') + ' detected).</p>' +
                '</div>' +
                '<span class="awf-autofix-pill">Fixing</span>' +
              '</div>'
            : '') +
          (_st.s5Phase === 'hold'
            ? '<div style="margin-top:12px;display:flex;align-items:center;gap:12px"><span class="sm" style="font-weight:600">Holding for 1 second</span><div class="pb" style="flex:1;height:8px"><i style="animation:awf-drn .9s linear both;background:#ff6b4a"></i></div></div>'
            : '') +
          '<div style="margin-top:8px">' + rowsHtml + '</div>' +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:16px">' +
          (failLeft
            ? '<div class="awf-clash-box">' +
                '<b style="color:#b3361b">' + openClashes + ' clash' + (openClashes > 1 ? 'es' : '') + ' still open</b>' +
                '<p class="sm" style="color:#b3361b;margin:4px 0 12px">' + esc((firstClash && (firstClash.reason || firstClash.message)) || 'Repair runs AutoGen again to fix open clashes, then tests run once more. You can also save as it is.') + '</p>' +
                (_st.s5RepairError ? '<p class="sm" style="color:#991b1b;font-weight:700;margin-bottom:10px">' + esc(_st.s5RepairError) + '</p>' : '') +
                '<button type="button" class="bn co" id="awf-repair-btn" ' + (_st.s5Repairing || _st.runStarting || _st.s5RepairUsed ? 'disabled' : '') + '>' +
                  (_st.s5Repairing ? '<span class="awf-btn-sp is-dark" aria-hidden="true"></span>Starting repair…' : (_st.s5RepairUsed ? 'Repair run started' : 'Repair with AutoGen')) +
                '</button>' +
              '</div>'
            : '') +
          '<div class="cd">' +
            '<b>Save and export</b>' +
            '<p class="mu sm" style="margin-bottom:12px">Workspace: ' + esc(wsName) + '</p>' +
            (_st.s5Error ? '<p class="sm" style="color:#b3361b;margin-bottom:10px">' + esc(_st.s5Error) + '</p>' : '') +
            '<button type="button" class="bn pr" id="awf-save-btn" style="width:100%" ' + (!fin || _st.s5Applying || _st.s5Saved ? 'disabled' : '') + '>' +
              esc(_st.s5Saved ? ('Saved to ' + wsName) : (_st.s5Applying ? 'Saving…' : 'Save to workspace')) +
            '</button>' +
            '<button type="button" class="bn" id="awf-export-xlsx-btn" style="width:100%;margin-top:10px" ' + (!fin || _st.s5Exporting ? 'disabled' : '') + '>' +
              '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"></path></svg>' +
              esc(_st.s5Exported ? 'Downloaded .xlsx' : (_st.s5Exporting ? 'Building .xlsx…' : 'Export .xlsx')) +
            '</button>' +
            '<p class="mu sm" style="margin-top:10px">Export downloads the .xlsx straight away. No page change.</p>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ── History View ─────────────────────────────────────────────────────────────
  function renderHistory() {
    var all = Array.isArray(_st.historyRuns) ? _st.historyRuns : [];
    var now = Date.now();
    var last30 = all.filter(function (r) {
      return r.createdAt && (now - new Date(r.createdAt).getTime()) <= 30 * 86400000;
    }).length;
    var scores = all.map(runScore).filter(function (v) { return v > 0; });
    var best = scores.length ? Math.max.apply(null, scores) : 0;
    var durs = all.map(function (r) {
      var ms = Number((r.telemetry && r.telemetry.elapsedMs) || 0);
      if (!ms && r.startedAt && r.completedAt) ms = new Date(r.completedAt).getTime() - new Date(r.startedAt).getTime();
      return ms > 0 ? ms : 0;
    }).filter(Boolean);
    var avgMs = durs.length ? Math.round(durs.reduce(function (a, b) { return a + b; }, 0) / durs.length) : 0;
    var avgTxt = avgMs ? (Math.floor(avgMs / 60000) + 'm ' + String(Math.round((avgMs % 60000) / 1000)).padStart(2, '0') + 's') : '—';
    var inUse = all.filter(function (r) { return r.applyState && r.applyState.status === 'applied'; }).length;

    var stats = [
      { l: 'Runs this term', v: all.length, s: last30 + ' in the last 30 days' },
      { l: 'Best score', v: best || '—', s: all.length ? ('Latest: ' + formatWhen(all[0].createdAt)) : 'No runs yet' },
      { l: 'Average time', v: avgTxt, s: '5 min safety cap' },
      { l: 'Drafts in use', v: inUse, s: 'of ' + all.length + ' runs' }
    ];

    var filterNames = ['All', 'Whole batch', 'Fill gaps', 'Improve', 'Repair'];
    var filtered = all.filter(function (r) {
      return _st.rf === 'All' || runModeLabel(r) === _st.rf;
    });

    var last8 = all.slice(0, 8).reverse();
    var barsHtml = last8.length
      ? last8.map(function (r, i) {
          var v = runScore(r) || 65;
          var h = Math.max(12, Math.round((Math.max(60, v) - 60) * 3.2));
          var isLast = i === last8.length - 1;
          return '<div class="awf-bar-col"><span class="sm num" style="font-weight:600">' + v + '</span><div class="awf-bar" style="height:' + h + 'px;background:' + (isLast ? '#ff6b4a' : '#3b3770') + '"></div></div>';
        }).join('')
      : '<p class="mu sm">Run AutoGen to see score trends.</p>';

    return '<div data-awf-key="hist" style="display:flex;flex-direction:column;gap:22px">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap">' +
        '<div><p class="lb">AutoGen</p><h1 style="font-size:30px;font-weight:700;letter-spacing:-.01em">Run history</h1><p class="mu sm" style="margin-top:4px">Every run, its best score and what happened to its drafts.</p></div>' +
        '<button type="button" class="bn pr" id="awf-new-run-btn"><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>New run</button>' +
      '</div>' +
      '<div class="awf-hist-stats">' +
        stats.map(function (k) {
          return '<div class="cd pg" style="padding:16px 20px"><span class="lb">' + esc(k.l) + '</span><div class="num" style="font-size:30px;font-weight:700;margin-top:4px">' + esc(k.v) + '</div><p class="mu sm">' + esc(k.s) + '</p></div>';
        }).join('') +
      '</div>' +
      '<div class="awf-hist-grid">' +
        '<div style="display:flex;flex-direction:column;gap:12px">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            filterNames.map(function (f) {
              var on = _st.rf === f;
              return '<button type="button" class="ch" data-awf-rf="' + esc(f) + '" style="height:34px;background:' + (on ? '#1d1b3a' : '#fff') + ';color:' + (on ? '#fff' : '#1d1b3a') + ';border:1px solid ' + (on ? '#1d1b3a' : '#e4e3ee') + '">' + esc(f) + '</button>';
            }).join('') +
          '</div>' +
          (_st.historyLoading && !all.length
            ? renderSkeleton('history')
            : (filtered.length
                ? filtered.map(function (r) {
                    var sc = runScore(r);
                    var applied = r.applyState && r.applyState.status === 'applied';
                    var statusTxt = applied ? 'Draft in use' : String(r.status || 'completed');
                    var stBg = applied ? '#1d1b3a' : (r.status === 'failed' ? '#fff0eb' : '#ecebf7');
                    var stFg = applied ? '#fff' : (r.status === 'failed' ? '#b3361b' : '#3b3770');
                    var clsLabel = r.batch ? ('Batch ' + formatBatchRange(r.batch)) : (r.trackId || 'Run');
                    return '<div class="rr">' +
                      '<span class="rg" style="background:conic-gradient(#3b3770 ' + (sc * 3.6) + 'deg,#ecebf7 0)"><b class="num">' + (sc || '—') + '</b></span>' +
                      '<div style="flex:1;min-width:0"><b>' + esc(runModeLabel(r)) + ' · ' + esc(clsLabel) + '</b><p class="mu sm">' + esc(formatWhen(r.createdAt)) + ' · ' + esc(formatDuration(r)) + ' · ' + esc(r.startedBy || 'Coordinator') + '</p></div>' +
                      '<span class="ch" style="background:' + stBg + ';color:' + stFg + '">' + esc(statusTxt) + '</span>' +
                      '<button type="button" class="bn s" data-awf-open-run="' + esc(String(r._id)) + '">Open</button>' +
                    '</div>';
                  }).join('')
                : '<div class="cd"><p class="mu sm" style="text-align:center;padding:18px 0">No matching runs found for this filter.</p></div>')) +
        '</div>' +
        '<div class="cd" style="position:sticky;top:24px">' +
          '<b>Best score per run</b><p class="mu sm">Last 8 runs</p>' +
          '<div class="awf-bars">' + barsHtml + '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ── Root Render ──────────────────────────────────────────────────────────────
  function render() {
    var isRuns = _st.viewMode === 'runs';
    var contentHtml = '';
    if (_loadingBoot && !isRuns && !_st.run) {
      contentHtml = renderSkeleton('boot');
    } else if (isRuns) {
      contentHtml = renderHistory();
    } else if (_st.step === 1) {
      contentHtml = renderStep1();
    } else if (_st.step === 2) {
      contentHtml = renderStep2();
    } else if (_st.step === 3) {
      contentHtml = renderStep3();
    } else if (_st.step === 3.5) {
      contentHtml = renderStepStaffAssign();
    } else if (_st.step === 4) {
      contentHtml = renderStep4();
    } else {
      contentHtml = renderStep5();
    }

    var sessionChipHtml = (!isRuns && _st.sessionTrackId)
      ? '<span class="awf-session-chip" title="Session progress saved in DB and hashed in sessionStorage"><i></i><span class="awf-session-chip-lbl">' + esc(_st.sessionTrackId) + '</span></span>'
      : '';

    return '<div class="awf">' +
      '<div class="awf-wrap"><div class="awf-toprow">' +
        (!isRuns ? ('<div class="awf-top-left">' + renderBackHoverBtn() + renderStepper() + '</div>') : '<div style="flex:1"></div>') +
        '<div style="display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap">' + sessionChipHtml + renderViewToggleHtml() + '</div>' +
      '</div></div>' +
      '<div class="awf-body">' +
        (_st.runError && !isRuns ? '<div class="awf-verify-alert" style="margin-bottom:14px">' + esc(_st.runError) + '</div>' : '') +
        contentHtml +
      '</div>' +
    '</div>';
  }

  // ── Event handlers ───────────────────────────────────────────────────────────
  function setNavBusy(dir, label) {
    _st.navBusy = Boolean(dir);
    _st.navBusyDir = dir || '';
    _st.navBusyLabel = label || '';
  }

  async function handleForward() {
    if (_st.navBusy || _st.runStarting) return;
    if (_st.step === 1) {
      if (!_st.selectedClassIds.length) return;
      // Do NOT create a new workspace at Step 1 — defer creation until Step 5 Save!
      _st.step = 2;
      _st.verifyData = null;
      renderAndBind();
      persistSessionDb('active');
      runVerifyMatrices();
      return;
    }
    if (_st.step === 2) {
      setNavBusy('fwd', 'Loading subjects & rules…');
      renderAndBind();
      setTimeout(function () {
        setNavBusy('', '');
        _st.step = 3;
        renderAndBind();
      }, 120);
      return;
    }
    if (_st.step === 3) {
      // Keep assigned -> go to Step 3.5 Subject -> Teacher assignment sub-page (not in pills)
      if (_st.staffingMode !== 'restaff') {
        setNavBusy('fwd', 'Loading staff assignment…');
        renderAndBind();
        setTimeout(function () {
          setNavBusy('', '');
          _st.step = 3.5;
          renderAndBind();
        }, 120);
        return;
      }
      setNavBusy('fwd', 'Starting AutoGen…');
      renderAndBind();
      try {
        await startAutoGenRun();
      } finally {
        setNavBusy('', '');
        renderAndBind();
      }
      return;
    }
    if (_st.step === 3.5) {
      setNavBusy('fwd', 'Saving staff & starting AutoGen…');
      _st.staffLinkError = '';
      renderAndBind();
      try {
        await saveDraftStaffLinks();
        await startAutoGenRun();
      } catch (err) {
        _st.staffLinkError = err.message || 'Could not save staff links.';
        showMsg(_st.staffLinkError, 'error');
      } finally {
        setNavBusy('', '');
        renderAndBind();
      }
      return;
    }
    if (_st.step === 4) {
      setNavBusy('fwd', 'Running auto tests…');
      renderAndBind();
      var results = (_st.run && _st.run.classResults) || [];
      results.forEach(function (cr) {
        var rCid = String(cr.classId);
        if (!_st.selections[rCid]) _st.selections[rCid] = pickBestOptionForClass(cr);
      });
      setTimeout(function () {
        setNavBusy('', '');
        _st.step = 5;
        renderAndBind();
        startStep5Tests();
      }, 120);
    }
  }

  function onRootClick(e) {
    var t = e.target;
    if (!t || !t.closest) return;

    var viewBtn = t.closest('[data-awf-view]');
    if (viewBtn) {
      var mode = viewBtn.getAttribute('data-awf-view');
      _st.viewMode = mode === 'runs' ? 'runs' : 'studio';
      if (_st.viewMode === 'runs') loadHistoryRuns();
      renderAndBind();
      return;
    }

    if (t.closest('#awf-new-run-btn')) {
      stopPolling();
      clearStep5Timers();
      clearLastSessionTrack();
      _lastSavedSig = '';
      var keepWs = _st.workspaces;
      var keepRef = _st.refWorkspaceId;
      var keepCat = _st.conditionsCatalog;
      var keepConds = _st.selectedConditions;
      var keepHist = _st.historyRuns;
      _st = createInitialState();
      _st.workspaces = keepWs;
      _st.refWorkspaceId = keepRef;
      _st.conditionsCatalog = keepCat;
      _st.selectedConditions = keepConds;
      _st.historyRuns = keepHist;
      syncRunIdToUrl('', '');
      renderAndBind();
      return;
    }

    var jumpBtn = t.closest('[data-awf-jump]');
    if (jumpBtn && !jumpBtn.disabled) {
      var targetStep = Number(jumpBtn.getAttribute('data-awf-jump'));
      if (targetStep >= 1 && targetStep <= 5) {
        _st.step = targetStep;
        if (targetStep === 2 && !_st.verifyData) runVerifyMatrices();
        renderAndBind();
      }
      return;
    }

    var batchBtn = t.closest('[data-awf-batch]');
    if (batchBtn) {
      _st.batch = batchBtn.getAttribute('data-awf-batch') || '';
      _st.selectedClassIds = [];
      _st.accountedClassIds = null;
      _st.verifyData = null;
      renderAndBind();
      return;
    }

    var clsBtn = t.closest('[data-awf-pick-cls]');
    if (clsBtn) {
      var cid = clsBtn.getAttribute('data-awf-pick-cls');
      var idx = _st.selectedClassIds.indexOf(cid);
      _st.selectedClassIds = idx > -1
        ? _st.selectedClassIds.filter(function (x) { return x !== cid; })
        : _st.selectedClassIds.concat(cid);
      _st.verifyData = null;
      renderAndBind();
      return;
    }

    var stratBtn = t.closest('[data-awf-strategy]');
    if (stratBtn && !stratBtn.disabled) {
      var strat = stratBtn.getAttribute('data-awf-strategy');
      _st.strategy = strat === 'fix' ? 'fix' : 'overwrite';
      _st.wsMode = _st.strategy === 'fix' ? 'existing' : 'new';
      if (_st.wsMode === 'existing' && !_st.workspaceId && _st.workspaces.length) {
        _st.workspaceId = String(_st.workspaces[0]._id);
      }
      renderAndBind();
      return;
    }

    var staffBtn = t.closest('[data-awf-staff]');
    if (staffBtn) {
      _st.staffingMode = staffBtn.getAttribute('data-awf-staff') === 'restaff' ? 'restaff' : 'keep';
      renderAndBind();
      return;
    }

    if (t.closest('[data-awf-day-toggle]')) {
      _st.saturdayMode = _st.saturdayMode === 'Mode 2' ? 'Mode 1' : 'Mode 2';
      _st.verifyData = null;
      renderAndBind();
      return;
    }

    var fixTile = t.closest('[data-awf-fix-cid]');
    if (fixTile) {
      var fcid = fixTile.getAttribute('data-awf-fix-cid');
      var curList = Array.isArray(_st.accountedClassIds) ? _st.accountedClassIds.slice() : [];
      var fi = curList.indexOf(fcid);
      if (fi > -1) curList.splice(fi, 1);
      else curList.push(fcid);
      _st.accountedClassIds = curList;
      runVerifyMatrices();
      return;
    }

    var laneBtn = t.closest('[data-awf-lane-bulk]');
    if (laneBtn) {
      var laneKey = laneBtn.getAttribute('data-awf-lane-bulk');
      var makeFixed = laneBtn.getAttribute('data-awf-lane-next') === '1';
      var md = getMasterData();
      var clsById = {};
      (md.classes || []).forEach(function (c) { clsById[String(c._id || c.id)] = c; });
      var set = new Set(Array.isArray(_st.accountedClassIds) ? _st.accountedClassIds : []);
      ((_st.verifyData && _st.verifyData.departments) || []).forEach(function (d) {
        (d.classes || []).forEach(function (c) {
          var full = clsById[String(c.classId)] || {};
          var lk = 'Batch ' + formatBatchRange(full.batch || c.batch || 'General');
          if (lk === laneKey) {
            if (makeFixed) set.add(String(c.classId));
            else set.delete(String(c.classId));
          }
        });
      });
      _st.accountedClassIds = Array.from(set);
      runVerifyMatrices();
      return;
    }

    var ftabBtn = t.closest('[data-awf-ftab]');
    if (ftabBtn) {
      _st.ftab = ftabBtn.getAttribute('data-awf-ftab') === 'rm' ? 'rm' : 'wl';
      renderAndBind();
      return;
    }

    var voBtn = t.closest('[data-awf-vo]');
    if (voBtn) {
      _st.vo = Number(voBtn.getAttribute('data-awf-vo')) === 2 ? 2 : 1;
      renderAndBind();
      return;
    }

    var ciBtn = t.closest('[data-awf-ci]');
    if (ciBtn) {
      _st.ci = Math.max(0, Number(ciBtn.getAttribute('data-awf-ci')) || 0);
      var cResults = (_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : [];
      var targetCr = cResults[_st.ci];
      if (targetCr) {
        var tCid = String(targetCr.classId);
        _st.vo = Number(_st.selections[tCid] || pickBestOptionForClass(targetCr));
      }
      renderAndBind();
      return;
    }

    var pickClsOptBtn = t.closest('[data-awf-pick-cls-opt]');
    if (pickClsOptBtn && !pickClsOptBtn.disabled) {
      var pCid = pickClsOptBtn.getAttribute('data-awf-pick-cls-opt');
      var pOpt = Number(pickClsOptBtn.getAttribute('data-awf-opt-num'));
      var syncCi = pickClsOptBtn.getAttribute('data-awf-ci-sync');
      if (pCid && (pOpt === 1 || pOpt === 2)) {
        _st.selections[pCid] = pOpt;
        _st.bulkPickMode = 'custom';
        if (syncCi !== null && syncCi !== '') _st.ci = Math.max(0, Number(syncCi) || 0);
        _st.vo = pOpt;
        _st.s5Saved = false;
        _st.s5Validation = null;
        renderAndBind();
      }
      return;
    }

    if (t.closest('#awf-pick-best-all-btn')) {
      var bResults = (_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : [];
      bResults.forEach(function (cr) {
        _st.selections[String(cr.classId)] = pickBestOptionForClass(cr);
      });
      _st.bulkPickMode = 'best';
      var bCurCr = bResults[_st.ci];
      if (bCurCr) _st.vo = Number(_st.selections[String(bCurCr.classId)] || 1);
      _st.s5Saved = false;
      _st.s5Validation = null;
      renderAndBind();
      return;
    }

    if (t.closest('#awf-pick-all-1-btn') || t.closest('#awf-pick-all-2-btn')) {
      var allOptNum = t.closest('#awf-pick-all-2-btn') ? 2 : 1;
      var aResults = (_st.run && Array.isArray(_st.run.classResults)) ? _st.run.classResults : [];
      aResults.forEach(function (cr) {
        var avail = (cr.options || []).find(function (o) { return Number(o.option) === allOptNum && o.state !== 'failed'; });
        if (avail) _st.selections[String(cr.classId)] = allOptNum;
      });
      _st.bulkPickMode = String(allOptNum);
      var aCurCr = aResults[_st.ci];
      if (aCurCr) _st.vo = Number(_st.selections[String(aCurCr.classId)] || allOptNum);
      _st.s5Saved = false;
      _st.s5Validation = null;
      renderAndBind();
      return;
    }

    var openRunBtn = t.closest('[data-awf-open-run]');
    if (openRunBtn) {
      openRun(openRunBtn.getAttribute('data-awf-open-run'));
      return;
    }

    if (t.closest('#awf-stop-btn')) {
      stopActiveRun();
      return;
    }

    if (t.closest('#awf-save-btn')) {
      saveToWorkspace();
      return;
    }

    if (t.closest('#awf-export-xlsx-btn')) {
      exportGeneratedXlsx();
      return;
    }

    if (t.closest('#awf-repair-btn')) {
      repairWithAutoGen();
      return;
    }

    if (t.closest('#awf-back-btn')) {
      if (_st.step > 1 && !_st.navBusy && !_st.runStarting) {
        setNavBusy('back', 'Going back…');
        renderAndBind();
        setTimeout(function () {
          setNavBusy('', '');
          if (_st.step === 3.5) _st.step = 3;
          else if (_st.step === 4) _st.step = _st.staffingMode === 'restaff' ? 3 : 3.5;
          else _st.step -= 1;
          renderAndBind();
        }, 120);
      }
      return;
    }

    if (t.closest('#awf-fwd-btn')) {
      handleForward();
      return;
    }

    var rfBtn = t.closest('[data-awf-rf]');
    if (rfBtn) {
      _st.rf = rfBtn.getAttribute('data-awf-rf') || 'All';
      renderAndBind();
      return;
    }

    if (t.closest('#awf-selall-btn')) {
      var batchCls = getBatchClasses(_st.batch);
      var allIds = batchCls.map(function (c) { return String(c._id || c.id); });
      var allOn = allIds.length > 0 && allIds.every(function (id) { return _st.selectedClassIds.indexOf(id) > -1; });
      _st.selectedClassIds = allOn ? [] : allIds;
      _st.verifyData = null;
      renderAndBind();
      return;
    }

    var ddToggle = t.closest('[data-awf-dd-toggle]');
    if (ddToggle) {
      var dKey = ddToggle.getAttribute('data-awf-dd-toggle');
      if (_st.openDdKey === dKey) {
        _st.openDdKey = '';
        _st.ddSearch = '';
      } else {
        _st.openDdKey = dKey;
        _st.ddSearch = '';
      }
      renderAndBind();
      if (_st.openDdKey && _mountEl) {
        var inp = _mountEl.querySelector('.awf-dd-search');
        if (inp && typeof inp.focus === 'function') inp.focus();
      }
      return;
    }

    var staffCiBtn = t.closest('[data-awf-staff-ci]');
    if (staffCiBtn) {
      _st.staffAssignCi = Math.max(0, Number(staffCiBtn.getAttribute('data-awf-staff-ci')) || 0);
      _st.openDdKey = '';
      _st.ddSearch = '';
      renderAndBind();
      return;
    }

    var ddPick = t.closest('[data-awf-dd-pick]');
    if (ddPick) {
      var pKey = ddPick.getAttribute('data-awf-dd-pick') || '';
      var pVal = ddPick.getAttribute('data-awf-dd-val') || '';
      if (pKey.indexOf('staff|') === 0) {
        var parts = pKey.split('|');
        if (parts.length >= 4) {
          var sKey = parts[1] + '|' + parts[2] + '|' + parts[3];
          _st.staffLinkDrafts[sKey] = pVal || '';
          _st.openDdKey = '';
          _st.ddSearch = '';
          renderAndBind();
          return;
        }
      }
      var sep = pKey.indexOf(':');
      if (sep > 0) {
        var pCid = pKey.slice(0, sep);
        var pField = pKey.slice(sep + 1);
        _st.openDdKey = '';
        _st.ddSearch = '';
        // If assigning a Main Advisor who matches current Second Advisor, auto-clear Second Advisor
        if (pField === 'advisorTeacherId' && pVal) {
          var clsObj = getSelectedClasses().find(function (c) { return String(c._id || c.id) === pCid; });
          if (clsObj) {
            var curMeta = getEffectiveMeta(clsObj);
            if (String(curMeta.secondaryAdvisorTeacherId || '') === String(pVal)) {
              stageClassMetaField(pCid, 'secondaryAdvisorTeacherId', '');
            }
          }
        }
        stageClassMetaField(pCid, pField, pVal);
        return;
      }
    }

    if (_st.openDdKey && !t.closest('.awf-dd')) {
      _st.openDdKey = '';
      _st.ddSearch = '';
      renderAndBind();
    }
  }

  function onRootChange(e) {
    var t = e.target;
    if (!t) return;
    if (t.matches('[data-awf-meta-cls]')) {
      var cid = t.getAttribute('data-awf-meta-cls');
      var field = t.getAttribute('data-awf-meta-field');
      stageClassMetaField(cid, field, t.value || '');
      return;
    }
    if (t.id === 'awf-ws-select') {
      _st.workspaceId = t.value || '';
      _st.pendingClassMetaMap = {};
      _st.metaDrafts = {};
      loadPendingClassMeta(_st.workspaceId).then(renderAndBind);
    }
  }

  function onRootInput(e) {
    var t = e.target;
    if (!t) return;
    if (t.id === 'awf-ws-name') {
      _st.newName = t.value || '';
      return;
    }
    if (t.matches && t.matches('[data-awf-dd-search]')) {
      _st.ddSearch = t.value || '';
      renderAndBind();
    }
  }

  function onDocKeydown(e) {
    if (e && e.key === 'Escape' && _st.openDdKey) {
      _st.openDdKey = '';
      _st.ddSearch = '';
      renderAndBind();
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

  // Minimal zero-dependency DOM morpher so CSS transitions (.vp, .tgl, .tsw, .op, .pb, .awf-bar)
  // animate smoothly in place instead of being destroyed by innerHTML replacement.
  function syncAttrs(oldEl, newEl) {
    var oldAttrs = oldEl.attributes;
    var newAttrs = newEl.attributes;
    for (var i = oldAttrs.length - 1; i >= 0; i--) {
      var an = oldAttrs[i].name;
      if (!newEl.hasAttribute(an)) oldEl.removeAttribute(an);
    }
    for (var j = 0; j < newAttrs.length; j++) {
      var name = newAttrs[j].name;
      var val = newAttrs[j].value;
      if (oldEl.getAttribute(name) !== val) oldEl.setAttribute(name, val);
    }
  }

  function morphChildren(oldParent, newParent) {
    var oldList = oldParent.childNodes;
    var newList = newParent.childNodes;
    var max = Math.max(oldList.length, newList.length);
    for (var i = 0; i < max; i++) {
      var o = oldParent.childNodes[i];
      var n = newParent.childNodes[i];
      if (!n) {
        if (o) oldParent.removeChild(o);
        i--; max--;
        continue;
      }
      if (!o) {
        oldParent.appendChild(n.cloneNode(true));
        continue;
      }
      morphNode(o, n);
    }
  }

  function morphNode(oldNode, newNode) {
    if (oldNode.nodeType !== newNode.nodeType) {
      oldNode.parentNode.replaceChild(newNode.cloneNode(true), oldNode);
      return;
    }
    if (oldNode.nodeType === 3) {
      if (oldNode.nodeValue !== newNode.nodeValue) oldNode.nodeValue = newNode.nodeValue;
      return;
    }
    if (oldNode.nodeType !== 1) return;
    if (oldNode.tagName !== newNode.tagName || oldNode.getAttribute('data-awf-key') !== newNode.getAttribute('data-awf-key')) {
      oldNode.parentNode.replaceChild(newNode.cloneNode(true), oldNode);
      return;
    }
    var tag = oldNode.tagName.toUpperCase();
    var isFocused = typeof document !== 'undefined' && document.activeElement === oldNode;
    syncAttrs(oldNode, newNode);
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (!isFocused && oldNode.value !== newNode.value) oldNode.value = newNode.value;
      if (oldNode.checked !== newNode.checked) oldNode.checked = newNode.checked;
      return;
    }
    if (tag === 'OPTION') {
      var sel = newNode.hasAttribute('selected');
      if (oldNode.selected !== sel) oldNode.selected = sel;
    }
    morphChildren(oldNode, newNode);
    if (tag === 'SELECT' && !isFocused) {
      var selOpt = Array.prototype.find.call(newNode.options || [], function (op) { return op.hasAttribute('selected'); });
      if (selOpt && oldNode.value !== selOpt.value) oldNode.value = selOpt.value;
    }
  }

  function renderAndBind() {
    if (!_mountEl) return;
    var html = render();
    if (!_mountEl.querySelector('.awf') || typeof document === 'undefined' || !document.createElement) {
      _mountEl.innerHTML = html;
    } else {
      var temp = document.createElement('div');
      temp.innerHTML = html;
      morphChildren(_mountEl, temp);
    }
    attachListeners(_mountEl);
    syncTopbarViewsSlot();
    scheduleSessionSave();
  }

  function mount(containerEl, opts) {
    _mountEl = containerEl || (typeof document !== 'undefined' ? document.getElementById('tt-full-page-container') : null);
    var isFresh = Boolean(opts && opts.fresh);
    if (isFresh) {
      stopPolling();
      clearStep5Timers();
      clearLastSessionTrack();
      _lastSavedSig = '';
      _st = createInitialState();
    }
    if (opts && opts.workspaceId) {
      _st.refWorkspaceId = String(opts.workspaceId);
      if (opts.explicitWorkspace) {
        _st.workspaceId = String(opts.workspaceId);
        _st.wsMode = 'existing';
      }
    }
    if (_mountEl) attachListeners(_mountEl);
    syncTopbarViewsSlot();
    bootstrapData(
      opts && opts.runId ? String(opts.runId) : '',
      opts && opts.sessionTrackId ? String(opts.sessionTrackId) : '',
      isFresh
    );
  }

  function unmount() {
    stopPolling();
    clearStep5Timers();
    if (_sessionSaveTimer) {
      clearTimeout(_sessionSaveTimer);
      _sessionSaveTimer = null;
      if (hasMeaningfulProgress()) persistSessionDb();
    }
    syncRunIdToUrl('', '');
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
    } else if (_mountEl && _st.runId && _st.run && !isTerminalStatus(_st.run.status)) {
      schedulePoll(_st.runId);
    }
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('keydown', onDocKeydown);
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
    _renderMiniGridForTest: function () { return renderStep4(); }
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.TTAutogen = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
