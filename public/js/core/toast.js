/* ============================================================================
 * Toast engine — one system for the whole app.
 *
 * Every page shows its messages through `dbToast`. The older helpers
 * (`showToast`, `toast`, `errToast`) are kept as thin aliases so untouched
 * pages keep working, and every alias renders the same stacked toast.
 *
 * Toasts no longer replace each other: each call creates its own card in the
 * bottom-right stack. Up to DB_TOAST_MAX_VISIBLE cards are shown at a time;
 * the rest wait their turn and appear one by one as space frees up. A saving
 * card stays until its result arrives and is then updated in place.
 * ========================================================================== */

var _toastQueue = [];          // calls made while the page loader is still on screen
var _loaderActive = true;
var _dbToastTimer = null;      // legacy handle (kept for pages that read it)
var _dbToastDuration = 2000;   // legacy base duration (kept for pages that read it)

var DB_TOAST_MAX_VISIBLE = 4;
var DB_TOAST_DURATION = { success: 2400, info: 2800, warn: 4200, error: 4800, saving: 0 };
var DB_TOAST_LEAVE_MS = 200;

var _dbToastStackEl = null;
var _dbToastItems = [];
var _dbToastPending = [];
var _dbToastSavingItem = null;
var _dbToastSeq = 0;

var _DB_TOAST_ICONS = {
  success: 'check',
  error: 'x-circle',
  warn: 'alert-triangle',
  info: 'info-circle'
};

/* ── small helpers ───────────────────────────────────────────────────────── */

function _dbToastNormState(state) {
  var s = String(state || 'info').toLowerCase();
  if (s === 'warning') return 'warn';
  if (s === 'danger' || s === 'failed' || s === 'failure') return 'error';
  if (s === 'black') return 'info';
  if (['saving', 'success', 'error', 'warn', 'info'].indexOf(s) === -1) return 'info';
  return s;
}

function _dbToastIcon(name) {
  var ic = document.createElement('re-icon');
  ic.setAttribute('icon', name);
  return ic;
}

