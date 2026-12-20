/**
 * Muster Shared Export Trigger
 * Routes every export button click through the high-security authorization pipeline:
 * 1. Updates the clicked export button with spinner + Preparing... -> Creating... -> Redirecting...
 * 2. Creates a draft ExportHistory (+ TimetableExport when applicable) with a unique TR-EXP-XXXXXX
 * 3. Receives a single-use 8-character access code
 * 4. Redirects to /export/authorize?trackId=...&code=<8CHR>
 */
(function (global) {
  'use strict';

  var _lastClickedBtn = null;
  var _lastClickedAt = 0;

  function resetAllButtons() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('.muster-export-btn-loading, [data-muster-orig-html]').forEach(function (btn) {
      setButtonPhase(btn, 'reset');
    });
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('button, [role="button"]') : null;
      if (btn) {
        _lastClickedBtn = btn;
        _lastClickedAt = Date.now();
      }
    }, true);
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', resetAllButtons);
    window.addEventListener('pageshow', resetAllButtons);
  }

  function ensureSpinnerCss() {
    if (typeof document === 'undefined' || document.getElementById('muster-export-spinner-css')) return;
    var style = document.createElement('style');
    style.id = 'muster-export-spinner-css';
    style.textContent =
      '@keyframes musterExportSpin{to{transform:rotate(360deg)}}' +
      '.muster-export-btn-loading{opacity:0.88!important;cursor:wait!important;pointer-events:none!important;}' +
      '.muster-export-spinner{width:13px;height:13px;border-radius:50%;border:2px solid currentColor;border-top-color:transparent;display:inline-block;vertical-align:-2px;margin-right:6px;flex-shrink:0;animation:musterExportSpin 0.7s linear infinite;}';
    (document.head || document.documentElement).appendChild(style);
  }

  function resolveButton(explicitBtn) {
    if (explicitBtn && explicitBtn.nodeType === 1 && document.contains(explicitBtn)) return explicitBtn;
    if (_lastClickedBtn && (Date.now() - _lastClickedAt) < 15000 && document.contains(_lastClickedBtn)) {
      return _lastClickedBtn;
    }
    return null;
  }

  function setButtonPhase(explicitBtn, phase) {
    var btn = resolveButton(explicitBtn);
    if (!btn) return null;
    if (btn.classList && (btn.classList.contains('is-busy') || btn.getAttribute('aria-busy') === 'true')) {
      return null;
    }
    ensureSpinnerCss();

    if (phase === 'reset') {
      if (btn.dataset.musterOrigHtml !== undefined) {
        btn.innerHTML = btn.dataset.musterOrigHtml;
        delete btn.dataset.musterOrigHtml;
      }
      if (btn.dataset.musterOrigDisabled !== undefined) {
        btn.disabled = btn.dataset.musterOrigDisabled === 'true';
        delete btn.dataset.musterOrigDisabled;
      } else {
        btn.disabled = false;
      }
      btn.classList.remove('muster-export-btn-loading');
      return btn;
    }

    if (btn.dataset.musterOrigHtml === undefined) {
      btn.dataset.musterOrigHtml = btn.innerHTML;
      btn.dataset.musterOrigDisabled = String(Boolean(btn.disabled));
    }

    var labelMap = {
      preparing: 'Preparing\u2026',
      creating: 'Creating\u2026',
      redirecting: 'Redirecting\u2026'
    };
    var label = labelMap[phase] || 'Preparing\u2026';
    btn.disabled = true;
    btn.classList.add('muster-export-btn-loading');
    btn.innerHTML = '<span class="muster-export-spinner" aria-hidden="true"></span><span>' + label + '</span>';
    return btn;
  }

  function getAuthToken() {
    if (typeof global.getToken === 'function') {
      try { return global.getToken(); } catch (_) {}
    }
    try {
      return localStorage.getItem('eams_token') || localStorage.getItem('token') || '';
    } catch (_) {
      return '';
    }
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onloadend = function () {
        var res = String(reader.result || '');
        var idx = res.indexOf('base64,');
        resolve(idx !== -1 ? res.slice(idx + 7) : res);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  function notifyError(msg) {
    if (typeof global.dbToast === 'function') {
      global.dbToast(msg, 'error');
    } else if (typeof global.dbToast === 'function') {
      global.dbToast(msg, 'err');
    } else if (typeof global.toast === 'function') {
      global.toast(msg, 'error');
    } else if (typeof global.customAlert === 'function') {
      global.customAlert(msg, 'Export Notice');
    } else if (global.MusterPopup && typeof global.MusterPopup.alert === 'function') {
      global.MusterPopup.alert(msg, 'Export Notice');
    } else {
      console.error('[MusterExport]', msg);
    }
  }

  async function trigger(opts) {
    opts = opts || {};
    var btn = opts.manageButton === false ? null : setButtonPhase(opts.button, opts.initialPhase || 'preparing');

    var payload = {
      reportType: opts.reportType || 'custom-export',
      format: (opts.format || 'xlsx').toLowerCase() === 'csv' ? 'xlsx' : (opts.format || 'xlsx').toLowerCase(),
      sourcePortal: opts.sourcePortal || '',
      sourcePage: opts.sourcePage || window.location.pathname || '',
      filters: opts.filters || {},
      dateRange: opts.dateRange || {},
      copy: opts.copy || undefined,
      env: opts.env || undefined,
      kind: opts.kind || undefined,
      title: opts.title || undefined,
      options: opts.options || undefined,
      studentId: opts.studentId || undefined,
      teacherId: opts.teacherId || undefined,
      threshold: opts.threshold !== undefined ? opts.threshold : undefined,
      payloadSnapshot: opts.payloadSnapshot || undefined
    };

    try {
      setButtonPhase(btn, 'preparing');
      var token = getAuthToken();
      var res = await fetch('/api/export/request', {
        method: 'POST',
        credentials: 'include',
        headers: Object.assign(
          { 'Content-Type': 'application/json' },
          token ? { 'Authorization': 'Bearer ' + token } : {}
        ),
        body: JSON.stringify(payload)
      });

      var json = await res.json().catch(function () { return {}; });
      if (!res.ok || !json.ok || !json.data || !json.data.redirectUrl) {
        var errMsg = (json && json.error) || 'Failed to initiate export authorization.';
        setButtonPhase(btn, 'reset');
        notifyError(errMsg);
        if (res.status === 403 && json && json.details === 'NO_STUDENT_EXPORT') {
          return null;
        }
        throw new Error(errMsg);
      }

      if (typeof opts.onAuthorized === 'function') {
        try { await opts.onAuthorized(json.data); } catch (_) {}
      }

      var rawRedirect = json && json.data && json.data.redirectUrl;
      var safeRedirect = (typeof safeHref === 'function')
        ? safeHref(rawRedirect)
        : (rawRedirect && /^\/(?!\/|\\)/.test(String(rawRedirect)) ? rawRedirect : '#');
      if (opts.openInNewTab) {
        if (btn) setButtonPhase(btn, 'reset');
        if (safeRedirect && safeRedirect !== '#') window.open(safeRedirect, '_blank', 'noopener,noreferrer');
      } else {
        if (btn) setTimeout(function () { setButtonPhase(btn, 'reset'); }, 4000);
        if (safeRedirect && safeRedirect !== '#') window.location.href = safeRedirect;
      }
      return json.data;
    } catch (err) {
      setButtonPhase(btn, 'reset');
      throw err;
    }
  }

  async function triggerRows(opts) {
    opts = opts || {};
    setButtonPhase(opts.button, 'preparing');
    return trigger({
      button: opts.button,
      initialPhase: 'preparing',
      reportType: opts.reportType || 'table-export',
      format: (opts.format && opts.format.toLowerCase() !== 'csv') ? opts.format.toLowerCase() : 'xlsx',
      sourcePortal: opts.sourcePortal || '',
      sourcePage: opts.sourcePage || window.location.pathname || '',
      filters: opts.filters || {},
      dateRange: opts.dateRange || {},
      title: opts.title || opts.fileName || undefined,
      payloadSnapshot: {
        fileName: opts.fileName || undefined,
        headers: Array.isArray(opts.headers) ? opts.headers : [],
        rows: Array.isArray(opts.rows) ? opts.rows : [],
        recordCount: Array.isArray(opts.rows) ? opts.rows.length : 0
      }
    });
  }

  global.MusterExport = {
    trigger: trigger,
    triggerRows: triggerRows,
    blobToBase64: blobToBase64,
    setButtonPhase: setButtonPhase
  };
})(window);
