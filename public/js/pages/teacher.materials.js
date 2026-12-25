/**
 * public/js/pages/teacher.materials.js
 * My Schedule: the plan of one class, opened by clicking it in Timetable, Week or Day.
 * - Topic and private notes (saved while typing), files and links, Smart Board cast, copy to other sections
 * - Attendance button and "Not prepared / 3 ready / Live" tags on the schedule cards
 * - The other buttons of a class (substitute, students, problem, leave) come from teacher/substitute.js
 * - Cast start, control and stop; the panel for them on every page is teacher.boardDock.js
 * - The Library view
 * - Boards & Codes popup (shared with Take Attendance)
 * teacher.page.js draws the schedule and calls showPlan(); this file calls window.refreshScheduleView() when its data changes.
 * Data: GET /api/board-materials/slots, one row per class with back-to-back periods merged (same rule as Take Attendance).
 */
(function (global) {
  'use strict';

  var L = global.TaLogic;         // shared date, period and attendance rules

  var _weeks = {};                // Monday -> { rows }
  var _loading = {};              // Monday -> newest running request
  var _failed = {};               // Monday -> true when the last request failed
  var _library = [];
  var _open = null;               // class open in Day view: { date, block }
  var _draft = null;              // topic and notes of the open class, see openDraft()
  var _unsaved = {};              // class key -> text that could not be saved after another class was opened
  var _written = {};              // class key -> { plan, at }: newest text sent, newer than any answer asked for before `at`
  var _saves = {};                // class key -> running save; saves of one class run one after the other
  var _attBlocks = {};            // class key -> block behind an attendance button on the page
  var _composerMode = '';         // '' | 'file' | 'link' | 'lib'
  var _libKind = 'all';           // 'all' | 'pdf' | 'ppt' | 'video' | 'image' | 'link'
  var _libSearch = '';
  var _pickSearch = '';
  var _uiBound = false;
  var _timer = null;
  var _runningKey = '';           // class running now, to notice when the next one starts
  var _clockOffset = 0;           // server clock minus the clock of this device, in ms

  function $(id) { return document.getElementById(id); }

  function esc(val) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(val == null ? '' : String(val));
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function getTok() {
    if (typeof global.getToken === 'function') return global.getToken();
    return sessionStorage.getItem('eams_token') || sessionStorage.getItem('token') || localStorage.getItem('eams_token') || '';
  }

  function toast(msg, type, err) {
    if (typeof global.dbToast === 'function') global.dbToast(msg, type || 'info', err);
  }

  function api(url, opts) {
    var o = Object.assign({
      headers: { Authorization: 'Bearer ' + getTok(), 'Content-Type': 'application/json' }
    }, opts || {});
    // Asked by the page itself, not by the teacher: must not keep an idle sign-in alive
    if (o.background) { o.headers['x-background-request'] = 'true'; delete o.background; }
    if (o.body && typeof o.body !== 'string' && !(o.body instanceof FormData)) {
      o.body = JSON.stringify(o.body);
    }
    return fetch(url, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) {
          var e = new Error((d && d.error) || 'Request failed');
          e.data = d;
          e.status = r.status;
          throw e;
        }
        return d;
      });
    });
  }

  /** Run a task on a button with the shared busy and done states. */
  function onButton(btn, labels, task) {
    return btn && typeof global.withBtn === 'function' ? global.withBtn(btn, labels, task) : task();
  }

  /** Write HTML only when it changed, so a refresh does not reset what the teacher ticked or focused. */
  function setHtml(el, html) {
    if (!el || el._html === html) return false;
    el._html = html;
    el.innerHTML = html;
    return true;
  }

  function show(el, on) { if (el) el.hidden = !on; }

  function formatBytes(b) {
    var n = Number(b) || 0;
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  function kindIconHtml(kind) {
    var k = String(kind || 'file').toLowerCase();
    var icon = 'file-text';
    var lbl = k.toUpperCase();
    if (k === 'link') { icon = 'link'; lbl = 'LINK'; }
    else if (k === 'video') { icon = 'play'; lbl = 'VID'; }
    else if (k === 'image') { icon = 'eye'; lbl = 'IMG'; }
    else if (k === 'ppt') { icon = 'monitor'; lbl = 'PPT'; }
    else if (k === 'pdf') { icon = 'file-text'; lbl = 'PDF'; }
    return '<span class="tm-kind-tile ' + esc(k) + '" aria-hidden="true">' +
      '<re-icon icon="' + esc(icon) + '" size="15"></re-icon>' +
      '<span>' + esc(lbl) + '</span>' +
    '</span>';
  }

  // ── Clock and dates ──

  /** Server clock and attendance policy, both kept by Take Attendance (ta.core.js). */
  function ta() { return global.TeacherTA; }
  function today() {
    var t = ta();
    return t && t.server ? t.now().today : new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  }
  /** Date and minute of the college right now, by the server's clock. */
  function clock() {
    var ist = new Date(Date.now() + _clockOffset + 5.5 * 3600000);
    return { date: ist.toISOString().slice(0, 10), min: ist.getUTCHours() * 60 + ist.getUTCMinutes() };
  }
  function mondayOf(date) { return L.weekDates(date)[0]; }
  function shortDate(date) { return L.longDate(date).replace(/ \d{4}$/, ''); } // "Tue 22 Dec"
  function dayWord(date) {
    var diff = L.dayDiff(date, today());
    return diff === 0 ? 'Today' : (diff === 1 ? 'Tomorrow' : shortDate(date));
  }

  // ── Rows: one per class ──

  function keyOf(date, classId, period) { return date + '|' + classId + '|' + Number(period); }
  function rowKey(row) { return keyOf(row.date, row.classId, row.periodNumber); }

  function rowFor(date, classId, period) {
    var week = _weeks[mondayOf(date)];
    return (week && week.rows.find(function (r) {
      return r.date === date && r.classId === String(classId) && r.periodNumbers.indexOf(Number(period)) !== -1;
    })) || null;
  }
  function rowByKey(key) {
    var p = String(key).split('|');
    return rowFor(p[0], p[1], p[2]);
  }
  function allRows() {
    return Object.keys(_weeks).sort().reduce(function (out, m) { return out.concat(_weeks[m].rows); }, []);
  }
  function openRow() { return _open && _open.block ? rowFor(_open.date, _open.block.classId, _open.block.first) : null; }

  /** Load a week once; `force` asks again, `background` when the page asks by itself. Only the newest answer for a week is used. */
  function fetchWeek(monday, force, background) {
    if (!force && (_weeks[monday] || _loading[monday] || _failed[monday])) return _loading[monday] || Promise.resolve();
    var askedAt = Date.now();
    var req = api('/api/board-materials/slots?from=' + monday + '&days=7&_t=' + askedAt, { background: background }).then(function (res) {
      if (_loading[monday] !== req) return;
      if (res && res.serverTime) _clockOffset = Date.parse(res.serverTime) - Date.now();
      _weeks[monday] = { rows: (res && res.slots) || [] };
      _weeks[monday].rows.forEach(function (r) {
        var w = _written[rowKey(r)];
        if (w && w.at >= askedAt) r.plan = w.plan; // this answer was asked for before the text was saved
      });
      delete _failed[monday];
    }).catch(function (err) {
      if (_loading[monday] !== req) return;
      _failed[monday] = true;
      if (!background) toast('Could not load your class plans. Try again.', 'error', err);
    }).then(function () {
      if (_loading[monday] !== req) return;
      delete _loading[monday];
      changed();
    });
    _loading[monday] = req;
    return req;
  }

  /** Ask again for the weeks that hold these classes (default: the open class). */
  function refreshRows(sessionIds) {
    var mondays = {};
    allRows().forEach(function (r) {
      if ((sessionIds || []).indexOf(r.sessionId) !== -1) mondays[mondayOf(r.date)] = true;
    });
    if (_open) mondays[mondayOf(_open.date)] = true;
    return Promise.all(Object.keys(mondays).map(function (m) { return fetchWeek(m, true); }));
  }

  function loadLibrary() {
    return api('/api/board-materials/library?_t=' + Date.now()).then(function (res) {
      _library = (res && res.materials) || [];
      renderLibrary();
      renderPickList();
    }).catch(function (err) { toast('Could not load your library. Try again.', 'error', err); });
  }

  /** Called each time My Schedule opens, and by Refresh. */
  function load() {
    bindUiOnce();
    var policy = ta() ? ta().loadPolicy().then(changed).catch(function (err) {
      toast('Could not load the attendance rules, so the attendance buttons are hidden. Try Refresh.', 'error', err);
    }) : Promise.resolve();
    var keep = {};
    keep[mondayOf(today())] = true;
    if (_open) keep[mondayOf(_open.date)] = true;
    Object.keys(_weeks).forEach(function (m) { if (!keep[m]) delete _weeks[m]; });
    _failed = {};
    return Promise.all([policy, loadLibrary(), global.ClassActions.load().then(changed)].concat(Object.keys(keep).map(function (m) { return fetchWeek(m, true); })));
  }

  function changed() {
    var now = runningRow();
    _runningKey = now ? rowKey(now) : '';
    renderDock();
    renderLibrary();
    if (typeof global.refreshScheduleView === 'function') global.refreshScheduleView();
    paintAttendance();
  }

  // ── Attendance button: the rules and clock of the Take Attendance tab ──

  function stateOf(block, date) {
    var t = ta();
    if (!block || !t || !t.policy || ['leave', 'exam', 'holiday'].indexOf(block.status) !== -1) return null;
    var n = t.now();
    return L.blockState(block, { date: date, today: n.today, nowMin: n.nowMin, nowMs: n.nowMs, policy: t.policy });
  }

  function runningRow() {
    return allRows().find(function (r) { return castWindow(r) === 'now'; }) || null;
  }

  /** The board belongs to a class from its start to its end: 'before' | 'now' | 'over', or '' when the class does not take place. */
  function castWindow(r) {
    if (['leave', 'exam', 'holiday', 'cancelled'].indexOf(r.status) !== -1) return '';
    var n = clock();
    if (r.date !== n.date) return r.date > n.date ? 'before' : 'over';
    return n.min < L.toMin(r.start) ? 'before' : (n.min < L.toMin(r.end) ? 'now' : 'over');
  }

  function renderDock() { if (global.BoardDock) global.BoardDock.render(); }

  /** On every page of the portal: know the class that is running, for the board panel. */
  function watch() {
    if (_timer) return;
    _timer = setInterval(tick, 10000);
    fetchWeek(mondayOf(clock().date), false, true);
  }

  /**
   * The block behind an attendance button. A class change can reach the timetable and the class list separately, so when
   * either one says that this teacher does not hold the class, there is no button.
   */
  function attBlock(key) {
    var row = rowByKey(key), shown = _attBlocks[key];
    if (shown && shown.status !== 'scheduled') return shown;
    return row || (_weeks[mondayOf(key.split('|')[0])] ? null : shown);
  }

  function attendanceInner(key, full) {
    var date = key.split('|')[0];
    var block = attBlock(key);
    var st = stateOf(block, date);
    if (!st) return '';
    var marking = ta().policy.canMark !== false;
    var small = !full;
    var button = function (cls, icon, label) {
      return '<button type="button" class="' + (small ? 'attbtn ' : 'tm-bt ') + cls + '" data-att-go="' + esc(key) + '" title="' + esc(st.note) + '">' +
        '<re-icon icon="' + icon + '" size="' + (small ? 12 : 14) + '"></re-icon> ' + esc(label) + '</button>';
    };
    var closed = function (label) { return small ? '' : '<button type="button" class="tm-bt" disabled><re-icon icon="clock" size="14"></re-icon> ' + esc(label) + '</button>'; };

    if (st.kind === 'ok' || st.kind === 'lk') {
      var a = block.attendance || {};
      return button('pl-saved', 'check-circle', a.total ? a.present + ' of ' + a.total + ' present' : 'Marked');
    }
    if (st.kind === 'later' || st.kind === 'sub') {
      return closed('Opens ' + (date === today() ? 'at ' : shortDate(date) + ', ') + L.fmt12(block.start));
    }
    if (['now', 'overdue', 'miss'].indexOf(st.kind) !== -1) {
      if (!marking) return closed('Marking is locked');
      return st.kind === 'now' ? button(small ? '' : 'pri', 'check-circle', 'Take Attendance') : button('pl-late', 'alert-triangle', 'Mark late');
    }
    if (st.kind === 'old' && !small) return '<span class="pl-att-note">' + esc(st.note) + '</span>';
    return '';
  }

  /** @param block a merged block (TaLogic.mergeBlocks); full = the plan's button, else the small one on a card */
  function attendanceHtml(date, block, full) {
    var key = keyOf(date, block.classId, block.first);
    _attBlocks[key] = block;
    return '<span class="pl-att" data-att-slot="' + esc(key) + '"' + (full ? ' data-full="1"' : '') + '>' + attendanceInner(key, full) + '</span>';
  }

  function paintAttendance() {
    document.querySelectorAll('#pg-sched [data-att-slot]').forEach(function (el) {
      var html = attendanceInner(el.getAttribute('data-att-slot'), el.hasAttribute('data-full'));
      if (el._att !== html) { el._att = html; el.innerHTML = html; }
    });
  }

  function takeAttendance(key) {
    var block = attBlock(key);
    if (!block) return;
    var date = key.split('|')[0];
    var saved = block.attendance && block.attendance.marked;
    flush();
    (saved ? global.openSavedAttendance : global.navigateToAttendance)(block.classId, block.subjectId || '', block.periodNumbers[0], date, block.periodNumbers);
  }

  /** Every ten seconds: buttons follow the clock, and the week is asked again when a class starts or ends. */
  function tick() {
    if (document.hidden) return;
    var pg = $('pg-sched');
    if (pg && pg.classList.contains('act')) {
      paintAttendance();
      var row = openRow();
      if (row) renderPlaylist(row);
      if (_open && _open.block) renderActions(); // a class that starts can no longer be handed over
    }
    var monday = mondayOf(clock().date);
    var now = runningRow();
    if ((now ? rowKey(now) : '') !== _runningKey) { changed(); fetchWeek(monday, true, true); }
    else if (!_weeks[monday] && !_loading[monday]) fetchWeek(monday, true, true); // a new week while the page stayed open, or the first try failed
  }

  // ── Schedule cards ──

  function tagHtml(date, classId, period) {
    var row = rowFor(date, classId, period);
    return row ? tagOf(row) : '';
  }
  function tagOf(row) {
    var n = row.materials.length;
    if (row.activeCast) return '<span class="tm-qpill live">Live</span>';
    if (n) return '<span class="tm-qpill">' + n + ' ready</span>';
    if (row.plan.topic || row.plan.notes) return '<span class="tm-qpill">Planned</span>';
    return '<span class="tm-qpill muted">Not prepared</span>';
  }

  /** Extra classes of a date that the timetable days do not list, in the shape of a schedule slot. */
  function extraSlots(date, slots) {
    var week = _weeks[mondayOf(date)];
    return ((week && week.rows) || []).filter(function (r) {
      return r.date === date && r.extra && !(slots || []).some(function (s) {
        return String(s.classId) === r.classId && (s.periods || [s.periodNumber]).some(function (p) { return r.periodNumbers.indexOf(Number(p)) !== -1; });
      });
    }).map(function (r) { return Object.assign({}, r, { periods: r.periodNumbers, note: 'Extra class' }); });
  }

  // ── Cast ──

  /** The board sent, or a request answered with, a new state of the cast. */
  function setCast(at, state) {
    var row = rowFor(at.date, at.classId, at.periodNumber); // the week may have been loaded again since
    if (!row) return;
    var old = row.activeCast;
    if (old && state && (state.updatedAt || 0) < (old.updatedAt || 0)) return; // an answer that arrived late
    row.activeCast = state || null;
    // Turning a page changes only the panel. A cast that starts, stops or shows other material changes the plan as well.
    if (Boolean(old) !== Boolean(state) || (old && old.materialId !== state.materialId)) changed();
    else renderDock();
  }

  /** When a class starts: '9:00 AM', and the weekday before it for another day. */
  function startLabel(row) {
    return (row.date === clock().date ? '' : shortDate(row.date).split(' ')[0] + ', ') + L.fmt12(row.start);
  }

  /** The Cast button of a material: locked until the class starts, gone when it is over. */
  function castButtonHtml(row, m) {
    var when = castWindow(row);
    var closed = function (label, title) { return '<button type="button" class="tm-bt sm" disabled title="' + esc(title) + '">' + esc(label) + '</button>'; };
    if (row.activeCast && String(row.activeCast.materialId) === String(m.id)) return '<span class="tm-pill live">On the board</span>';
    if (!when || when === 'over') return '';
    if (m.kind === 'ppt') return closed('PDF needed', 'Boards cannot show PowerPoint. Save it as PDF and upload that.');
    if (when === 'before') return closed('Cast from ' + startLabel(row), 'You can cast from the start of the class to its end');
    return '<button type="button" class="tm-bt sm pri" data-mat-act="cast" data-mat-id="' + esc(m.id) + '">Cast</button>';
  }

  function startCast(sessionId, materialId, btn) {
    onButton(btn, { busy: 'Casting…', done: 'Live' }, function () {
      return api('/api/board-materials/cast/start', {
        method: 'POST',
        body: { sessionId: sessionId, materialId: materialId }
      }).then(function (res) {
        toast(res.delivered ? 'Your material is on the board.' : 'The cast has started. The board is off and shows it as soon as it connects.', res.delivered ? 'success' : 'info');
        return refreshRows([sessionId]).then(function () { if (global.BoardDock) global.BoardDock.open(); });
      });
    }).catch(function (err) { toast('Could not start Smart Board cast.', 'error', err); });
  }

  function control(row, action, value) {
    api('/api/board-materials/cast/control', {
      method: 'POST',
      body: value !== undefined ? { sessionId: row.sessionId, action: action, value: value } : { sessionId: row.sessionId, action: action }
    }).then(function (res) {
      if (res && res.state) setCast(row, res.state);
    }).catch(function (err) {
      if (err.status === 404) { setCast(row, null); return; } // the cast is over
      toast('The board did not get that. Try again.', 'error', err);
    });
  }

  function stopCast(sessionId, btn) {
    onButton(btn, { busy: 'Stopping…', done: 'Stopped' }, function () {
      return api('/api/board-materials/cast/stop', { method: 'POST', body: { sessionId: sessionId } }).then(function () {
        toast('Casting stopped. The board shows the class again.', 'info');
        return refreshRows([sessionId]);
      });
    }).catch(function (err) { toast('Could not stop the cast. Try again.', 'error', err); });
  }

  /**
   * The teacher takes attendance, so the file on the board closes and the board shows the class again. A file that would open
   * by itself stays closed too. Only for the class that runs now, until its attendance is there.
   * Without a date it is the class that runs now, whichever that is.
   */
  function freeBoard(date, periods) {
    fetchWeek(mondayOf(clock().date), false, true).then(function () { // on a slow network the classes can still be on their way
      var row = runningRow();
      if (!row || (row.attendance && row.attendance.marked)) return;
      if (date && (row.date !== date || !periods.some(function (p) { return row.periodNumbers.indexOf(Number(p)) !== -1; }))) return;
      var wasCasting = Boolean(row.activeCast);
      return api('/api/board-materials/cast/stop', { method: 'POST', body: { sessionId: row.sessionId } })
        .then(function () {
          setCast(row, null);
          if (global.BoardDock) global.BoardDock.close(); // it would cover the class list
        })
        .catch(function (err) { if (wasCasting) toast('Your file is still on the board. Click Stop casting to close it.', 'error', err); });
    });
  }

  // ── The plan of the open class ──

  /** Show the plan of a class in Day view. `block` is a merged block, or null when the day has no class. */
  function showPlan(date, block) {
    _open = { date: date, block: block || null };
    if (block) {
      fetchWeek(mondayOf(date));
      // other sections to copy to: the rest of this week and the next one
      fetchWeek(mondayOf(today()));
      fetchWeek(L.addDays(mondayOf(today()), 7));
    }
    renderPlan();
  }

  function renderPlan() {
    if (!$('tm-plan') || !_open) return;
    bindUiOnce();
    var b = _open.block;
    var row = openRow();
    show($('tm-plan-none'), !b);
    show($('tm-plan-main'), Boolean(b));
    if (!b) { closeDraft(); return; }

    $('tm-plan-title').textContent = b.subject || 'Class';
    $('tm-plan-sub').textContent = [b.className, L.longDate(_open.date).slice(0, 3) + ' ' + L.dmy(_open.date), b.label,
      L.fmt12(b.start) + (b.end ? ' – ' + L.fmt12(b.end) : ''), 'Room ' + (b.room || 'TBA')].filter(Boolean).join(' · ');

    var chips = '';
    if (row) chips += '<span class="tm-chip ' + (row.boardOnline ? 'live' : 'n') + '"><i class="tm-dot ' + (row.boardOnline ? 'on' : 'off') + '" aria-hidden="true"></i> Board ' + (row.boardOnline ? 'online' : 'offline') + '</span>';
    if (b.role === 'substitute') chips += '<span class="tm-chip a">Substitute for ' + esc(b.originalTeacher || 'another teacher') + '</span>';
    else if (b.status === 'substituted') chips += '<span class="tm-chip a">Taken by ' + esc(b.substituteTeacher || 'a substitute') + '</span>';
    if (b.status === 'cancelled') chips += '<span class="tm-chip r">Cancelled</span>';
    if (b.status === 'leave') chips += '<span class="tm-chip a">You are on leave</span>';
    if (row && row.extra) chips += '<span class="tm-chip n">Extra class</span>';
    setHtml($('tm-plan-chips'), chips);
    setHtml($('tm-plan-att'), attendanceHtml(_open.date, b, true));
    renderActions();

    var monday = mondayOf(_open.date);
    show($('tm-plan-body'), Boolean(row));
    show($('tm-plan-state'), !row);
    if (!row) {
      closeDraft();
      setHtml($('tm-plan-state'),
        b.status === 'cancelled' ? '<div class="tm-empty"><strong>This class is cancelled</strong><span>There is nothing to prepare.</span></div>'
        : _loading[monday] ? '<div class="tm-sk"></div><div class="tm-sk"></div>'
        : _failed[monday] ? '<div class="tm-empty"><strong>Could not load this plan</strong><button type="button" class="tm-bt sm" data-plan-act="retry">Try again</button></div>'
        : '<div class="tm-empty"><strong>No plan for this class</strong><span>It is not in your current timetable for this date.</span></div>');
      return;
    }

    openDraft(row);
    var lockNote = $('tm-plan-lock');
    show(lockNote, row.planLocked);
    renderPlaylist(row);
    renderCopyMenu(row);
    renderReuseChips(row);
    renderPickList();
  }

  /** Buttons under the class title, and the line about a request for a substitute. */
  function renderActions() {
    setHtml($('tm-plan-acts'), global.ClassActions.actionsHtml(_open.date, _open.block));
    setHtml($('tm-plan-ask'), global.ClassActions.statusHtml(_open.date, _open.block));
  }

  // ── Topic and notes ──

  function setSaveState(text, retry) {
    setHtml($('tm-plan-save'), esc(text) + (retry ? ' <button type="button" class="tm-link" data-plan-act="save">Try again</button>' : ''));
  }

  /** Put a class's topic and notes in the fields, or bring them up to date when nothing is being edited. */
  function openDraft(row) {
    var topicEl = $('tm-topic'), notesEl = $('tm-notes');
    var key = rowKey(row);
    var isNew = !_draft || _draft.key !== key;
    if (isNew) {
      closeDraft();
      var kept = _unsaved[key];
      delete _unsaved[key];
      _draft = { key: key, sessionId: row.sessionId, topic: row.plan.topic, notes: row.plan.notes, timer: 0 };
      topicEl.value = kept ? kept.topic : row.plan.topic;
      notesEl.value = kept ? kept.notes : row.plan.notes;
      if (kept) setSaveState('Not saved.', true); else setSaveState('');
      setComposerMode(row.materials.length ? '' : 'file');
    } else if (!isDirty()) {
      _draft.sessionId = row.sessionId;
      _draft.topic = row.plan.topic;
      _draft.notes = row.plan.notes;
      if (topicEl.value.trim() !== row.plan.topic) topicEl.value = row.plan.topic;
      if (notesEl.value.trim() !== row.plan.notes) notesEl.value = row.plan.notes;
    }
    topicEl.readOnly = notesEl.readOnly = Boolean(row.planLocked);
  }

  function closeDraft() {
    if (_draft) flush();
    _draft = null;
  }

  function isDirty() {
    return Boolean(_draft) && ($('tm-topic').value.trim() !== _draft.topic || $('tm-notes').value.trim() !== _draft.notes);
  }

  /** Save what changed in the open class. Returns when everything typed in it so far has been sent. */
  function flush() {
    var d = _draft;
    if (!d) return Promise.resolve();
    clearTimeout(d.timer);
    if (!isDirty()) return _saves[d.key] || Promise.resolve();

    var key = d.key;
    var before = { topic: d.topic, notes: d.notes };
    var text = { topic: $('tm-topic').value.trim(), notes: $('tm-notes').value.trim() };
    var body = {};
    ['topic', 'notes'].forEach(function (k) { if (text[k] !== before[k]) body[k] = text[k]; });
    d.topic = text.topic;
    d.notes = text.notes;
    var mine = _written[key] = { plan: text, at: Infinity };
    var oldTag = setPlan(key, text);
    setSaveState('Saving…');

    var run = (_saves[key] || Promise.resolve()).then(function () {
      return api('/api/board-materials/plan', { method: 'PUT', body: Object.assign({ sessionId: d.sessionId }, body), keepalive: true });
    }).then(function (res) {
      mine.at = Date.now();
      d.sessionId = res.data.sessionId;
      var row = rowByKey(key);
      if (row) row.sessionId = res.data.sessionId;
      if (openDraftOf(key) && !isDirty()) setSaveState('Saved');
      if (row && tagOf(row) !== oldTag && typeof global.refreshScheduleView === 'function') global.refreshScheduleView();
    }).catch(function (err) {
      if (_written[key] === mine) { delete _written[key]; setPlan(key, before); }
      var now = openDraftOf(key);
      if (now) Object.keys(body).forEach(function (k) { if (now[k] === body[k]) now[k] = before[k]; }); // still to be saved
      var row = rowByKey(key);
      if (err.data && err.data.planLocked) {
        if (row) row.planLocked = true;
        if (now) { $('tm-topic').value = now.topic; $('tm-notes').value = now.notes; setSaveState(''); renderPlan(); }
        toast(err.message, 'error', err);
      } else if (now) {
        setSaveState('Not saved.', true);
      } else {
        _unsaved[key] = text;
        toast('The topic and notes of ' + (row ? row.className + ' · ' + L.periodLabel(row.periodNumbers) : 'a class') + ' were not saved. Open the class to try again.', 'error', err);
      }
    }).then(function () { if (_saves[key] === run) delete _saves[key]; });
    _saves[key] = run;
    return run;
  }

  function openDraftOf(key) { return _draft && _draft.key === key ? _draft : null; }

  /** Show this text as the plan of a class on the page. Returns the tag the class had before. */
  function setPlan(key, plan) {
    var row = rowByKey(key);
    if (!row) return '';
    var tag = tagOf(row);
    row.plan = { topic: plan.topic, notes: plan.notes };
    return tag;
  }

  /** The planned topic of a class, for the topic box in Take Attendance. */
  function planTopic(date, classId, period) {
    return Promise.all([flush(), fetchWeek(mondayOf(date))]).then(function () {
      var row = rowFor(date, classId, period);
      return row ? row.plan.topic : '';
    });
  }

  // ── Materials of the open class ──

  /** Auto display: the board opens the file by itself when the class starts. Boards cannot show PowerPoint. */
  function autoButtonHtml(item) {
    if (item.material.kind === 'ppt') return '';
    return '<button type="button" class="tm-bt sm" data-mat-act="auto" data-link-id="' + esc(item.linkId) + '" aria-pressed="' + item.autoDisplay + '" title="' +
      (item.autoDisplay ? 'Click to turn this off and cast it yourself' : 'Open this file on the board by itself when the class starts') + '">Auto display</button>';
  }

  function renderPlaylist(row) {
    var el = $('tm-slot-playlist');
    var isBefore = castWindow(row) === 'before';
    show($('tm-auto-opt'), isBefore);
    var list = row.materials;
    var past = castWindow(row) === 'over' && row.date < clock().date;
    var shared = list.some(function (i) { return i.visibility === 'class_students'; });
    $('tm-playlist-hint').textContent = past && shared
      ? 'Students can open shared files only on the day of the class.'
      : (list.length ? list.length + (list.length === 1 ? ' item' : ' items') + ' ready' : '');
    if (!list.length) {
      setHtml(el, '<div class="tm-empty">' +
        '<strong>Nothing prepared for this class yet</strong>' +
        '<span>Upload a PDF, slides, a video or an image, add a link, or pick from your library.</span>' +
      '</div>');
      return;
    }
    setHtml(el, list.map(function (item) {
      var m = item.material;
      var isCasting = Boolean(row.activeCast && String(row.activeCast.materialId) === String(m.id));
      var isShared = item.visibility === 'class_students';
      var isWaiting = isBefore && item.autoDisplay;
      var metaParts = [];
      if (m.originalFilename || m.externalUrl) metaParts.push(m.originalFilename || m.externalUrl);
      if (m.sizeBytes) metaParts.push(formatBytes(m.sizeBytes));
      if (m.processingStatus === 'processing' || m.processingNote) metaParts.push(m.processingStatus === 'processing' ? 'Processing…' : m.processingNote);

      return '<div class="tm-mat-row' + (isCasting ? ' casting' : '') + '">' +
        '<div class="tm-mat-lead">' +
          kindIconHtml(m.kind) +
          '<div class="tm-mat-body">' +
            '<div class="tm-mat-title-row">' +
              '<span class="tm-mat-title">' + esc(m.title) + '</span>' +
              (isShared ? '<span class="tm-pill stu">Students</span>' : '') +
              (isWaiting ? '<span class="tm-pill">Opens at ' + esc(startLabel(row)) + '</span>' : '') +
              (m.processingStatus === 'processing' ? '<span class="tm-pill proc">Optimizing</span>' : '') +
            '</div>' +
            '<div class="tm-mat-meta">' + esc(metaParts.join(' · ') || 'Ready for Smart Board') + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="tm-mat-actions">' +
          '<button type="button" class="tm-bt sm" data-mat-act="visibility" data-link-id="' + esc(item.linkId) + '" data-vis="' + esc(item.visibility) + '" title="Change who can open this file">' + (isShared ? 'Shared w/ Students' : 'Board Only') + '</button>' +
          (isBefore ? autoButtonHtml(item) : '') +
          (isWaiting ? '' : castButtonHtml(row, m)) +
          (isCasting ? '<button type="button" class="tm-bt sm dg-solid" data-mat-act="stop">Stop casting</button>' : '') +
          '<button type="button" class="tm-bt ghost-ico" data-mat-act="detach" data-link-id="' + esc(item.linkId) + '" title="Remove from this class" aria-label="Remove ' + esc(m.title) + ' from this class"><re-icon icon="x" size="15"></re-icon></button>' +
        '</div>' +
      '</div>';
    }).join(''));
  }

  function onPlaylistClick(e) {
    var b = e.target.closest('[data-mat-act]');
    var row = openRow();
    if (!b || !row) return;
    var act = b.getAttribute('data-mat-act');
    var link = '/api/board-materials/links/' + encodeURIComponent(b.getAttribute('data-link-id') || '');
    if (act === 'cast') startCast(row.sessionId, b.getAttribute('data-mat-id'), b);
    else if (act === 'stop') stopCast(row.sessionId, b);
    else if (act === 'visibility') {
      var nextVis = b.getAttribute('data-vis') === 'class_students' ? 'board_only' : 'class_students';
      api(link, { method: 'PATCH', body: { visibility: nextVis } }).then(function () {
        toast(nextVis === 'class_students' ? 'Now shared with class students.' : 'Set to Smart Board only.', 'success');
        return refreshRows();
      }).catch(function (err) { toast('Could not update visibility.', 'error', err); });
    } else if (act === 'auto') {
      var isOn = b.getAttribute('aria-pressed') !== 'true';
      api(link, { method: 'PATCH', body: { autoDisplay: isOn } }).then(function () {
        toast(isOn ? 'The board opens this file when the class starts.' : 'Auto display is off for this file.', 'success');
        return refreshRows();
      }).catch(function (err) { toast('Could not change auto display.', 'error', err); });
    } else if (act === 'detach') {
      api(link, { method: 'DELETE' })
        .then(function () { toast('Removed from this class.', 'info'); return refreshRows(); })
        .catch(function (err) { toast('Could not remove material.', 'error', err); });
    }
  }

  // ── Other sections of the same subject ──

  function sameSubject(a, b) {
    if (a.subjectId && a.subjectId === b.subjectId) return true;
    var ac = String(a.subjectCode || '').trim().toUpperCase();
    var bc = String(b.subjectCode || '').trim().toUpperCase();
    if (ac && bc) return ac === bc;
    var an = String(a.subjectName || '').trim().toLowerCase();
    var bn = String(b.subjectName || '').trim().toLowerCase();
    return Boolean(an && an === bn);
  }

  /** Coming classes of the same subject, nearest first. */
  function otherClasses(row) {
    var t = today();
    return allRows().filter(function (x) { return x.date >= t && rowKey(x) !== rowKey(row) && sameSubject(row, x); }).slice(0, 8);
  }
  function targetLabel(x) { return (x.className || 'Class') + ' · ' + dayWord(x.date) + ' ' + L.periodLabel(x.periodNumbers); }

  function renderCopyMenu(row) {
    var targets = row.materials.length ? otherClasses(row) : [];
    show($('tm-copy-btn'), targets.length > 0);
    setHtml($('tm-copy-menu'), targets.map(function (x) {
      return '<button type="button" class="tt-pop-btn" data-copy-to="' + esc(rowKey(x)) + '">' + esc(targetLabel(x)) + '</button>';
    }).join(''));
  }

  function copyTo(key) {
    var row = openRow(), target = rowByKey(key);
    if (!row || !target) return;
    onButton($('tm-copy-btn'), { busy: 'Copying…', done: 'Copied' }, function () {
      var copied = 0, lastErr = null;
      return row.materials.reduce(function (p, item) {
        return p.then(function () {
          return api('/api/board-materials/attach', {
            method: 'POST',
            body: { materialId: item.material.id, sessionIds: [target.sessionId], visibility: item.visibility, autoDisplay: item.autoDisplay }
          }).then(function () { copied++; }).catch(function (err) { lastErr = err; });
        });
      }, Promise.resolve()).then(function () {
        if (!copied) throw lastErr;
        toast('Copied ' + copied + (copied === 1 ? ' file' : ' files') + ' to ' + targetLabel(target) + '.' +
          (lastErr ? ' ' + (row.materials.length - copied) + ' could not be copied, because another teacher added them.' : ''), lastErr ? 'warn' : 'success');
        return refreshRows([target.sessionId]);
      });
    }).catch(function (err) { toast('Could not copy the files. ' + ((err && err.message) || ''), 'error', err); });
  }

  function renderReuseChips(row) {
    var others = otherClasses(row);
    setHtml($('tm-multi-slots'), others.length ? '<div class="tm-multi-hd">Also add to</div><div class="tm-multi-chips">' +
      others.map(function (o) {
        return '<label class="tm-reuse-chip">' +
          '<input type="checkbox" class="tm-extra-slot-cb" value="' + esc(rowKey(o)) + '">' +
          '<span class="tm-rc-plus" aria-hidden="true">+</span><span>' + esc(targetLabel(o)) + '</span></label>';
      }).join('') + '</div>' : '');
  }

  /** The open class plus the ticked ones. */
  function chosenSessionIds() {
    var row = openRow();
    var ids = row ? [row.sessionId] : [];
    document.querySelectorAll('.tm-extra-slot-cb:checked').forEach(function (cb) {
      var r = rowByKey(cb.value);
      if (r && ids.indexOf(r.sessionId) === -1) ids.push(r.sessionId);
    });
    return ids;
  }

  /** Auto display is ticked in the form. Once the class runs it is hidden, because then there is Cast. */
  function isAutoTicked() { return !$('tm-auto-opt').hidden && $('tm-auto').checked; }

  /** After something was added: untick the extra classes and auto display (it is one file per class), and show the new files. */
  function added(ids) {
    var chips = $('tm-multi-slots');
    if (chips) chips._html = null;
    $('tm-auto').checked = false;
    loadLibrary();
    return refreshRows(ids);
  }

  // ── Add material ──

  function setComposerMode(mode) {
    _composerMode = mode;
    document.querySelectorAll('#tm-add-btns [data-add]').forEach(function (b) {
      var on = b.getAttribute('data-add') === mode;
      b.classList.toggle('act', on);
      b.setAttribute('aria-expanded', String(on));
    });
    show($('tm-composer'), Boolean(mode));
    show($('tm-composer-file'), mode === 'file');
    show($('tm-composer-link'), mode === 'link');
    show($('tm-composer-lib'), mode === 'lib');
  }

  function uploadSelectedFile(file) {
    var row = openRow();
    if (!file || !row) return;
    if (/\.docx?$/i.test(file.name)) { // the server refuses it too, but only after all of it was sent
      toast('Boards cannot show Word files. Save it as PDF and upload that.', 'error');
      return;
    }
    var titleEl = $('tm-upload-title');
    var ids = chosenSessionIds();

    var fd = new FormData();
    fd.append('file', file);
    if (titleEl.value.trim()) fd.append('title', titleEl.value.trim());
    if (row.subjectCode) fd.append('subjectCode', row.subjectCode);
    fd.append('visibility', $('tm-upload-vis').value || 'board_only');
    fd.append('sessionIds', JSON.stringify(ids));
    var isAuto = isAutoTicked();
    if (isAuto) fd.append('autoDisplay', 'true');

    var track = $('tm-upload-progress');
    var fill = $('tm-upload-progress-fill');
    track.style.display = 'block';
    fill.style.width = '12%';

    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/board-materials/upload', true);
    xhr.setRequestHeader('Authorization', 'Bearer ' + getTok());
    xhr.upload.onprogress = function (e) {
      if (e.lengthComputable) fill.style.width = Math.min(96, Math.round((e.loaded / e.total) * 100)) + '%';
    };
    xhr.onload = function () {
      fill.style.width = '100%';
      setTimeout(function () { track.style.display = 'none'; fill.style.width = '0%'; }, 500);
      var data = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
      if (xhr.status >= 200 && xhr.status < 300) {
        titleEl.value = '';
        var attMsg = (data.attachedCount > 0) ? ' & attached.' : ' to your library.';
        if (isAuto && data.material.kind === 'ppt') toast('Added, but boards cannot show PowerPoint. Save it as PDF and upload that.', 'warn');
        else toast(data.deduplicated ? ('Matched existing library file' + attMsg) : ('Material uploaded' + attMsg), 'success');
        added(ids);
      } else {
        toast((data && data.error) || 'Upload failed. Check file format and size.', 'error');
      }
    };
    xhr.onerror = function () {
      track.style.display = 'none';
      toast('Network error while uploading file.', 'error');
    };
    xhr.send(fd);
  }

  function submitQuickLink(btn) {
    var row = openRow();
    var titleEl = $('tm-link-title');
    var urlEl = $('tm-link-url');
    var title = titleEl.value.trim();
    var url = urlEl.value.trim();
    if (!row) return;
    if (!title || !url) {
      toast('Enter both a title and an https:// link.', 'error');
      return;
    }
    var ids = chosenSessionIds();
    onButton(btn, { busy: 'Saving…', done: 'Saved' }, function () {
      return api('/api/board-materials/link', {
        method: 'POST',
        body: { title: title, url: url, subjectCode: row.subjectCode || '', sessionIds: ids, visibility: $('tm-upload-vis').value || 'board_only', autoDisplay: isAutoTicked() }
      }).then(function (res) {
        titleEl.value = '';
        urlEl.value = '';
        toast((res && res.attachedCount > 0) ? 'Link saved and added to the class.' : 'Link saved to your library.', 'success');
        return added(ids);
      });
    }).catch(function (err) { toast('Could not add link. Verify it starts with https://.', 'error', err); });
  }

  function attachFromLibrary(materialId, btn) {
    var row = openRow();
    if (!row) return;
    var ids = chosenSessionIds();
    onButton(btn, { busy: 'Adding…', done: 'Added' }, function () {
      return api('/api/board-materials/attach', {
        method: 'POST',
        body: { materialId: materialId, sessionIds: ids, visibility: $('tm-upload-vis').value || 'board_only', autoDisplay: isAutoTicked() }
      }).then(function () {
        toast('Added to ' + targetLabel(row) + '.', 'success');
        return added(ids);
      });
    }).catch(function (err) { toast(err.message || 'Could not add the material.', 'error', err); });
  }

  // ── Library ──

  function filterLibrary(kind, search) {
    var q = search.trim().toLowerCase();
    return _library.filter(function (m) {
      if (kind !== 'all' && String(m.kind || '').toLowerCase() !== kind) return false;
      return !q || [m.title, m.originalFilename, m.subjectCode, m.externalUrl].join(' ').toLowerCase().indexOf(q) !== -1;
    });
  }

  function libraryRowHtml(m, actions) {
    var metaParts = [];
    if (m.subjectCode) metaParts.push(m.subjectCode);
    if (m.originalFilename || m.externalUrl) metaParts.push(m.originalFilename || m.externalUrl);
    if (m.sizeBytes) metaParts.push(formatBytes(m.sizeBytes));
    return '<div class="tm-mat-row">' +
      '<div class="tm-mat-lead">' +
        kindIconHtml(m.kind) +
        '<div class="tm-mat-body">' +
          '<div class="tm-mat-title-row"><span class="tm-mat-title">' + esc(m.title) + '</span></div>' +
          '<div class="tm-mat-meta">' + esc(metaParts.join(' · ') || 'Library item') + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="tm-mat-actions">' + actions + '</div>' +
    '</div>';
  }

  function emptyLibraryHtml() {
    return _library.length
      ? '<div class="tm-empty"><strong>No matching materials</strong><span>Clear the search or choose another file type.</span></div>'
      : '<div class="tm-empty"><strong>Your library is empty</strong><span>Files and links you add to a class are kept here, so you can use them again.</span></div>';
  }

  /** Library view: everything the teacher added, with delete, and "Add" when a class is open in Day view. */
  function renderLibrary() {
    var row = openRow();
    var el = $('tm-library-list');
    if (!el) return;
    setHtml($('tm-lib-target'), row ? 'Adding to <strong>' + esc(row.subjectName + ' · ' + targetLabel(row)) + '</strong>' : 'Open a class in Day view to add files to it from here.');
    var list = filterLibrary(_libKind, _libSearch);
    setHtml(el, list.map(function (m) {
      return libraryRowHtml(m, addButtonHtml(row, m) +
        '<button type="button" class="tm-bt ghost-ico" data-lib-act="delete" data-mat-id="' + esc(m.id) + '" title="Delete permanently" aria-label="Delete ' + esc(m.title) + ' permanently"><re-icon icon="x" size="15"></re-icon></button>');
    }).join('') || emptyLibraryHtml());
  }

  /** "From library" inside the plan. */
  function renderPickList() {
    var row = openRow();
    if (!$('tm-pick-list') || !row) return;
    setHtml($('tm-pick-list'), filterLibrary('all', _pickSearch).map(function (m) {
      return libraryRowHtml(m, addButtonHtml(row, m));
    }).join('') || emptyLibraryHtml());
  }

  function addButtonHtml(row, m) {
    if (!row) return '';
    var has = row.materials.some(function (i) { return String(i.material.id) === String(m.id); });
    return '<button type="button" class="tm-bt sm' + (has ? '"' : ' pri"') + (has ? ' disabled' : ' data-lib-act="add" data-mat-id="' + esc(m.id) + '"') + '>' + (has ? 'Added' : 'Add') + '</button>';
  }

  function onLibraryClick(e) {
    var b = e.target.closest('[data-lib-act]');
    if (!b) return;
    var id = b.getAttribute('data-mat-id');
    if (b.getAttribute('data-lib-act') === 'add') { attachFromLibrary(id, b); return; }
    global.showConfirm('Delete this material permanently from your library and from every class it was added to?', 'Delete Material', null, null, { danger: true, confirmText: 'Delete' }).then(function (ok) {
      if (!ok) return;
      return api('/api/board-materials/library/' + encodeURIComponent(id), { method: 'DELETE' }).then(function () {
        toast('Material deleted from library.', 'info');
        loadLibrary();
        return Promise.all(Object.keys(_weeks).map(function (m) { return fetchWeek(m, true); }));
      });
    }).catch(function (err) { toast('Could not delete material.', 'error', err); });
  }

  // ── Page wiring ──

  function closeMenus(except) {
    document.querySelectorAll('#tm-plan [data-menu]').forEach(function (btn) {
      if (btn === except) return;
      btn.setAttribute('aria-expanded', 'false');
      show($(btn.getAttribute('data-menu')), false);
    });
  }

  function onPlanClick(e) {
    var menuBtn = e.target.closest('[data-menu]');
    if (menuBtn) {
      var opened = menuBtn.getAttribute('aria-expanded') !== 'true';
      closeMenus(menuBtn);
      menuBtn.setAttribute('aria-expanded', String(opened));
      show($(menuBtn.getAttribute('data-menu')), opened);
      return;
    }
    var el = e.target.closest('[data-plan-act],[data-copy-to],[data-add],[data-cls-act]');
    if (!el) return;
    closeMenus();
    if (el.hasAttribute('data-cls-act')) { flush(); global.ClassActions.act(el, _open.date, _open.block); return; }
    if (el.hasAttribute('data-copy-to')) { copyTo(el.getAttribute('data-copy-to')); return; }
    if (el.hasAttribute('data-add')) {
      var mode = el.getAttribute('data-add');
      setComposerMode(mode === _composerMode ? '' : mode);
      return;
    }
    var act = el.getAttribute('data-plan-act');
    if (act === 'save') flush();
    else if (act === 'retry') { fetchWeek(mondayOf(_open.date), true); renderPlan(); }
    else if (act === 'add-link') submitQuickLink(el);
  }

  function bindUiOnce() {
    if (_uiBound || !$('tm-plan')) return;
    _uiBound = true;

    // Topic and notes: saved shortly after the last key, and when the field is left
    ['tm-topic', 'tm-notes'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        if (!_draft) return;
        clearTimeout(_draft.timer);
        setSaveState('');
        _draft.timer = setTimeout(flush, 1500);
      });
      $(id).addEventListener('change', flush);
    });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { flush(); return; }
      var t = ta();
      if ($('pg-sched').classList.contains('act') && t && t.server && Date.now() - t.server.at > 10 * 60000) load(); // back after a while
      else tick();
    });
    watch();

    $('tm-plan').addEventListener('click', onPlanClick);
    $('tm-slot-playlist').addEventListener('click', onPlaylistClick);
    $('tm-library-list').addEventListener('click', onLibraryClick);
    $('tm-pick-list').addEventListener('click', onLibraryClick);
    document.addEventListener('click', function (e) { if (!e.target.closest('#tm-plan [data-menu], #tm-plan .pl-menu')) closeMenus(); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var opened = document.querySelector('#tm-plan [data-menu][aria-expanded="true"]');
      if (opened) { closeMenus(); opened.focus(); }
    });

    $('tm-multi-slots').addEventListener('change', function (e) {
      var chip = e.target.closest('.tm-reuse-chip');
      if (!chip) return;
      chip.classList.toggle('checked', e.target.checked);
      chip.querySelector('.tm-rc-plus').textContent = e.target.checked ? '✓' : '+';
    });

    // Dropzone
    var dz = $('tm-dropzone');
    var inp = $('tm-file-input');
    dz.addEventListener('click', function () { inp.click(); });
    inp.addEventListener('click', function (e) { e.stopPropagation(); });
    dz.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inp.click(); }
    });
    inp.addEventListener('change', function () {
      if (inp.files && inp.files[0]) uploadSelectedFile(inp.files[0]);
      inp.value = '';
    });
    dz.addEventListener('dragover', function (e) { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', function () { dz.classList.remove('dragover'); });
    dz.addEventListener('drop', function (e) {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) uploadSelectedFile(e.dataTransfer.files[0]);
    });

    // Library search and file type filter
    $('tm-pick-search').addEventListener('input', function (e) { _pickSearch = e.target.value || ''; renderPickList(); });
    $('tm-lib-search').addEventListener('input', function (e) { _libSearch = e.target.value || ''; renderLibrary(); });
    $('tm-lib-filters').addEventListener('click', function (e) {
      var b = e.target.closest('.tm-fpill');
      if (!b) return;
      _libKind = b.getAttribute('data-kind') || 'all';
      $('tm-lib-filters').querySelectorAll('.tm-fpill').forEach(function (x) { x.classList.toggle('act', x === b); });
      renderLibrary();
    });

    $('tm-boards-btn').addEventListener('click', openBoardsModal);
    $('tm-refresh-btn').addEventListener('click', function () {
      onButton($('tm-refresh-btn'), { busy: 'Refreshing…', done: 'Updated', doneMs: 900 }, function () {
        return Promise.all([load(), typeof global.reloadSchedule === 'function' ? global.reloadSchedule() : null]);
      });
    });
  }

  // ── Smart Boards & Login Codes Modal (shared by My Schedule & Take Attendance) ──
  var _boards = [];
  var _boardCodes = {}; // boardId -> { code, expiresAtMs }
  var _boardScope = 'all'; // 'all' | 'my'
  var _boardSearch = '';
  var _boardTimer = null;

  function copyText(txt, label) {
    var val = String(txt || '');
    if (!val) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(function () {
        toast((label || 'Copied') + ': ' + val, 'success');
      }).catch(function () {
        toast('Copy failed — select and copy manually.', 'error');
      });
    } else {
      var ta = document.createElement('textarea');
      ta.value = val;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast((label || 'Copied') + ': ' + val, 'success'); } catch (_) { toast('Copy failed.', 'error'); }
      document.body.removeChild(ta);
    }
  }

  function formatCountdown(msLeft) {
    var s = Math.max(0, Math.floor(msLeft / 1000));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' + r : String(r));
  }

  function formatCodeDisplay(code) {
    var c = String(code || '');
    return c.length === 6 ? (c.slice(0, 3) + ' · ' + c.slice(3)) : c;
  }

  function ensureBoardsModal() {
    var bg = document.getElementById('m-teacher-boards');
    if (bg) return bg;
    bg = document.createElement('div');
    bg.id = 'm-teacher-boards';
    bg.className = 'tbm-bg';
    bg.setAttribute('role', 'dialog');
    bg.setAttribute('aria-modal', 'true');
    bg.setAttribute('aria-labelledby', 'tbm-title');
    bg.innerHTML =
      '<div class="tbm-modal">' +
        '<div class="tbm-hd">' +
          '<div class="tbm-hd-left">' +
            '<span class="tbm-hd-ico" aria-hidden="true"><re-icon icon="tv" size="18"></re-icon></span>' +
            '<div>' +
              '<h2 id="tbm-title">Smart Boards &amp; Login Codes</h2>' +
              '<p>Find your classroom Hall No, copy the Device ID, or generate a 10-minute 6-digit login code.</p>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="tbm-close" id="tbm-close-btn" aria-label="Close Smart Boards popup"><re-icon icon="x" size="16"></re-icon></button>' +
        '</div>' +
        '<div class="tbm-toolbar">' +
          '<div class="tbm-srch">' +
            '<re-icon icon="search" size="14"></re-icon>' +
            '<input type="search" id="tbm-search" placeholder="Search hall no, board name, building, or Device ID…" aria-label="Search Smart Boards">' +
          '</div>' +
          '<div class="tbm-scope" role="tablist" aria-label="Board filter">' +
            '<button type="button" id="tbm-scope-all" class="act" role="tab" aria-selected="true">All Boards</button>' +
            '<button type="button" id="tbm-scope-my" role="tab" aria-selected="false">My Rooms</button>' +
          '</div>' +
          '<button type="button" class="tm-bt sm" id="tbm-refresh"><re-icon icon="refresh" size="13"></re-icon><span>Refresh</span></button>' +
        '</div>' +
        '<div class="tbm-body" id="tbm-body"></div>' +
      '</div>';
    document.body.appendChild(bg);

    bg.addEventListener('click', function (e) { if (e.target === bg) closeBoardsModal(); });
    document.getElementById('tbm-close-btn').addEventListener('click', closeBoardsModal);
    document.getElementById('tbm-refresh').addEventListener('click', fetchBoards);
    document.getElementById('tbm-search').addEventListener('input', function (e) {
      _boardSearch = e.target.value || '';
      renderBoardsList();
    });
    document.getElementById('tbm-scope-all').addEventListener('click', function () {
      _boardScope = 'all';
      document.getElementById('tbm-scope-all').classList.add('act');
      document.getElementById('tbm-scope-all').setAttribute('aria-selected', 'true');
      document.getElementById('tbm-scope-my').classList.remove('act');
      document.getElementById('tbm-scope-my').setAttribute('aria-selected', 'false');
      renderBoardsList();
    });
    document.getElementById('tbm-scope-my').addEventListener('click', function () {
      _boardScope = 'my';
      document.getElementById('tbm-scope-my').classList.add('act');
      document.getElementById('tbm-scope-my').setAttribute('aria-selected', 'true');
      document.getElementById('tbm-scope-all').classList.remove('act');
      document.getElementById('tbm-scope-all').setAttribute('aria-selected', 'false');
      renderBoardsList();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && bg.classList.contains('open')) closeBoardsModal();
    });
    return bg;
  }

  function startBoardCodeTicker() {
    if (_boardTimer) return;
    _boardTimer = setInterval(function () {
      var bg = document.getElementById('m-teacher-boards');
      if (!bg || !bg.classList.contains('open')) { stopBoardCodeTicker(); return; }
      var now = Date.now();
      var expiredAny = false;
      Object.keys(_boardCodes).forEach(function (bid) {
        var rec = _boardCodes[bid];
        if (!rec) return;
        var left = rec.expiresAtMs - now;
        if (left <= 0) { delete _boardCodes[bid]; expiredAny = true; return; }
        var el = bg.querySelector('[data-ttl-for="' + bid + '"]');
        if (el) el.textContent = 'Expires in ' + formatCountdown(left);
      });
      if (expiredAny) renderBoardsList();
    }, 1000);
  }

  function stopBoardCodeTicker() {
    if (_boardTimer) { clearInterval(_boardTimer); _boardTimer = null; }
  }

  function fetchBoards() {
    var body = document.getElementById('tbm-body');
    if (body && !_boards.length) {
      body.innerHTML = '<div class="tm-sk"></div><div class="tm-sk"></div><div class="tm-sk"></div>';
    }
    api('/api/board-materials/boards?_t=' + Date.now()).then(function (res) {
      _boards = (res && res.boards) || [];
      renderBoardsList();
    }).catch(function (err) {
      if (body) body.innerHTML = '<div class="tbm-empty">Could not load Smart Boards. Try refreshing.</div>';
      toast('Could not load Smart Boards.', 'error', err);
    });
  }

  function issueBoardCode(boardId, btn) {
    var run = function () {
      return api('/api/board-materials/boards/' + encodeURIComponent(boardId) + '/temp-code', { method: 'POST' })
        .then(function (res) {
          var d = (res && res.data) || {};
          if (!d.code) throw new Error('No code returned');
          _boardCodes[boardId] = {
            code: d.code,
            expiresAtMs: d.expiresAt ? new Date(d.expiresAt).getTime() : (Date.now() + 10 * 60 * 1000)
          };
          renderBoardsList();
          startBoardCodeTicker();
          toast('10-minute 6-digit login code ready for ' + (d.hallNo || d.deviceId) + '.', 'success');
        });
    };
    (btn && typeof global.withBtn === 'function' ? global.withBtn(btn, { busy: 'Generating…', done: 'Ready', doneMs: 600 }, run) : run())
      .catch(function (err) { toast(err.message || 'Could not generate login code.', 'error', err); });
  }

  function renderBoardsList() {
    var body = document.getElementById('tbm-body');
    if (!body) return;
    var q = _boardSearch.trim().toLowerCase();
    var filtered = _boards.filter(function (b) {
      if (_boardScope === 'my' && !b.isMyRoom) return false;
      if (q) {
        var hay = (b.hallNo + ' ' + b.roomName + ' ' + b.boardName + ' ' + b.deviceId + ' ' + b.buildingName).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    var html = '<div class="tbm-note">Each generated 6-digit code works <strong>once</strong> for <strong>10 minutes</strong> on the Smart Board Login screen (permanent keys remain securely hashed).</div>';
    if (!filtered.length) {
      html += '<div class="tbm-empty">' + (_boardScope === 'my' ? 'No Smart Boards are linked to your upcoming scheduled rooms yet. Switch to <strong>All Boards</strong> to view every room.' : 'No matching Smart Boards found.') + '</div>';
      body.innerHTML = html;
      return;
    }

    var now = Date.now();
    filtered.forEach(function (b) {
      var rec = _boardCodes[b.id];
      if (rec && rec.expiresAtMs <= now) { delete _boardCodes[b.id]; rec = null; }
      var hallLabel = b.hallNo || b.roomName || 'Unlinked';
      var hallEmpty = !b.hallNo && !b.roomName;
      var statusTxt = b.online ? 'Online' : (b.status && b.status !== 'Active' ? b.status : 'Offline');

      html += '<div class="tbm-card' + (b.isMyRoom ? ' my' : '') + '">' +
        '<div class="tbm-row">' +
          '<div class="tbm-left">' +
            '<span class="tbm-hall' + (hallEmpty ? ' empty' : '') + '">' + esc(hallLabel) + '</span>' +
            '<div class="tbm-info">' +
              '<div class="tbm-name-row">' +
                '<span class="tbm-name">' + esc(b.boardName) + '</span>' +
                (b.isMyRoom ? '<span class="tm-pill">My Room</span>' : '') +
              '</div>' +
              '<div class="tbm-sub">' +
                '<span class="tm-board-ind' + (b.online ? ' on' : '') + '"><i class="tm-dot ' + (b.online ? 'on' : 'off') + '" aria-hidden="true"></i>' + esc(statusTxt) + '</span>' +
                (b.buildingName ? '<span>· ' + esc(b.buildingName) + '</span>' : '') +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="tbm-right">' +
            '<button type="button" class="tbm-devid" data-copy-id="' + esc(b.deviceId) + '" title="Copy Device ID">' +
              '<span>' + esc(b.deviceId) + '</span>' +
              '<span style="font-family:Poppins,sans-serif;font-size:10.5px;opacity:0.75;">Copy</span>' +
            '</button>' +
            '<button type="button" class="tm-bt sm ' + (rec ? '' : 'pri') + '" data-gen-code="' + esc(b.id) + '">' + (rec ? 'New Code' : 'Get Login Code') + '</button>' +
          '</div>' +
        '</div>' +
        (rec ? (
          '<div class="tbm-code-box">' +
            '<div>' +
              '<div style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#2e6b3a;">6-Digit Login Code</div>' +
              '<div class="tbm-digits">' + esc(formatCodeDisplay(rec.code)) + '</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
              '<span class="tbm-ttl" data-ttl-for="' + esc(b.id) + '">Expires in ' + esc(formatCountdown(rec.expiresAtMs - now)) + '</span>' +
              '<button type="button" class="tm-bt sm pri" data-copy-code="' + esc(rec.code) + '">Copy Code</button>' +
            '</div>' +
          '</div>'
        ) : '') +
      '</div>';
    });

    body.innerHTML = html;
    body.querySelectorAll('[data-copy-id]').forEach(function (btn) {
      btn.addEventListener('click', function () { copyText(btn.getAttribute('data-copy-id'), 'Device ID copied'); });
    });
    body.querySelectorAll('[data-copy-code]').forEach(function (btn) {
      btn.addEventListener('click', function () { copyText(btn.getAttribute('data-copy-code'), '6-digit code copied'); });
    });
    body.querySelectorAll('[data-gen-code]').forEach(function (btn) {
      btn.addEventListener('click', function () { issueBoardCode(btn.getAttribute('data-gen-code'), btn); });
    });
  }

  function openBoardsModal() {
    var bg = ensureBoardsModal();
    bg.classList.add('open');
    document.body.classList.add('modal-open');
    fetchBoards();
    startBoardCodeTicker();
  }

  function closeBoardsModal() {
    var bg = document.getElementById('m-teacher-boards');
    if (bg) bg.classList.remove('open');
    document.body.classList.remove('modal-open');
    stopBoardCodeTicker();
  }

  global.TeacherMaterials = {
    load: load,
    watch: watch,
    api: api,
    clock: clock,
    runningRow: runningRow,
    startCast: startCast,
    stopCast: stopCast,
    freeBoard: freeBoard,
    control: control,
    setCast: setCast,
    castButtonHtml: castButtonHtml,
    kindLabel: function (kind) { return { pdf: 'PDF', ppt: 'PPT', video: 'Video', image: 'Image', link: 'Link' }[kind] || 'File'; },
    ensureWeek: function (date) { return fetchWeek(mondayOf(date)); },
    showPlan: showPlan,
    renderLibrary: renderLibrary,
    rowFor: rowFor,
    tagHtml: tagHtml,
    extraSlots: extraSlots,
    attendanceHtml: attendanceHtml,
    takeAttendance: takeAttendance,
    planTopic: planTopic,
    flush: flush,
    openBoardsModal: openBoardsModal,
    closeBoardsModal: closeBoardsModal
  };
  global.openTeacherBoardsModal = openBoardsModal;
})(window);
