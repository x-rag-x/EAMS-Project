/* ============================================================================
 * Toast engine — one system for the whole app (`dbToast`).
 *
 * Every page shows its messages through `dbToast`. Older helpers
 * (`showToast`, `toast`, `errToast`, `msgToast`) are thin aliases so untouched
 * callers render in the same bottom-right `dbToast` stack.
 *
 * Key guarantees:
 * 1. Stack one by one: each distinct message gets its own card in the
 *    bottom-right stack (up to DB_TOAST_MAX_VISIBLE visible; extras queue).
 * 2. Deduplication: repeated clicks or duplicate calls with the same message
 *    never stack a second card — the active card resets its closing timer and
 *    pulses gently to acknowledge the action.
 * 3. Hover resets timer: hovering (or focusing) a toast stops the timer bar
 *    immediately and resets its closing time back to the full duration.
 *    Leaving starts a fresh full countdown.
 * 4. Plain-English real error explanations inside `dbToast`: pass an Error or
 *    API failure as the 3rd argument (`dbToast('Couldn’t retry the failed emails', 'error', err)`)
 *    or as the 1st argument (`dbToast(err, 'error')`) and `dbToast` explains
 *    the real cause in plain English with zero technical words or raw keys.
 * ========================================================================== */

var _toastQueue = [];          // calls made while the page loader is still on screen
var _loaderActive = true;
var _dbToastTimer = null;      // legacy handle (kept for pages that read it)
var _dbToastDuration = 2600;   // legacy base duration (kept for pages that read it)

var DB_TOAST_MAX_VISIBLE = 5;
var DB_TOAST_DURATION = { success: 2600, info: 3000, warn: 4400, error: 5200, saving: 0 };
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

/* ── plain-English error translation (internal to dbToast) ───────────────── */

var _DB_FIELD_LABELS = {
  deptid: 'department',
  departmentid: 'department',
  dept: 'department',
  classid: 'class',
  subjectid: 'subject',
  subjectcode: 'subject code',
  teacherid: 'faculty member',
  facultyid: 'faculty member',
  studentid: 'student',
  roomid: 'room',
  hallid: 'hall',
  userid: 'user',
  regno: 'register number',
  rollno: 'roll number',
  trackid: 'tracking ID',
  startdate: 'start date',
  enddate: 'end date',
  fromdate: 'start date',
  todate: 'end date',
  academicyear: 'academic year',
  academicyearid: 'academic year',
  regulationid: 'regulation',
  semester: 'semester',
  period: 'period',
  email: 'email address',
  phone: 'phone number',
  mobile: 'mobile number',
  password: 'password',
  currentpassword: 'current password',
  newpassword: 'new password',
  confirmpassword: 'password confirmation',
  username: 'username',
  fullname: 'full name',
  name: 'name',
  title: 'title',
  reason: 'reason',
  remarks: 'remarks',
  notes: 'notes',
  date: 'date',
  time: 'time',
  batch: 'batch',
  section: 'section',
  code: 'code',
  otp: 'verification code',
  pin: 'PIN',
  designation: 'designation',
  role: 'role',
  status: 'status',
  type: 'type',
  file: 'file',
  url: 'link'
};

function _dbIsErrorLike(val) {
  if (!val || typeof val !== 'object') return false;
  if (val instanceof Error) return true;
  return Boolean(
    typeof val.message === 'string' ||
    typeof val.error === 'string' ||
    typeof val.status === 'number' ||
    val.isHttpError ||
    val.isParseError ||
    val._toastShown ||
    (val.data && (val.data.error || val.data.message || Array.isArray(val.data.fields)))
  );
}