function _dbToastTextNode(msg) {
  var span = document.createElement('span');
  span.className = 'db-toast-text';
  var text = msg == null ? '' : String(msg);
  // Safely parse a leading <re-icon icon="...">...</re-icon> without innerHTML; all remaining text is plain text.
  var iconPrefix = text.match(/^\s*<re-icon\s+icon=["']([a-z0-9_-]+)["'][^>]*><\/re-icon>\s*/i);
  if (iconPrefix) {
    span.appendChild(_dbToastIcon(iconPrefix[1]));
    var rest = text.slice(iconPrefix[0].length);
    if (rest) span.appendChild(document.createTextNode(' ' + rest));
  } else {
    span.textContent = text;
  }
  return span;
}

function _ensureDbToastContainer() {
  if (_dbToastStackEl && document.body && document.body.contains(_dbToastStackEl)) {
    return _dbToastStackEl;
  }
  var el = document.getElementById('db-toast');
  if (!el && document.body) {
    el = document.createElement('div');
    el.id = 'db-toast';
    document.body.appendChild(el);
  }
  if (!el) return null;
  el.classList.add('db-toast-stack');
  _dbToastStackEl = el;
  return el;
}

function _dbToastIsLoaderVisible() {
  var pl = document.getElementById('page-loader');
  if (!pl) return false;
  return pl.style.display !== 'none' && !pl.classList.contains('loader-fade');
}

/* ── card lifecycle ──────────────────────────────────────────────────────── */

function _dbToastBuildBody(msg, state, changes) {
  var body = document.createElement('div');
  body.className = 'db-toast-body';

  var title = document.createElement('div');
  title.className = 'db-toast-title';
  var icon = _DB_TOAST_ICONS[state];
  if (icon) {
    var ic = _dbToastIcon(icon);
    ic.className = 'db-toast-icon';
    title.appendChild(ic);
    title.appendChild(document.createTextNode(' '));
  }
  title.appendChild(_dbToastTextNode(msg));
  body.appendChild(title);

  if (changes) {
    var sub = document.createElement('div');
    sub.className = 'db-toast-sub';
    sub.textContent = changes;
    body.appendChild(sub);
  }
  return body;
}

function _dbToastAnimateBar(entry, ms) {
  var bar = entry.el && entry.el.querySelector('.db-toast-bar');
  if (!bar) return;
  bar.style.transition = 'none';
  bar.style.transform = 'scaleX(1)';
  bar.getBoundingClientRect();
  bar.style.transition = 'transform ' + ms + 'ms linear';
  bar.style.transform = 'scaleX(0)';
}

function _dbToastStartTimer(entry, ms) {
  if (!entry || entry.state === 'saving') return;
  var duration = typeof ms === 'number' ? ms : (DB_TOAST_DURATION[entry.state] || 2600);
  entry.duration = duration;
  entry.remaining = duration;
  _dbToastAnimateBar(entry, duration);
  clearTimeout(entry.timer);
  entry.timer = setTimeout(function () { _dbToastDismiss(entry); }, duration);
}

function _dbToastPauseTimer(entry) {
  if (!entry || !entry.timer) return;
  clearTimeout(entry.timer);
  entry.timer = null;
  var bar = entry.el && entry.el.querySelector('.db-toast-bar');
  if (!bar || !entry.duration) return;
  var computed = window.getComputedStyle(bar).transform;
  var scale = 1;
  if (computed && computed !== 'none') {
    var m = computed.match(/matrix\(([^,]+)/);
    if (m) scale = parseFloat(m[1]);
  }
  entry.remaining = Math.max(80, Math.round(scale * entry.duration));
  bar.style.transition = 'none';
  bar.style.transform = 'scaleX(' + scale + ')';
}

function _dbToastResumeTimer(entry) {
  if (!entry || entry.state === 'saving' || entry.dismissed) return;
  _dbToastStartTimer(entry, Math.max(80, entry.remaining || entry.duration || 2600));
}

function _dbToastAttachHover(entry) {
  if (!entry.el) return;
  entry.el.addEventListener('mouseenter', function () { _dbToastPauseTimer(entry); });
  entry.el.addEventListener('mouseleave', function () { _dbToastResumeTimer(entry); });
  entry.el.addEventListener('focusin', function () { _dbToastPauseTimer(entry); });
  entry.el.addEventListener('focusout', function () { _dbToastResumeTimer(entry); });
}

function _dbToastMount(entry) {
  var stack = _ensureDbToastContainer();
  if (!stack) {
    _dbToastPending.push(entry);
    return;
  }

  var el = document.createElement('div');
  el.className = 'db-toast-item ' + entry.state;
  el.setAttribute('role', entry.state === 'error' ? 'alert' : 'status');
  el.setAttribute('aria-live', entry.state === 'error' ? 'assertive' : 'polite');

  if (entry.state !== 'saving') {
    var bar = document.createElement('div');
    bar.className = 'db-toast-bar';
    el.appendChild(bar);
  }

  if (entry.state === 'saving') {
    var spin = document.createElement('div');
    spin.className = 'db-spin';
    el.appendChild(spin);
  }

  var close = document.createElement('button');
  close.type = 'button';
  close.className = 'db-toast-close';
  close.setAttribute('aria-label', 'Dismiss this message');
  close.appendChild(_dbToastIcon('x'));
  close.addEventListener('click', function () { _dbToastDismiss(entry, true); });
  el.appendChild(close);

  el.appendChild(_dbToastBuildBody(entry.msg, entry.state, entry.changes));

  stack.appendChild(el);
  entry.el = el;
  entry.dismissed = false;
  _dbToastItems.push(entry);

  requestAnimationFrame(function () {
    requestAnimationFrame(function () { el.classList.add('show'); });
  });

  _dbToastAttachHover(entry);

  if (entry.state === 'saving') {
    _dbToastSavingItem = entry;
  } else {
    _dbToastStartTimer(entry);
  }
}

function _dbToastRefresh(entry, msg, state, changes) {
  entry.msg = msg;
  entry.state = state;
  entry.changes = changes;
  entry.dismissed = false;

  var el = entry.el;
  if (!el) return;

  clearTimeout(entry.timer);
  entry.timer = null;

  el.className = 'db-toast-item ' + state + ' show';
  el.setAttribute('role', state === 'error' ? 'alert' : 'status');
  el.setAttribute('aria-live', state === 'error' ? 'assertive' : 'polite');

  var spin = el.querySelector('.db-spin');
  if (spin) spin.remove();

  var bar = el.querySelector('.db-toast-bar');
  if (state !== 'saving' && !bar) {
    bar = document.createElement('div');
    bar.className = 'db-toast-bar';
    el.insertBefore(bar, el.firstChild);
  } else if (state === 'saving' && bar) {
    bar.remove();
  }

  var oldBody = el.querySelector('.db-toast-body');
  var newBody = _dbToastBuildBody(msg, state, changes);
  if (oldBody) oldBody.replaceWith(newBody); else el.appendChild(newBody);

  if (state === 'saving') {
    _dbToastSavingItem = entry;
    return;
  }
  if (state !== 'saving') _dbToastStartTimer(entry);
}

function _dbToastDismiss(entry, instant) {
  if (!entry || entry.dismissed) return;
  entry.dismissed = true;
  clearTimeout(entry.timer);
  entry.timer = null;
  if (_dbToastSavingItem === entry) _dbToastSavingItem = null;

  var idx = _dbToastItems.indexOf(entry);
  if (idx !== -1) _dbToastItems.splice(idx, 1);

  var el = entry.el;
  if (!el || !el.parentNode) {
    _dbToastPump();
    return;
  }
  el.classList.remove('show');
  setTimeout(function () {
    if (el.parentNode) el.remove();
    _dbToastPump();
  }, instant ? 0 : DB_TOAST_LEAVE_MS);
}

function _dbToastPump() {
  if (_dbToastPending.length === 0) return;
  if (_dbToastItems.length >= DB_TOAST_MAX_VISIBLE) return;
  var next = _dbToastPending.shift();
  if (!next) return;
  if (!document.body) { _dbToastPending.unshift(next); return; }
  _dbToastMount(next);
}

/* ── public API ──────────────────────────────────────────────────────────── */

/**
 * Show one toast card.
 * @param {string} msg    Plain-English sentence.
 * @param {string} state  'saving' | 'success' | 'error' | 'warn' | 'info'
 * @param {string} [changes]  Optional second line.
 * @param {object} [opts]     { key, force }
 */
function dbToast(msg, state, changes, opts) {
  var o = (opts && typeof opts === 'object') ? opts : {};
  var s = _dbToastNormState(state);

  // Nothing can be painted before <body> exists: hold the message.
  if (!document.body && !o.force) {
    _toastQueue.push([msg, state, changes, opts]);
    return;
  }

  // The splash loader owns the screen; show queued messages once it fades.
  if (!o.force && s !== 'saving' && _dbToastIsLoaderVisible()) {
    _toastQueue.push([msg, state, changes, opts]);
    return;
  }

  _loaderActive = false;

  // A result always lands on the saving card it belongs to.
  if (s !== 'saving' && _dbToastSavingItem && _dbToastSavingItem.el && !_dbToastSavingItem.dismissed) {
    var live = _dbToastSavingItem;
    _dbToastSavingItem = null;
    _dbToastRefresh(live, msg, s, changes);
    return;
  }

  var entry = { id: ++_dbToastSeq, msg: msg, state: s, changes: changes, key: o.key || null, dismissed: false };
  if (s !== 'saving' && _dbToastItems.length >= DB_TOAST_MAX_VISIBLE) {
    _dbToastPending.push(entry);
    return;
  }
  _dbToastMount(entry);
}

function flushToastQueue() {
  _loaderActive = false;
  if (_toastQueue.length === 0) return;
  var queued = _toastQueue;
  _toastQueue = [];
  queued.forEach(function (args) {
    if (!args) return;
    // A spinner whose result never arrived is pointless after load.
    if (_dbToastNormState(args[1]) === 'saving') return;
    dbToast(args[0], args[1], args[2], Object.assign({}, args[3], { force: true }));
  });
}

function clearDbToasts() {
  _dbToastPending = [];
  _dbToastItems.slice().forEach(function (entry) { _dbToastDismiss(entry, true); });
}

/* Legacy aliases: same stack, same look. */
function showToast(msg, type) {
  return dbToast(msg, _dbToastNormState(type));
}
var showT = showToast;

var _actionToast = { interval: null };

function actionToast(opts) {
  if (opts.key && window._lastActionToastKey === opts.key) return;
  if (opts.key) window._lastActionToastKey = opts.key;
  clearActionToastTimers();
  var old = document.getElementById('action-toast');
  if (old) { old.classList.remove('at-show'); old.remove(); }
  var duration = (typeof opts.duration === 'number') ? opts.duration : 5;
  var remaining = duration;
  var toast = document.createElement('div');
  toast.id = 'action-toast';
  toast.innerHTML =
    '<div class="at-bar-track"><div class="at-bar-fill" id="at-bar-fill"></div></div>' +
    '<div class="at-body">' +
    '<div class="at-left">' +
    '<div class="at-title"></div>' +
    '<div class="at-sub"></div>' +
    '</div>' +
    '<div class="at-right">' +
    '<span class="at-timer" id="at-timer"></span>' +
    '<button class="at-cancel" type="button"></button>' +
    '</div>' +
    '</div>';
  toast.querySelector('.at-title').textContent = opts.title || '';
  toast.querySelector('.at-sub').textContent = opts.message || '';
  toast.querySelector('.at-timer').textContent = String(remaining);
  toast.querySelector('.at-cancel').textContent = opts.confirmText || 'Cancel';
  document.body.appendChild(toast);
  requestAnimationFrame(function () {
    requestAnimationFrame(function () { toast.classList.add('at-show'); });
  });
  var barFill = document.getElementById('at-bar-fill');
  if (barFill) {
    barFill.style.transition = 'none';
    barFill.style.transform = 'scaleX(1)';
    barFill.getBoundingClientRect();
    barFill.style.transition = 'transform ' + duration + 's linear';
    barFill.style.transform = 'scaleX(0)';
  }
  var timerEl = document.getElementById('at-timer');
  function dismiss(runConfirm) {
    clearActionToastTimers();
    toast.classList.remove('at-show');
    toast.classList.add('at-hide');
    setTimeout(function () { if (toast.parentNode) toast.remove(); }, 420);
    if (runConfirm && typeof opts.onConfirm === 'function') {
      try { opts.onConfirm(); } catch (e) { console.error(e); }
    }
  }
  _actionToast.interval = setInterval(function () {
    remaining--;
    if (timerEl) timerEl.textContent = remaining;
    if (remaining <= 0) { dismiss(true); }
  }, 1000);
  toast.querySelector('.at-cancel').addEventListener('click', function (e) {
    e.preventDefault();
    dismiss(false);
    if (typeof opts.onCancel === 'function') opts.onCancel();
  });
  window._activeActionToastDismiss = dismiss;
}

function clearActionToastTimers() {
  if (_actionToast.interval) { clearInterval(_actionToast.interval); _actionToast.interval = null; }
}

// A page script that ran before <body> existed leaves its message in the queue.
// Release it once the page is parsed, unless the splash loader is still up.
if (typeof document !== 'undefined' && document.addEventListener) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      if (_toastQueue.length && !_dbToastIsLoaderVisible()) flushToastQueue();
    });
  }
}

