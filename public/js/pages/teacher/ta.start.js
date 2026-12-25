/**
 * public/js/pages/teacher/ta.start.js
 * Take Attendance start screen: my schedule for the week, pick another class, policy banners, topic, method cards, taken today.
 * Data: GET /api/timetable/my-schedule (+ attendance counts), GET /api/settings/teacher-portal (policy and server clock).
 */
(function () {
  'use strict';
  var TA = window.TeacherTA, L = TA.L, esc = TA.esc;
  var root = null;
  var S = { loading: true, error: '', week: null, days: {}, day: '', selKey: '', manual: false, m: { classId: '', subjectId: '', date: '', per: {} }, mMatch: null, n: null, toast: '', wake: null, wakeCode: '' };

  var NOW = function () { return TA.now(); };

  // ── data ──
  function loadWeek() {
    var today = NOW().today, dates = L.weekDates(today);
    return TA.get('/api/timetable/my-schedule?from=' + dates[0] + '&to=' + dates[5]).then(function (res) {
      var days = (res.data && res.data.days) || [];
      S.days = {};
      days.forEach(function (d) { S.days[d.date] = { date: d.date, isHoliday: !!d.isHoliday, blocks: L.mergeBlocks(d.slots || [], { mergeCombined: true }) }; });
      dates.forEach(function (d) { if (!S.days[d]) S.days[d] = { date: d, isHoliday: false, blocks: [] }; });
      S.week = dates;
    });
  }
  function ensureDay(date) {
    if (S.days[date]) return Promise.resolve();
    return TA.get('/api/timetable/my-schedule?from=' + date + '&to=' + date).then(function (res) {
      var d = ((res.data && res.data.days) || [])[0];
      S.days[date] = { date: date, isHoliday: !!(d && d.isHoliday), blocks: L.mergeBlocks((d && d.slots) || [], { mergeCombined: true }) };
    }).catch(function () { S.days[date] = { date: date, isHoliday: false, blocks: [] }; });
  }

  function init(target) {
    root = TA.root('start');
    TA.delegate(root, handlers);
    S.loading = true; S.error = ''; S.toast = '';
    render();
    return Promise.all([TA.loadPolicy(), loadWeek()]).then(function () {
      var now = NOW();
      S.day = S.day && S.days[S.day] ? S.day : now.today;
      if (!S.m.date) S.m.date = now.today;
      S.loading = false;
      if (target) applyTarget(target); else autoPickNow();
      render();
      startClock();
      var today = S.days[now.today];
      if (today) TA.prepareToday(today.blocks.filter(function (b) { var k = stateOf(now.today, b).kind; return b.classId && b.subjectId && k !== 'ok' && k !== 'lk'; }).slice(0, 6).map(function (b) { return { classId: b.classId, subjectId: b.subjectId, date: now.today, periodNumbers: b.periodNumbers, isCombined: b.isCombined, combinedClasses: b.combinedClasses }; }));
    }).catch(function (e) { S.loading = false; S.error = e.message || 'Could not load your schedule.'; render(); });
  }

  /** Deep link from the dashboard, My Schedule or ?tab=att&classId=&period=&date= */
  function applyTarget(t) {
    var date = t.dateISO || t.date || NOW().today;
    return ensureDay(date).then(function () {
      S.day = S.week && S.week.indexOf(date) >= 0 ? date : S.day;
      var per = (t.periodNumbers && t.periodNumbers.length ? t.periodNumbers : [Number(t.periodNumber) || 1]).map(Number);
      var hit = (S.days[date].blocks || []).find(function (b) {
        var wantRaw = String(t.rawClassId || t.classId || ''), want = String(t.classId || '');
        var matchesSingle = function (cid, ctrack) {
          return (cid && (cid === wantRaw || cid === want)) || (ctrack && (ctrack === wantRaw || ctrack === want));
        };
        var clsOk = matchesSingle(String(b.classId || ''), String(b.classTrackId || ''));
        if (!clsOk && Array.isArray(b.combinedClasses)) {
          clsOk = b.combinedClasses.some(function (c) { return matchesSingle(String(c.classId || ''), String(c.classTrackId || '')); });
        }
        if (!clsOk && Array.isArray(b.classIds)) {
          clsOk = b.classIds.some(function (id) { return String(id) === wantRaw || String(id) === want; });
        }
        return clsOk && per.some(function (p) { return b.periodNumbers.indexOf(p) >= 0; });
      });
      if (hit) { pick(date, hit.key); if (t.autoLoadSheet) { render(); TA.rollcall.open(); return; } }
      else { S.manual = true; S.m = { classId: String(t.rawClassId || t.classId || ''), subjectId: String(t.subjectId || ''), date: date, per: per.reduce(function (o, p) { o[p] = true; return o; }, {}) }; evalManual(); }
      render();
    });
  }
  function autoPickNow() {
    var d = S.days[NOW().today]; if (!d) return;
    var now = d.blocks.find(function (b) { var s = L.blockState(b, ctxFor(d.date, b)); return s.kind === 'now'; }) || d.blocks.find(function (b) { var s = L.blockState(b, ctxFor(d.date, b)); return s.kind === 'overdue'; });
    if (now) pick(d.date, now.key);
  }

  var clock = null;
  function startClock() {
    if (clock) clearInterval(clock);
    clock = setInterval(function () { var ae = document.activeElement; if (TA.current === 'start' && !S.loading && !(ae && root && root.contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName))) render(); }, 30000);
    if (!TA._pol) TA._pol = setInterval(function () { if (TA.current === 'start') TA.loadPolicy().then(render).catch(function () {}); }, 60000);
  }

  // ── derived ──
  function ctxFor(date) { var n = NOW(); return { today: n.today, nowMin: n.nowMin, nowMs: n.nowMs, date: date, policy: TA.policy }; }
  function stateOf(date, b) { return L.blockState(b, ctxFor(date)); }
  function findBlock(date, key) { return ((S.days[date] || {}).blocks || []).find(function (b) { return b.key === key; }); }

  function pick(date, key) {
    var b = findBlock(date, key); if (!b) return;
    var st = stateOf(date, b);
    if (!st.selectable) return;
    S.manual = false; S.selKey = date + '|' + key;
    TA.sel = {
      classId: b.classId,
      classTrackId: b.classTrackId || '',
      classIds: Array.isArray(b.classIds) ? b.classIds.slice() : [b.classId],
      className: b.className,
      subjectId: b.subjectId,
      subjectName: b.subject,
      date: date,
      periodNumbers: b.periodNumbers.slice(),
      start: b.start,
      end: b.end,
      room: b.room || '',
      roomId: b.roomId || '',
      kind: st.kind,
      note: st.note,
      sessionId: b.sessionId,
      attendance: b.attendance,
      editUntil: st.editUntil,
      inTimetable: true,
      role: b.role,
      isCombined: !!(b.isCombined && Array.isArray(b.combinedClasses) && b.combinedClasses.length > 1),
      combinedClasses: Array.isArray(b.combinedClasses) ? b.combinedClasses.slice() : null
    };
    S.n = null; S.nParts = null; loadCount(); prefillTopic();
  }
  /** The topic planned in My Schedule fills the topic box. What the teacher typed stays, and saved attendance keeps its own topic. */
  function prefillTopic() {
    var sel = TA.sel, plans = window.TeacherMaterials;
    if (!sel || !plans || (TA.topic && TA.topic !== S.planTopic)) return;
    var saved = sel.kind === 'ok' || sel.kind === 'lk';
    if (S.planTopic) { TA.topic = S.planTopic = ''; } // it belonged to the class picked before
    if (saved) return;
    plans.planTopic(sel.date, sel.classId, sel.periodNumbers[0]).then(function (topic) {
      if (TA.sel !== sel || TA.topic || !topic) return;
      TA.topic = S.planTopic = topic;
      var box = TA.current === 'start' && root.querySelector('#t-topic');
      if (box) box.value = topic;
    }).catch(function () {}); // the box simply stays empty
  }
  function loadCount() {
    var sel = TA.sel; if (!sel || !sel.classId) return;
    if (TA.isCombined(sel)) {
      TA.combinedRoster(sel).then(function (r) {
        if (TA.sel !== sel) return;
        S.n = r.all.length;
        S.nParts = r.classes.map(function (c) { return (r.byClass[c.classId] || []).length; });
        sel.n = S.n;
        if (TA.current === 'start') render();
      }).catch(function () {});
      return;
    }
    var id = sel.classId;
    TA.roster(id).then(function (list) { if (TA.sel && TA.sel.classId === id) { S.n = list.length; S.nParts = null; TA.sel.n = list.length; if (TA.current === 'start') render(); } }).catch(function () {});
  }

  function assignments() { return (TA.ctx && TA.ctx.assignments) || []; }
  function classOptions() {
    var seen = {}, out = [];
    assignments().forEach(function (a) { var k = String(a.classId); if (!seen[k]) { seen[k] = 1; out.push({ id: k, name: a.className || a.classId }); } });
    return out;
  }
  function subjectOptions(classId) {
    var seen = {}, out = [];
    assignments().filter(function (a) { return String(a.classId) === String(classId); }).forEach(function (a) { var k = String(a.subjectId); if (!seen[k]) { seen[k] = 1; out.push({ id: k, name: a.subjectName || a.subjectId }); } });
    return out;
  }
  function manualPeriods() { return Object.keys(S.m.per).filter(function (k) { return S.m.per[k]; }).map(Number).sort(function (a, b) { return a - b; }); }

  /** Is the manual pick in the teacher's own timetable for that date? (needs that day's schedule) */
  function evalManual() {
    var m = S.m, per = manualPeriods(), today = NOW().today;
    S.mMatch = null;
    if (!m.classId || !m.subjectId || !m.date || !per.length) { TA.sel = null; return Promise.resolve(); }
    return ensureDay(m.date).then(function () {
      var hit = (S.days[m.date].blocks || []).find(function (b) {
        var clsOk = String(b.classId) === String(m.classId) || (Array.isArray(b.classIds) && b.classIds.indexOf(String(m.classId)) >= 0);
        return clsOk && per.every(function (p) { return b.periodNumbers.indexOf(p) >= 0; });
      });
      S.mMatch = !!hit;
      var cls = classOptions().find(function (c) { return c.id === String(m.classId); }), sub = subjectOptions(m.classId).find(function (s) { return s.id === String(m.subjectId); });
      var diff = L.dayDiff(m.date, today), kind = diff > 0 ? 'later' : (diff < 0 ? 'miss' : 'now');
      var hitComb = hit && hit.isCombined && Array.isArray(hit.combinedClasses) && hit.combinedClasses.length > 1;
      TA.sel = {
        classId: hitComb ? hit.classId : String(m.classId),
        classIds: hitComb ? hit.classIds.slice() : [String(m.classId)],
        className: hitComb ? hit.className : (cls ? cls.name : ''),
        subjectId: hitComb ? hit.subjectId : String(m.subjectId),
        subjectName: hitComb ? hit.subject : (sub ? sub.name : ''),
        date: m.date,
        periodNumbers: per,
        start: hit ? hit.start : '',
        end: hit ? hit.end : '',
        room: (hit && hit.room) || '',
        roomId: (hit && hit.roomId) || '',
        kind: kind,
        note: hit ? (hitComb ? 'Combined class' : 'In your timetable') : 'Not in your timetable',
        inTimetable: !!hit,
        sessionId: hit ? hit.sessionId : null,
        attendance: hit ? hit.attendance : null,
        isCombined: !!hitComb,
        combinedClasses: hitComb ? hit.combinedClasses.slice() : null
      };
      S.n = null; S.nParts = null; loadCount(); prefillTopic();
    });
  }
  function matchMode() { return TA.policy && (TA.policy.forceTimetableSlots ? 'block' : TA.policy.timetableMatch); }

  function loadingState() {
    var daySkel = '<div class="ta-skel-day"><span class="ta-skel-line" style="width:46px;height:14px"></span><span class="ta-skel-line" style="width:58px;height:11px"></span><span class="ta-skel-line" style="width:68px;height:10px"></span></div>';
    var cardSkel = '<div class="ta-skel-mc"><span class="ta-skel-ic"></span><span class="ta-skel-line" style="width:54%;height:16px"></span><span class="ta-skel-line" style="width:92%;height:12px"></span><span class="ta-skel-line" style="width:78%;height:12px"></span><div style="display:flex;gap:6px;margin-top:4px"><span class="ta-skel-pill" style="width:92px;height:22px"></span><span class="ta-skel-pill" style="width:84px;height:22px"></span></div><span class="ta-skel-line" style="width:56%;height:13px;margin-top:auto"></span></div>';
    return '<div class="ta-skel-page" aria-busy="true" role="status">' +
      '<span class="ta-sr">Loading Take Attendance…</span>' +
      '<div class="hd" aria-hidden="true">' +
        '<div><span class="ta-skel-line" style="width:260px;height:24px"></span><span class="ta-skel-line" style="width:410px;max-width:100%;height:13px;margin-top:8px"></span></div>' +
        '<span class="sp ta-skel-pill" style="width:136px"></span>' +
      '</div>' +
      '<section class="card ta-gap" aria-hidden="true">' +
        '<div class="ch">' +
          '<span class="ta-skel-ic ta-skel-ic-sm"></span>' +
          '<div style="display:flex;flex-direction:column;gap:6px"><span class="ta-skel-line" style="width:118px;height:17px"></span><span class="ta-skel-line" style="width:320px;max-width:100%;height:12px"></span></div>' +
          '<span class="sp ta-skel-pill" style="width:128px"></span>' +
        '</div>' +
        '<div class="days">' + daySkel + daySkel + daySkel + daySkel + daySkel + daySkel + '</div>' +
        '<div class="ta-skel-slot"><span class="ta-skel-line" style="width:220px;height:13px"></span></div>' +
      '</section>' +
      '<div class="oth" aria-hidden="true"><span class="ta-skel-line" style="width:220px;height:13px"></span><span class="ta-skel-line" style="width:124px;height:13px"></span></div>' +
      '<div class="ta-skel-sum" aria-hidden="true">' +
        '<div class="ta-skel-sum-meta">' +
          '<span class="ta-skel-sum-line" style="width:138px;height:10px"></span>' +
          '<span class="ta-skel-sum-line" style="width:190px;height:18px"></span>' +
          '<span class="ta-skel-sum-line" style="width:290px;max-width:100%;height:12px"></span>' +
        '</div>' +
        '<div style="margin-left:auto;display:flex;gap:8px">' +
          '<span class="ta-skel-sum-line" style="width:96px;height:28px;border-radius:99px"></span>' +
          '<span class="ta-skel-sum-line" style="width:116px;height:28px;border-radius:99px"></span>' +
        '</div>' +
      '</div>' +
      '<div class="topic" aria-hidden="true">' +
        '<div><span class="ta-skel-line" style="width:170px;height:11px;margin-bottom:8px"></span><div class="ta-skel-field"></div></div>' +
        '<div><span class="ta-skel-line" style="width:160px;height:11px;margin-bottom:8px"></span><div class="ta-skel-field"></div></div>' +
      '</div>' +
      '<div class="mh" aria-hidden="true"><span class="ta-skel-line" style="width:260px;height:17px"></span><span class="ta-skel-line" style="width:140px;height:12px"></span></div>' +
      '<div class="mths" aria-hidden="true">' + cardSkel + cardSkel + cardSkel + cardSkel + '</div>' +
      '<section class="card" aria-hidden="true">' +
        '<div class="ch">' +
          '<span class="ta-skel-ic ta-skel-ic-sm"></span>' +
          '<div style="display:flex;flex-direction:column;gap:6px"><span class="ta-skel-line" style="width:115px;height:17px"></span><span class="ta-skel-line" style="width:300px;max-width:100%;height:12px"></span></div>' +
        '</div>' +
        '<div class="ta-skel-empty"><span class="ta-skel-line" style="width:140px;height:14px"></span><span class="ta-skel-line" style="width:250px;height:12px"></span></div>' +
      '</section>' +
    '</div>';
  }

  // ── render ──
  function render() {
    if (!root) return;
    if (S.loading) { root.innerHTML = loadingState(); return; }
    if (S.error) { root.innerHTML = head() + TA.errorState(S.error, 'reload'); return; }
    var pol = TA.policy, enf = matchMode() === 'block', locked = pol.canMark === false;
    var sel = TA.sel, notIn = S.manual && S.mMatch === false ? matchMode() : null;
    var kind = sel ? sel.kind : '';
    var av = L.methodAvailability({ kind: kind, policy: pol, notInTimetable: notIn === 'block' ? 'block' : null });
    var html = head() + wakeBanner() +
      (kind === 'miss' && sel ? '<div class="ban a" role="note">' + TA.icon('alert-triangle', 16) + '<span><b>Late marking.</b> ' + esc(sel.className) + ' ' + esc(L.periodLabel(sel.periodNumbers)) + ' on ' + esc(L.dmy(sel.date)) + ' was not marked. You can mark it with roll call.</span></div>' : '') +
      (locked ? '<div class="ban r" role="alert">' + TA.icon('lock', 16) + '<span><b>Attendance marking is locked by the administrator.</b> You can still view saved attendance. Ask the admin office to unlock marking.</span></div>' : '') +
      scheduleCard() + manualToggle() + (S.manual ? manualCard(notIn) : '') + summary(sel) + methodsBlock(av, sel) + topicBlock() + takenToday();
    root.innerHTML = html;
  }

  function wakeBanner() {
    var w = S.wake;
    if (!w) return '';
    if (w.ok) return '<div class="ban g" role="status">' + TA.icon('monitor', 16) + '<span><b>Smart Board ready.</b> ' + esc(w.message) + '</span></div>';
    if (w.err) {
      var cls = w.code === 'NO_CURRENT_SLOT' ? 'a' : 'r';
      var pairForm = w.canPairByCode
        ? '<div class="ta-rw" style="margin-top:8px;gap:8px;align-items:center">' +
            '<input class="fi" style="max-width:140px" maxlength="6" inputmode="numeric" placeholder="6-digit code" value="' + esc(S.wakeCode || '') + '" data-ta-input="wakecode" autocomplete="off" aria-label="Smart Board 6-digit pairing code">' +
            '<button class="bt sm pri" type="button" data-ta="paircode"' + (w.pairBusy ? ' disabled' : '') + '>' + TA.icon('key', 14) + ' ' + (w.pairBusy ? 'Pairing…' : 'Pair Board') + '</button>' +
          '</div>'
        : '';
      return '<div class="ban ' + cls + '" role="alert">' + TA.icon('alert-triangle', 16) + '<div><b>Wake Up Board:</b> ' + esc(w.err) + pairForm + '</div></div>';
    }
    return '';
  }

  function head() {
    var pol = TA.policy, wakeBusy = !!(S.wake && S.wake.busy);
    var enfTip = 'Timetable enforced. You can mark only your scheduled slots and approved substitutions. Classes, subjects and periods come from your timetable.';
    var enfChip = (pol && matchMode() === 'block')
      ? '<span class="ta-enf-tip" tabindex="0" data-tip="' + esc(enfTip) + '" aria-label="' + esc(enfTip) + '">' + TA.chip('g', 'Timetable enforced', 'shield-check') + '</span>'
      : '';
    return '<div class="hd"><div><h2>Which class are you taking?</h2><p>Pick a slot from this week’s timetable, then choose how to take attendance.</p></div><span class="sp" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
      '<button class="bt sm" type="button" data-ta="boards"><re-icon icon="tv" size="14"></re-icon> Boards &amp; Codes</button>' +
      '<button class="bt sm" type="button" data-ta="wakeup"' + (wakeBusy ? ' disabled' : '') + '>' + TA.icon('zap', 14) + ' ' + (wakeBusy ? 'Waking…' : 'Wake Up Board') + '</button>' +
      enfChip + '</span></div>' + (S.toast ? TA.toastBar(S.toast) : '');
  }

  function scheduleCard() {
    var total = 0, subs = 0;
    S.week.forEach(function (d) { (S.days[d].blocks || []).forEach(function (b) { total++; if (b.role !== 'owner') subs++; }); });
    var day = S.days[S.day] || { blocks: [] }, today = NOW().today;
    var tabs = S.week.map(function (d) {
      var n = (S.days[d].blocks || []).length;
      return '<button class="day' + (d === today ? ' today' : '') + '" type="button" role="tab" aria-selected="' + (d === S.day) + '" data-ta="day" data-d="' + d + '"><b>' + L.longDate(d).slice(0, 3) + '</b><span>' + L.dmy(d) + '</span><small>' + (n ? n + (n > 1 ? ' classes' : ' class') : (S.days[d].isHoliday ? 'Holiday' : 'No classes')) + '</small></button>';
    }).join('');
    var list;
    if (!day.blocks.length) list = '<p class="none">' + (day.isHoliday ? 'Holiday: no classes on ' : 'No classes on ') + esc(L.longDate(S.day)) + '.</p>';
    else list = '<ol class="tt">' + day.blocks.map(function (b) { return blockRow(S.day, b); }).join('') + '</ol>';
    return '<section class="card ta-gap" aria-labelledby="slots-h"><div class="ch"><span class="ti2">' + TA.icon('calendar', 20) + '</span><div><h3 id="slots-h">My schedule</h3><p>All your classes across sections this week, including substitutions.</p></div>' +
      '<span class="sp chip n"><span class="mt">' + total + ' class' + (total === 1 ? '' : 'es') + ' this week' + (subs ? ' · ' + subs + ' substitution' + (subs === 1 ? '' : 's') : '') + '</span></span></div>' +
      '<div class="days" role="tablist" aria-label="Day of the week">' + tabs + '</div>' + list + '</section>';
  }
  function blockRow(date, b) {
    var st = stateOf(date, b), on = !S.manual && S.selKey === date + '|' + b.key;
    var cls = { ok: 'ok', lk: 'lk', miss: 'miss', overdue: 'miss', now: 'now', later: 'later', sub: 'sub', cancelled: 'later', covered: 'later', old: 'later' }[st.kind] || 'later';
    var combBadge = b.isCombined && Array.isArray(b.combinedClasses) && b.combinedClasses.length > 1
      ? ' <span class="comb-pill">Combined · ' + b.combinedClasses.length + '</span>'
      : '';
    return '<li><button class="srow" type="button" aria-pressed="' + on + '"' + (st.selectable ? '' : ' disabled') + ' data-ta="pick" data-d="' + date + '" data-k="' + esc(b.key) + '">' +
      '<span class="tm"><b>' + esc(L.fmt12(b.start)) + '</b><small>to ' + esc(L.fmt12(b.end)) + '</small></span><span class="pp">' + esc(b.label) + '</span>' +
      '<span class="sj"><b>' + esc(b.className) + combBadge + '</b><small>' + esc(b.subject) + (b.isLab ? ' · Lab' : '') + '</small></span>' +
      '<span class="nt ' + cls + '">' + (st.kind === 'now' ? '<i aria-hidden="true"></i>' : '') + '<span class="mt">' + esc(st.note) + '</span></span><span class="rd" aria-hidden="true"></span></button></li>';
  }

  function manualToggle() {
    return '<div class="oth"><span>Taking a class that isn’t listed here?</span><button class="lnk" type="button" aria-expanded="' + S.manual + '" data-ta="manual">' + TA.icon('plus', 15) + ' ' + (S.manual ? 'Back to this week’s timetable' : 'Pick another class') + '</button></div>';
  }
  function manualCard(notIn) {
    var m = S.m, classes = classOptions(), subs = subjectOptions(m.classId), per = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    var warn = notIn === 'block' ? '<div class="ban r">' + TA.icon('alert-triangle', 16) + '<span><b>Not in your timetable.</b> With the timetable enforced, you can’t mark this class unless it’s an approved substitution.</span></div>'
      : notIn === 'warn' ? '<div class="ban a">' + TA.icon('alert-triangle', 16) + '<span><b>Not in your timetable.</b> You may continue; your HoD can see that this class was outside your timetable.</span></div>' : '';
    var maxDate = NOW().today;
    return '<div class="card ta-gap">' + warn + '<div class="man"><div><label class="lb2" for="m-cls">Class</label><select id="m-cls" class="fi" data-ta-change="mcls"><option value="">Select class</option>' +
      classes.map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === String(m.classId) ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('') + '</select></div>' +
      '<div><label class="lb2" for="m-sub">Subject</label><select id="m-sub" class="fi" data-ta-change="msub"' + (m.classId ? '' : ' disabled') + '><option value="">Select subject</option>' +
      subs.map(function (s) { return '<option value="' + esc(s.id) + '"' + (s.id === String(m.subjectId) ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select></div>' +
      '<div><label class="lb2" for="m-date">Date</label><input id="m-date" class="fi" type="date" max="' + maxDate + '" value="' + esc(m.date) + '" data-ta-change="mdate"></div></div>' +
      '<span class="lb2" id="m-per">Periods</span><div class="pers" role="group" aria-labelledby="m-per">' + per.map(function (n) {
        return '<button class="per" type="button" aria-pressed="' + !!m.per[n] + '" data-ta="mper" data-n="' + n + '">P' + n + '</button>'; }).join('') + '</div></div>';
  }

  function summary(sel) {
    if (!sel) return '<div class="sum" aria-live="polite"><div><small>Taking attendance for</small><b>Pick a class above</b><p>Choose a slot from your schedule or pick another class.</p></div></div>';
    var left = sel.kind === 'now' && sel.end ? Math.max(0, L.toMin(sel.end) - NOW().nowMin) + ' min left in this slot' : sel.note;
    var isComb = TA.isCombined(sel);
    var countText = S.n == null ? '…' : (S.n + ' students' + (S.nParts && S.nParts.length > 1 ? ' (' + S.nParts.join(' + ') + ')' : ''));
    return '<div class="sum" aria-live="polite"><div><small>' + (isComb ? 'Combined attendance for' : 'Taking attendance for') + '</small><b>' + esc(sel.className) + ' · ' + esc(sel.subjectName) + '</b><p>' + esc(L.periodLabel(sel.periodNumbers)) + (sel.start ? ' · ' + esc(L.fmt12(sel.start)) + ' – ' + esc(L.fmt12(sel.end)) : '') + (sel.room ? ' · Room ' + esc(sel.room) : '') + ' · ' + esc(L.longDate(sel.date)) + (isComb ? ' · saves per class' : '') + '</p></div>' +
      '<div class="sp">' + (isComb ? '<span class="pill">' + TA.icon('users', 14) + ' Combined · ' + TA.classesOf(sel).length + ' classes</span>' : '') + '<span class="pill">' + TA.icon('users', 14) + ' ' + esc(countText) + '</span><span class="pill">' + TA.icon('clock', 14) + ' ' + esc(left) + '</span></div></div>';
  }
  function topicBlock() {
    var req = !!(TA.policy && TA.policy.remarkRequired);
    return '<div class="topic"><div><label class="lb2" for="t-topic">Topic covered ' + (req ? '<span class="req">Required to save</span>' : '<span style="text-transform:none;letter-spacing:0;font-weight:500">(optional)</span>') + '</label><input id="t-topic" class="fi" placeholder="e.g. Normalization, 1NF to BCNF" value="' + esc(TA.topic) + '" data-ta-input="topic" autocomplete="off"></div>' +
      '<div><label class="lb2" for="t-notes">Period notes <span style="text-transform:none;letter-spacing:0;font-weight:500">(optional)</span></label><input id="t-notes" class="fi" placeholder="e.g. Assignment 2 given, due Monday" value="' + esc(TA.notes) + '" data-ta-input="notes" autocomplete="off"></div></div>';
  }

  var METHODS = [
    { k: 'rc', icon: 'clipboard-check', title: 'Roll call', what: function (comb) { return comb ? 'One combined list with separate class tabs. Saves each class normally.' : 'Tap each student present or absent. Also used to fix any saved attendance.'; }, t1: function () { return 'About 3 min for 60'; }, t2: 'Best for corrections' },
    { k: 'qp', icon: 'hashtag', title: 'Quick Pass', what: function (comb) { return comb ? 'One single 12-character code for all combined classes. Switch between combined and separate class views.' : 'Show a 12-character code. Students type it in the Muster app before it rotates.'; }, t1: function () { return L.etaText(TA.policy.rotationCount, TA.policy.rotationTimeSec); }, t2: 'No camera needed' },
    { k: 'sl', icon: 'camera', title: 'Scan Live', what: function (comb) { return comb ? 'One single rotating QR for all combined classes. View combined or each class separately before saving.' : 'Project a rotating QR. Students scan it and their device trust is checked.'; }, t1: function () { return L.etaText(TA.policy.rotationCount, TA.policy.qrIntervalSec); }, t2: 'Most secure' },
    { k: 'rs', icon: 'users', title: 'Rep Share', what: function (comb) { return comb ? 'Each class’s reps are informed separately and mark their own class roster. You approve and save each class.' : 'Both class reps get it and mark one shared draft. A rep who is away is replaced by their chosen substitute.'; }, t1: function () { return 'You approve before it counts'; }, t2: 'Reps decide who marks' }
  ];
  function methodsBlock(av, sel) {
    var comb = TA.isCombined(sel);
    var hint = !sel ? 'Pick a class to continue.' : (sel.kind === 'miss' || sel.kind === 'overdue') ? 'Only roll call works for a class that has ended.' : (sel.kind === 'ok' || sel.kind === 'lk') ? 'This class is already saved, so only roll call is open.' : !av.rc.ok ? 'Unavailable for this class right now.' : 'Every method ends with you reviewing and saving.';
    return '<div class="mh"><h3>How do you want to take attendance?</h3><p>' + esc(hint) + '</p></div><div class="mths">' + METHODS.map(function (m) {
      var a = av[m.k], icon = '<span class="mi">' + TA.icon(m.icon, 24) + '</span>';
      var what = typeof m.what === 'function' ? m.what(comb) : m.what;
      if (!a.ok) return '<div class="mc ' + m.k + ' off" aria-disabled="true">' + icon + '<h4>' + m.title + '</h4><p>' + what + '</p><span class="why">' + TA.icon('lock', 16) + ' ' + esc(a.why) + '</span></div>';
      return '<button class="mc ' + m.k + '" type="button" data-ta="method" data-m="' + m.k + '">' + icon + '<h4>' + m.title + '</h4><p>' + what + '</p><span class="mt"><span>' + esc(m.t1()) + '</span><span>' + esc(m.t2) + '</span></span><span class="go">' + esc(a.cta) + ' ' + TA.icon('arrow-right', 15) + '</span></button>';
    }).join('') + '</div>';
  }

  function takenToday() {
    var today = NOW().today, d = S.days[today], rows = [];
    ((d && d.blocks) || []).forEach(function (b) {
      var st = stateOf(today, b);
      if (st.kind === 'ok' || st.kind === 'lk') rows.push('<li>' + TA.chip('g', 'Saved', 'check') + '<b>' + esc(b.label) + ' · ' + esc(b.className) + ' · ' + esc(b.subject) + '</b><span>' + esc(b.attendance.method || 'Roll call') + (b.attendance.markedAt ? ' · saved ' + esc(TA.fmtTime(b.attendance.markedAt)) : '') + (b.attendance.total ? ' · ' + b.attendance.present + ' of ' + b.attendance.total + ' present' : '') + '</span>' +
        (st.kind === 'lk' ? TA.chip('n sp', 'Locked', 'lock') : (st.editUntil ? '<span class="sp chip n">' + TA.icon('clock', 14) + ' Editable until ' + esc(TA.fmtUntil(st.editUntil)) + '</span>' : '')) + '</li>');
      else if (st.kind === 'overdue') rows.push('<li>' + TA.chip('r', 'Overdue', 'alert-triangle') + '<b>' + esc(b.label) + ' · ' + esc(b.className) + ' · ' + esc(b.subject) + '</b><span>Not marked yet · class ended at ' + esc(L.fmt12(b.end)) + '</span><span class="sp chip a"><span class="mt">Mark late</span></span></li>');
    });
    return '<section class="card" aria-labelledby="rec-h"><div class="ch"><span class="ti2">' + TA.icon('clipboard-check', 20) + '</span><div><h3 id="rec-h">Taken today</h3><p>Saved attendance stays editable until the edit window closes.</p></div></div>' +
      (rows.length ? '<ul class="rec" style="margin:0;padding:0">' + rows.join('') + '</ul>' : TA.empty('Nothing yet today', 'Saved and overdue classes will appear here.')) + '</section>';
  }

  // ── actions ──
  function ready(needTopic) {
    if (!TA.sel) { flash('Pick a class first.'); return false; }
    if (TA.sel.kind === 'later' || TA.sel.kind === 'sub') { flash('This class hasn’t started yet.'); return false; }
    return true;
  }
  function flash(msg) { S.toast = msg; render(); setTimeout(function () { if (S.toast === msg) { S.toast = ''; if (TA.current === 'start') render(); } }, 4000); }

  var handlers = {
    day: function (el) { S.day = el.getAttribute('data-d'); render(); },
    pick: function (el) { pick(el.getAttribute('data-d'), el.getAttribute('data-k')); render(); },
    manual: function () {
      S.manual = !S.manual;
      if (S.manual) { TA.sel = null; S.selKey = ''; evalManual().then(render); } else { TA.sel = null; autoPickNow(); }
      render();
    },
    mper: function (el) { var n = el.getAttribute('data-n'); S.m.per[n] = !S.m.per[n]; evalManual().then(render); render(); },
    mcls: function (el) { S.m.classId = el.value; var subs = subjectOptions(el.value); S.m.subjectId = subs.length === 1 ? subs[0].id : ''; evalManual().then(render); render(); },
    msub: function (el) { S.m.subjectId = el.value; evalManual().then(render); },
    mdate: function (el) { S.m.date = el.value; evalManual().then(render); },
    topic: function (el) { TA.topic = el.value; },
    notes: function (el) { TA.notes = el.value; },
    reload: function () { S.wake = null; S.wakeCode = ''; init(null); },
    boards: function () { if (typeof window.openTeacherBoardsModal === 'function') window.openTeacherBoardsModal(); },
    wakecode: function (el) { S.wakeCode = String(el.value || '').replace(/\D/g, '').slice(0, 6); },
    wakeup: function (el) {
      S.wake = { busy: true }; render();
      TA.busy(el, function () {
        return TA.post('/api/timetable/boards/wake-up', {}).then(function (d) {
          S.wake = { ok: true, message: d.message || ('Smart Board woken up' + (d.room && d.room.hallNo ? ' for Room ' + d.room.hallNo : '') + '.') };
        });
      }, function (e) {
        var ed = (e && e.data) || {};
        S.wake = {
          err: e.message || 'Could not wake up Smart Board.',
          code: ed.code || '',
          canPairByCode: !!ed.canPairByCode,
          roomId: ed.roomId || '',
          roomHallNo: ed.roomHallNo || ''
        };
      }).then(function () { render(); });
    },
    paircode: function (el) {
      var code = String(S.wakeCode || '').trim();
      if (!/^\d{6}$/.test(code)) {
        if (S.wake) { S.wake.err = 'Enter the 6-digit pairing code shown on the board.'; }
        render();
        return;
      }
      var curWake = S.wake || {};
      curWake.pairBusy = true;
      S.wake = curWake;
      render();
      TA.busy(el, function () {
        return TA.post('/api/timetable/boards/pair-by-code', {
          code: code,
          roomId: curWake.roomId || undefined
        }).then(function (d) {
          S.wakeCode = '';
          S.wake = { ok: true, message: d.message || 'Board paired and woken up for your room.' };
        });
      }, function (e) {
        var ed = (e && e.data) || {};
        S.wake = {
          err: e.message || 'Pairing failed.',
          code: ed.code || curWake.code || '',
          canPairByCode: curWake.canPairByCode !== false,
          roomId: curWake.roomId || '',
          roomHallNo: curWake.roomHallNo || ''
        };
      }).then(function () { render(); });
    },
    method: function (el) {
      var k = el.getAttribute('data-m');
      if (!ready()) return;
      if (S.manual && S.mMatch === false && matchMode() === 'block') { flash('Not allowed: this class isn’t in your timetable.'); return; }
      if (window.TeacherMaterials) window.TeacherMaterials.freeBoard(TA.sel.date, TA.sel.periodNumbers);
      if (k === 'rc') TA.rollcall.open();
      else if (k === 'qp') TA.quickpass.open();
      else if (k === 'sl') TA.scanlive.open();
      else if (k === 'rs') TA.repshare.open();
    }
  };

  TA.start = {
    open: function (target) { return init(target); },
    refresh: function () { if (S.loading) return; Promise.all([loadWeek(), TA.loadPolicy()]).then(render).catch(function () { render(); }); render(); },
    /** Let session views know about changes (e.g. after a save) */
    flash: flash
  };

  document.addEventListener('muster:fresh-data', function (e) {
    if (TA.current !== 'start' || S.loading) return;
    var ae = document.activeElement;
    if (ae && root && root.contains(ae) && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName)) return;
    var urls = (e && e.detail && Array.isArray(e.detail.urls)) ? e.detail.urls : [];
    if (urls.some(function (u) { return /^\/api\/(timetable\/my-schedule|settings\/teacher-portal)(\?|$)/.test(u); })) {
      if (typeof e.detail.claim === 'function') e.detail.claim();
      TA.start.refresh();
    }
  });
})();
