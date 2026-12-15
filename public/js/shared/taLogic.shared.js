/**
 * public/js/shared/taLogic.shared.js
 * Pure rules for the teacher "Take Attendance" tab, shared by the browser (window.TaLogic) and the tests (require).
 * No DOM, no network, no clock of its own: the server's clock is passed in, so "now / overdue / opens at" always
 * follow the institution's time and never the teacher's device.
 *
 * The server stays the security boundary (policy, lock window, backdate limit, entitlements are re-checked there);
 * these functions only decide what the page shows and which buttons are enabled.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TaLogic = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TRUST_LOW = 50;
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function toMin(hhmm) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
    return m ? (+m[1]) * 60 + (+m[2]) : NaN;
  }
  function fmt12(hhmm) {
    var t = toMin(hhmm); if (isNaN(t)) return '';
    var h = Math.floor(t / 60), m = t % 60, ap = h >= 12 ? 'PM' : 'AM';
    return ((h % 12) || 12) + ':' + ('0' + m).slice(-2) + ' ' + ap;
  }
  function ymdParts(ymd) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '')); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; }
  function dowOf(ymd) { var p = ymdParts(ymd); return p ? new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() : 0; }
  function addDays(ymd, n) {
    var p = ymdParts(ymd); var t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
    return t.getUTCFullYear() + '-' + ('0' + (t.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + t.getUTCDate()).slice(-2);
  }
  function dayDiff(a, b) { var pa = ymdParts(a), pb = ymdParts(b); return Math.round((Date.UTC(pa.y, pa.m - 1, pa.d) - Date.UTC(pb.y, pb.m - 1, pb.d)) / 86400000); }
  function dmy(ymd) { var p = ymdParts(ymd); return p ? p.d + ' ' + MONTHS[p.m - 1] : ''; }
  function longDate(ymd) { var p = ymdParts(ymd); return p ? DAYS[dowOf(ymd)] + ' ' + p.d + ' ' + MONTHS[p.m - 1] + ' ' + p.y : ''; }
  /** Monday..Saturday of the week that contains `today` (Sunday belongs to the week that just ended). */
  function weekDates(today) {
    var dow = dowOf(today); var mon = addDays(today, dow === 0 ? -6 : 1 - dow);
    var out = []; for (var i = 0; i < 6; i++) out.push(addDays(mon, i)); return out;
  }

  function periodLabel(nums) {
    var a = (nums || []).slice().sort(function (x, y) { return x - y; });
    if (!a.length) return 'Pick periods';
    return a.length === 1 ? 'P' + a[0] : 'P' + a[0] + '–P' + a[a.length - 1];
  }

  /**
   * Merge consecutive periods of the same class + subject into one block (e.g. P3–P4), keeping periodNumbers.
   * Span continuations are dropped (the root slot already lists all its periods). Free periods are not slots.
   */
  function mergeBlocks(slots) {
    var list = (slots || []).filter(function (s) { return s && !s.isSpanContinuation; }).map(function (s) {
      var nums = Array.isArray(s.periods) && s.periods.length ? s.periods.map(Number) : [Number(s.periodNumber)];
      return { slot: s, nums: nums, first: Math.min.apply(null, nums), last: Math.max.apply(null, nums) };
    }).sort(function (a, b) { return a.first - b.first; });
    var blocks = [];
    list.forEach(function (it) {
      var s = it.slot, prev = blocks[blocks.length - 1];
      var sameKey = prev && prev.classId === String(s.classId) && (prev.subjectId || prev.subject) === (s.subjectId || s.subjectName || s.subject) &&
        prev.status === s.status && prev.role === (s.role || 'owner') && it.first === prev.last + 1;
      if (sameKey) {
        prev.periodNumbers = prev.periodNumbers.concat(it.nums); prev.last = it.last; prev.end = s.end || prev.end; prev.slots.push(s);
        if (s.attendance && s.attendance.marked) prev.attendance = prev.attendance && prev.attendance.marked ? prev.attendance : s.attendance;
        return;
      }
      blocks.push({
        key: String(s.classId) + ':' + it.first, classId: String(s.classId), className: s.className || '', subject: s.subjectName || s.subject || '',
        subjectId: s.subjectId || '', periodNumbers: it.nums.slice(), first: it.first, last: it.last, start: s.start, end: s.end, status: s.status || 'scheduled',
        role: s.role || 'owner', substituteTeacher: s.substituteTeacher || '', originalTeacher: s.originalTeacher || '', note: s.note || '', isLab: !!s.isLab,
        room: s.room || '', roomId: s.roomId ? String(s.roomId) : '',
        attendance: s.attendance || { marked: false }, sessionId: s.sessionId || null, slots: [s]
      });
    });
    blocks.forEach(function (b) { b.label = periodLabel(b.periodNumbers); });
    return blocks;
  }

  /**
   * What the schedule row shows and whether it can be picked.
   * ctx: { today, nowMin, policy:{lockHours, backdateDays, editAllowed}, date }
   * kinds: ok (saved, editable) | lk (saved, locked) | miss (past, not marked) | overdue (today, class ended)
   *        now | later | sub (substitution not started) | cancelled | covered (someone else takes it) | old
   */
  function blockState(b, ctx) {
    var date = ctx.date, today = ctx.today, p = ctx.policy || {};
    var start = toMin(b.start), end = toMin(b.end);
    var isSubIn = b.role && b.role !== 'owner';
    var saved = b.attendance && b.attendance.marked;
    if (b.status === 'cancelled') return st('cancelled', 'Cancelled', false);
    if (b.status === 'substituted' && !isSubIn) return st('covered', 'Taken by ' + (b.substituteTeacher || 'a substitute'), false);
    if (saved) {
      var a = b.attendance, count = a.total ? 'Saved · ' + a.present + ' of ' + a.total + ' present' : 'Saved';
      var lockH = Number(p.lockHours), locked = p.editAllowed === false;
      var editUntil = null;
      if (a.markedAt && lockH > 0) { editUntil = new Date(a.markedAt).getTime() + lockH * 3600000; if (ctx.nowMs != null && ctx.nowMs >= editUntil) locked = true; }
      return locked ? st('lk', count.replace('Saved', 'Saved') + ' · locked', true, { editUntil: editUntil }) : st('ok', count, true, { editUntil: editUntil });
    }
    var diff = dayDiff(date, today);
    if (diff > 0) return st('later', 'Opens ' + DAYS[dowOf(date)] + ' at ' + fmt12(b.start), false);
    if (diff < 0) {
      var back = Number(p.backdateDays); if (isNaN(back)) back = 3;
      return -diff <= back ? st('miss', 'Not marked · mark late with roll call', true) : st('old', 'Not marked · past the late-marking limit', false);
    }
    if (ctx.nowMin < start) return isSubIn ? st('sub', 'Substitution for ' + (b.originalTeacher || 'another teacher') + ' · opens ' + fmt12(b.start), false) : st('later', 'Opens at ' + fmt12(b.start), false);
    if (ctx.nowMin >= end) return st('overdue', 'Overdue · not marked', true);
    return st('now', isSubIn ? 'Now · substitution' : 'Now · not marked', true);
    function st(kind, note, selectable, extra) { return Object.assign({ kind: kind, note: note, selectable: selectable }, extra || {}); }
  }

  /**
   * Method cards: enabled or off, with the reason and the call to action.
   * ctx: { kind, policy:{canMark, methods:{quickPass,scanLive,repShare}}, notInTimetable:'block'|'warn'|null }
   */
  function methodAvailability(ctx) {
    var p = ctx.policy || {}, m = p.methods || {}, kind = ctx.kind;
    var off = function (why) { return { ok: false, why: why }; };
    var rcCta = kind === 'ok' ? 'Edit saved attendance' : kind === 'lk' ? 'View (locked)' : (kind === 'miss' || kind === 'overdue') ? 'Mark late with roll call' : 'Start roll call';
    var out = { rc: { ok: true, cta: rcCta }, qp: { ok: true, cta: 'Open Quick Pass' }, sl: { ok: true, cta: 'Start Scan Live' }, rs: { ok: true, cta: 'Send to class reps' } };
    var live = { qp: m.quickPass !== false, sl: m.scanLive !== false, rs: m.repShare !== false };
    var why;
    if (p.canMark === false) why = 'Marking is locked by the administrator.';
    else if (ctx.notInTimetable === 'block') why = 'Not allowed: this class isn’t in your timetable.';
    else if (!kind) why = 'Pick a class to continue.';
    else if (kind === 'later' || kind === 'sub') why = 'This class hasn’t started yet.';
    else if (kind === 'cancelled') why = 'This period was cancelled.';
    else if (kind === 'covered') why = 'A substitute is taking this class.';
    else if (kind === 'old') why = 'Past the late-marking limit.';
    if (why) { ['rc', 'qp', 'sl', 'rs'].forEach(function (k) { out[k] = off(why); }); return out; }
    if (kind === 'ok' || kind === 'lk') {
      var w = kind === 'ok' ? 'Already saved. Edit it in roll call.' : 'Saved and locked. Ask your HoD to reopen it.';
      ['qp', 'sl', 'rs'].forEach(function (k) { out[k] = off(w); });
    } else if (kind === 'miss' || kind === 'overdue') {
      ['qp', 'sl', 'rs'].forEach(function (k) { out[k] = off('Live methods work only during the class.'); });
    }
    ['qp', 'sl', 'rs'].forEach(function (k) { if (out[k].ok && !live[k]) out[k] = off('Switched off by the administrator.'); });
    return out;
  }

  // ── Roll call ─────────────────────────────────────────────────────────────
  /**
   * @param roster [{ _id, trackId, registerNo|regNo, fullName|name, isRep }]
   * @param ctx { defaultStatus:'present'|'absent'|'unmarked', existing: Map|obj trackId->'present'|'absent',
   *              entitlements: obj trackId->{countsAs,reason,locked,label}, leaves: obj trackId->{label,self,leaveType},
   *              hasSaved: bool }
   * mark codes: p present · a absent · u unmarked · o on-duty (locked present)
   */
  function buildRows(roster, ctx) {
    var ent = ctx.entitlements || {}, lv = ctx.leaves || {}, ex = ctx.existing || {};
    var def = ctx.defaultStatus === 'unmarked' ? 'u' : ctx.defaultStatus === 'absent' ? 'a' : 'p';
    return (roster || []).map(function (s, i) {
      var id = s.trackId || String(s._id), reg = String(s.registerNo || s.regNo || ''), e = ent[id], l = lv[id];
      var mark, tag = '', tagCls = '', locked = false, warn = '';
      if (e && e.locked && e.reason === 'od') { mark = 'o'; locked = true; tag = 'On-duty'; tagCls = 'od'; }
      else if (e && e.locked) { mark = e.countsAs === 'present' ? 'p' : 'a'; locked = true; tag = 'Leave · ' + (e.label || 'approved'); tagCls = 'lv'; }
      else if (l) { tag = l.self ? 'Self-absent' : 'Leave' + (l.label ? ' · ' + l.label : ''); tagCls = l.self ? 'sa' : 'lv'; warn = l.self ? (s.fullName || s.name || 'This student') + ' marked themselves absent. Marked present anyway.' : (s.fullName || s.name || 'This student') + ' has approved leave. Marked present anyway.'; }
      else if (s.isRep) { tag = 'Class rep'; tagCls = 'rp'; }
      if (!locked) {
        if (ex[id]) mark = ex[id] === 'present' ? 'p' : 'a';
        else mark = l ? 'a' : def;
      }
      return { i: i, id: id, sid: String(s._id || id), name: s.fullName || s.name || '', reg: reg, no: reg.slice(-3), head: reg.slice(0, -3), mark: mark, tag: tag, tagCls: tagCls, locked: locked, warn: warn, flagged: !!(l || (e && e.locked)) };
    });
  }

  function counts(rows) {
    var c = { p: 0, a: 0, u: 0, o: 0, total: rows.length };
    rows.forEach(function (r) { c[r.mark] = (c[r.mark] || 0) + 1; });
    c.present = c.p + c.o; c.absent = c.a;
    return c;
  }

  /** Flip one row present <-> absent. Locked rows (on-duty / locked leave) and a read-only sheet do not change. */
  function toggleRow(rows, i, to, readOnly) {
    var r = rows[i];
    if (!r) return { rows: rows, changed: false, msg: '' };
    if (readOnly) return { rows: rows, changed: false, msg: '' };
    if (r.locked) return { rows: rows, changed: false, msg: r.name + (r.mark === 'o' ? ' is on approved on-duty and stays present.' : ' has approved leave locked by the server.') };
    var next = to || (r.mark === 'p' ? 'a' : 'p');
    if (next === r.mark) return { rows: rows, changed: false, msg: '' };
    var out = rows.slice(); out[i] = Object.assign({}, r, { mark: next });
    return { rows: out, changed: true, msg: next === 'p' && r.warn ? r.warn : '' };
  }
  function markAll(rows, to, readOnly) {
    if (readOnly) return { rows: rows, changed: false };
    return { rows: rows.map(function (r) { return r.locked ? r : Object.assign({}, r, { mark: to }); }), changed: true };
  }

  function filterRows(rows, q, f) {
    var s = String(q || '').trim().toLowerCase();
    return rows.filter(function (r) {
      if (f === 'absent' && r.mark !== 'a') return false;
      if (f === 'unmarked' && r.mark !== 'u') return false;
      if (f === 'flag' && !r.flagged) return false;
      return !s || r.name.toLowerCase().indexOf(s) >= 0 || r.reg.indexOf(s) >= 0;
    });
  }

  /** Save is blocked while any student is unmarked, the topic is missing (when required) or the sheet is read-only. */
  function saveState(rows, topic, o) {
    o = o || {}; var c = counts(rows);
    if (o.readOnly) return { canSave: false, reason: 'This attendance is locked.' };
    if (c.u > 0) return { canSave: false, reason: 'Mark every student before saving.', unmarked: c.u };
    if (o.topicRequired !== false && !String(topic || '').trim()) return { canSave: false, reason: 'Add the topic covered to save.' };
    return { canSave: true, reason: 'Nothing is recorded until you save.' };
  }

  /** Records for POST /api/attendance. On-duty rows are sent present; the server re-applies its own entitlements. */
  function toRecords(rows) {
    return rows.filter(function (r) { return r.mark !== 'u'; }).map(function (r) {
      return { studentTrackId: r.id, studentId: r.sid || r.id, status: (r.mark === 'p' || r.mark === 'o') ? 'present' : 'absent' };
    });
  }

  // ── Trust / codes / windows ───────────────────────────────────────────────
  function trustOf(rec) {
    var s = rec && rec.security ? rec.security : (rec || {});
    var v = s.combinedScoreAtMark != null ? s.combinedScoreAtMark : s.trustScoreAtMark;
    return v == null || isNaN(Number(v)) ? null : Math.round(Number(v));
  }
  function isLowTrust(score) { return score != null && score < TRUST_LOW; }
  function group4(code) { var c = String(code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase(); return [c.slice(0, 4), c.slice(4, 8), c.slice(8, 12)]; }
  function ringPct(remainingSec, totalSec) { return totalSec > 0 ? Math.max(0, Math.min(100, Math.round(remainingSec / totalSec * 100))) : 0; }
  function etaText(rotationCount, rotationTimeSec) {
    var total = (Number(rotationCount) || 0) * (Number(rotationTimeSec) || 0);
    var min = Math.max(1, Math.round(total / 60));
    return min + ' min · ' + rotationCount + ' rotation' + (rotationCount === 1 ? '' : 's');
  }

  return {
    TRUST_LOW: TRUST_LOW, toMin: toMin, fmt12: fmt12, addDays: addDays, dayDiff: dayDiff, dowOf: dowOf, dmy: dmy, longDate: longDate, weekDates: weekDates, periodLabel: periodLabel,
    mergeBlocks: mergeBlocks, blockState: blockState, methodAvailability: methodAvailability,
    buildRows: buildRows, counts: counts, toggleRow: toggleRow, markAll: markAll, filterRows: filterRows, saveState: saveState, toRecords: toRecords,
    trustOf: trustOf, isLowTrust: isLowTrust, group4: group4, ringPct: ringPct, etaText: etaText
  };
}));
