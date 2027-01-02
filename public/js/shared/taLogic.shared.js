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

  function normText(v) { return String(v || '').trim().toLowerCase(); }
  function isCombinedSlot(s) {
    return !!(s && (
      s.isCombined ||
      s.type === 'Combined' ||
      s.kind === 'combined' ||
      (Array.isArray(s.combinedWith) && s.combinedWith.length > 0) ||
      (Array.isArray(s.combinedClassIds) && s.combinedClassIds.length > 0) ||
      s.combinedGroupId ||
      s.combinedSessionId
    ));
  }
  function combinedSig(s) {
    if (!isCombinedSlot(s)) return '';
    if (s.combinedGroupId) return 'g:' + String(s.combinedGroupId);
    if (s.combinedSessionId) return 's:' + String(s.combinedSessionId);
    var peers = (Array.isArray(s.combinedClassIds) && s.combinedClassIds.length ? s.combinedClassIds : (s.combinedWith || []))
      .map(normText).filter(Boolean);
    var own = [normText(s.classId), normText(s.className)].filter(Boolean);
    return 'c:' + own.concat(peers).sort().join('|');
  }
  function blockLinksTo(a, b) {
    var bIds = [normText(b.classId), normText(b.classTrackId)].filter(Boolean);
    var bName = normText(b.className);
    var aPeerIds = (a.combinedClassIds || []).map(normText);
    var aPeerNames = (a.combinedWith || []).map(normText);
    if (bIds.some(function (id) { return aPeerIds.indexOf(id) >= 0 || aPeerNames.indexOf(id) >= 0; })) return true;
    if (bName && aPeerNames.indexOf(bName) >= 0) return true;
    return false;
  }
  function canMergeCombined(a, b) {
    if (!a || !b || !a.isCombined || !b.isCombined) return false;
    if (a.classId === b.classId) return false;
    if (a.first !== b.first || a.last !== b.last) return false;
    if (a.status !== b.status || a.role !== b.role) return false;
    if (a.combinedGroupId && b.combinedGroupId) return a.combinedGroupId === b.combinedGroupId;
    if (a.combinedGroupId || b.combinedGroupId) return false;
    if (a.combinedSessionId && b.combinedSessionId) return a.combinedSessionId === b.combinedSessionId;
    if (a.combinedSessionId || b.combinedSessionId) return false;
    var subA = normText(a.subjectId || a.subject), subB = normText(b.subjectId || b.subject);
    var subNameA = normText(a.subject), subNameB = normText(b.subject);
    var sameSub = (subA && subB && subA === subB) || (subNameA && subNameB && subNameA === subNameB);
    if (!sameSub) return false;
    if (a.primaryClassId && b.primaryClassId && String(a.primaryClassId) === String(b.primaryClassId)) return true;
    return blockLinksTo(a, b) || blockLinksTo(b, a);
  }
  function mergeCombinedGroups(blocks) {
    var n = blocks.length;
    if (n < 2) return blocks;
    var used = {};
    var out = [];
    for (var i = 0; i < n; i++) {
      if (used[i]) continue;
      if (!blocks[i].isCombined) { used[i] = true; out.push(blocks[i]); continue; }
      var group = [blocks[i]];
      var queue = [blocks[i]];
      used[i] = true;
      while (queue.length) {
        var cur = queue.shift();
        for (var j = 0; j < n; j++) {
          if (used[j] || !blocks[j].isCombined) continue;
          if (group.some(function (g) { return g.classId === blocks[j].classId; })) continue;
          if (canMergeCombined(cur, blocks[j])) {
            used[j] = true;
            group.push(blocks[j]);
            queue.push(blocks[j]);
          }
        }
      }
      if (group.length === 1) { out.push(group[0]); continue; }
      var priId = (group.find(function (g) { return g.primaryClassId; }) || {}).primaryClassId || '';
      var priName = normText((group.find(function (g) { return g.primaryClassName; }) || {}).primaryClassName || '');
      group.sort(function (x, y) {
        var xPri = (priId && String(x.classId) === String(priId)) || (priName && normText(x.className) === priName) ? 0 : 1;
        var yPri = (priId && String(y.classId) === String(priId)) || (priName && normText(y.className) === priName) ? 0 : 1;
        if (xPri !== yPri) return xPri - yPri;
        return String(x.className || '').localeCompare(String(y.className || ''), undefined, { numeric: true });
      });
      var p = group[0];
      var combinedClasses = group.map(function (b) {
        return {
          classId: b.classId,
          classTrackId: b.classTrackId || '',
          className: b.className || '',
          subjectId: b.subjectId || '',
          subjectName: b.subject || '',
          periodNumbers: b.periodNumbers.slice(),
          start: b.start,
          end: b.end,
          room: b.room || '',
          roomId: b.roomId || '',
          role: b.role || 'owner',
          status: b.status || 'scheduled',
          attendance: b.attendance || { marked: false },
          sessionId: b.sessionId || null,
          slots: b.slots.slice()
        };
      });
      var markedList = group.filter(function (b) { return b.attendance && b.attendance.marked; });
      var allMarked = markedList.length === group.length;
      var partial = markedList.length > 0 && !allMarked;
      var presentSum = markedList.reduce(function (s, b) { return s + (Number(b.attendance.present) || 0); }, 0);
      var totalSum = markedList.reduce(function (s, b) { return s + (Number(b.attendance.total) || 0); }, 0);
      var markedTimes = markedList.map(function (b) { return b.attendance.markedAt ? new Date(b.attendance.markedAt).getTime() : NaN; }).filter(function (t) { return !isNaN(t); });
      var methods = [];
      markedList.forEach(function (b) {
        var m = b.attendance && b.attendance.method;
        if (m && methods.indexOf(m) < 0) methods.push(m);
      });
      var roomSrc = group.find(function (b) { return b.room; }) || p;
      var roomIdSrc = group.find(function (b) { return b.roomId; }) || p;
      out.push({
        key: 'comb:' + group.map(function (b) { return b.classId; }).sort().join('+') + ':' + p.first,
        classId: p.classId,
        classTrackId: p.classTrackId || '',
        classIds: group.map(function (b) { return b.classId; }),
        className: group.map(function (b) { return b.className; }).filter(Boolean).join(' + '),
        subject: p.subject,
        subjectId: p.subjectId,
        periodNumbers: p.periodNumbers.slice(),
        first: p.first,
        last: p.last,
        start: p.start,
        end: p.end,
        status: p.status,
        role: p.role,
        substituteTeacher: p.substituteTeacher || '',
        originalTeacher: p.originalTeacher || '',
        note: p.note || '',
        isLab: group.some(function (b) { return b.isLab; }),
        isCombined: true,
        combinedClasses: combinedClasses,
        combinedGroupId: p.combinedGroupId || '',
        combinedSessionId: p.combinedSessionId || '',
        combinedWith: group.slice(1).map(function (b) { return b.className; }).filter(Boolean),
        combinedClassIds: group.slice(1).map(function (b) { return b.classId; }),
        room: roomSrc.room || '',
        roomId: roomIdSrc.roomId || '',
        attendance: {
          marked: allMarked,
          partial: partial,
          savedCount: markedList.length,
          classCount: group.length,
          present: presentSum,
          total: totalSum,
          markedAt: markedTimes.length ? new Date(Math.min.apply(null, markedTimes)).toISOString() : null,
          method: methods.join(' / ')
        },
        sessionId: p.sessionId || null,
        slots: group.reduce(function (acc, b) { return acc.concat(b.slots); }, []),
        label: periodLabel(p.periodNumbers)
      });
    }
    out.sort(function (a, b) {
      if (a.first !== b.first) return a.first - b.first;
      return String(a.className || '').localeCompare(String(b.className || ''), undefined, { numeric: true });
    });
    return out;
  }

  /**
   * Merge consecutive periods of the same class + subject into one block (e.g. P3–P4), keeping periodNumbers.
   * Span continuations are dropped (the root slot already lists all its periods). Free periods are not slots.
   * Pass { mergeCombined: true } to also merge partner classes of the same combined session into one block.
   */
  function mergeBlocks(slots, opts) {
    var wantCombined = !!(opts && opts.mergeCombined);
    var list = (slots || []).filter(function (s) { return s && !s.isSpanContinuation; }).map(function (s) {
      var nums = Array.isArray(s.periods) && s.periods.length ? s.periods.map(Number) : [Number(s.periodNumber)];
      return { slot: s, nums: nums, first: Math.min.apply(null, nums), last: Math.max.apply(null, nums) };
    }).sort(function (a, b) {
      var ca = String(a.slot.classId || ''), cb = String(b.slot.classId || '');
      if (wantCombined && ca !== cb) return ca.localeCompare(cb);
      return a.first - b.first;
    });
    var blocks = [];
    list.forEach(function (it) {
      var s = it.slot, prev = blocks[blocks.length - 1];
      var sig = combinedSig(s);
      var sameKey = prev && prev.classId === String(s.classId) && (prev.subjectId || prev.subject) === (s.subjectId || s.subjectName || s.subject) &&
        prev.status === s.status && prev.role === (s.role || 'owner') && it.first === prev.last + 1 &&
        (!wantCombined || prev._combSig === sig);
      if (sameKey) {
        prev.periodNumbers = prev.periodNumbers.concat(it.nums); prev.last = it.last; prev.end = s.end || prev.end; prev.slots.push(s);
        if (s.attendance && s.attendance.marked) prev.attendance = prev.attendance && prev.attendance.marked ? prev.attendance : s.attendance;
        return;
      }
      blocks.push({
        key: String(s.classId) + ':' + it.first, classId: String(s.classId), classTrackId: s.classTrackId || '', className: s.className || '', subject: s.subjectName || s.subject || '',
        subjectId: s.subjectId || '', periodNumbers: it.nums.slice(), first: it.first, last: it.last, start: s.start, end: s.end, status: s.status || 'scheduled',
        role: s.role || 'owner', substituteTeacher: s.substituteTeacher || '', originalTeacher: s.originalTeacher || '', note: s.note || '', isLab: !!s.isLab,
        isCombined: isCombinedSlot(s),
        combinedWith: Array.isArray(s.combinedWith) ? s.combinedWith.slice() : [],
        combinedClassIds: Array.isArray(s.combinedClassIds) ? s.combinedClassIds.map(String) : [],
        combinedGroupId: s.combinedGroupId ? String(s.combinedGroupId) : '',
        combinedSessionId: s.combinedSessionId ? String(s.combinedSessionId) : '',
        primaryClassId: s.primaryClassId ? String(s.primaryClassId) : '',
        primaryClassName: s.primaryClassName || '',
        _combSig: sig,
        room: s.room || '', roomId: s.roomId ? String(s.roomId) : '',
        attendance: s.attendance || { marked: false }, sessionId: s.sessionId || null, slots: [s]
      });
    });
    blocks.forEach(function (b) { b.label = periodLabel(b.periodNumbers); delete b._combSig; });
    if (wantCombined) return mergeCombinedGroups(blocks);
    blocks.sort(function (a, b) { return a.first - b.first; });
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
      if (b.isCombined && Array.isArray(b.combinedClasses) && b.combinedClasses.length > 1 && lockH > 0) {
        var allLocked = true;
        b.combinedClasses.forEach(function (cc) {
          var ca = cc.attendance || {};
          if (!ca.markedAt) { allLocked = false; return; }
          var u = new Date(ca.markedAt).getTime() + lockH * 3600000;
          if (editUntil == null || u < editUntil) editUntil = u;
          if (ctx.nowMs == null || ctx.nowMs < u) allLocked = false;
        });
        if (allLocked) locked = true;
      } else if (a.markedAt && lockH > 0) {
        editUntil = new Date(a.markedAt).getTime() + lockH * 3600000;
        if (ctx.nowMs != null && ctx.nowMs >= editUntil) locked = true;
      }
      return locked ? st('lk', count + ' · locked', true, { editUntil: editUntil }) : st('ok', count, true, { editUntil: editUntil });
    }
    var partialNote = (b.isCombined && b.attendance && b.attendance.partial)
      ? ' · ' + b.attendance.savedCount + ' of ' + b.attendance.classCount + ' saved'
      : '';
    var diff = dayDiff(date, today);
    if (diff > 0) return st('later', 'Opens ' + DAYS[dowOf(date)] + ' at ' + fmt12(b.start), false);
    if (diff < 0) {
      var back = Number(p.backdateDays); if (isNaN(back)) back = 3;
      return -diff <= back ? st('miss', 'Not marked · mark late with roll call' + partialNote, true) : st('old', 'Not marked · past the late-marking limit' + partialNote, false);
    }
    if (ctx.nowMin < start) return isSubIn ? st('sub', 'Substitution for ' + (b.originalTeacher || 'another teacher') + ' · opens ' + fmt12(b.start), false) : st('later', 'Opens at ' + fmt12(b.start), false);
    if (ctx.nowMin >= end) return st('overdue', (partialNote ? 'Partially saved' + partialNote : 'Overdue · not marked'), true);
    return st('now', (isSubIn ? 'Now · substitution' : (partialNote ? 'Now' : 'Now · not marked')) + partialNote, true);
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
      else if (e && e.pending && !e.locked && e.reason === 'od') { mark = 'a'; locked = false; tag = 'OD, event'; tagCls = 'od'; }
      else if (e && e.locked) { mark = e.countsAs === 'present' ? 'p' : 'a'; locked = true; tag = 'Leave · ' + (e.label || 'approved'); tagCls = 'lv'; }
      else if (l) { tag = l.self ? 'Self-absent' : 'Leave' + (l.label ? ' · ' + l.label : ''); tagCls = l.self ? 'sa' : 'lv'; warn = l.self ? (s.fullName || s.name || 'This student') + ' marked themselves absent. Marked present anyway.' : (s.fullName || s.name || 'This student') + ' has approved leave. Marked present anyway.'; }
      else if (s.isRep) { tag = 'Class rep'; tagCls = 'rp'; }
      if (!tag && ctx.notes && ctx.notes[id]) { tag = ctx.notes[id]; tagCls = 'sa'; } // e.g. a check-in that arrived late
      if (!locked) {
        if (ex[id]) mark = ex[id] === 'present' ? 'p' : 'a';
        else mark = l ? 'a' : def;
      }
      return {
        i: i,
        id: id,
        sid: String(s._id || id),
        classId: s._classId ? String(s._classId) : (s.classId ? String(s.classId) : ''),
        className: s._className || s.className || '',
        name: s.fullName || s.name || '',
        reg: reg,
        no: reg.slice(-3),
        head: reg.slice(0, -3),
        mark: mark,
        tag: tag,
        tagCls: tagCls,
        locked: locked,
        warn: warn,
        flagged: !!(l || (e && e.locked) || (ctx.notes && ctx.notes[id]))
      };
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

  function filterRows(rows, q, f, classId) {
    var s = String(q || '').trim().toLowerCase();
    var wantClass = classId && classId !== 'all' ? String(classId) : '';
    return rows.filter(function (r) {
      if (wantClass && String(r.classId || '') !== wantClass) return false;
      if (f === 'absent' && r.mark !== 'a') return false;
      if (f === 'unmarked' && r.mark !== 'u') return false;
      if (f === 'flag' && !r.flagged) return false;
      return !s || r.name.toLowerCase().indexOf(s) >= 0 || r.reg.indexOf(s) >= 0;
    });
  }

  function splitRowsByClass(rows) {
    var out = {};
    (rows || []).forEach(function (r) {
      var k = String(r.classId || '');
      if (!out[k]) out[k] = [];
      out[k].push(r);
    });
    return out;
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
    buildRows: buildRows, counts: counts, toggleRow: toggleRow, markAll: markAll, filterRows: filterRows, splitRowsByClass: splitRowsByClass, saveState: saveState, toRecords: toRecords,
    trustOf: trustOf, isLowTrust: isLowTrust, group4: group4, ringPct: ringPct, etaText: etaText
  };
}));
