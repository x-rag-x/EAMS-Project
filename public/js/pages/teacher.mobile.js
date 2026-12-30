/**
 * public/js/pages/teacher.mobile.js
 * The phone screens of the teacher page (768px and narrower). Its look is css/teacher.mobile.css, the frame around it is
 * js/shared/mobileShell.shared.js.
 *
 * Home and Schedule are drawn here from what teacher.page.js has already loaded. Every other page keeps its own markup
 * and gets a phone look from the css. Attendance, approvals, plans and leave go through the functions of the desktop
 * page, so the rules, the checks and the log entries are the same. Home asks for two things the desktop asks for only
 * when their page is opened: the requests to approve and the substitute requests, so it can say what is waiting.
 */
/* global currentSchedTab:writable, dayOffset:writable, scheduleWeekOffset, openSlot, currentUser, DB, getMyDay, isSlotMarked, withExtraClasses, findDefaulters, authHeaders */
(function () {
  'use strict';
  var M = window.MusterMobile, L = window.TaLogic, TA = window.TeacherTA;
  if (!M || !L || !TA || !document.getElementById('pg-dash')) return;
  var esc = M.esc, DAY = M.DAY, plural = M.plural, periodWords = M.periodWords, addDays = M.addDays;
  var shown = '';                              // the open page: dash, sched, att, ...
  var subs = { list: null, at: 0 };            // substitute requests waiting for this teacher
  var heroBarIdx = -1;                         // user-selected period bar on Home hero
  var week = { asked: {}, failed: {} };        // weeks asked for here, by Monday

  function $(id) { return document.getElementById(id); }
  function t(hhmm) { return M.hm(L.fmt12(hhmm)); }
  function firstName() { return String((currentUser && currentUser.name) || '').replace(/^(Dr|Mr|Mrs|Ms|Prof)\.?\s+/i, '').split(' ')[0]; }
  function inMinutes(n) { return n < 60 ? n + ' min' : Math.floor(n / 60) + ' h' + (n % 60 ? ' ' + n % 60 + ' min' : ''); }
  function monday(ymd) { return L.weekDates(ymd)[0]; }

  // ── one day of classes ───────────────────────────────────────────────────────────────────────────
  /** The classes of a day in order, each with `ph`: how the phone shows its state. */
  function classesOf(date, day) {
    var now = TA.now(), plans = window.TeacherMaterials;
    var slots = (day.slots || []).filter(function (s) { return !s.isSpanContinuation && !(Number(s.spanIndex) > 0); });
    var list = L.mergeBlocks(withExtraClasses(date, slots), { mergeCombined: true }).sort(function (a, b) { return L.toMin(a.start) - L.toMin(b.start) || a.first - b.first; });
    var nextFound = false;
    list.forEach(function (b) {
      var row = plans && plans.rowFor(date, b.classId, b.first);
      if (!b.isCombined && !(b.attendance && b.attendance.marked)) {
        if (row && row.attendance && row.attendance.marked) b.attendance = row.attendance;
        else if (isSlotMarked(b.slots[0], date)) b.attendance = { marked: true };
      }
      var st = L.blockState(b, { today: now.today, nowMin: now.nowMin, nowMs: now.nowMs, date: date, policy: TA.policy });
      var a = b.attendance || {}, from = L.toMin(b.start), to = L.toMin(b.end), kind = b.status === 'leave' ? 'leave' : st.kind;
      var running = date === now.today && now.nowMin >= from && now.nowMin < to;
      var ph = {
        ok: ['ok', a.total ? a.present + ' of ' + a.total + ' present' : 'Attendance saved', 'ok'], lk: ['ok', a.total ? a.present + ' of ' + a.total + ' present' : 'Attendance saved', 'ok'],
        miss: ['late', 'Not marked', 'wait'], overdue: ['late', 'Not marked', 'wait'], old: ['late', 'Not marked', ''], now: ['now', 'Now', 'now'],
        cancelled: ['off', 'Cancelled', ''], covered: ['off', 'Taken by ' + (b.substituteTeacher || 'a substitute'), ''], leave: ['off', 'You are on leave', '']
      }[kind] || ['up', '', ''];
      if (ph[0] === 'up' && date === now.today && !nextFound) { nextFound = true; ph = ['next', 'In ' + inMinutes(from - now.nowMin), 'wait']; }
      b.ph = { k: running && ph[0] === 'ok' ? 'now' : ph[0], pill: ph[1], pk: ph[2], running: running && ph[0] !== 'off', saved: Boolean(a.marked), from: from, to: to, left: to - now.nowMin, p: running ? (now.nowMin - from) / (to - from) * 100 : null };
      b.canMark = st.selectable && !b.ph.saved;
      b.part = b.isCombined && a.partial ? a.savedCount + ' of ' + a.classCount + ' classes saved' : '';
    });
    return list;
  }
  function numbers(b) { return b.first === b.last ? String(b.first) : b.first + '–' + b.last; }
  function periodsOf(b) { return periodWords(b.first, b.last); }
  function keyOf(date, b) { return esc(date + '|' + b.classId + '|' + b.first); }
  /** The desktop's own link for Take Attendance: the class, its subject, periods and date */
  function takeAttr(date, b) {
    return 'data-mob="take" data-date="' + esc(date) + '" data-class="' + esc(b.classId) + '" data-subject="' + esc(b.subjectId) + '" data-periods="' + esc(b.periodNumbers.join(',')) + '"' + (b.ph.saved ? ' data-saved' : '');
  }
  /** Classes of a day as rows. A tap opens the class; its attendance has a button of its own. */
  function rowsHtml(date, list, o) {
    var prev = null;
    return '<ol class="mob-day">' + list.map(function (b) {
      var gap = !o.plain && prev && b.ph.from > prev.ph.to ? M.gap(M.breakName(prev.ph.to, b.ph.from) === 'Break' ? 'Break' : 'Free', t(prev.end), t(b.start)) : '';
      prev = b;
      var note = [b.role === 'substitute' ? 'In place of ' + (b.originalTeacher || 'another teacher') : b.ph.k === 'off' ? '' : b.note, b.part].filter(Boolean).join('. ');
      return gap + M.row({
        k: b.ph.k, p: b.ph.p, from: t(b.start), to: t(b.end), title: b.className, side: 'P' + numbers(b), sub: esc([b.subject, b.isLab ? 'lab' : '', b.room].filter(Boolean).join(', ')),
        pill: b.ph.pill, pk: b.ph.pk, note: note, act: 'data-mob="plan" data-key="' + keyOf(date, b) + '" aria-label="' + esc(b.className + ', ' + b.subject + ', ' + periodsOf(b) + (b.ph.pill ? ', ' + b.ph.pill : '') + '. Open the class') + '"',
        more: b.canMark && !o.plain ? '<div class="mob-cl-x"><button type="button" class="mob-btn soft" ' + takeAttr(date, b) + '>' + (b.ph.running ? 'Take attendance' : 'Mark it now') + '</button></div>' : ''
      });
    }).join('') + '</ol>';
  }

  // ── Home ─────────────────────────────────────────────────────────────────────────────────────────
  /** All periods of the day; the free ones are faint numbers */
  function stripHtml(list) {
    var set = (DB.get('timing-sets') || [])[0], last = 0, by = {}, prev = null, parts = [], idx = 0;
    ((set && set.periods) || []).forEach(function (p) { if (!p.isBreak) last = Math.max(last, Number(p.periodNumber || p.number || p.num) || 0); });
    list.forEach(function (b) { last = Math.max(last, b.last); by[b.first] = b; });
    for (var n = 1; n <= Math.min(last, 12); n++) {
      var b = by[n];
      if (!b) { parts.push({ t: String(n), k: 'free', on: heroBarIdx === idx, say: 'Period ' + n + ', free' }); idx++; continue; }
      parts.push({
        t: numbers(b), n: b.last - b.first + 1, k: b.ph.k, p: b.ph.p, on: heroBarIdx >= 0 ? heroBarIdx === idx : b.ph.running,
        brk: Boolean(prev && prev.last === n - 1 && b.ph.from > prev.ph.to),
        note: b.ph.running ? inMinutes(b.ph.left) + ' left' : '', say: [periodsOf(b), b.className, b.ph.pill.toLowerCase()].join(' ').trim()
      });
      prev = b; n = b.last; idx++;
    }
    return { html: M.strip(parts, 'Your periods today', 'hero-bar'), byIdx: by, total: parts.length };
  }
  function topHtml(day, list, date) {
    if (!day) return '<section class="mob-top hero"><div class="hero-t"><p class="mob-top-w hero-k">Today</p><h2 class="mob-wait">Loading your day</h2></div><div class="bars">' + '<span class="bar"></span>'.repeat(6) + '</div></section>';
    var when = '', title, sub, button = '', counted = list.filter(function (b) { return b.ph.k !== 'off'; });
    var live = counted.find(function (b) { return b.ph.running; }), next = counted.find(function (b) { return b.ph.k === 'next'; });
    var place = function (b) { return [b.subject, b.room].filter(Boolean).join(', '); };
    var strip = (day.isHoliday || !list.length) ? null : stripHtml(list);
    // Find picked block if user tapped a period bar
    var pickedBlock = null, pickedPeriod = null;
    if (heroBarIdx >= 0 && strip) {
      var set = (DB.get('timing-sets') || [])[0], last = 0, cIdx = 0;
      ((set && set.periods) || []).forEach(function (p) { if (!p.isBreak) last = Math.max(last, Number(p.periodNumber || p.number || p.num) || 0); });
      list.forEach(function (b) { last = Math.max(last, b.last); });
      for (var n = 1; n <= Math.min(last, 12); n++) {
        var bx = strip.byIdx[n];
        if (cIdx === heroBarIdx) { if (bx) pickedBlock = bx; else pickedPeriod = n; break; }
        if (bx) n = bx.last;
        cIdx++;
      }
    }
    if (pickedBlock) {
      when = (pickedBlock.ph.running ? 'Now, ' : '') + M.capital(periodsOf(pickedBlock)) + (pickedBlock.ph.pill && !pickedBlock.ph.running ? ', ' + pickedBlock.ph.pill : '');
      title = pickedBlock.className;
      sub = place(pickedBlock) + ', ' + t(pickedBlock.start) + ' to ' + t(pickedBlock.end);
      if (pickedBlock.canMark || pickedBlock.ph.saved) {
        button = '<div class="mob-home-btn-slot"><button type="button" class="btn lite' + (pickedBlock.ph.saved ? ' done' : '') + '" ' + takeAttr(date, pickedBlock) + '><span class="lbl">' + (pickedBlock.ph.saved ? 'Open the list' : pickedBlock.ph.k === 'late' ? 'Mark it now' : 'Take attendance') + '</span><span class="cap">' + M.svg.check + '</span></button></div>';
      } else {
        button = '<div class="mob-home-btn-slot"><button type="button" class="btn lite" data-mob="plan" data-key="' + keyOf(date, pickedBlock) + '"><span class="lbl">Open the class plan</span><span class="cap">' + M.svg.next + '</span></button></div>';
      }
    } else if (pickedPeriod !== null) {
      when = 'Period ' + pickedPeriod; title = 'Free'; sub = 'Nothing is on your timetable.';
    } else if (day.isHoliday) { title = 'No classes today'; sub = day.holidayReason || 'It is a holiday.'; }
    else if (day.onLeave && !live && !next) { title = 'You are on leave today'; sub = 'Your classes are with your substitutes.'; }
    else if (!counted.length) { title = 'No classes today'; sub = 'Nothing is on your timetable.'; }
    else if (live) {
      var late = !live.ph.saved && $('overdue-banner') && $('overdue-banner').style.display !== 'none';
      when = 'Now, ' + periodsOf(live); title = live.className; sub = place(live) + ', until ' + t(live.end);
      button = (late ? '<p class="mob-top-late">Attendance for this class is overdue.</p>' : '') +
        '<div class="mob-home-btn-slot">' + (live.canMark || live.ph.saved ? '<button type="button" class="btn lite' + (live.ph.saved ? ' done' : '') + '" ' + takeAttr(date, live) + '><span class="lbl">' + (live.ph.saved ? esc(live.ph.pill) + '. Open the list' : 'Take attendance') + '</span><span class="cap">' + M.svg.check + '</span></button>' : '') + '</div>';
    } else if (next) { when = 'Next in ' + inMinutes(next.ph.from - TA.now().nowMin); title = next.className; sub = M.capital(periodsOf(next)) + ', ' + place(next) + ', ' + t(next.start) + ' to ' + t(next.end); }
    else { title = 'That is all for today'; sub = counted.filter(function (b) { return b.ph.saved; }).length + ' of ' + plural(counted.length, 'class', 'classes') + ' marked.'; }
    return '<section class="mob-top hero" aria-label="Your day"><div class="hero-t">' + (when ? '<p class="mob-top-w hero-k">' + esc(when) + '</p>' : '') + '<h2>' + esc(title) + '</h2><p class="mob-top-s hero-s">' + esc(sub) + '</p></div>' +
      (strip ? strip.html : '') + button + '</section>';
  }
  M.actions['hero-bar'] = function (b) { heroBarIdx = Number(b.getAttribute('data-idx')); home(); };
  function liHtml(attr, icon, kind, title, text) {
    return '<li><button type="button" class="mob-li" ' + attr + '><span class="mob-li-ic ' + kind + '">' + M.icon(icon, 20) + '</span><span class="mob-li-t"><b>' + esc(title) + '</b><span>' + esc(text) + '</span></span>' + M.svg.next + '</button></li>';
  }
  /** What waits for the teacher: classes of today that ended without attendance, requests, students at risk */
  function needsHtml(list, date) {
    var out = '', rows = '';
    list.filter(function (b) { return b.ph.k === 'late' && b.canMark; }).forEach(function (b) {
      out += '<div class="mob-alert no" role="status"><span class="mob-alert-ic">' + M.icon('alert-triangle', 22) + '</span><div><b>' + esc(b.className) + ' is not marked</b><p>' + esc(M.capital(periodsOf(b)) + ', ' + b.subject + ', ended at ' + t(b.end) + '.') + '</p></div>' +
        '<div class="row"><button type="button" class="b2 w fl" ' + takeAttr(date, b) + '>Mark it now</button></div></div>';
    });
    var asks = Number(M.countOf($('sn-approvals'))) || 0;
    if (asks && M.allowed($('sn-approvals'))) {
      var kinds = [['leaves', 'leave'], ['od', 'on-duty'], ['devices', 'phone'], ['timetable', 'timetable']].map(function (k) {
        var el = $('appr-badge-' + k[0]), n = el && el.style.display !== 'none' ? parseInt(el.textContent, 10) || 0 : 0;
        return n ? n + ' ' + k[1] : '';
      }).filter(Boolean).join(', ');
      rows += liHtml('data-mob-nav="sn-approvals"', 'clipboard-check', 'wait', plural(asks, 'request') + ' to approve', kinds || 'Open the list');
    }
    if (subs.list && subs.list.length && M.allowed($('sn-my-leaves'))) {
      var s = subs.list[0];
      rows += liHtml('data-mob="subs"', 'refresh', 'wait', subs.list.length === 1 ? 'You are asked to take a class' : subs.list.length + ' classes need you as a substitute', [s.className, s.date ? M.span(String(s.date).slice(0, 10)) : '', s.periodNumber ? 'period ' + s.periodNumber : ''].filter(Boolean).join(', '));
    }
    var below = {}, low = 0;
    findDefaulters(75).forEach(function (d) { if (!below[d._id]) { below[d._id] = 1; low++; } });
    if (low) rows += liHtml('data-mob="low-att"', 'user-x', 'no', plural(low, 'student') + ' below 75%', 'In the classes you teach');
    return out + (rows ? '<ul class="mob-list">' + rows + '</ul>' : '');
  }
  function home() {
    if (!M.isOn() || shown !== 'dash') return;
    var now = TA.now(), date = now.today, day = getMyDay(date), list = day && !day.isHoliday ? classesOf(date, day) : [];
    M.title(M.greeting(now.nowMin) + (firstName() ? ', ' + firstName() : ''), DAY[M.dow(date)] + ', ' + M.dm(date, true));
    M.draw(M.own($('pg-dash')), topHtml(day, list, date) + '<div class="mob-panel">' + needsHtml(list, date) +
      (!day ? M.wait(3) : list.length ? '<section class="mob-sec" aria-labelledby="mob-tc"><div class="mob-h"><h2 id="mob-tc">Today’s classes</h2><span>' + plural(list.length, 'class', 'classes') + '</span></div>' + rowsHtml(date, list, { plain: false }) + '</section>' : '') + '</div>');
  }
  /** What waits for this teacher's answer. Asked again when Home is opened after five minutes. */
  function loadWaiting() {
    if (!M.isOn() || Date.now() - subs.at < 300000) return;
    subs.at = Date.now();
    // The approvals page fills its own counts; the badge of the side menu then draws Home again
    if (window.ApprovalsInbox && M.allowed($('sn-approvals'))) { window.ApprovalsInbox.loadQueue('leaves'); window.ApprovalsInbox.loadQueue('od'); }
    if (!M.allowed($('sn-my-leaves'))) return;
    window.api('/api/substitution/mine', { headers: authHeaders(), background: true }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      subs.list = ((d && d.substitutions) || []).filter(function (s) { return s.status === 'pending' || s.status === 'requested'; });
      home();
    }).catch(function () { /* Home simply has no row for it; the list itself is under Leaves and substitutes */ });
  }
  M.actions.take = function (b) {
    var per = b.getAttribute('data-periods').split(',').map(Number), args = [b.getAttribute('data-class'), b.getAttribute('data-subject'), per[0], b.getAttribute('data-date'), per];
    (b.hasAttribute('data-saved') ? window.openSavedAttendance : window.navigateToAttendance).apply(null, args);
  };
  M.actions['low-att'] = function () { window.nav('rep-def'); };
  M.actions.subs = function () { subs.at = 0; window.nav('my-leaves'); window.switchTeacherLeaveSubTab('sub-inbox'); };

  // ── Schedule: a day or a week as a list; a class opens its plan over the page ─────────────────────
  var planTitle = '';
  var plan = M.full({ id: 'plan', el: function () { return $('tm-plan'); }, title: function () { return planTitle || 'Class plan'; }, onClose: function () { if (window.TeacherMaterials) window.TeacherMaterials.flush(); } });
  M.actions.plan = function (b) {
    var key = b.getAttribute('data-key').split('|');
    planTitle = b.querySelector('.mob-cl-n').textContent;
    if (shown !== 'sched') window.nav('sched');
    window.openSlotPlan(key[0], key[1], key[2]);
    plan.open();
  };

  function shownDate() { return addDays(TA.now().today, dayOffset); }
  function shownMonday() { return currentSchedTab === 'day' ? monday(shownDate()) : addDays(monday(TA.now().today), scheduleWeekOffset); }
  function dayName(date) { return DAY[M.dow(date)] + ', ' + M.dm(date, true); }
  function dayHtml(date, day, o) {
    if (!day) return week.failed[monday(date)] ? M.failed('Check your connection.', 'data-mob="sched-again"') : M.wait(o.plain ? 1 : 3);
    if (day.isHoliday) return M.empty('No classes', day.holidayReason || 'It is a holiday.');
    var list = classesOf(date, day);
    return (day.onLeave ? '<p class="mob-note">You are on leave' + (day.leaveSlot && !/full/i.test(day.leaveSlot) ? ' (' + esc(day.leaveSlot) + ')' : '') + '.</p>' : '') + (list.length ? rowsHtml(date, list, o) : M.empty('No classes', o.plain ? '' : 'Nothing is on your timetable for this day.'));
  }
  function schedule() {
    if (!M.isOn() || shown !== 'sched') return;
    var tab = currentSchedTab, box = M.own($('pg-sched'));
    M.title('Schedule');
    document.documentElement.setAttribute('data-mob-sched', tab === 'day' || tab === 'week' ? 'list' : tab);
    var days = DB.get('schedule-days') || {}, now = TA.now(), mon = shownMonday(), date = shownDate(), here = mon === monday(now.today);
    var seg = '<div class="mob-seg3 mob-sched-tabs" role="group" aria-label="Show">' + [['day', 'Day'], ['week', 'Week']].map(function (x) { return '<button type="button" data-mob="sched-tab" data-v="' + x[0] + '" aria-pressed="' + (tab === x[0]) + '">' + x[1] + '</button>'; }).join('') + '</div>';
    var head = '<div class="mob-wkh"><b>' + esc(M.span(mon, addDays(mon, 5), true)) + '</b>' + (here && (tab === 'week' || date === now.today) ? '' : '<button type="button" class="mob-tx" data-mob="sched-go" data-v="0">Today</button>') +
      '<button type="button" class="mob-ib" data-mob="sched-go" data-v="-1" aria-label="Week before">' + M.svg.prev + '</button><button type="button" class="mob-ib" data-mob="sched-go" data-v="1" aria-label="Next week">' + M.svg.next + '</button></div>';
    var dates = [0, 1, 2, 3, 4, 5].map(function (i) { return addDays(mon, i); }), body;
    if (tab === 'week') {
      body = dates.map(function (d) { return '<section class="mob-sec"><div class="mob-h"><h2>' + esc(dayName(d)) + '</h2>' + (d === now.today ? '<span>Today</span>' : '') + '</div>' + dayHtml(d, days[d], { plain: true }) + '</section>'; }).join('');
    } else {
      body = M.week(dates.map(function (d) {
        var x = days[d], list = x && !x.isHoliday ? classesOf(d, x).filter(function (b) { return b.ph.k !== 'off'; }) : [], late = list.some(function (b) { return b.ph.k === 'late' && b.canMark; });
        return { date: d, dow: DAY[M.dow(d)].slice(0, 3), day: Number(d.slice(8)), today: d === now.today, on: d === date, off: Boolean(x) && !list.length, dot: late ? 'no' : '', say: dayName(d) + (x ? ', ' + (list.length ? plural(list.length, 'class', 'classes') : 'no classes') : '') + (late ? ', attendance missing' : '') + (d === now.today ? ', today' : '') };
      }), 'sched-day') + '<section class="mob-sec mob-ttd"><div class="mob-h"><h2>' + esc(dayName(date)) + '</h2></div>' + dayHtml(date, days[date], { plain: false }) + '</section>';
    }
    M.draw(box, seg + head + body + '<div class="mob-boards-wrap"><button type="button" class="btn soft mob-boards" data-mob="boards"><span class="lbl">Boards and codes</span><span class="cap">' + M.icon('tv', 20) + '</span></button></div>');
    if (!box._swipe) { box._swipe = true; M.swipe(box, function (way) { if (currentSchedTab === 'day') goDate(weekday(addDays(shownDate(), way), way)); }); }
  }
  function weekday(date, way) { return M.dow(date) ? date : addDays(date, way || 1); }
  /** Shows a day at once when its week is here; otherwise the week is loaded in one go first. */
  function goDate(date) {
    var mon = monday(date), days = DB.get('schedule-days') || {};
    if (days[date]) { window.schedSelectDayDate(date); return; }
    dayOffset = L.dayDiff(date, TA.now().today);
    delete week.failed[mon];
    schedule();
    if (week.asked[mon]) return;
    week.asked[mon] = true;
    window.reloadSchedule().then(function () {
      delete week.asked[mon];
      if (!(DB.get('schedule-days') || {})[date]) week.failed[mon] = true;
      schedule();
    });
  }
  M.actions['sched-day'] = function (b) { goDate(b.getAttribute('data-date')); keepFocus('.mob-wd[data-date="' + b.getAttribute('data-date') + '"]'); };
  M.actions['sched-tab'] = function (b) { window.switchSchedTab(b.getAttribute('data-v')); keepFocus('.mob-sched-tabs [aria-pressed=true]'); };
  M.actions['sched-go'] = function (b) {
    var way = Number(b.getAttribute('data-v')), today = TA.now().today;
    if (currentSchedTab === 'day') goDate(way ? addDays(shownDate(), way * 7) : weekday(today));
    else if (way) window.scheduleNavigate(way).catch(function () { week.failed[shownMonday()] = true; schedule(); });
    else window.schedGoToday();
    keepFocus('.mob-ib[data-v="' + (way || 1) + '"]');
  };
  M.actions['sched-again'] = function () { week.failed = {}; schedule(); window.reloadSchedule().then(schedule); };
  M.actions.boards = function () { $('tm-boards-btn').click(); };
  function keepFocus(sel) { var el = M.own($('pg-sched')).querySelector(sel); if (el) el.focus({ preventScroll: true }); }

  // ── pages ────────────────────────────────────────────────────────────────────────────────────────
  var PAGES = {
    dash: ['home'], sched: ['schedule', 'Schedule'], att: ['attendance', 'Attendance'], approvals: ['approvals', 'Approvals'], 'my-classes': ['classes', 'My classes'], 'my-leaves': ['leaves', 'Leaves and substitutes'],
    griev: ['grievance', 'Grievance'], notifications: ['notifications', 'Notifications'], profile: ['profile', 'Profile'], roster: ['roster', 'Attendance roster'], registry: ['registry', 'Attendance registry'],
    'advisor-tt': ['class-timetable', 'Class timetable'], workload: ['workload', 'Faculty workload']
  };
  var METHOD = { roll: 'Roll call', qp: 'Quick Pass', sl: 'Scan Live', rs: 'Rep Share' };
  /** A sheet may just have been saved. The page loads its days once, so the day that was open is asked again. */
  function freshDay() {
    var days = [TA.now().today, TA.sel && TA.sel.date].filter(function (d, i, all) { return d && all.indexOf(d) === i; });
    days.forEach(function (date) {
      window.api('/api/mxm/published/faculty/day?date=' + encodeURIComponent(date), { headers: authHeaders(), background: true }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        var data = (d && d.ok && d.data) || {}, day = data.day || (data.days || [])[0];
        if (!day || day.date !== date) return;
        window.storeScheduleDays([day]);
        if (shown === 'dash') home(); else if (shown === 'sched') schedule();
      }).catch(function () { /* the page keeps what it had */ });
    });
  }
  function onPage() {
    if (!M.isOn()) return;
    var pg = document.querySelector('.pg.act'), before = shown;
    shown = pg ? pg.id.replace('pg-', '') : 'dash';
    if (before === 'att' && shown !== 'att') freshDay();
    var p = PAGES[shown] || ['other', ''];
    M.page(p[0]);
    if (shown === 'dash') { home(); loadWaiting(); }
    else if (shown === 'sched') schedule();
    else if (shown === 'att') onMethod(TA.current);
    else M.title(p[1]);
    if (shown !== 'att') document.documentElement.removeAttribute('data-mob-dock');
    window.scrollTo(0, 0);
  }
  /** Taking attendance needs the whole screen and must not be left by a slip on the dock: it goes away until the method is closed. */
  function onMethod(view) {
    if (!M.isOn() || shown !== 'att') return;
    var busy = Boolean(METHOD[view]);
    if (busy) document.documentElement.setAttribute('data-mob-dock', 'off'); else document.documentElement.removeAttribute('data-mob-dock');
    var sel = TA.sel || {};
    M.title(METHOD[view] || 'Attendance', busy ? [sel.className, sel.subjectName].filter(Boolean).join(', ') : '');
  }
  M.follows('nav', onPage);
  M.follows('renderTodaySchedule', home);
  M.follows('renderKpiStrip', home);
  M.follows('renderDayView', schedule);
  M.follows('renderSchedulePage', schedule);
  M.follows('switchSchedTab', schedule);
  // ending a session puts its summary at the top, and the button that ends it is at the bottom
  document.addEventListener('click', function (e) {
    if (!M.isOn() || !e.target.closest('#pg-att .sbar .bt.dg')) return;
    var tries = 0, look = setInterval(function () {
      var end = document.querySelector('#pg-att .endc');
      if (end && end.offsetHeight) window.scrollTo(0, 0);
      if ((end && end.offsetHeight) || ++tries > 25) clearInterval(look);
    }, 200);
  });
  // a row of tabs may be wider than the screen: keep the open one in view
  document.addEventListener('click', function (e) {
    var tab = M.isOn() && e.target.closest('.exec-sw button, .report-sub-btn, .att-fchip, .nt-tabs button');
    if (!tab) return;
    setTimeout(function () {
      var row = document.querySelector('.pg.act ' + (tab.matches('.report-sub-btn') ? '.report-sub-btn.active' : tab.matches('.att-fchip') ? '.att-fchip.act' : '.exec-sw .active'));
      if (row && row.parentElement.scrollWidth > row.parentElement.clientWidth + 1) row.parentElement.scrollLeft = row.offsetLeft - (row.parentElement.clientWidth - row.offsetWidth) / 2;
    }, 60);
  });
  var view = TA.view;
  TA.view = function (name) { var out = view.apply(this, arguments); onMethod(name); return out; };
  // The counts of Home come from the badges of the side menu
  if ($('sn-appr-total-badge')) new MutationObserver(home).observe($('sn-appr-total-badge'), { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['style'] });
  if ($('overdue-banner')) new MutationObserver(home).observe($('overdue-banner'), { attributes: true, attributeFilter: ['style'] });

  // A tap on a request opens its full review: the panel beside the list has no room here
  var inbox = window.ApprovalsInbox, inspect = inbox && inbox.inspectItem;
  if (inspect) inbox.inspectItem = function (id) { return M.isOn() && this.activeTab !== 'devices' ? this.viewItemDetails(id) : inspect.apply(this, arguments); };

  // Tables whose rows the css turns into list items
  ['stutbody-mc', 'attrec-mc', 'deftbody-mc', 'tl-apps-tbody', 'tl-duties-tbody', 'tl-sub-inbox-tbody', 'tl-hod-tbody'].forEach(function (id) {
    var body = $(id);
    if (body) body.closest('table').classList.add('mob-asl');
  });

  M.define({
    bar: '.topbar',
    dock: [
      { nav: 'sn-dash', label: 'Home', icon: 'home' },
      { nav: 'sn-sched', label: 'Schedule', icon: 'calendar-days' },
      { nav: 'sn-att', label: 'Attendance', icon: 'check-circle' },
      { nav: 'sn-approvals', label: 'Approvals', icon: 'clipboard-check' },
      { label: 'More', icon: 'grid' }
    ],
    more: function () {
      return [{
        title: '', items: [
          { nav: 'sn-my-classes', label: 'My classes', icon: 'users' },
          { nav: 'sn-my-leaves', label: 'Leaves and substitutes', icon: 'plane' },
          { nav: 'sn-griev', label: 'Grievance', icon: 'ticket' },
          { nav: '@notifications', label: 'Notifications', icon: 'bell', count: 'nbadge' }
        ]
      }, {
        title: 'Class advisor', items: [
          { nav: 'sn-roster', label: 'Attendance roster', icon: 'calendar' },
          { nav: 'sn-registry', label: 'Attendance registry', icon: 'list' },
          { nav: 'sn-advisor-tt', label: 'Class timetable', icon: 'calendar-days' }
        ]
      }, {
        title: 'Department and admin', items: [
          { nav: 'sn-tt', label: 'Timetable', icon: 'calendar-days' },
          { nav: 'sn-fac-workload', label: 'Faculty workload', icon: 'users' },
          { nav: 'sn-controller', label: 'Controller', icon: 'radio' },
          { nav: 'sn-admin-hub', label: 'Admin hub', icon: 'shield-lock' }
        ]
      }];
    },
    start: function () {
      if (!shown) currentSchedTab = 'day'; // a week grid does not fit; the Day list is the phone's first view
      onPage();
    },
    stop: function () {
      document.documentElement.removeAttribute('data-mob-dock');
      document.documentElement.removeAttribute('data-mob-sched');
      if (shown === 'sched') window.switchSchedTab(currentSchedTab);
    }
  });
})();