function _dbHumanizeFieldKey(rawKey) {
  if (!rawKey) return '';
  var cleaned = String(rawKey)
    .replace(/^(body|query|params|data)\./i, '')
    .replace(/\[\d+\]/g, '')
    .split('.')
    .pop();
  if (!cleaned) return '';
  var lookup = cleaned.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (_DB_FIELD_LABELS[lookup]) return _DB_FIELD_LABELS[lookup];
  return cleaned
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\bId\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function _dbCleanTechnicalText(raw) {
  if (raw == null) return '';
  var text = String(raw).replace(/\s+/g, ' ').trim();
  if (!text) return '';

  text = text.replace(/^(TypeError|SyntaxError|ReferenceError|RangeError|Error|MongoServerError|MongoError|ValidationError|CastError|AbortError)\s*:\s*/i, '');
  text = text.replace(/^HTTP\s+\d{3}\s*(from\s+\S+)?\s*:?\s*/i, '');
  text = text.replace(/^Request failed with status\s+\d{3}\.?\s*/i, '');

  if (/failed to fetch|networkerror|load failed|err_network|err_internet|net::err_|network request failed|unable to reach server/i.test(text)) {
    return 'your internet connection was lost or the server could not be reached. Check your connection and try again.';
  }
  if (/request timeout|timed out|etimedout|econnaborted|timeout\s*\(\d+ms\)/i.test(text)) {
    return 'the server took too long to respond. Please try again in a moment.';
  }
  if (/malformed json|non-json response|unexpected token|unexpected end of json|json\.parse/i.test(text)) {
    return 'the server sent an unreadable reply. Please try again in a moment.';
  }
  if (/e11000|duplicate key/i.test(text)) {
    return 'a matching record already exists. Check for duplicates and try again.';
  }
  if (/cast to objectid failed|invalid objectid|bson|mongoose|mongodb/i.test(text)) {
    return 'the selected record could not be recognized. Refresh the page and try again.';
  }
  if (/jwt expired|invalid token|token expired|authentication failed|session expired|unauthorized/i.test(text)) {
    return 'your sign-in session has expired. Please sign in again.';
  }
  if (/forbidden|insufficient permission|access denied|not authorized|unauthorized role/i.test(text)) {
    return 'your account does not have permission to perform this action.';
  }
  if (/rate limit|too many requests|429/i.test(text)) {
    return 'too many requests were sent too quickly. Please wait a moment and try again.';
  }
  if (/service temporarily unavailable|503|bad gateway|502|504|gateway timeout/i.test(text)) {
    return 'the service is temporarily unavailable. Please wait a moment and try again.';
  }
  if (/internal server error|status\s*500|\b500\b/i.test(text)) {
    return 'the server ran into an unexpected problem. Please try again shortly.';
  }
  if (/payload too large|entity too large|413/i.test(text)) {
    return 'the file or information you sent is too large. Please make it smaller and try again.';
  }
  if (/econnrefused|enotfound|ehostunreach|socket hang up/i.test(text)) {
    return 'the server could not be reached right now. Please try again shortly.';
  }
  if (/check the console\s*\(f12\)/i.test(text)) {
    return 'Something went wrong while loading this page. Please refresh and try again.';
  }

  text = text.replace(/\b(?:body|query|params)\.([a-zA-Z0-9_.]+)\s*:/g, function (_, k) {
    var label = _dbHumanizeFieldKey(k);
    return label ? (label.charAt(0).toUpperCase() + label.slice(1) + ':') : '';
  });

  text = text.replace(/\bfrom\s+\/api\/[^\s,;)]+/gi, '');
  text = text.replace(/\s+at\s+\S+\s+\([^)]+\).*/g, '');
  text = text.replace(/\(\s*status\s*\d{3}\s*\)/gi, '');
  text = text.replace(/\bHTTP\s+\d{3}\b/gi, '');
  text = text.replace(/\bundefined\b|\bnull\b|\bNaN\b/g, 'missing value');
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

function _dbStatusFallback(status) {
  switch (Number(status)) {
    case 400: return 'some of the entered details are invalid or incomplete. Please check and try again.';
    case 401: return 'your sign-in session has expired. Please sign in again.';
    case 403: return 'your account does not have permission for this action.';
    case 404: return 'the requested record could not be found — it may have been removed.';
    case 409: return 'this conflicts with an existing record. Refresh and try again.';
    case 413: return 'the file or data you sent is too large.';
    case 422: return 'some details could not be accepted. Please review the form and try again.';
    case 429: return 'too many requests were sent too quickly. Please wait a moment and try again.';
    case 500: return 'the server ran into an unexpected problem. Please try again shortly.';
    case 502:
    case 503:
    case 504: return 'the service is temporarily unavailable. Please wait a moment and try again.';
    default: return '';
  }
}

