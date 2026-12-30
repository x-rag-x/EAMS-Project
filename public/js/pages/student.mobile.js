/**
 * public/js/pages/student.mobile.js
 * The phone screens of the student page (768px and narrower). Its look is css/student.mobile.css, the frame around it
 * is js/shared/mobileShell.shared.js.
 *
 * The desktop scripts keep loading the data, checking the forms and handling the taps: buttons drawn here carry the same
 * data-sx, data-call and data-action names. SX.phone is how those scripts hand their data over. The one request made here
 * is the published week of the timetable. What a student may do is still decided by the server.
 */
(function () {
  'use strict';
  var M = window.MusterMobile, SX = window.StudentSx, SD = window.StudentDay;
  if (!M || !SX || !SD) return;
  var esc = M.esc;
  var DAY = M.DAY, MONTH = M.MONTH, draw = M.draw, wait = M.wait, failed = M.failed, capital = M.capital, plural = M.plural, periodWords = M.periodWords;
  var breakName = M.breakName, clock = M.clock, addDays = M.addDays, dow = M.dow, dm = M.dm, span = M.span;
  var shown = '';        // the open view
  var pulse = null;      // the last answer of /api/student/pulse, which student.page.js asks for
  var homeNow = null;    // {root, ctx} of the last drawing of Home
  var heroBarIdx = -1;   // user-selected period bar on Home hero
  var profileData = null;

  function $(id) { return document.getElementById(id); }
  function own(name) { return M.own($('view-' + name)); }
  function t(min) { return M.hm(SD.fmt12(min)); }
  function commas(s) { return String(s || '').replace(/\s*·\s*/g, ', '); }

  // ── Home ─────────────────────────────────────────────────────────────────────────────────────────
  var STATE = {
    present: ['ok', 'Present', 'ok'], absent: ['no', 'Absent', 'no'], absent_self: ['no', 'Absent, marked by you', 'no'], self_absent: ['self', 'Self-absent', 'no'],
    partial: ['part', 'Partly present', 'wait'], unmarked: ['wait', 'Not marked yet', ''], live: ['now', 'In progress', 'now'], next: ['next', '', 'wait'],
    cancelled: ['off', 'Cancelled', ''], upcoming: ['up', '', '']
  };
  function stateOf(b) { return STATE[b.status] || STATE.upcoming; }
  function nameOf(b) { return b.hasName ? b.name : b.code; }
  function periodsText(b) { return periodWords(b.periods[0], b.periods[b.periods.length - 1]); }

  function topHtml(d) {
    if (!d) return '<section class="mob-top hero"><div class="hero-t"><p class="mob-top-w hero-k">Today</p><h2 class="mob-wait">Loading your day</h2></div><div class="bars">' + '<span class="bar"></span>'.repeat(6) + '</div></section>';
    var s = d.summary || {}, now = d.now.nowMin, by = {}, breaks = {}, when = '', title, sub, blocks = d.dayKind === 'classes' ? d.blocks || [] : [];
    blocks.forEach(function (b) { by[b.id] = b; });
    (d.breaks || []).forEach(function (b) { breaks[b.beforeBlockId] = true; });
    var live = by[s.live], next = by[s.next];
    var picked = heroBarIdx >= 0 && heroBarIdx < blocks.length ? blocks[heroBarIdx] : null;
    if (picked) {
      var pst = stateOf(picked), left = picked.endMin - now;
      when = (picked.status === 'live' ? 'Now, ' : '') + capital(periodsText(picked)) + (pst[1] && picked.status !== 'live' ? ', ' + pst[1].toLowerCase() : '');
      title = nameOf(picked);
      sub = picked.status === 'live'
        ? (picked.staff ? picked.staff + ', until ' : 'Until ') + t(picked.endMin) + ', ' + (left < 60 ? left + ' min left' : SD.dur(left))
        : (picked.staff ? picked.staff + ', ' : '') + t(picked.startMin) + ' to ' + t(picked.endMin);
    } else if (d.dayKind === 'holiday') { title = 'No classes today'; sub = d.holidayReason || 'It is a holiday.'; }
    else if (d.dayKind === 'no_class') { title = 'We could not find your class'; sub = 'Ask your class advisor to check your class.'; }
    else if (d.dayKind === 'no_timetable' || s.dayState === 'no_classes') { title = 'No classes today'; sub = 'Nothing is on your timetable.'; }
    else if (live) { when = 'Now, ' + periodsText(live); title = nameOf(live); sub = (live.staff ? live.staff + ', u' : 'U') + 'ntil ' + t(live.endMin); }
    else if (s.dayState === 'upcoming' && next) { when = 'Next in ' + SD.dur(next.inMin); title = nameOf(next); sub = capital(periodsText(next)) + ', ' + t(next.startMin) + ' to ' + t(next.endMin) + (next.staff ? ', ' + next.staff : ''); }
    else if (s.dayState === 'rest_absent') { title = 'No more classes for you today'; sub = 'You marked yourself absent for the rest of the day.'; }
    else { title = 'That is all for today'; sub = s.doneCount + ' of ' + s.slotCount + ' classes finished.'; }

    return '<section class="mob-top hero" aria-label="Your day"><div class="hero-t">' + (when ? '<p class="mob-top-w hero-k">' + esc(when) + '</p>' : '') + '<h2>' + esc(title) + '</h2><p class="mob-top-s hero-s">' + esc(sub) + '</p></div>' +
      (blocks.length ? M.strip(blocks.map(function (b, idx) {
        var st = stateOf(b), a = b.periods[0], z = b.periods[b.periods.length - 1], on = b.status === 'live', left = b.endMin - now;
        return {
          t: a === z ? String(a) : a + '–' + z, n: b.periodCount, k: st[0], brk: breaks[b.id], p: on ? b.progress : null, on: heroBarIdx >= 0 ? idx === heroBarIdx : on,
          note: on ? (left < 60 ? left + ' min left' : SD.dur(left)) : '', say: periodsText(b) + ' ' + (st[1] || 'to come').toLowerCase()
        };
      }), 'Your periods today', 'hero-bar') : '') + '</section>';
  }
  M.actions['hero-bar'] = function (b) { heroBarIdx = Number(b.getAttribute('data-idx')); homeAgain(); };

  /** What needs the student now. The old dashboard keeps these in a view that is no longer shown. */
  function alertHtml(kind, icon, title, text, button) {
    return '<div class="mob-alert ' + kind + '" role="status"><span class="mob-alert-ic">' + M.icon(icon, 22) + '</span><div><b>' + esc(title) + '</b><p>' + esc(text) + '</p></div>' + (button || '') + '</div>';
  }
  function lockText(trust) {
    return 'Locked' + (trust.lockedUntil ? ' until ' + dm(SX.ymdOf(trust.lockedUntil)) : '') + '.' + (trust.lockReason ? ' ' + String(trust.lockReason).replace(/[.\s]*$/, '.') : '');
  }
  function alertsHtml() {
    var p = pulse || {}, qp = p.quickPass || {}, live = p.liveSession || {}, rep = p.repShare || {}, trust = window._studentTrustData || {}, out = '';
    var qpName = qp.subjectName || (qp.session && qp.session.subjectName) || 'your class';
    if (qp.active) out += qp.alreadyMarked ? alertHtml('ok', 'check-circle', 'You are marked present', 'For ' + qpName + '.')
      : alertHtml('go', 'bolt', 'Attendance is open', 'Enter the code your teacher is showing for ' + qpName + '.', '<a class="btn" href="/attendance"><span class="lbl">Enter the code</span><span class="cap">' + M.icon('bolt', 20) + '</span></a>');
    if (live.active) out += live.alreadyMarked ? alertHtml('ok', 'check-circle', 'You are marked present', 'For ' + (live.subjectName || 'your class') + '.')
      : alertHtml('go', 'camera', 'Attendance is open', 'Scan the code on the board for ' + (live.subjectName || 'your class') + ' with your phone camera.');
    if (rep.hasPending) out += alertHtml('go', 'clipboard-check', 'Mark your class', ['You are the class rep. Take attendance', rep.subjectName].filter(Boolean).join(' for ') + '.', '<button type="button" class="mob-btn" data-mob="view" data-view="rep-att">Open the list</button>');
    if (trust.isLocked) out += alertHtml('no', 'lock', 'Self-attendance is locked', lockText(trust) + ' Meet your class advisor to open it again.');
    else if (trust.score < 40) out += alertHtml('no', 'lock', 'Self-attendance is off', 'Your trust score is ' + trust.score + '. Below 40, your teacher marks you by hand.', '<button type="button" class="mob-btn soft" data-mob="view" data-view="profile">See why</button>');
    return out;
  }

  function gauge(pct, min) { return '<span class="mob-gauge' + (pct < min ? ' low' : '') + '" style="--p:' + Math.max(0, Math.min(100, Number(pct) || 0)) + '%;--m:' + (Number(min) || 0) + '%"><i></i></span>'; }
  function tilesHtml(d) {
    var a = d.tiles && d.tiles.attendance, r = d.tiles && d.tiles.requests, out = '';
    if (a) {
      var none = !a.total, line = none ? 'No classes counted yet.' : a.eligible ? 'You can miss ' + plural(a.canMiss, 'more period') + '.' : a.need ? 'Attend the next ' + plural(a.need, 'period') + ' to reach ' + a.minAttendance + '%.' : 'Below the minimum of ' + a.minAttendance + '%.';
      out += '<li><a class="mob-li" href="/student/attendance"><span class="mob-li-t"><span class="mob-att-h"><b>Attendance</b><b class="mob-pct' + (none || a.eligible ? '' : ' low') + '">' + (a.pct == null ? 'None yet' : esc(a.pct) + '%') + '</b></span>' + (none ? '' : gauge(a.pct, a.minAttendance)) + '<span>' + esc(line) + '</span></span>' + M.svg.next + '</a></li>';
    }
    if (r && M.allowed($('nav-requests'))) {
      var bits = [];
      if (r.leavePending) bits.push(plural(r.leavePending, 'leave', 'leaves') + ' waiting');
      if (r.waitingMentor) bits.push(r.waitingMentor + ' with your mentor');
      if (r.withApprovers) bits.push(r.withApprovers + ' with advisor or HoD');
      if (r.verifying) bits.push(r.verifying + ' being checked');
      var due = r.certificatesDue ? 'Upload ' + plural(r.certificatesDue, 'certificate') : '';
      out += '<li><a class="mob-li" href="/student/requests/' + (r.leavePending && !r.withApprovers && !r.waitingMentor && !r.certificatesDue ? 'leave' : 'od') + '"><span class="mob-li-t"><b>' + (r.inProgress ? plural(r.inProgress, 'request') + ' in progress' : 'Leave and on-duty') + '</b><span>' +
        (due ? '<strong class="mob-due">' + esc(due) + '</strong>' + (bits.length ? '. ' : '') : '') + esc(bits.length ? capital(bits.join(', ')) : due ? '' : 'Nothing is waiting. Apply here.') + '</span></span>' + M.svg.next + '</a></li>';
    }
    return out ? '<ul class="mob-list mob-home-tiles">' + out + '</ul>' : '';
  }

  function classesHtml(d, c) {
    if (d.dayKind !== 'classes' || !(d.blocks || []).length) return '';
    var ui = c.ui, breaks = {};
    (d.breaks || []).forEach(function (b) { breaks[b.beforeBlockId] = b; });
    var rows = d.blocks.map(function (b) {
      var st = stateOf(b), br = breaks[b.id], busy = ui.undoBusy[b.id];
      return (br ? M.gap(breakName(SD.toMin(br.start), SD.toMin(br.end)), t(SD.toMin(br.start)), t(SD.toMin(br.end))) : '') + M.row({
        k: st[0], from: t(b.startMin), to: t(b.endMin), title: nameOf(b), p: b.status === 'live' ? b.progress : null,
        sub: esc([b.staff, b.lab ? 'lab' : ''].filter(Boolean).join(', ')), pill: b.status === 'next' ? 'In ' + SD.dur(b.inMin) : st[1], pk: st[2],
        more: b.canUndo ? '<div class="mob-cl-x"><button type="button" class="mob-tx mob-undo" data-sx="undo" data-id="' + esc(b.id) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Undoing…' : 'I will attend this class') + '</button></div>' : ''
      });
    }).join('');
    return '<section class="mob-sec" aria-labelledby="mob-tc"><div class="mob-h"><h2 id="mob-tc">Today’s classes</h2><span>' + plural(d.blocks.filter(function (b) { return !b.cancelled; }).length, 'class', 'classes') + '</span></div>' +
      (ui.msg ? '<p class="mob-good" role="status">' + esc(ui.msg) + '</p>' : '') + (ui.undoErr ? '<p class="mob-err" role="alert">' + esc(ui.undoErr) + '</p>' : '') +
      '<ol class="mob-day">' + rows + '</ol>' +
      (d.summary && d.summary.canMarkSelfAbsent ? '<div class="mob-absent-wrap"><button type="button" class="btn soft mob-absent" data-sx="toggle" aria-haspopup="dialog"><span class="lbl">I can’t attend a class today</span><span class="cap">' + M.svg.dash + '</span></button></div>' : '') + '</section>';
  }

  function home(root, c) {
    homeNow = { root: root, ctx: c };
    var d = c.data;
    if (shown === 'dashboard') greet(d);
    if (!d) { draw(root, topHtml(null) + '<div class="mob-panel">' + (c.error ? failed(c.error, 'data-sx="retry"') : wait(3)) + '</div>'); return; }
    if (c.ui.open && (d.dayKind !== 'classes' || !d.summary || !d.summary.canMarkSelfAbsent)) { c.ui.open = false; c.ui.sel = {}; }
    draw(root, topHtml(d) + '<div class="mob-panel">' + (c.error ? '<p class="mob-old" role="status">Could not refresh. This is the last update.</p>' : '') + alertsHtml() + tilesHtml(d) + classesHtml(d, c) + '</div>');
    absentSheet(d, c);
  }
  function homeAgain() { if (M.isOn() && homeNow && shown === 'dashboard') home(homeNow.root, homeNow.ctx); }
  function greet(d) {
    M.title(SD.greeting(d ? d.now.nowMin : clock().min) + (d ? ', ' + SX.firstName(d.student.name) : ''), d ? [SX.longDate(d.now.dateStr).replace(/ \d{4}$/, ''), d.student.className].filter(Boolean).join(', ') : '');
  }

  // "I can't attend": the same picks and rules as the desktop panel, as a sheet
  var absent = null;
  function absentSheet(d, c) {
    var ui = c.ui;
    if (!ui.open) { if (absent && absent.isOpen()) absent.close(); return; }
    if (!absent) {
      absent = M.sheet({ id: 'absent', title: 'Which class will you miss?', onClose: function () { if (homeNow.ctx.ui.open && !homeNow.ctx.ui.busy) homeNow.ctx.actions.toggle(); } });
      SX.delegate(absent.el, c.actions);
    }
    var had = absent.el.contains(document.activeElement) ? document.activeElement : null, again = '';
    if (had && had.hasAttribute('data-sx')) ['data-sx', 'data-id', 'data-reason'].forEach(function (n) { if (had.hasAttribute(n)) again += '[' + n + '="' + had.getAttribute(n) + '"]'; });
    var picked = c.picked(), n = c.periodsOf(picked);
    absent.body.innerHTML = '<p class="mob-lead">Your teacher sees this before class. You can change it until the class starts.</p><div class="mob-picks" role="group" aria-label="Classes">' + c.markable().map(function (b) {
      return '<button type="button" class="mob-pick" data-sx="pick" data-id="' + esc(b.id) + '" aria-pressed="' + Boolean(ui.sel[b.id]) + '"><span class="mob-tick">' + M.svg.check + '</span><span><b>' + esc(nameOf(b)) + '</b><small>' + esc(capital(periodsText(b)) + ', ' + t(b.startMin) + ' to ' + t(b.endMin)) + '</small></span></button>';
    }).join('') + '</div><h3 class="mob-q">Reason, if you want to give one</h3><div class="mob-chips" role="group" aria-label="Reason">' + ((d.config && d.config.reasons) || SD.SELF_ABSENT_REASONS).map(function (r) {
      return '<button type="button" class="mob-chip" data-sx="reason" data-reason="' + esc(r) + '" aria-pressed="' + (ui.reason === r) + '">' + esc(r) + '</button>';
    }).join('') + '</div>' + (ui.err ? '<p class="mob-err" role="alert">' + esc(ui.err) + '</p>' : '');
    absent.foot.hidden = false;
    absent.foot.innerHTML = '<button type="button" class="btn red" data-sx="confirm"' + (!picked.length || ui.busy ? ' disabled' : '') + '><span class="lbl">' + (ui.busy ? 'Saving…' : n ? 'Mark me absent for ' + plural(n, 'period') : 'Pick a class') + '</span><span class="cap">' + M.svg.dash + '</span></button>' +
      '<button type="button" class="mob-tx mob-wide" data-mob="view" data-view="leave">Missing the whole day? Apply for leave</button>';
    absent.open();
    if (again && absent.el.querySelector(again)) absent.el.querySelector(again).focus({ preventScroll: true });
  }

  // ── Attendance ───────────────────────────────────────────────────────────────────────────────────
  var att = { ctx: null, root: null, month: '', day: '' };
  function dayWords(x) {
    if (x.k === 'present' || x.k === 'absent') return 'Present for ' + x.present + ' of ' + plural(x.held, 'period') + (x.today ? ' so far' : '');
    if (x.k === 'od') return 'On-duty, counted as present';
    if (x.k === 'leave') return 'Approved leave';
    return capital(commas(String(x.text).replace(/^(?:Today|in progress) · /g, '')));
  }
  function calendarHtml(d, cls) {
    var by = {}, last = d.days[d.days.length - 1], months = d.months.map(function (m) { return m.ym; });
    d.days.forEach(function (x) { by[x.d] = x; });
    if (months.indexOf(att.month) < 0) att.month = last ? last.d.slice(0, 7) : months[months.length - 1];
    if (!att.month) return '';
    if (att.day.slice(0, 7) !== att.month) {
      var held = d.days.filter(function (x) { return x.d.slice(0, 7) === att.month && x.held; });
      att.day = held.length ? held[held.length - 1].d : '';
    }
    var y = Number(att.month.slice(0, 4)), m = Number(att.month.slice(5)), days = new Date(Date.UTC(y, m, 0)).getUTCDate(), at = months.indexOf(att.month);
    var cells = '<span></span>'.repeat((dow(att.month + '-01') + 6) % 7);
    for (var n = 1; n <= days; n++) {
      var key = att.month + '-' + ('0' + n).slice(-2), x = by[key];
      cells += x ? '<button type="button" class="mob-cd ' + esc(cls(x)) + '" data-mob="att-day" data-d="' + key + '" aria-pressed="' + (key === att.day) + '" aria-label="' + esc(x.label + ', ' + dayWords(x)) + '">' + n + '</button>' : '<span class="mob-cd later">' + n + '</span>';
    }
    function step(to, label, icon) { return '<button type="button" class="mob-ib" data-mob="att-month" data-ym="' + esc(months[to] || '') + '" aria-label="' + label + '"' + (months[to] ? '' : ' disabled') + '>' + icon + '</button>'; }
    var on = by[att.day];
    return '<section class="mob-sec" aria-labelledby="mob-cal"><div class="mob-h mob-att-cal-hd"><h2 id="mob-cal" class="mob-calt">' + MONTH[m - 1] + ' ' + y + '</h2><div class="mob-cal-nav">' + step(at - 1, 'Month before', M.svg.prev) + step(at + 1, 'Next month', M.svg.next) + '</div></div>' +
      '<div class="mob-calb"><div class="mob-dows" aria-hidden="true">' + ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(function (l) { return '<span>' + l + '</span>'; }).join('') + '</div><div class="mob-cal">' + cells + '</div>' +
      '<div class="mob-cdt" aria-live="polite">' + (on ? '<div><b>' + (on.today ? 'Today, ' + dm(on.d) : esc(on.label.replace(/ \d{4}$/, ''))) + '</b><span>' + esc(dayWords(on)) + '</span></div>' + (on.ref ? '<button type="button" class="b2" data-mob="att-req" data-type="' + esc(on.ref.type) + '" data-id="' + esc(on.ref.requestId) + '">Open request</button>' : '') : '<div><span>No classes were counted this month.</span></div>') + '</div>' +
      '<ul class="mob-key"><li><i class="l4"></i>Present</li><li><i class="l2"></i>Part of the day</li><li><i class="ab"></i>Absent</li><li><i class="od"></i>On-duty</li><li><i class="lv"></i>Leave</li></ul></div></section>';
  }
  function arcSvg(pct, min, low) {
    var R = 130, len = Math.PI * R, clamped = Math.max(0, Math.min(100, Number(pct) || 0)), mClamped = Math.max(0, Math.min(100, Number(min) || 75));
    var vLen = (len * clamped / 100).toFixed(1);
    var theta = Math.PI * (1 - mClamped / 100);
    var cx = 175, cy = 172;
    var x1 = (cx + (R - 18) * Math.cos(theta)).toFixed(1), y1 = (cy - (R - 18) * Math.sin(theta)).toFixed(1);
    var x2 = (cx + (R + 18) * Math.cos(theta)).toFixed(1), y2 = (cy - (R + 18) * Math.sin(theta)).toFixed(1);
    var lx = (cx + (R + 30) * Math.cos(theta)).toFixed(1), ly = (cy - (R + 28) * Math.sin(theta)).toFixed(1);
    return '<div class="mob-arc-box"><svg class="arc' + (low ? ' low' : '') + '" viewBox="0 0 350 186" width="350" height="186" role="img" aria-label="' + esc(clamped + ' percent, ' + mClamped + ' percent is needed') + '">' +
      '<path class="t" d="M45 172A130 130 0 0 1 305 172"></path>' +
      '<path class="v" style="--v:' + vLen + '" d="M45 172A130 130 0 0 1 305 172"></path>' +
      '<path class="m" d="M' + x1 + ' ' + y1 + 'L' + x2 + ' ' + y2 + '"></path>' +
      '<text x="' + lx + '" y="' + ly + '" fill="#fff" font-size="13" font-weight="500" text-anchor="middle">' + esc(mClamped) + '%</text></svg>' +
      '<div class="mob-arc-num"><b>' + (pct == null ? '—' : esc(pct) + '<small>%</small>') + '</b><span>' + (pct == null ? 'No classes yet' : low ? 'Below the minimum' : 'Eligible for exams') + '</span></div></div>';
  }
  function attendance(root, c) {
    att.root = root; att.ctx = c;
    var d = c.data;
    if (!d) { draw(root, c.error ? failed(c.error, 'data-sx="retry"') : wait(4)); return; }
    var a = d.tiles, min = d.config.minAttendance, none = !a.total, low = !none && a.eligible === false;
    var say = none ? 'Your percentage shows here after the first class is marked.'
      : !low ? 'You can miss ' + plural(a.canMiss, 'more period') + (a.canMissDays ? ', about ' + plural(a.canMissDays, 'day') : '') + ', and stay at ' + min + '%.'
        : a.need == null ? 'The minimum of ' + min + '% cannot be reached again this ' + (d.academicYear.semester ? 'semester' : 'year') + '. Talk to your class advisor.'
          : 'Attend the next ' + plural(a.need, 'period') + (a.needDays ? ', about ' + plural(a.needDays, 'day') : '') + ', to reach ' + min + '%.';
    if (a.correction) say += ' The percentage includes a correction of ' + (a.correction > 0 ? '+' : '−') + Math.abs(a.correction) + '%.';
    var months = d.months.filter(function (m) { return m.pct != null; }).reverse();
    draw(root, '<section class="mob-score hero' + (low ? ' low' : '') + '" aria-label="Overall attendance">' + arcSvg(a.pct, min, low) + '<p>' + esc(say) + '</p></section>' +
      '<div class="mob-panel"><dl class="mob-facts"><div><dt>Attended</dt><dd>' + esc(a.present) + ' of ' + esc(a.total) + '</dd></div>' + '<div><dt>Missed</dt><dd>' + esc(a.absentDays) + ' days</dd></div><div><dt>In a row</dt><dd>' + esc(d.streaks.current) + ' days</dd></div></dl>' +
      calendarHtml(d, c.cls) +
      ((d.semesters || []).length > 1 ? '<section class="mob-sec"><div class="mob-h"><h2>By semester</h2></div><ul class="mob-list mob-months mob-years">' + d.semesters.map(function (s) {
        return '<li><div class="mob-li"><b>' + esc(s.label) + '</b>' + (s.pct == null ? '<span class="mob-pct">No classes yet</span>' : gauge(s.pct, s.minimum) + '<span class="mob-pct' + (s.below ? ' low' : '') + '">' + esc(s.pct) + '%</span>') + '</div></li>';
      }).join('') + '</ul></section>' : '') +
      (months.length ? '<section class="mob-sec"><div class="mob-h"><h2>By month</h2><span>' + esc(d.academicYear.label) + '</span></div><ul class="mob-list mob-months">' + months.map(function (m) {
        return '<li><button type="button" class="mob-li" data-mob="att-month" data-ym="' + esc(m.ym) + '" data-up="1"><b>' + esc(m.name) + '</b>' + gauge(m.pct, min) + '<span class="mob-pct' + (m.low ? ' low' : '') + '">' + esc(m.pct) + '%</span></button></li>';
      }).join('') + '</ul></section>' : '') + '</div>');
  }
  function attAgain(focus) {
    attendance(att.root, att.ctx);
    var el = focus && att.root.querySelector(focus);
    if (el) el.focus({ preventScroll: true });
  }
  M.actions['att-month'] = function (b) {
    var up = b.hasAttribute('data-up');
    att.month = b.getAttribute('data-ym'); att.day = '';
    attAgain(up ? '' : '[data-mob="att-month"][aria-label="' + b.getAttribute('aria-label') + '"]');
    if (up) $('mob-cal').scrollIntoView({ block: 'center', behavior: M.still() ? 'auto' : 'smooth' });
  };
  M.actions['att-day'] = function (b) { att.day = b.getAttribute('data-d'); attAgain('[data-d="' + att.day + '"]'); };
  M.actions['att-req'] = function (b) { SX.setFocusId(b.getAttribute('data-id')); window.showView(b.getAttribute('data-type') === 'od' ? 'od' : 'leave'); };

  // ── Timetable: one published week at a time, one day on the screen ────────────────────────────────
  var tt = { date: '', weeks: {}, err: '', notice: null };
  var CHANGE = { cancelled: ['off', 'Cancelled', ''], sub: ['part', 'Substitute', 'wait'], edited: ['part', 'Changed', 'wait'], added: ['part', 'Added', 'wait'], exam: ['od', 'Exam', 'od'] };
  function monday(ymd) { return addDays(ymd, -((dow(ymd) + 6) % 7)); }
  function weekday(ymd, way) { return dow(ymd) === 0 ? addDays(ymd, way || 1) : ymd; }
  /** The day's classes with their times. Periods in a row of the same class are one row; free periods stay only between classes. */
  function lessons(day, week) {
    var at = {}, out = [], until = 0;
    ((day.timingSet && day.timingSet.periods) || (week.timingSet && week.timingSet.periods) || []).forEach(function (p) { if (!p.isBreak) at[p.periodNumber || p.number] = p; });
    (day.slots || []).slice().sort(function (a, b) { return a.period - b.period; }).forEach(function (s) {
      var p = Number(s.period), x = (s.now && s.now.subject ? s.now : s.state === 'cancelled' && s.base) || s.now || {};
      if (p <= until || s.isSpanContinuation) return;
      var name = s.state === 'exam' ? (s.exam && s.exam.title) || x.subject || 'Exam' : x.subject || '';
      var z = name ? p + Math.max(1, Number(s.span) || 1) - 1 : p, from = at[p], to = at[z] || at[p];
      until = z;
      var b = { a: p, z: z, name: name, staff: x.teacher || '', room: x.hall || '', state: s.state, sub: s.sub || {}, start: from ? SD.toMin(from.start) : null, end: to ? SD.toMin(to.end) : null };
      var was = out[out.length - 1];
      if (was && was.name === b.name && was.staff === b.staff && was.room === b.room && was.state === b.state && was.end === b.start) { was.z = b.z; was.end = b.end; return; }
      out.push(b);
    });
    while (out.length && !out[0].name) out.shift();
    while (out.length && !out[out.length - 1].name) out.pop();
    return out;
  }
  function changed(day) { return (day.slots || []).some(function (s) { return CHANGE[s.state] && !s.isSpanContinuation; }); }
  function notOut(ymd) { return M.empty('Not published yet', 'The timetable for ' + MONTH[Number(ymd.slice(5, 7)) - 1] + ' is not out yet.'); }
  function dayHtml(day, week) {
    var now = clock(), prev = null;
    if (day.notPublished) return notOut(day.date);
    if (day.dayType === 'leave') return M.empty('No classes', day.notes || 'It is a holiday.');
    var list = lessons(day, week);
    if (!list.length) return M.empty('No classes', day.notes || 'Nothing is on the timetable for this day.');
    return '<ol class="mob-day">' + list.map(function (b) {
      var gap = prev && prev.end !== null && b.start !== null && b.start > prev.end ? M.gap(breakName(prev.end, b.start), t(prev.end), t(b.start)) : '';
      prev = b;
      var from = b.start === null ? 'P' + b.a : t(b.start), to = b.end === null ? '' : t(b.end);
      if (!b.name) return gap + M.gap('Free, ' + periodWords(b.a, b.z), from, to);
      var ch = CHANGE[b.state], on = day.date === now.ymd && b.state !== 'cancelled' && b.start !== null && now.min >= b.start && now.min < b.end;
      return gap + M.row({
        k: on ? 'now' : ch ? ch[0] : 'up', from: from, to: to, title: b.name, p: on ? (now.min - b.start) / (b.end - b.start) * 100 : null, side: b.a === b.z ? 'P' + b.a : 'P' + b.a + '–' + b.z,
        sub: esc([b.staff, b.room].filter(Boolean).join(', ')), pill: ch ? ch[1] : on ? 'In progress' : '', pk: ch ? ch[2] : 'now',
        note: b.state === 'sub' && b.sub.fromName ? 'In place of ' + b.sub.fromName : ''
      });
    }).join('') + '</ol>';
  }
  function timetable() {
    var box = own('timetable'), now = clock(), first = weekday(now.ymd);
    if (!tt.date) tt.date = first;
    var mon = monday(tt.date), week = tt.weeks[mon], by = {}, note = tt.notice;
    ((week && week.days) || []).forEach(function (d) { by[d.date] = d; });
    if (shown === 'timetable') M.title('Timetable', week && week.classInfo ? week.classInfo.name : '');
    var strip = [0, 1, 2, 3, 4, 5].map(function (i) {
      var date = addDays(mon, i), d = by[date];
      var n = d && !d.notPublished && d.dayType !== 'leave' ? lessons(d, week).filter(function (b) { return b.name && b.state !== 'cancelled'; }).length : 0, ch = n && changed(d);
      return {
        date: date, dow: DAY[i + 1].slice(0, 3), day: Number(date.slice(8)), today: date === now.ymd, on: date === tt.date, off: Boolean(week) && !n, dot: ch ? 'ch' : '',
        say: DAY[i + 1] + ' ' + dm(date, true) + (week ? ', ' + (n ? plural(n, 'class', 'classes') : 'no classes') : '') + (ch ? ', changed' : '') + (date === now.ymd ? ', today' : '')
      };
    });
    var day = by[tt.date];
    draw(box, (note && note.show !== false && note.effectiveDateKey ? '<p class="mob-note">A new timetable starts on ' + esc(dm(note.effectiveDateKey, true)) + '.</p>' : '') +
      (week && tt.err ? '<p class="mob-old" role="status">Could not refresh. This is the last update.</p>' : '') +
      '<div class="mob-wkh"><b>' + esc(span(mon, addDays(mon, 5), true)) + '</b>' + (tt.date === first ? '' : '<button type="button" class="mob-tx" data-mob="tt-day" data-date="' + first + '">Today</button>') +
      '<button type="button" class="mob-ib" data-mob="tt-day" data-date="' + addDays(tt.date, -7) + '" aria-label="Week before">' + M.svg.prev + '</button><button type="button" class="mob-ib" data-mob="tt-day" data-date="' + addDays(tt.date, 7) + '" aria-label="Next week">' + M.svg.next + '</button></div>' +
      M.week(strip, 'tt-day') +
      '<section class="mob-sec mob-ttd"><div class="mob-h"><h2>' + esc(DAY[dow(tt.date)] + ', ' + dm(tt.date, true)) + '</h2>' + (day && day.saturdayFollows ? '<span>' + esc(day.saturdayFollows) + '’s classes</span>' : '') + '</div>' +
      (!week ? (tt.err ? failed(tt.err, 'data-mob="tt-again"') : wait(4)) : !week.published ? notOut(tt.date) : day ? dayHtml(day, week) : M.empty('No classes', '')) + '</section>' +
      (typeof window.isPersonalIcsEnabled === 'function' && window.isPersonalIcsEnabled() ? '<div class="mob-ics-wrap"><button type="button" class="btn soft mob-ics" data-action="export-timetable-ics"><span class="lbl">Add my classes to the phone calendar</span><span class="cap">' + M.icon('calendar-days', 20) + '</span></button></div>' : ''));
    if (!box._swipe) { box._swipe = true; M.swipe(box, function (way) { goDay(weekday(addDays(tt.date, way), way)); }); }
  }
  /** Shows what is known at once. The server is asked when the week is new, or when the page is opened again. */
  function loadWeek(fresh) {
    timetable();
    var mon = monday(tt.date);
    if (tt.weeks[mon] && !fresh) return;
    tt.err = '';
    SX.get('/api/mxm/published/week?date=' + mon).then(function (r) { tt.weeks[mon] = r.data || r; }, function (e) { tt.err = (e && e.message) || 'Check your connection.'; }).then(function () {
      if (M.isOn() && shown === 'timetable' && monday(tt.date) === mon) timetable();
    });
  }
  function goDay(date) { tt.date = date; loadWeek(false); }
  M.actions['tt-day'] = function (b) {
    var arrow = b.classList.contains('mob-ib') && b.getAttribute('aria-label');
    goDay(b.getAttribute('data-date'));
    var again = own('timetable').querySelector(arrow ? '.mob-ib[aria-label="' + arrow + '"]' : '.mob-wd[data-date="' + tt.date + '"]');
    if (again) again.focus({ preventScroll: true });
  };
  M.actions['tt-again'] = function () { loadWeek(true); };

  // ── Leave and on-duty: the forms are the desktop's own, opened as a full screen ───────────────────
  var rq = { ctx: null, open: {}, all: {}, ask: '', sent: '', form: {} };
  var LEAVE = { Pending: ['wait', 'Waiting'], Approved: ['ok', 'Approved'], Rejected: ['no', 'Rejected'], Cancelled: ['', 'Cancelled'], Returned: ['wait', 'Returned'] };
  var DUTY = {
    waiting_mentor: ['wait', 'With mentor'], waiting_advisor: ['wait', 'With advisor'], waiting_hod: ['wait', 'With HoD'], approved: ['ok', 'Approved'], certificate_due: ['od', 'Certificate due'],
    under_verification: ['od', 'Being checked'], completed: ['ok', 'Completed'], returned: ['wait', 'Returned'], rejected: ['no', 'Rejected'], withdrawn: ['', 'Withdrawn']
  };
  var STEP = { done: 'done', current: 'cur', rejected: 'bad', returned: 'bad' };
  function when(r) { var d = r.dates && r.dates.length ? r.dates : [r.fromDate, r.toDate].filter(Boolean); return d.length ? span(d[0], d[d.length - 1]) : ''; }
  function cover(r) {
    if (r.coverage === 'periods') return 'periods ' + (r.periods || []).slice().sort(function (a, b) { return a - b; }).join(', ');
    return { fn: 'morning', an: 'afternoon', none: 'logged only' }[r.coverage] || 'full day';
  }
  function leaveCard(r) {
    var st = LEAVE[r.status] || LEAVE.Pending, who = r.advisorName || 'Your class advisor', said = r.advisorRemarks || r.reviewRemarks, id = esc(r._id);
    return '<li class="mob-rq" data-req="' + esc(r.requestId) + '"><div class="mob-rq-h"><b>' + esc(when(r)) + '</b><span class="mob-pl ' + st[0] + '">' + st[1] + '</span></div>' +
      '<p>' + esc([r.category === 'Permission' ? 'Permission' : r.leaveCategory || 'Leave', cover(r), r.daysCount === 0.5 ? 'half a day' : plural(r.daysCount, 'day')].join(', ')) + '</p>' + (r.reason ? '<p class="mob-rq-q">' + esc(r.reason) + '</p>' : '') +
      (said ? '<p class="mob-rq-by"><b>' + esc(who) + '</b>' + esc(said) + '</p>' : '') +
      (r.status !== 'Pending' ? '' : rq.ask === r._id ? '<div class="mob-rq-ask" role="alert"><p>Cancel this request?</p><button type="button" class="mob-btn line" data-mob="rq-keep">Keep it</button><button type="button" class="mob-btn stop" data-sx="l-cancel" data-id="' + id + '">Cancel it</button></div>'
        : '<div class="mob-rq-a"><span>' + esc(who) + ' will decide</span><button type="button" class="mob-tx is-no" data-mob="rq-ask" data-id="' + id + '">Cancel request</button></div>') + '</li>';
  }
  function steps(r, c) {
    return '<ol class="mob-tl">' + r.timeline.steps.map(function (s) {
      var sub = commas(c.stepSub(s, r, 'Asia/Kolkata'));
      return '<li class="' + (STEP[s.state] || '') + '"><b>' + esc(c.stepTitle(s, r.timeline)) + '</b>' + (sub ? '<span>' + esc(sub) + '</span>' : '') + (s.remark ? '<p>' + esc(s.remark) + '</p>' : '') + (s.key === 'outcome' && s.file && s.file.name ? '<span>' + esc(s.file.name) + '</span>' : '') + '</li>';
    }).join('') + '</ol>';
  }
  function dutyCard(r, c) {
    var o = c.od, tl = r.timeline || { steps: [], doneCount: 0, totalSteps: 0 }, ev = r.eventDetails || {}, gone = o.withdrawn[r._id] || tl.phase === 'withdrawn';
    var st = DUTY[gone ? 'withdrawn' : tl.phase] || ['wait', tl.phaseLabel || 'Waiting'], open = Boolean(rq.open[r.requestId]), id = esc(r._id), busy = o.upBusy[r._id];
    var cur = tl.steps.filter(function (s) { return s.state === 'current'; })[0], place = [ev.hostCollege, ev.city].filter(Boolean).join(', ');
    return '<li class="mob-rq' + (o.flash === r.requestId ? ' sx-flash' : '') + '" data-req="' + esc(r.requestId) + '"><button type="button" class="mob-rq-in" data-mob="rq" data-id="' + esc(r.requestId) + '" aria-expanded="' + open + '">' +
      '<span class="mob-rq-h"><b>' + esc(ev.name || 'On-duty request') + '</b><span class="mob-pl ' + st[0] + '">' + esc(st[1]) + '</span></span><span class="mob-rq-s">' + esc(when(r) + ', ' + cover(r)) + '</span>' + (place ? '<span class="mob-rq-s">' + esc(place) + '</span>' : '') +
      (gone ? '' : '<span class="mob-steps" role="img" aria-label="' + esc(tl.doneCount + ' of ' + tl.totalSteps + ' steps done') + '">' + tl.steps.map(function (s) { return '<i class="' + (STEP[s.state] || '') + '"></i>'; }).join('') + '</span>') +
      (!gone && cur && cur.expected ? '<span class="mob-rq-s">' + esc(cur.expected) + ' will decide</span>' : '') + '</button>' +
      (!gone && tl.canUpload ? '<div class="mob-rq-up"><button type="button" class="mob-btn wide" data-sx="o-pick" data-id="' + id + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Uploading…' : 'Upload certificate') + '</button><small>PDF or photo, up to 5 MB</small>' +
        '<input type="file" class="sx-sr" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/*" data-file-for="' + id + '" tabindex="-1" aria-label="Choose the certificate">' + (o.upErr[r._id] ? '<p class="mob-err" role="alert">' + esc(o.upErr[r._id]) + '</p>' : '') + '</div>' : '') +
      (open ? '<div class="mob-rq-x">' + (gone ? '<p>You withdrew this request. Your mentor was told.</p>' : steps(r, c)) + '</div>' : '') +
      (gone || !(tl.canEdit || tl.canWithdraw) ? '' : o.confirm === r._id ? '<div class="mob-rq-ask" role="alert"><p>Withdraw this request? You would need to apply again for this event.</p>' + (o.wdErr ? '<p class="mob-err">' + esc(o.wdErr) + '</p>' : '') + '<button type="button" class="mob-btn line" data-sx="o-keep">Keep it</button><button type="button" class="mob-btn stop" data-sx="o-withdraw" data-id="' + id + '"' + (o.busyWd ? ' disabled' : '') + '>' + (o.busyWd ? 'Withdrawing…' : 'Withdraw') + '</button></div>'
        : '<div class="mob-rq-a"><button type="button" class="mob-tx" data-sx="o-edit" data-id="' + id + '">Change</button><button type="button" class="mob-tx is-no" data-sx="o-ask" data-id="' + id + '">Withdraw</button></div>') + '</li>';
  }
  /** One tab: what is approved and waiting, the button to apply, then the requests with the open ones first. */
  function requestsTab(k, data, err, sum, live, card) {
    var top = $('sx-' + k + '-tiles'), box = $('sx-' + k + '-hist'), locked = $('sx-' + k + '-form').classList.contains('muster-locked-form'), kind = k === 'o' ? 'od' : 'leave';
    draw(top, '<div class="mob-rq-top">' + (rq.sent === kind ? '<p class="mob-good" role="status">Sent. You can follow it here.</p>' : '') +
      '<button type="button" class="btn" data-mob="rq-form" data-kind="' + kind + '"' + (locked ? ' disabled' : '') + '><span class="lbl">' + (kind === 'od' ? 'Apply for on-duty' : 'Apply for leave') + '</span><span class="cap">' + M.icon('send', 20) + '</span></button>' +
      (sum ? '<p class="mob-rq-sum">' + sum + '</p>' : '') + '</div>');
    if (!data) { draw(box, err ? failed(err, 'data-sx="' + k + '-retry"') : wait(3)); return; }
    var all = data.requests || [], now = all.filter(live), old = all.filter(function (r) { return !live(r); }), cut = rq.all[k] ? old.length : 8;
    function part(title, n, list) { return '<section class="mob-sec"><div class="mob-h"><h2>' + title + '</h2><span>' + n + '</span></div><ul class="mob-rqs">' + list.map(card).join('') + '</ul></section>'; }
    draw(box, !all.length ? M.empty('No requests yet', kind === 'od' ? 'Your on-duty requests are listed here.' : 'Your leave requests are listed here.')
      : (now.length ? part('In progress', now.length, now) : '') + (old.length ? part(now.length ? 'Earlier' : 'Your requests', old.length, old.slice(0, cut)) + (cut < old.length ? '<div class="mob-all-wrap"><button type="button" class="btn soft mob-all" data-mob="rq-all" data-k="' + k + '"><span class="lbl">Show all ' + old.length + '</span><span class="cap">' + M.svg.next + '</span></button></div>' : '') : ''));
  }
  function requests(c) {
    rq.ctx = c;
    if (c.focus) rq.open[c.focus] = true;
    ['sx-l-route', 'sx-o-flows'].forEach(function (id) { if ($(id)) $(id).textContent = ''; }); // these are in the cards here
    var a = c.leave.advisor, name = a && a.advisor ? a.advisor.name || a.advisor.fullName : '', ls = c.leave.data && c.leave.data.stats, os = c.od.data && c.od.data.stats;
    function count(s) { return s ? '<b>' + plural(Number(s.approvedDays) || 0, 'day') + '</b> approved, <b>' + (Number(s.pending) || 0) + '</b> waiting. ' : ''; }
    requestsTab('l', c.leave.data, c.leave.err, count(ls) + (name ? esc(name) + ', your class advisor, decides.' : a && a.className ? 'Your class has no class advisor yet.' : ''), function (r) { return r.status === 'Pending'; }, leaveCard);
    requestsTab('o', c.od.data, c.od.err, count(os) + (os ? 'On-duty days count as present.' : ''), function (r) { return Boolean(r.timeline && r.timeline.active && !c.od.withdrawn[r._id]); }, function (r) { return dutyCard(r, c); });
  }
  function form(kind) {
    function editing() { return kind === 'od' && rq.ctx && rq.ctx.od.editing; }
    if (!rq.form[kind]) {
      rq.form[kind] = M.full({
        id: 'rq-' + kind,
        el: function () { return document.querySelector('#sx-requests-root ' + (kind === 'od' ? '.p2' : '.p1') + ' .cols .card'); },
        title: function () { return kind === 'leave' ? 'Apply for leave' : editing() ? 'Change your request' : 'Apply for on-duty'; },
        onClose: function () { if (editing()) rq.ctx.stopEdit(); }
      });
    }
    rq.sent = '';
    rq.form[kind].open();
  }
  function sent(kind) { rq.sent = kind; if (rq.form[kind]) rq.form[kind].close(); window.scrollTo(0, 0); }
  // "Sent" stands until the next thing that is done with a request
  document.addEventListener('click', function (e) { if (rq.sent && e.target.closest('[data-sx=l-cancel], [data-sx=o-withdraw]')) rq.sent = ''; }, true);
  function rqAgain(focus) { requests(rq.ctx); var el = focus && document.querySelector('#sx-requests-root ' + focus); if (el) el.focus({ preventScroll: true }); }
  M.actions['rq-form'] = function (b) { form(b.getAttribute('data-kind')); };
  M.actions.rq = function (b) { var id = b.getAttribute('data-id'); rq.open[id] = !rq.open[id]; rqAgain('[data-mob="rq"][data-id="' + id + '"]'); };
  M.actions['rq-ask'] = function (b) { rq.ask = b.getAttribute('data-id'); rqAgain('[data-mob="rq-keep"]'); };
  M.actions['rq-keep'] = function () { var id = rq.ask; rq.ask = ''; rqAgain('[data-mob="rq-ask"][data-id="' + id + '"]'); };
  M.actions['rq-all'] = function (b) { rq.all[b.getAttribute('data-k')] = true; rqAgain(); };

  // ── Profile ──────────────────────────────────────────────────────────────────────────────────────
  function call(name) { return 'data-call="' + name + '" data-args="[]"'; }
  function profile(d) {
    if (d) profileData = d;
    var box = own('profile');
    if (!profileData) { draw(box, wait(4)); return; }
    var s = profileData.student || {}, u = profileData.user || {}, a = profileData.attendance || {}, min = a.minRequired || 75;
    var sems = a.semesters || [];
    var years = sems.length ? sems.map(function (s) { return { label: s.label, finalPct: s.pct, min: s.minimum, note: s.status === 'active' ? 'Now' : s.status === 'correcting' ? 'Can still be corrected' : 'Final' }; })
      : (a.academicYears || []).filter(function (y) { return y && y.finalPct != null; });
    var trust = window._studentTrustData, chip = $('st-trust-chip'), dev = trust && trust.deviceInfo;
    var facts = [['Department', s.deptName], ['Year', s.year], ['Batch', s.batch || s.academicYear], ['Course', s.courseType], ['Admission', s.admissionType], ['Residency', s.residency === 'hostel' ? 'Hostel' : 'Day scholar'], ['Email', s.email || u.email], ['Username', u.username]]
      .filter(function (f) { return f[1] && !/^(none|—|-)$/i.test(f[1]); });
    function item(attr, icon, title, text, no) {
      return '<li><button type="button" class="mob-li' + (no ? ' is-no' : '') + '" ' + attr + '><span class="mob-li-ic' + (no ? ' no' : '') + '">' + M.icon(icon, 20) + '</span><span class="mob-li-t"><b>' + title + '</b>' + (text ? '<span>' + text + '</span>' : '') + '</span>' + (no ? '' : M.svg.next) + '</button></li>';
    }
    draw(box, '<section class="mob-id"><span class="mob-av">' + esc(SX.initials(s.name)) + '</span><div><h2>' + esc(s.name || '') + '</h2><p>' + esc([s.regNo, s.className].filter(Boolean).join(', ')) + '</p>' + (s.isClassRep ? '<span class="mob-pl ok">Class rep</span>' : '') + '</div></section>' +
      (trust && chip && !chip.hidden ? '<section class="mob-sec"><div class="mob-h"><h2>Marking your own attendance</h2></div><div class="mob-trust"><div class="mob-trust-s"><b>' + esc(trust.score) + '</b><div><b>Trust score</b><p>' + esc(trust.isLocked ? lockText(trust) : trust.score < 40 ? 'Below 40, your teacher marks you by hand.' : 'You can mark yourself present.') + '</p></div></div>' +
        '<div class="mob-trust-p"><div><b>' + esc(dev ? dev.model || dev.os || 'Your phone' : 'No phone registered') + '</b><p>' + (dev ? 'This is your registered phone.' : 'Meet your class advisor to register your phone.') + '</p></div><button type="button" class="b2" ' + call('openReplacementModal') + '>' + (dev ? 'Replace' : 'Ask advisor') + '</button></div>' +
        ((trust.history || []).length ? '<details><summary>Changes to your score</summary><ul>' + trust.history.slice(0, 10).map(function (h) { return '<li><b' + (h.delta < 0 ? ' class="low"' : '') + '>' + (h.delta > 0 ? '+' : '') + esc(h.delta) + '</b><span>' + esc(h.reason || h.type) + '<small>' + esc(h.at ? dm(SX.ymdOf(h.at)) : '') + '</small></span></li>'; }).join('') + '</ul><p>If a change is wrong, ask your class advisor to raise it for you.</p></details>' : '') + '</div></section>' : '') +
      (years.length ? '<section class="mob-sec"><div class="mob-h"><h2>Attendance by ' + (sems.length ? 'semester' : 'year') + '</h2><span>' + esc(min) + '% needed</span></div><ul class="mob-list mob-months mob-years">' + years.map(function (y) { var need = y.min || min; return '<li><div class="mob-li"' + (y.note ? ' title="' + esc(y.note) + '"' : '') + '><b>' + esc(y.label || 'Year ' + y.roman) + '</b>' + (y.finalPct == null ? '<span class="mob-pct">No classes yet</span>' : gauge(y.finalPct, need) + '<span class="mob-pct' + (y.finalPct < need ? ' low' : '') + '">' + esc(y.finalPct) + '%</span>') + '</div></li>'; }).join('') + '</ul></section>' : '') +
      '<section class="mob-sec"><div class="mob-h"><h2>Your details</h2></div><dl class="mob-dl">' + facts.map(function (f) { return '<div><dt>' + f[0] + '</dt><dd>' + esc(f[1]) + '</dd></div>'; }).join('') + '</dl></section>' +
      '<section class="mob-sec"><div class="mob-h"><h2>Account</h2></div><ul class="mob-list">' + item(call('openChangePw'), 'lock', 'Change password', '') + item(call('openLoginActivity'), 'smartphone', 'Recent sign-ins', 'Check that they were all you') + '</ul><div class="mob-out-wrap"><button type="button" class="btn red" ' + call('logoutAllDevices') + '><span class="lbl">Sign out on all devices</span><span class="cap">' + M.icon('log-out', 20) + '</span></button></div></section>');
  }

  // ── views ────────────────────────────────────────────────────────────────────────────────────────
  M.actions.view = function (b) {
    var go = function () { window.showView(b.getAttribute('data-view')); };
    if (absent && absent.isOpen()) absent.close(go); else go();
  };
  var VIEWS = {
    dashboard: ['home', ''], attendance: ['attendance', 'Attendance'], leave: ['requests', 'Leave & OD'], od: ['requests', 'Leave & OD'], timetable: ['timetable', 'Timetable'],
    profile: ['profile', 'Profile'], 'rep-att': ['rep', 'Rep attendance'], notifications: ['notifications', 'Notifications']
  };
  var lastView = '';
  function onView(name) {
    var v = VIEWS[name] || ['other', name];
    if (lastView === 'rep-att' && name !== 'rep-att' && window.runStudentPulse) window.runStudentPulse(); // the list may be sent: Home must stop asking for it
    lastView = name;
    if (v[0] !== 'requests') rq.sent = rq.ask = '';
    M.page(v[0]);
    if (v[1]) M.title(v[1]); else greet(homeNow && homeNow.ctx.data);
    if (name === 'timetable') loadWeek(true);
    if (name === 'profile') profile();
  }
  var showView = window.showView;
  window.showView = function (name) {
    shown = name;
    var out = showView.apply(this, arguments);
    if (M.isOn()) onView(name);
    return out;
  };
  /** Takes the place of a drawing function of student.page.js while the phone layout is on. */
  function instead(name, fn) {
    var was = window[name];
    if (typeof was !== 'function') return;
    window[name] = function () { return (M.isOn() ? fn : was).apply(this, arguments); };
  }
  instead('renderTimetablePage', function (d) { tt.notice = (d && d.notice) || null; if (shown === 'timetable') timetable(); });
  instead('renderProfilePage', profile);
  M.follows('renderRepPendingSession', function (s) { M.title('Rep attendance', [s.subjectName, s.className].filter(Boolean).join(', ')); });
  M.follows('applyPulseData', function (d) { if (d) { pulse = d; homeAgain(); } });
  // The trust score arrives on its own; the page then writes it into the chip of the title bar
  if ($('st-trust-chip')) new MutationObserver(function () { homeAgain(); if (M.isOn() && shown === 'profile') profile(); }).observe($('st-trust-chip'), { childList: true, characterData: true, subtree: true });

  M.define({
    bar: '.top',
    dock: [
      { nav: 'nav-dashboard', label: 'Home', icon: 'home' },
      { nav: 'nav-attendance', label: 'Attendance', icon: 'check-circle' },
      { nav: 'nav-timetable', label: 'Timetable', icon: 'calendar-days' },
      { nav: 'nav-requests', label: 'Leave & OD', icon: 'file-text' },
      { label: 'More', icon: 'grid' }
    ],
    more: function () {
      return [{
        title: '', items: [
          { nav: 'nav-rep-att', label: 'Rep attendance', icon: 'clipboard-check' },
          { nav: '@notifications', label: 'Notifications', icon: 'bell', count: 'st-nbadge' },
          { nav: '@profile', label: 'Profile', icon: 'user' }
        ]
      }];
    },
    start: function () {
      SX.phone = { home: home, attendance: attendance, requests: requests, form: form, sent: sent };
      if (shown) window.showView(shown, true); else M.page(/^\/student(\/dashboard)?\/?$/.test(location.pathname) ? 'home' : 'other');
    },
    stop: function () {
      delete SX.phone;
      if (shown) window.showView(shown, true);
    }
  });
})();
