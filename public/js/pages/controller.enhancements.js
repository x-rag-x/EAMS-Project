/**
 * public/js/pages/controller.enhancements.js
 * Controller v4.1 modular enhancements:
 * - Universal Muster Skeleton Loaders (CtrlSkeleton) for all controller tabs
 * - Phase 5: Entity 360 helpers (openClass360, openFaculty360), Exports Hub helper
 * - Phase 6: Executive Briefing & Session-scoped Saved Views (CtrlSavedViews)
 * - Phase 7: Consistent fetch wrapper (CtrlHttp) with AbortController, request dedup, and SSE stale guard
 */
(function (global) {
  'use strict';

  // ── Universal Muster Skeleton Loader Engine (DOM-only, zero innerHTML XSS) ──
  function _el(tag, className, styleObj) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (styleObj) {
      Object.keys(styleObj).forEach(function (k) { node.style[k] = styleObj[k]; });
    }
    return node;
  }

  var CtrlSkeleton = {
    tableRows: function (tbodyOrId, cols, rows) {
      var el = typeof tbodyOrId === 'string' ? document.getElementById(tbodyOrId) : tbodyOrId;
      if (!el) return;
      cols = Math.max(1, cols || 6);
      rows = Math.max(1, rows || 6);
      var frag = document.createDocumentFragment();
      var widths = ['82%', '68%', '56%', '74%', '48%', '64%', '78%', '52%', '60%', '70%'];
      for (var r = 0; r < rows; r++) {
        var tr = _el('tr', 'ctrl-skel-row');
        tr.setAttribute('aria-hidden', 'true');
        for (var c = 0; c < cols; c++) {
          var td = document.createElement('td');
          var line = _el('div', 'ctrl-skel-line', { width: widths[(r + c) % widths.length] });
          td.appendChild(line);
          tr.appendChild(td);
        }
        frag.appendChild(tr);
      }
      el.textContent = '';
      el.appendChild(frag);
    },

    cards: function (containerOrId, count) {
      var el = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!el) return;
      count = Math.max(1, count || 6);
      var grid = _el('div', 'ctrl-skel-card-grid');
      grid.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < count; i++) {
        var card = _el('div', 'ctrl-skel-card');
        var head = _el('div', 'ctrl-skel-card-head');
        head.appendChild(_el('div', 'ctrl-skel-line ctrl-skel-line--lg'));
        head.appendChild(_el('div', 'ctrl-skel-pill'));
        card.appendChild(head);
        card.appendChild(_el('div', 'ctrl-skel-line', { width: '92%' }));
        card.appendChild(_el('div', 'ctrl-skel-line ctrl-skel-line--sm'));
        grid.appendChild(card);
      }
      el.textContent = '';
      el.appendChild(grid);
    },

    list: function (containerOrId, count) {
      var el = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!el) return;
      count = Math.max(1, count || 5);
      var wrap = _el('div', 'ctrl-skel-list');
      wrap.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < count; i++) {
        var item = _el('div', 'ctrl-skel-list-item');
        item.appendChild(_el('div', 'ctrl-skel-avatar'));
        var body = _el('div', 'ctrl-skel-list-body');
        body.appendChild(_el('div', 'ctrl-skel-line', { width: i % 2 === 0 ? '72%' : '60%' }));
        body.appendChild(_el('div', 'ctrl-skel-line ctrl-skel-line--sm', { width: i % 2 === 0 ? '48%' : '54%' }));
        item.appendChild(body);
        item.appendChild(_el('div', 'ctrl-skel-pill'));
        wrap.appendChild(item);
      }
      el.textContent = '';
      el.appendChild(wrap);
    },

    chart: function (containerOrId) {
      var el = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!el) return;
      var wrap = _el('div', 'ctrl-skel-chart');
      wrap.setAttribute('aria-hidden', 'true');
      var heights = ['42%', '68%', '56%', '84%', '74%', '62%', '90%', '78%'];
      for (var i = 0; i < heights.length; i++) {
        wrap.appendChild(_el('div', 'ctrl-skel-bar', { height: heights[i] }));
      }
      el.textContent = '';
      el.appendChild(wrap);
    },

    form: function (containerOrId, fields) {
      var el = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!el) return;
      fields = Math.max(2, fields || 4);
      var wrap = _el('div', 'ctrl-skel-form');
      wrap.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < fields; i++) {
        var field = _el('div', 'ctrl-skel-field');
        field.appendChild(_el('div', 'ctrl-skel-line ctrl-skel-line--sm', { width: '44%' }));
        field.appendChild(_el('div', 'ctrl-skel-line ctrl-skel-line--lg', { width: '88%' }));
        field.appendChild(_el('div', 'ctrl-skel-line', { width: '70%' }));
        wrap.appendChild(field);
      }
      el.textContent = '';
      el.appendChild(wrap);
    },

    kpiStart: function (ids) {
      if (!Array.isArray(ids)) return;
      ids.forEach(function (id) {
        var node = document.getElementById(id);
        if (node) node.classList.add('ctrl-kpi-loading');
      });
    },

    kpiEnd: function (ids) {
      if (!Array.isArray(ids)) return;
      ids.forEach(function (id) {
        var node = document.getElementById(id);
        if (node) node.classList.remove('ctrl-kpi-loading');
      });
    }
  };

  // ── Phase 7 (7.1, 7.4): Consistent fetch wrapper with AbortController & GET dedup ──
  var _inFlightGets = new Map();
  var _navAbortController = null;

  function resetNavigationAbort() {
    if (_navAbortController) {
      try { _navAbortController.abort(); } catch (_) {}
    }
    _navAbortController = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    return _navAbortController ? _navAbortController.signal : undefined;
  }

  function getAuthToken() {
    if (typeof global.getToken === 'function') return global.getToken();
    return sessionStorage.getItem('token') || localStorage.getItem('token') || '';
  }

  function request(url, opts) {
    opts = opts || {};
    var method = String(opts.method || 'GET').toUpperCase();
    if (method === 'GET' && !opts.noDedup && _inFlightGets.has(url)) {
      return _inFlightGets.get(url);
    }

    var headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    var token = getAuthToken();
    if (token && !headers.Authorization) {
      headers.Authorization = 'Bearer ' + token;
    }

    var fetchOpts = {
      method: method,
      headers: headers,
      signal: opts.signal || (_navAbortController ? _navAbortController.signal : undefined)
    };
    if (opts.body !== undefined) {
      fetchOpts.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }

    var p = fetch(url, fetchOpts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) {
          var reason = (typeof global.resolveAuthLogoutReason === 'function')
            ? global.resolveAuthLogoutReason(data)
            : 'timeout';
          if (typeof global.doLogout === 'function') {
            global.doLogout(reason);
          } else if (typeof global.dbToast === 'function') {
            global.dbToast((data && data.error) || 'Your session has expired. Please sign in again.', 'error');
          }
          throw new Error((data && data.error) || 'Unauthorized');
        }
        if (res.status === 403) {
          if (typeof global.dbToast === 'function') global.dbToast(data.error || 'Access denied for your role.', 'warning');
          throw new Error(data.error || 'Forbidden');
        }
        if (!res.ok || (data && data.error)) {
          throw new Error((data && data.error) || ('Request failed (' + res.status + ')'));
        }
        return data;
      });
    }).finally(function () {
      if (method === 'GET') _inFlightGets.delete(url);
    });

    if (method === 'GET' && !opts.noDedup) {
      _inFlightGets.set(url, p);
    }
    return p;
  }

  // ── Phase 7 (7.2): SSE stale-data state helper ──
  var CtrlSSEGuard = {
    markStale: function (reason) {
      var ind = document.getElementById('topbar-live-status');
      var txt = document.getElementById('topbar-live-text');
      if (ind) {
        ind.classList.remove('live');
        ind.classList.add('stale');
        ind.title = reason || 'Live stream disconnected; polling active (data may be slightly stale)';
      }
      if (txt) txt.textContent = 'Polling (Stale)';
    },
    markFresh: function () {
      var ind = document.getElementById('topbar-live-status');
      var txt = document.getElementById('topbar-live-text');
      if (ind) {
        ind.classList.remove('stale');
        ind.classList.add('live');
        ind.title = 'Real-time SSE Stream';
      }
      if (txt) txt.textContent = 'Live';
    }
  };

  // ── Phase 6 (6.5): Session-scoped Saved Filters/Views ──
  var CtrlSavedViews = {
    save: function (key, stateObj) {
      try {
        sessionStorage.setItem('ctrlView:' + key, JSON.stringify(stateObj || {}));
      } catch (_) {}
    },
    load: function (key) {
      try {
        var raw = sessionStorage.getItem('ctrlView:' + key);
        return raw ? JSON.parse(raw) : null;
      } catch (_) {
        return null;
      }
    },
    clear: function (key) {
      try { sessionStorage.removeItem('ctrlView:' + key); } catch (_) {}
    }
  };

  // ── Phase 5 (5.3, 5.9): Entity 360 & Audited Exports Hub helpers ──
  function openClass360(classId) {
    if (!classId) return;
    if (typeof global.openClassLiveDrawer === 'function') {
      global.openClassLiveDrawer(classId);
    } else if (typeof global.openClassDrawer === 'function') {
      global.openClassDrawer(classId);
    } else if (typeof global.nav === 'function') {
      global.nav('timetable', 'view');
    }
  }

  function openFaculty360(query) {
    if (typeof global.nav === 'function') {
      global.nav('staff', 'directory');
    }
    if (query) {
      setTimeout(function () {
        var input = document.getElementById('faculty-search-input');
        if (input) {
          input.value = query;
          if (typeof global.filterFacultyDirectory === 'function') global.filterFacultyDirectory();
        }
      }, 150);
    }
  }

  function downloadAuditedExport(kind) {
    var urls = {
      defaulters: '/api/controller/export/defaulters.csv',
      daily: '/api/controller/reports/export/daily',
      punctuality: '/api/controller/reports/export/punctuality'
    };
    var url = urls[kind];
    if (!url) return;
    var token = getAuthToken();
    fetch(url, { headers: token ? { Authorization: 'Bearer ' + token } : {} })
      .then(function (res) {
        if (!res.ok) throw new Error('Export failed (' + res.status + ')');
        return res.blob();
      })
      .then(function (blob) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'controller-' + kind + '-export.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      })
      .catch(function (err) {
        if (typeof global.dbToast === 'function') global.dbToast(err.message || 'Export failed', 'error');
      });
  }

  global.CtrlSkeleton = CtrlSkeleton;
  global.CtrlHttp = {
    request: request,
    resetNavigationAbort: resetNavigationAbort
  };
  global.CtrlSSEGuard = CtrlSSEGuard;
  global.CtrlSavedViews = CtrlSavedViews;
  global.openClass360 = openClass360;
  global.openFaculty360 = openFaculty360;
  global.downloadAuditedExport = downloadAuditedExport;
})(window);