function _dbExtractFieldReason(data) {
  if (!data || typeof data !== 'object') return '';
  if (Array.isArray(data.fields) && data.fields.length) {
    var parts = data.fields.slice(0, 2).map(function (f) {
      var label = _dbHumanizeFieldKey(f.path || f.field || f.param || '');
      var msg = _dbCleanTechnicalText(f.message || f.msg || 'is not valid');
      return label ? (label.charAt(0).toUpperCase() + label.slice(1) + ': ' + msg) : msg;
    }).filter(Boolean);
    if (parts.length) return parts.join('. ');
  }
  if (Array.isArray(data.details) && data.details.length) {
    var dParts = data.details.slice(0, 2).map(function (d) {
      if (typeof d === 'string') return _dbCleanTechnicalText(d);
      var label = _dbHumanizeFieldKey(d.path || d.field || '');
      var msg = _dbCleanTechnicalText(d.message || d.msg || '');
      return label && msg ? (label.charAt(0).toUpperCase() + label.slice(1) + ': ' + msg) : msg;
    }).filter(Boolean);
    if (dParts.length) return dParts.join('. ');
  }
  return '';
}

function _dbSentence(text) {
  var s = String(text || '').trim();
  if (!s) return '';
  s = s.charAt(0).toUpperCase() + s.slice(1);
  if (!/[.!?]$/.test(s)) s += '.';
  return s;
}

function _dbExplainError(err, actionContext) {
  var prefix = String(actionContext || '').trim().replace(/[.!?\s]+$/, '');
  var status = null;
  var rawMsg = '';
  var fieldReason = '';

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    var offlineReason = 'your internet connection is offline. Reconnect and try again.';
    return prefix ? _dbSentence(prefix + ' because ' + offlineReason) : _dbSentence(offlineReason);
  }

  if (typeof err === 'string') {
    rawMsg = err;
  } else if (err && typeof err === 'object') {
    status = err.status || (err.data && err.data.status) || null;
    fieldReason = _dbExtractFieldReason(err.data || err);
    rawMsg = (err.data && (err.data.error || err.data.message)) || err.error || err.message || '';
  }

  var reason = fieldReason || _dbCleanTechnicalText(rawMsg);

  if (/^(failed|error|request failed|something went wrong|unknown error|operation failed|action failed|mail retry failed|failed to .+)\.?$/i.test(reason)) {
    reason = '';
  }

  if (!reason && status) {
    reason = _dbStatusFallback(status);
  }

  if (!reason) {
    if (prefix) {
      return _dbSentence(prefix + ' because the server could not complete the request');
    }
    return 'The server could not complete your request.';
  }

  var lowerReason = reason.toLowerCase();
  if (!prefix || (prefix.length > 8 && lowerReason.indexOf(prefix.toLowerCase().slice(0, 14)) !== -1)) {
    return _dbSentence(reason);
  }

  if (/^(your |the |a |an |this |some |too many )/i.test(reason)) {
    var lowered = reason.charAt(0).toLowerCase() + reason.slice(1);
    return _dbSentence(prefix + ' because ' + lowered);
  }

  return _dbSentence(prefix + ': ' + reason);
}

