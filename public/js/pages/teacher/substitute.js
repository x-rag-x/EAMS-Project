/* public/js/pages/teacher/substitute.js
 * What a teacher can do with one class in My Schedule (Day view): the buttons under its title, how a request for a
 * substitute or a swap stands, and the "Get a substitute" popup (#m-class-sub). The swap popup is in swap.js.
 * A substitute is asked through a leave request for only the periods of that class (POST /api/leave/teacher/apply),
 * so the HOD and the Principal decide it like every other staff leave.
 * Styles: css/teacher.materials.css (buttons), css/teacher.grievance.css (popup frame). Drawn by teacher.materials.js.
 */
(function (global) {
  'use strict';

  var L = global.TaLogic;
  var requests = [];     // the teacher's own leave requests, newest first
  var open = null;       // class in the popup: { date, block, slots, people, old }
  var asked = 0;         // only the newest search for free staff is shown
  var sending = false;

  var el = function (id) { return document.getElementById(id); };
  var esc = function (s) { return global.escapeHtml(s === null || s === undefined ? '' : String(s)); };
  var me = function () { return (typeof global.getUser === 'function' && global.getUser()) || {}; };
  var policy = function () { return global._portalPolicy || {}; };
  var switchedOff = function (key) { return (policy().models || {})[key] === false; };
  var closed = function (r) { return ['rejected', 'cancelled', 'withdrawn', 'draft', 'returned'].indexOf(String(r.status).toLowerCase()) !== -1; };
  var approved = function (r) { return String(r.status).toLowerCase() === 'approved'; };

  function call(method, url, body) { return global.TeacherMaterials.api(url, body ? { method: method, body: body } : { method: method }); }

  function dayText(date) { return L.longDate(date).slice(0, 3) + ' ' + L.dmy(date); }
  function classText(date, b) {
    return [b.subject || 'Class', b.className, dayText(date), b.label, L.fmt12(b.start) + (b.end ? ' – ' + L.fmt12(b.end) : '')].filter(Boolean).join(', ');
  }
  function lapseText() {
    var min = Number((policy().teachersPolicy || {}).substituteAnswerMin);
    if (!(min > 0)) return '';
    return min % 60 ? min + ' minutes' : min === 60 ? '1 hour' : min / 60 + ' hours';
  }

  // ── Where a request for this class stands ──

  /** First periods of the class's timetable entries. A double can be one entry, and is then asked for and handed over as one. */
  var starts = function (b) { return b.slots.map(function (s) { return Number(s.periodNumber); }); };

  /** The newest request row of every entry of the class: [{ request, sub }]. */
  function rowsFor(date, b) {
    return starts(b).map(function (p) {
      for (var i = 0; i < requests.length; i++) {
        var sub = closed(requests[i]) ? null : (requests[i].substitutions || []).find(function (s) {
          return s.date === date && Number(s.periodNumber) === p && String(s.classId || '') === b.classId;
        });
        if (sub) return { request: requests[i], sub: sub };
      }
      return null;
    }).filter(Boolean);
  }
  var isOpen = function (row) { return ['pending', 'requested', 'accepted', 'confirmed'].indexOf(row.sub.status) !== -1; };

  function sentence(row) {
    var who = row.sub.substituteTeacherName || 'The substitute', r = row.request;
    if (row.sub.status === 'accepted') return who + ' said yes. ' + (approved(r) ? '' : r.status === 'pending_principal' ? 'Waiting for the Principal.' : 'Waiting for your HOD.');
    if (row.sub.status === 'rejected') return who + ' cannot take this class' + [''].concat(row.sub.rejectionReason || []).join(': ') + '.';
    if (row.sub.status === 'expired') return who + ' did not answer in time.';
    return who + ' was asked. No answer yet.';
  }
  /** True when the request is about this class and nothing else, so it can be withdrawn from here. */
  function onlyThis(r, date, b) {
    return r.coverage === 'periods' && !approved(r) && r.substitutions.every(function (s) {
      return s.date === date && String(s.classId || '') === b.classId && b.periodNumbers.indexOf(Number(s.periodNumber)) !== -1;
    });
  }

  function statusHtml(date, b) {
    return askedHtml(date, b) + (started(date, b) ? '' : global.ClassSwap.statusHtml(date, b));
  }
  function askedHtml(date, b) {
    var rows = rowsFor(date, b).filter(function (row) { return row.sub.status !== 'confirmed' && row.sub.status !== 'released'; });
    if (!rows.length || started(date, b)) return '';
    var lines = {};
    rows.forEach(function (row) { (lines[sentence(row)] = lines[sentence(row)] || []).push('P' + row.sub.periodNumber); });
    var texts = Object.keys(lines);
    var r = rows[0].request;
    var bad = !rows.every(isOpen);
    return '<div class="pl-ask' + (bad ? ' bad' : '') + '"><re-icon icon="' + (bad ? 'alert-triangle' : 'clock') + '" size="15"></re-icon><div>' +
      texts.map(function (t) { return '<p>' + esc(texts.length > 1 ? lines[t].join(', ') + ': ' + t : t) + '</p>'; }).join('') + '</div>' +
      (onlyThis(r, date, b) ? '<button type="button" class="tm-link" data-cls-act="withdraw" data-req="' + esc(r._id) + '">Withdraw request</button>'
        : '<button type="button" class="tm-link" data-cls-act="requests">See the request</button>') + '</div>';
  }

  // ── Buttons ──

  function started(date, b) {
    var now = global.TeacherMaterials.clock();
    return date < now.date || (date === now.date && now.min >= L.toMin(b.start));
  }
  function button(act, icon, label, main, off) {
    return '<button type="button" class="tm-bt sm' + (main ? ' pl-main' : '') + '" data-cls-act="' + act + '"' + (off ? ' disabled title="' + esc(off) + '"' : '') + '>' +
      '<re-icon icon="' + icon + '" size="14"></re-icon> ' + esc(label) + '</button>';
  }
  function actionsHtml(date, b) {
    var own = b.role !== 'substitute';
    var coming = own && b.status === 'scheduled' && !(b.attendance && b.attendance.marked) && !started(date, b);
    var rows = rowsFor(date, b);
    var leaveOff = switchedOff('modelLeave') || switchedOff('modelStaffLeave') ? 'Staff leave is switched off in Settings' : '';
    var periodOff = leaveOff || ((policy().teachersPolicy || {}).allowPeriodLeave === false ? 'Requests for single periods are switched off in Settings' : '');
    var html = '';
    if (coming && !(rows.length === starts(b).length && rows.every(isOpen))) {
      html += button('substitute', 'user-plus', rows.some(function (row) { return !isOpen(row); }) ? 'Ask someone else' : 'Get a substitute', true, periodOff);
    }
    if (coming && !rows.some(isOpen) && !global.ClassSwap.requestFor(date, b)) {
      html += button('swap', 'repeat', 'Swap with a colleague', false, leaveOff || ((policy().teachersPolicy || {}).allowSwaps === false ? 'Swapping classes is switched off in Settings' : '') ||
        (b.slots.some(function (s) { return s.isCombined; }) ? 'A class taught together with another cannot be swapped' : ''));
    }
    if (own) html += button('students', 'users', 'Students') + button('insights', 'bar-chart-2', 'Insights');
    if (!switchedOff('modelGrievances')) html += button('problem', 'ticket', 'Report a problem');
    if (own && date >= global.TeacherMaterials.clock().date && b.status !== 'leave') html += button('leave', 'calendar-days', 'Apply for leave', false, leaveOff);
    return html;
  }

  /** Chooses the option with this value or, as some lists carry a track id, with this name. */
  function pick(id, value, name) {
    var list = el(id), at = Array.from(list.options).findIndex(function (o) { return o.value && (o.value === String(value) || o.text === name); });
    list.selectedIndex = at === -1 ? 0 : at;
  }
  function goClass(tab, b) {
    global.nav('my-classes'); // fills the lists
    pick('mc-filter-class', b.classId, b.className);
    if (tab === 'insights') pick('mc-filter-subject', b.subjectId, b.subject);
    global.switchMyClassesTab(tab);
  }

  function act(target, date, b) {
    var what = target.getAttribute('data-cls-act');
    if (what === 'substitute') openPopup(date, b);
    else if (what === 'swap') global.ClassSwap.openPopup(date, b, classText(date, b));
    else if (what === 'swap-withdraw') global.ClassSwap.withdraw(target);
    else if (what === 'swap-answer') global.nav('notifications');
    else if (what === 'students') goClass('stu', b);
    else if (what === 'insights') goClass('insights', b);
    else if (what === 'leave') global.requestSubstituteForDate(date);
    else if (what === 'requests') global.nav('my-leaves');
    else if (what === 'withdraw') withdraw(target);
    else if (what === 'problem') {
      global.openGrievanceForm(600, {
        gdetail: classText(date, b) + (b.room ? ', room ' + b.room : '') + '\n',
        glink: 'class_session:' + ((global.TeacherMaterials.rowFor(date, b.classId, b.first) || {}).sessionId || b.sessionId || '')
      });
    }
  }

  function withdraw(btn) {
    global.showConfirm('The class stays with you, and the colleague no longer has to answer.', 'Withdraw this request?', null, null, { confirmText: 'Withdraw request' }).then(function (yes) {
      if (!yes) return;
      global.withBtn(btn, { busy: 'Withdrawing…', done: 'Withdrawn' }, function () {
        return call('PUT', '/api/leave/teacher/cancel/' + encodeURIComponent(btn.getAttribute('data-req')), {}).then(refresh);
      }).catch(function (err) { global.dbToast(err.status ? err.message : 'It was not withdrawn. Check your connection and try again.', 'error'); });
    });
  }

  /** Newest requests from the server. Without them the buttons still work; only the request line is missing. */
  function load() {
    return Promise.all([global.ClassSwap.load(), call('GET', '/api/leave/teacher/my-requests?_t=' + Date.now()).then(function (rows) {
      requests = Array.isArray(rows) ? rows : [];
    }).catch(function () { /* e.g. staff leave is switched off */ })]);
  }
  function refresh() {
    return load().then(function () { return global.reloadSchedule(); }).catch(function () { global.refreshScheduleView(); });
  }

  // ── Popup ──

  function problem(field, words) {
    el('sb-err-' + field).textContent = words || '';
    if (field === 'reason') el('sb-reason').setAttribute('aria-invalid', words ? 'true' : 'false');
  }
  function chosen() {
    var r = el('sb-form').querySelector('input[name="sb-who"]:checked');
    return r && open && open.people ? open.people.find(function (t) { return t.trackId === r.value; }) : null;
  }

  function drawPeople() {
    var list = el('sb-list'), find = el('sb-search').value.trim().toLowerCase(), picked = chosen();
    var people = open.people || [];
    var shown = people.filter(function (t) { return t === picked || (t.fullName + ' ' + t.deptCode + ' ' + t.department).toLowerCase().indexOf(find) !== -1; });
    el('sb-count').textContent = people.length ? people.length + ' free in ' + open.block.label : '';
    list.innerHTML = shown.map(function (t) {
      var load = t.workloadToday ? t.workloadToday + (t.workloadToday === 1 ? ' class' : ' classes') + ' that day' : 'no classes that day';
      if (t.covers) load += ', ' + t.covers + (t.covers === 1 ? ' cover' : ' covers') + ' this semester';
      return '<label class="sb-row"><input type="radio" name="sb-who" value="' + esc(t.trackId) + '"' + (t === picked ? ' checked' : '') + '>' +
        '<span><b>' + esc(t.fullName) + '</b><small>' + esc([t.deptCode || t.department, load].filter(Boolean).join(', ')) + '</small></span></label>';
    }).join('') || '<p class="sb-none">' + (people.length ? 'Nobody free matches that search.' : 'Nobody is free in ' + esc(open.block.label) + '. Ask your HOD to arrange cover.') + '</p>';
  }

  function drawTrack() {
    var who = (chosen() || {}).fullName || 'Your colleague';
    var hod = me().isHod || me().isHOD;
    var lapse = lapseText();
    var stop = function (strong, words) { return '<li><b>' + esc(strong) + '</b><span>' + esc(words) + '</span></li>'; };
    el('sb-track').innerHTML =
      stop('Right away', who + ' is asked, and ' + (hod ? 'the Principal' : 'your HOD') + ' gets the request.') +
      stop('They answer', 'You get a notice when they say yes or no.' + (lapse ? ' Unanswered requests lapse ' + lapse + ' before class.' : '')) +
      stop(hod ? 'The Principal approves' : 'HOD and Principal approve', 'The class is theirs, and they take its attendance.');
  }

  /** Staff free in every period of the class. Same department first, then those with the fewest cover duties this semester. */
  function findPeople(date, b, old) {
    var no = old.filter(function (row) { return row.sub.status === 'rejected'; }).map(function (row) { return row.sub.substituteTeacherTrackId; });
    return Promise.all(b.periodNumbers.map(function (p) {
      return call('GET', '/api/leave/substitutes/available?date=' + date + '&periodNumber=' + p + '&_t=' + Date.now());
    })).then(function (answers) {
      var lists = answers.map(function (a) { return a.availableTeachers || []; });
      var dept = String(me().deptCode || '').toUpperCase();
      var far = function (t) { return dept && String(t.deptCode).toUpperCase() === dept ? 0 : 1; };
      return lists[0].filter(function (t) {
        return no.indexOf(t.trackId) === -1 && lists.every(function (l) { return l.some(function (x) { return x.trackId === t.trackId; }); });
      }).sort(function (x, y) { return far(x) - far(y) || x.covers - y.covers || x.workloadToday - y.workloadToday || x.fullName.localeCompare(y.fullName); });
    });
  }

  function loadPopup() {
    var mine = ++asked, at = open;
    el('sb-list').innerHTML = '<div class="tm-sk"></div><div class="tm-sk"></div><div class="tm-sk"></div>';
    el('sb-count').textContent = '';
    el('sb-send').disabled = true;
    Promise.all([
      findPeople(at.date, at.block, at.old),
      call('GET', '/api/leave/affected-slots?fromDate=' + at.date + '&toDate=' + at.date + '&slot=periods&periods=' + at.block.periodNumbers.join(','))
    ]).then(function (got) {
      if (mine !== asked) return;
      at.people = got[0];
      at.slots = (got[1].affectedSlots || []).filter(function (s) { return String(s.classId) === at.block.classId; });
      drawPeople();
      if (!at.slots.length) el('sb-status').textContent = 'This class is no longer in your timetable for that day. Close this and refresh the page.';
      el('sb-send').disabled = !at.slots.length || !at.people.length;
    }).catch(function (err) {
      if (mine !== asked) return;
      el('sb-list').innerHTML = '<p class="sb-none">' + esc(err.status ? err.message : 'Could not load who is free. Check your connection.') +
        ' <button type="button" class="tm-link" id="sb-retry">Try again</button></p>';
    });
  }

  function openPopup(date, b) {
    open = { date: date, block: b, slots: [], people: null, old: rowsFor(date, b).filter(function (row) { return !isOpen(row); }) };
    el('sb-form').reset();
    ['who', 'reason'].forEach(function (f) { problem(f, ''); });
    el('sb-status').textContent = '';
    el('sb-what').textContent = classText(date, b);
    drawTrack();
    loadPopup();
    global.openModal('m-class-sub');
  }

  function send() {
    if (sending || el('sb-send').disabled) return;
    var who = chosen(), reason = el('sb-reason').value.trim(), at = open;
    el('sb-status').textContent = '';
    problem('who', who ? '' : 'Choose a colleague.');
    problem('reason', reason ? '' : 'Say why you cannot take this class.');
    if (!who || !reason) { (who ? el('sb-reason') : el('sb-form').querySelector('input[name="sb-who"]') || el('sb-search')).focus(); return; }

    var duty = el('sb-form').querySelector('input[name="sb-why"]:checked').value === 'duty';
    // Only one request per class: the one that got a no, or no answer, goes away once the new one is sent
    var stale = at.old.map(function (row) { return row.request; }).filter(function (r, i, all) { return all.indexOf(r) === i && onlyThis(r, at.date, at.block); });
    var btn = el('sb-send');
    sending = true;
    btn.disabled = true;
    btn.textContent = 'Sending…';
    call('POST', '/api/leave/teacher/apply', {
      category: duty ? 'On Duty (OD)' : 'Permission', leaveType: duty ? 'On Duty' : 'Permission', slot: 'periods', periods: at.block.periodNumbers,
      fromDate: at.date, toDate: at.date, reason: reason,
      substitutions: at.slots.map(function (s) {
        return {
          date: s.date, day: s.day, periodNumber: s.periodNumber, classId: String(s.classId), className: s.className, subjectName: s.subjectName, hallNo: s.hallNo,
          substituteTeacherTrackId: who.trackId, substituteTeacherName: who.fullName, substituteTeacherId: String(who._id)
        };
      })
    }).then(function () {
      global.closeModal('m-class-sub');
      global.dbToast('Request sent to ' + who.fullName + '.', 'success');
      return Promise.all(stale.map(function (r) { return call('PUT', '/api/leave/teacher/cancel/' + encodeURIComponent(r._id), {}).catch(function () { /* still listed in My Leaves */ }); })).then(refresh);
    }, function (err) {
      el('sb-status').textContent = err.status ? err.message : 'It was not sent. Check your connection and try again.';
    }).then(function () {
      sending = false;
      btn.disabled = false;
      btn.textContent = 'Send request';
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var f = el('sb-form');
    f.addEventListener('submit', function (e) { e.preventDefault(); send(); });
    f.addEventListener('input', function (e) {
      if (e.target.id === 'sb-search') { if (open && open.people) drawPeople(); return; }
      if (e.target.name === 'sb-who') { problem('who', ''); drawTrack(); }
      if (e.target.id === 'sb-reason') problem('reason', '');
    });
    f.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.id === 'sb-search') e.preventDefault(); });
    f.addEventListener('click', function (e) { if (e.target.closest('#sb-retry')) loadPopup(); });
  });

  global.ClassActions = { load: load, refresh: refresh, findPeople: findPeople, actionsHtml: actionsHtml, statusHtml: statusHtml, act: act };
})(window);
