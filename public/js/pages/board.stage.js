/**
 * public/js/pages/board.stage.js
 * What the classroom board shows: the class, live attendance or the cast material in the main area, and the day in
 * the side rail. board.page.js feeds it frames and calls tick() every second.
 */
(function (global) {
  'use strict';

  const Day = global.BoardDay;
  const T = global.TaLogic;
  const esc = global.escapeHtml;
  const $ = (id) => document.getElementById(id);
  const IST_MS = 5.5 * 3600 * 1000;

  let ctx = null;
  let blocks = [];
  let session = null;
  let marks = [];
  let marked = 0;
  let students = 0;
  let qrWindow = null;
  let lastMoment = '';
  let nowMs = Date.now();
  let showNames = true;
  let onMoment = () => {};
  let onSessionOver = () => {};

  const setText = (id, text) => {
    const node = $(id);
    if (node && node.textContent !== text) node.textContent = text;
  };
  const show = (id, visible) => { const node = $(id); if (node) node.hidden = !visible; };

  /** The clock of the college, whatever time zone the board is set to. */
  const ist = (ms) => new Date(ms + IST_MS);
  const minutesOf = (ms) => (ist(ms).getTime() % 86400000) / 60000;
  const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
  const clock12 = (min) => T.fmt12(hhmm(min));
  const inWords = (min) => {
    const m = Math.max(1, Math.ceil(min));
    if (m < 60) return `${m} min`;
    return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
  };

  // ── Main area: the class, or why there is none ──
  function stageText(now) {
    const { block, next } = now;
    const slot = block && block.slot;
    const nextLine = next ? [next.slot.subjectName, next.slot.className].join(' · ') : '';
    switch (now.state) {
      case 'class': {
        const lab = slot.type && !/theory/i.test(slot.type) ? `${slot.type} · ` : '';
        return {
          when: `${lab}${block.label} · ${clock12(block.start)} – ${clock12(block.end)}`,
          title: slot.subjectName || 'Class',
          who: slot.teacherName || '',
          note: slot.originalTeacherName ? `In place of ${slot.originalTeacherName}` : ''
        };
      }
      case 'break':
        return { when: block ? `${clock12(block.start)} – ${clock12(block.end)}` : '', title: (block && block.label) || 'Break', who: nextLine };
      case 'pre':
        return { when: '', title: next ? `First class at ${clock12(next.start)}` : 'No classes here today', who: nextLine };
      case 'ended':
        return { when: '', title: 'Classes are over for today', who: '' };
      case 'holiday': {
        const reason = ((ctx && ctx.schedule) || []).map(p => p.holidayReason).find(Boolean);
        return { when: '', title: 'Holiday', who: reason || 'No classes today' };
      }
      default:
        return {
          when: block ? `${block.label} · ${clock12(block.start)} – ${clock12(block.end)}` : '',
          title: 'Room free',
          who: next ? `Next at ${clock12(next.start)}: ${nextLine}` : 'No more classes here today',
          note: block && block.cancelled ? [block.cancelled.subjectName, 'for', block.cancelled.className, 'is cancelled'].join(' ') : ''
        };
    }
  }

  function renderStage(now) {
    const text = stageText(now);
    const shell = $('kioskShell');
    shell.dataset.state = now.state;
    setText('stWhen', text.when);
    setText('stTitle', text.title);
    setText('stWho', text.who);
    setText('stNote', text.note || '');
    show('stNote', Boolean(text.note));
    $('stTitle').dataset.size = text.title.length <= 18 ? 'l' : (text.title.length <= 38 ? 'm' : 's');

    const room = (ctx && ctx.room) || {};
    if (room.hallNo || room.name) {
      setText('roomName', room.hallNo || room.name);
      $('roomName').title = [room.name, room.buildingName].filter(Boolean).join(' · ');
    }
    const cls = (now.state === 'class' && now.block.slot.className) || (ctx && ctx.linkedClass && ctx.linkedClass.name) || '';
    setText('boardClassName', cls);
    show('boardClassName', Boolean(cls));
    renderRail(now);
  }

  /** The parts that move every second. */
  function renderProgress(now, min) {
    const { block, next } = now;
    let left = '';
    let soon = '';
    let part = 0;
    if (now.state === 'class') {
      left = `${inWords(block.end - min)} left`;
      part = (min - block.start) / (block.end - block.start);
      if (block.end - min <= 5) {
        const after = Day.nextOfClass(ctx, block);
        if (after) soon = ['Next:', after.subjectName, after.room && `in ${after.room}`, `at ${T.fmt12(after.start)}`].filter(Boolean).join(' ');
      }
    } else if (next && now.state !== 'holiday' && next.start - min <= 90) {
      left = `Starts in ${inWords(next.start - min)}`;
    }
    setText('stLeft', left);
    setText('stSoon', soon);
    $('stageFill').style.transform = `scaleX(${Math.min(1, Math.max(0, part)).toFixed(4)})`;
  }

  // ── Side rail: what comes next, and the day of this room ──
  function renderRail(now) {
    const roomName = (ctx && ctx.room && (ctx.room.hallNo || ctx.room.name)) || '';
    const after = now.state === 'class' ? Day.nextOfClass(ctx, now.block) : null;
    const next = after
      ? { head: ['Next for', now.block.slot.className].join(' '), subject: after.subjectName, time: T.fmt12(after.start), room: after.room }
      : now.next && { head: 'Next in this room', subject: now.next.slot.subjectName, time: clock12(now.next.start), room: now.next.slot.className };
    show('railNext', Boolean(next));
    if (next) {
      setText('railNextHead', next.head);
      setText('railNextSubject', next.subject);
      setText('railNextMeta', [next.time, next.room].filter(Boolean).join(' · '));
      $('railNext').classList.toggle('is-moving', Boolean(after && after.room && after.room !== roomName));
    }

    const min = minutesOf(nowMs);
    $('dayList').innerHTML = blocks.map(b => {
      const when = min >= b.end ? 'past' : (min >= b.start ? 'now' : 'later');
      const time = clock12(b.start).replace(/ [AP]M$/, '');
      const what = b.isBreak ? b.label : (b.slot ? b.slot.subjectName : (b.cancelled ? [b.cancelled.subjectName, '(cancelled)'].join(' ') : 'Free'));
      return `<li class="day-row${b.slot ? '' : ' is-empty'}" data-when="${when}"${when === 'now' ? ' aria-current="time"' : ''}>` +
        `<span class="day-time">${esc(time)}</span><span class="day-what"><b>${esc(what)}</b>${b.slot ? `<small>${esc(b.slot.className)}</small>` : ''}</span></li>`;
    }).join('') || '<li class="day-none">No timetable for this room today</li>';
  }

  // ── Live attendance: fills the main area, or sits in the rail while something is cast ──
  function setSession(next) {
    session = next || null;
    qrWindow = null;
    marks = (session && session.recentMarks) || [];
    marked = Number((session && session.totalMarked) || marks.length);
    students = Number((session && session.totalStudents) || 0);
    if (session) {
      const isQr = session.type === 'scanlive';
      show('attCode', !isQr);
      show('attQr', isQr);
      setText('attHow', isQr ? 'Scan this code to mark your attendance' : 'Enter this code in Muster to mark your attendance');
      if (!isQr) {
        const groups = String(session.currentCode || '').trim().match(/.{1,4}/g) || [];
        $('attCode').innerHTML = groups.map(g => `<span>${esc(g)}</span>`).join('');
      }
    }
    renderMarks();
    layout();
    tickSession();
  }

  function renderMarks(isNew) {
    setText('attMarked', String(marked));
    setText('attTotal', students ? `of ${students} marked` : 'marked');
    $('attFill').style.transform = `scaleX(${students ? Math.min(1, marked / students) : 0})`;
    show('attTrack', students > 0);
    show('attNames', showNames);
    $('attNames').innerHTML = !showNames ? '' : marks.slice(0, 40)
      .map((m, i) => `<li${isNew && i === 0 ? ' class="is-new"' : ''}>${esc(m.studentName || 'Student')}</li>`).join('');
  }

  function addMark(mark) {
    if (!session) return;
    marks = [mark, ...marks].slice(0, 60);
    marked = Number(mark.totalMarked || marked + 1);
    if (mark.totalStudents) students = Number(mark.totalStudents);
    renderMarks(true);
  }

  function tickSession() {
    if (!session) return;
    const isQr = session.type === 'scanlive';
    const over = () => { setSession(null); onSessionOver(); };
    if (isQr) {
      const end = session.rotationsEndAt ? new Date(session.rotationsEndAt).getTime() : 0;
      if (end && nowMs >= end) return over();
      const windows = session.windows || [];
      const win = windows.find(w => nowMs >= w.startsAtMs && nowMs < w.endsAtMs) || windows[windows.length - 1];
      if (!win) return;
      if (qrWindow !== win.windowIndex) {
        qrWindow = win.windowIndex;
        if (win.qrDataUrl) $('attQr').src = win.qrDataUrl;
      }
      const isLast = win === windows[windows.length - 1] || (end && win.endsAtMs >= end);
      setText('attTimer', timerText(isLast, (isLast && end ? Math.min(end, win.endsAtMs) : win.endsAtMs) - nowMs));
      return;
    }
    const end = session.expiresAt ? new Date(session.expiresAt).getTime() : 0;
    const isLast = (session.currentRotation || 1) >= (session.rotationCount || 1);
    if (end && nowMs >= end && isLast) return over();
    setText('attTimer', end ? timerText(isLast, end - nowMs) : '');
  }

  function timerText(isLast, ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const left = s >= 90 ? `${Math.ceil(s / 60)} min` : `${s} s`;
    return isLast ? `Closes in ${left}` : `New code in ${left}`;
  }

  // ── Which part is where ──
  function layout() {
    const casting = Boolean(global.BoardCast && global.BoardCast.getState());
    const shell = $('kioskShell');
    shell.dataset.cast = casting ? 'on' : 'off';
    shell.dataset.att = session ? 'on' : 'off';
    const panel = $('attPanel');
    const home = casting ? $('rail') : $('stage');
    if (panel.parentNode !== home) home.appendChild(panel);
    panel.hidden = !session;
  }

  const momentOf = (now) => `${now.state}:${now.block ? now.block.start : ''}`;

  function moveTo(now) {
    const isChange = Boolean(lastMoment) && momentOf(now) !== lastMoment;
    lastMoment = momentOf(now);
    renderStage(now);
    if (isChange) onMoment(now);
  }

  /** Called every second with the server's time. */
  function tick(ms) {
    nowMs = ms;
    const min = minutesOf(ms);
    if (ctx) {
      const now = Day.at(ctx, blocks, min);
      if (momentOf(now) !== lastMoment) moveTo(now);
      renderProgress(now, min);
    }
    tickSession();
    if (global.BoardCast) global.BoardCast.tick(ms);
  }

  function setContext(next) {
    ctx = next;
    blocks = Day.blocksOf(ctx);
    const now = Day.at(ctx, blocks, minutesOf(nowMs));
    renderProgress(now, minutesOf(nowMs));
    setSession(ctx.session || null);
    moveTo(now);
  }

  global.BoardStage = {
    setContext, setSession, addMark, tick, layout, ist, clock12, minutesOf,
    now: () => (ctx ? Day.at(ctx, blocks, minutesOf(nowMs)) : null),
    setShowNames(value) { if (showNames !== value) { showNames = value; renderMarks(); } },
    isBusy: () => Boolean(session || (global.BoardCast && global.BoardCast.getState())),
    on(handlers) { onMoment = handlers.moment || onMoment; onSessionOver = handlers.sessionOver || onSessionOver; }
  };
})(window);