function _dbToastSanitizeMessage(msg, state) {
  if (state !== 'error' && state !== 'warn') return msg;
  var text = msg == null ? '' : String(msg);
  if (!text) return text;
  var iconPrefix = text.match(/^\s*<re-icon\s+icon=["']([a-z0-9_-]+)["'][^>]*><\/re-icon>\s*/i);
  var body = iconPrefix ? text.slice(iconPrefix[0].length) : text;
  if (/failed to fetch|networkerror|malformed json|non-json response|request timeout|HTTP\s+\d{3}|E11000|CastError|ObjectId|check the console\s*\(f12\)|\b(body|query|params)\.[a-zA-Z0-9_]+:|Request failed with status\s+\d{3}/i.test(body)) {
    var cleaned = _dbSentence(_dbCleanTechnicalText(body));
    return iconPrefix ? (iconPrefix[0] + cleaned) : cleaned;
  }
  return text;
}

/* ── small helpers ───────────────────────────────────────────────────────── */

function _dbToastNormState(state) {
  var s = String(state || 'info').toLowerCase().trim();
  if (s === 'warning' || s === 'amber') return 'warn';
  if (s === 'danger' || s === 'failed' || s === 'failure' || s === 'err' || s === 'red') return 'error';
  if (s === 'ok' || s === 'green') return 'success';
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

function _dbToastDedupKey(state, msg, changes, key) {
  if (key) return 'k:' + String(key);
  var m = String(msg == null ? '' : msg).replace(/<re-icon[^>]*><\/re-icon>/gi, '').replace(/\s+/g, ' ').trim().toLowerCase();
  var c = String(changes == null ? '' : changes).replace(/\s+/g, ' ').trim().toLowerCase();
  return state + '|' + m + '|' + c;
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

function _dbToastBuildBody(entry) {
  var body = document.createElement('div');
  body.className = 'db-toast-body';

  var title = document.createElement('div');
  title.className = 'db-toast-title';
  var icon = _DB_TOAST_ICONS[entry.state];
  if (icon) {
    var ic = _dbToastIcon(icon);
    ic.className = 'db-toast-icon';
    title.appendChild(ic);
    title.appendChild(document.createTextNode(' '));
  }
  title.appendChild(_dbToastTextNode(entry.msg));
  body.appendChild(title);

  if (entry.changes) {
    var sub = document.createElement('div');
    sub.className = 'db-toast-sub';
    sub.textContent = entry.changes;
    body.appendChild(sub);
  }

  if (entry.action && typeof entry.action.onClick === 'function') {
    var actBtn = document.createElement('button');
    actBtn.type = 'button';
    actBtn.className = 'db-toast-action';
    actBtn.textContent = entry.action.label || 'Undo';
    actBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      try { entry.action.onClick(); } catch (err) { console.error(err); }
      _dbToastDismiss(entry, true);
    });
    body.appendChild(actBtn);
  }

  return body;
}

function _dbToastResetBarFull(entry) {
  var bar = entry.el && entry.el.querySelector('.db-toast-bar');
  if (!bar) return;
  bar.style.transition = 'none';
  bar.style.transform = 'scaleX(1)';
  void bar.offsetWidth;
}

function _dbToastAnimateBar(entry, ms) {
  var bar = entry.el && entry.el.querySelector('.db-toast-bar');
  if (!bar) return;
  _dbToastResetBarFull(entry);
  bar.style.transition = 'transform ' + ms + 'ms linear';
  bar.style.transform = 'scaleX(0)';
}

function _dbToastStartTimer(entry, ms) {
  if (!entry || entry.state === 'saving' || entry.dismissed) return;
  var duration = (typeof ms === 'number' && ms > 0) ? ms : (entry.baseDuration || DB_TOAST_DURATION[entry.state] || 2800);
  entry.baseDuration = entry.baseDuration || duration;
  entry.duration = duration;
  entry.remaining = duration;
  clearTimeout(entry.timer);
  entry.timer = null;

  if (entry.hovered || entry.focused) {
    _dbToastResetBarFull(entry);
    return;
  }

  _dbToastAnimateBar(entry, duration);
  entry.timer = setTimeout(function () { _dbToastDismiss(entry); }, duration);
}

function _dbToastPauseTimer(entry) {
  if (!entry || entry.state === 'saving' || entry.dismissed) return;
  clearTimeout(entry.timer);
  entry.timer = null;
  entry.remaining = entry.baseDuration || DB_TOAST_DURATION[entry.state] || 2800;
  _dbToastResetBarFull(entry);
}

function _dbToastResumeTimer(entry) {
  if (!entry || entry.state === 'saving' || entry.dismissed) return;
  if (entry.hovered || entry.focused) return;
  _dbToastStartTimer(entry, entry.baseDuration || DB_TOAST_DURATION[entry.state] || 2800);
}

function _dbToastAttachHover(entry) {
  if (!entry.el) return;
  entry.el.addEventListener('mouseenter', function () {
    entry.hovered = true;
    _dbToastPauseTimer(entry);
  });
  entry.el.addEventListener('mouseleave', function () {
    entry.hovered = false;
    _dbToastResumeTimer(entry);
  });
  entry.el.addEventListener('focusin', function () {
    entry.focused = true;
    _dbToastPauseTimer(entry);
  });
  entry.el.addEventListener('focusout', function (e) {
    if (entry.el && e.relatedTarget && entry.el.contains(e.relatedTarget)) return;
    entry.focused = false;
    _dbToastResumeTimer(entry);
  });
}

function _dbToastBumpExisting(entry) {
  if (!entry || entry.dismissed) return;
  if (entry.state !== 'saving') {
    _dbToastStartTimer(entry, entry.baseDuration || DB_TOAST_DURATION[entry.state] || 2800);
  }
  if (entry.el) {
    entry.el.classList.remove('db-toast-bump');
    void entry.el.offsetWidth;
    entry.el.classList.add('db-toast-bump');
    clearTimeout(entry._bumpTimer);
    entry._bumpTimer = setTimeout(function () {
      if (entry.el) entry.el.classList.remove('db-toast-bump');
    }, 320);
  }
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

  el.appendChild(_dbToastBuildBody(entry));

  stack.appendChild(el);
  entry.el = el;
  entry.dismissed = false;
  entry.hovered = false;
  entry.focused = false;
  _dbToastItems.push(entry);

  requestAnimationFrame(function () {
    requestAnimationFrame(function () { el.classList.add('show'); });
  });

  _dbToastAttachHover(entry);

  if (entry.state === 'saving') {
    _dbToastSavingItem = entry;
  } else {
    _dbToastStartTimer(entry, entry.baseDuration);
  }
}

function _dbToastRefresh(entry, msg, state, changes, action) {
  entry.msg = msg;
  entry.state = state;
  entry.changes = changes;
  entry.action = action || null;
  entry.dedupKey = _dbToastDedupKey(state, msg, changes, entry.key);
  entry.baseDuration = DB_TOAST_DURATION[state] || 2800;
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
  var newBody = _dbToastBuildBody(entry);
  if (oldBody) oldBody.replaceWith(newBody); else el.appendChild(newBody);

  if (state === 'saving') {
    _dbToastSavingItem = entry;
    return;
  }
  _dbToastStartTimer(entry, entry.baseDuration);
}

function _dbToastDismiss(entry, instant) {
  if (!entry || entry.dismissed) return;
  entry.dismissed = true;
  clearTimeout(entry.timer);
  clearTimeout(entry._bumpTimer);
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
  for (var i = 0; i < _dbToastItems.length; i++) {
    if (!_dbToastItems[i].dismissed && _dbToastItems[i].dedupKey === next.dedupKey) {
      _dbToastBumpExisting(_dbToastItems[i]);
      _dbToastPump();
      return;
    }
  }
  _dbToastMount(next);
}

/* ── public API ──────────────────────────────────────────────────────────── */

/**
 * Show one toast card in the unified `dbToast` stack.
 *
 * @param {string|Error|object} msg  Plain-English message, or an Error/response object.
 * @param {string} state             'success' | 'error' | 'warn' | 'info'
 * @param {string|Error|object} [changesOrErr] Optional subtitle string, OR caught Error object for plain-English error explanation.
 * @param {object} [opts]            { key, force, duration, action: { label, onClick } }
 */
function dbToast(msg, state, changesOrErr, opts) {
  var o = (opts && typeof opts === 'object') ? opts : {};
  var s = _dbToastNormState(state);
  var subText = '';
  var finalMsg = msg;

  // Resolve Error objects passed as 1st or 3rd argument directly inside dbToast
  if (_dbIsErrorLike(msg)) {
    if (msg._toastShown) return;
    if (msg.name === 'AbortError' && !/timeout/i.test(String(msg.message || ''))) return;
    finalMsg = _dbExplainError(msg, typeof changesOrErr === 'string' ? changesOrErr : '');
  } else if (_dbIsErrorLike(changesOrErr)) {
    if (changesOrErr._toastShown) return;
    if (changesOrErr.name === 'AbortError' && !/timeout/i.test(String(changesOrErr.message || ''))) return;
    finalMsg = _dbExplainError(changesOrErr, msg);
  } else if (typeof changesOrErr === 'string') {
    subText = changesOrErr;
  }

  var cleanMsg = _dbToastSanitizeMessage(finalMsg, s);
  if (!cleanMsg || !String(cleanMsg).trim()) return;

  var dedupKey = _dbToastDedupKey(s, cleanMsg, subText, o.key);

  if (!document.body && !o.force) {
    var existsPre = _toastQueue.some(function (a) {
      return a && _dbToastDedupKey(_dbToastNormState(a[1]), a[0], a[2], a[3] && a[3].key) === dedupKey;
    });
    if (!existsPre) _toastQueue.push([cleanMsg, s, subText, o]);
    return;
  }

  if (!o.force && s !== 'saving' && _dbToastIsLoaderVisible()) {
    var existsLoad = _toastQueue.some(function (a) {
      return a && _dbToastDedupKey(_dbToastNormState(a[1]), a[0], a[2], a[3] && a[3].key) === dedupKey;
    });
    if (!existsLoad) _toastQueue.push([cleanMsg, s, subText, o]);
    return;
  }

  _loaderActive = false;

  // Deduplicate against currently visible toasts
  for (var i = 0; i < _dbToastItems.length; i++) {
    var cur = _dbToastItems[i];
    if (!cur.dismissed && cur.dedupKey === dedupKey) {
      if (o.action) cur.action = o.action;
      _dbToastBumpExisting(cur);
      return;
    }
  }

  // Deduplicate against pending stack queue
  for (var j = 0; j < _dbToastPending.length; j++) {
    if (_dbToastPending[j].dedupKey === dedupKey) {
      return;
    }
  }

  if (s !== 'saving' && _dbToastSavingItem && _dbToastSavingItem.el && !_dbToastSavingItem.dismissed) {
    var live = _dbToastSavingItem;
    _dbToastSavingItem = null;
    _dbToastRefresh(live, cleanMsg, s, subText, o.action);
    return;
  }

  var baseDuration = (typeof o.duration === 'number' && o.duration > 0)
    ? o.duration
    : (DB_TOAST_DURATION[s] || 2800);

  var entry = {
    id: ++_dbToastSeq,
    msg: cleanMsg,
    state: s,
    changes: subText,
    key: o.key || null,
    dedupKey: dedupKey,
    action: o.action || null,
    baseDuration: baseDuration,
    duration: baseDuration,
    remaining: baseDuration,
    hovered: false,
    focused: false,
    dismissed: false
  };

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
    if (_dbToastNormState(args[1]) === 'saving') return;
    dbToast(args[0], args[1], args[2], Object.assign({}, args[3], { force: true }));
  });
}