// Global window exposure for unified app-wide access
if (typeof window !== 'undefined') {
  window.showToast = showToast;
  window.showT = showToast;
  window.dbToast = dbToast;
  window.dbtoast = dbToast;
  window.toast = function (msg, type) {
    return dbToast(msg, _dbToastNormState(type));
  };
  window.flushToastQueue = flushToastQueue;
  window.actionToast = actionToast;
  window.clearActionToastTimers = clearActionToastTimers;
  window.clearDbToasts = clearDbToasts;

  /* ── Universal CSS Skeleton HTML Builders ─────────────────────────────── */
  function _skInline(width) {
    return '<span class="ui-skeleton ui-skeleton-inline" style="width:' + (width || '42px') + ';" aria-hidden="true"></span>';
  }
  function _skCards(count, withBtn) {
    var cards = [];
    var n = count || 6;
    for (var i = 0; i < n; i++) {
      cards.push(
        '<div class="ui-skeleton-card" aria-hidden="true">' +
        '<div class="ui-skeleton-header">' +
        '<div class="ui-skeleton ui-skeleton-avatar"></div>' +
        '<div style="flex:1;min-width:0;">' +
        '<div class="ui-skeleton ui-skeleton-title" style="width:' + (68 + (i % 3) * 10) + '%;"></div>' +
        '<div class="ui-skeleton ui-skeleton-line" style="width:' + (42 + (i % 2) * 14) + '%;"></div>' +
        '</div>' +
        '</div>' +
        '<div class="ui-skeleton-pills">' +
        '<div class="ui-skeleton ui-skeleton-pill"></div>' +
        '<div class="ui-skeleton ui-skeleton-pill"></div>' +
        '</div>' +
        (withBtn ? '<div class="ui-skeleton ui-skeleton-btn"></div>' : '') +
        '</div>'
      );
    }
    return '<div class="ui-skeleton-grid" aria-busy="true" aria-label="Loading">' + cards.join('') + '</div>';
  }
  function _skList(count) {
    var rows = [];
    var n = count || 5;
    for (var i = 0; i < n; i++) {
      rows.push(
        '<div class="ui-skeleton-row" aria-hidden="true">' +
        '<div class="ui-skeleton ui-skeleton-avatar" style="width:36px;height:36px;"></div>' +
        '<div style="flex:1;min-width:0;">' +
        '<div class="ui-skeleton ui-skeleton-title" style="width:' + (40 + (i % 3) * 14) + '%;height:13px;"></div>' +
        '<div class="ui-skeleton ui-skeleton-line" style="width:' + (26 + (i % 2) * 12) + '%;height:10px;"></div>' +
        '</div>' +
        '<div class="ui-skeleton ui-skeleton-line" style="width:72px;height:22px;border-radius:99px;"></div>' +
        '<div class="ui-skeleton ui-skeleton-line" style="width:84px;height:28px;border-radius:8px;"></div>' +
        '</div>'
      );
    }
    return '<div class="ui-skeleton-list" aria-busy="true" aria-label="Loading">' + rows.join('') + '</div>';
  }
  function _skTableRows(cols, rows) {
    var trs = [];
    var cCount = cols || 6;
    var rCount = rows || 5;
    for (var r = 0; r < rCount; r++) {
      var tds = [];
      for (var c = 0; c < cCount; c++) {
        var w = c === 0 ? '28px' : (c === 1 ? '75%' : (c === cCount - 1 ? '56px' : (50 + ((r + c) % 3) * 15) + '%'));
        tds.push('<td><div class="ui-skeleton ui-skeleton-td" style="width:' + w + ';"></div></td>');
      }
      trs.push('<tr class="ui-skeleton-tr" aria-hidden="true">' + tds.join('') + '</tr>');
    }
    return trs.join('');
  }
  function _skPage(kpis, rows) {
    var kpiHtml = [];
    var kCount = kpis || 4;
    for (var i = 0; i < kCount; i++) {
      kpiHtml.push(
        '<div class="ui-skeleton-kpi" aria-hidden="true">' +
        '<div class="ui-skeleton ui-skeleton-line" style="width:45%;height:10px;"></div>' +
        '<div class="ui-skeleton ui-skeleton-title" style="width:55%;height:22px;margin-bottom:0;"></div>' +
        '<div class="ui-skeleton ui-skeleton-line" style="width:70%;height:10px;"></div>' +
        '</div>'
      );
    }
    return '<div class="ui-skeleton-page" aria-busy="true" aria-label="Loading">' +
      '<div class="ui-skeleton-kpis">' + kpiHtml.join('') + '</div>' +
      _skList(rows || 5) +
      '</div>';
  }
  function _skChart(bars) {
    var b = [];
    var n = bars || 8;
    var heights = [45, 72, 58, 88, 64, 92, 50, 76];
    for (var i = 0; i < n; i++) {
      b.push('<div class="ui-skeleton ui-skeleton-chart-bar" style="height:' + heights[i % heights.length] + '%;" aria-hidden="true"></div>');
    }
    return '<div class="ui-skeleton-chart" aria-busy="true" aria-label="Loading chart">' + b.join('') + '</div>';
  }
  function _skForm(fields) {
    var f = [];
    var n = fields || 4;
    for (var i = 0; i < n; i++) {
      f.push(
        '<div class="ui-skeleton-field" aria-hidden="true">' +
        '<div class="ui-skeleton ui-skeleton-line" style="width:' + (28 + (i % 3) * 10) + '%;height:11px;"></div>' +
        '<div class="ui-skeleton ui-skeleton-line" style="width:100%;height:36px;border-radius:10px;"></div>' +
        '</div>'
      );
    }
    return '<div class="ui-skeleton-form" aria-busy="true" aria-label="Loading form">' + f.join('') + '</div>';
  }
  function _skModal(rows) {
    return '<div class="ui-skeleton-modal" aria-busy="true" aria-label="Loading">' + _skList(rows || 3) + '</div>';
  }
  window.MusterSkeleton = {
    inline: _skInline,
    cards: _skCards,
    list: _skList,
    tableRows: _skTableRows,
    page: _skPage,
    chart: _skChart,
    form: _skForm,
    modal: _skModal
  };
}