function clearDbToasts() {
  _dbToastPending = [];
  _dbToastItems.slice().forEach(function (entry) { _dbToastDismiss(entry, true); });
}

/* Legacy aliases: same `dbToast` stack, same look, same dedup & hover reset. */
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
    void barFill.offsetWidth;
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

if (typeof document !== 'undefined' && document.addEventListener) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      if (_toastQueue.length && !_dbToastIsLoaderVisible()) flushToastQueue();
    });
  }
}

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

  /* ── Universal CSS Skeleton HTML Builders (MxM sweep + progress rail) ─── */
  function _skProgress() {
    return '<div class="ui-ldb" aria-hidden="true"></div>';
  }
  function _skInline(width) {
    return '<span class="ui-skeleton ui-skeleton-inline" style="width:' + (width || '42px') + ';" aria-hidden="true"></span>';
  }
  function _skHero(kpis) {
    var kCount = kpis || 4;
    var items = [];
    for (var i = 0; i < kCount; i++) {
      items.push(
        '<div class="ui-skeleton-hero-kpi" aria-hidden="true">' +
        '<div class="ui-skeleton dk" style="width:42px;height:24px;border-radius:6px;"></div>' +
        '<div class="ui-skeleton dk" style="width:62px;height:10px;border-radius:5px;"></div>' +
        '</div>'
      );
    }
    return '<section class="ui-skeleton-hero" aria-hidden="true">' +
      '<div class="ui-skeleton-hero-copy">' +
      '<div class="ui-skeleton dk" style="width:180px;height:11px;border-radius:5px;"></div>' +
      '<div class="ui-skeleton dk" style="width:240px;max-width:90%;height:28px;border-radius:9px;"></div>' +
      '<div class="ui-skeleton dk" style="width:320px;max-width:100%;height:12px;border-radius:6px;"></div>' +
      '</div>' +
      '<div class="ui-skeleton-hero-kpis">' + items.join('') + '</div>' +
      '</section>';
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
    return '<div class="ui-skeleton-wrap" aria-busy="true" aria-label="Loading">' +
      _skProgress() +
      '<div class="ui-skeleton-grid">' + cards.join('') + '</div>' +
      '</div>';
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
    return '<div class="ui-skeleton-list" aria-busy="true" aria-label="Loading">' + _skProgress() + rows.join('') + '</div>';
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
  function _skTable(cols, rows) {
    var cCount = Math.max(2, cols || 6);
    var rCount = Math.max(1, rows || 5);
    var gridCols = 'grid-template-columns:repeat(' + cCount + ',minmax(0,1fr));';
    var hd = [];
    for (var h = 0; h < cCount; h++) {
      hd.push('<div class="ui-skeleton ui-skeleton-line" style="width:' + (48 + (h % 3) * 14) + '%;height:11px;"></div>');
    }
    var body = [];
    for (var r = 0; r < rCount; r++) {
      var cells = [];
      for (var c = 0; c < cCount; c++) {
        var w = c === 0 ? '62%' : (c === cCount - 1 ? '52%' : (46 + ((r + c) % 4) * 12) + '%');
        cells.push('<div class="ui-skeleton ui-skeleton-td" style="width:' + w + ';"></div>');
      }
      body.push('<div class="ui-skeleton-table-row" style="' + gridCols + '">' + cells.join('') + '</div>');
    }
    return '<div class="ui-skeleton-table-card" aria-busy="true" aria-label="Loading table">' +
      _skProgress() +
      '<div class="ui-skeleton-table-hd" style="' + gridCols + '">' + hd.join('') + '</div>' +
      body.join('') +
      '</div>';
  }
  function _skPage(kpis, rows) {
    return '<div class="ui-skeleton-page" aria-busy="true" aria-label="Loading">' +
      _skProgress() +
      '<div class="ui-skeleton-head" aria-hidden="true">' +
      '<div class="ui-skeleton" style="width:220px;height:26px;border-radius:8px;"></div>' +
      '<div class="ui-skeleton" style="width:380px;max-width:100%;height:13px;border-radius:6px;"></div>' +
      '</div>' +
      _skHero(kpis || 4) +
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
    return '<div class="ui-skeleton-wrap" aria-busy="true" aria-label="Loading chart">' +
      _skProgress() +
      '<div class="ui-skeleton-chart">' + b.join('') + '</div>' +
      '</div>';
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
    return '<div class="ui-skeleton-form" aria-busy="true" aria-label="Loading form">' + _skProgress() + f.join('') + '</div>';
  }
  function _skModal(rows) {
    return '<div class="ui-skeleton-modal" aria-busy="true" aria-label="Loading">' + _skList(rows || 3) + '</div>';
  }
  function _skTimetable() {
    var wds = [];
    for (var d = 0; d < 7; d++) {
      wds.push('<div class="ui-skeleton" style="height:12px;width:60%;margin:0 auto;border-radius:5px;"></div>');
    }
    var cells = [];
    for (var c = 0; c < 35; c++) {
      var hide = c === 0 || c >= 32;
      cells.push('<div class="ui-skeleton ui-skeleton-tt-cell"' + (hide ? ' style="visibility:hidden;"' : '') + '></div>');
    }
    return '<div class="ui-skeleton-wrap" aria-busy="true" aria-label="Loading timetable">' +
      _skProgress() +
      '<div class="ui-skeleton-tt-card">' +
      '<div class="ui-skeleton-tt-hd">' +
      '<div class="ui-skeleton" style="width:180px;height:22px;border-radius:8px;"></div>' +
      '<div style="display:flex;gap:8px;"><div class="ui-skeleton" style="width:92px;height:32px;border-radius:999px;"></div><div class="ui-skeleton" style="width:74px;height:32px;border-radius:999px;"></div></div>' +
      '</div>' +
      '<div class="ui-skeleton-tt-grid">' + wds.join('') + '</div>' +
      '<div class="ui-skeleton-tt-grid">' + cells.join('') + '</div>' +
      '</div></div>';
  }
  window.MusterSkeleton = {
    progress: _skProgress,
    inline: _skInline,
    hero: _skHero,
    cards: _skCards,
    list: _skList,
    tableRows: _skTableRows,
    table: _skTable,
    page: _skPage,
    chart: _skChart,
    form: _skForm,
    modal: _skModal,
    timetable: _skTimetable
  };
}
