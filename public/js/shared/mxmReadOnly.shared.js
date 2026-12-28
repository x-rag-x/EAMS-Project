/* Read-Only Month / Week / Day Published Timetable Viewer (Student & Class Advisor) */
(function (global) {
  'use strict';

  var DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DEFAULT_TIMES = [
    ['08:30', '09:15'], ['09:15', '10:00'], ['10:00', '10:45'], ['11:00', '11:45'], ['11:45', '12:30'],
    ['12:30', '13:15'], ['14:00', '14:45'], ['14:45', '15:30'], ['15:45', '16:30']
  ];
  var PALETTE = [
    { t: '#efecfc', b: '#7c73d1', lt: '#e5e1fa' },
    { t: '#edf0f6', b: '#7a8ab0', lt: '#e2e7f1' },
    { t: '#e6f5f2', b: '#3fa79a', lt: '#d9eee9' },
    { t: '#fdedf2', b: '#d96b8f', lt: '#fae0e8' },
    { t: '#e8f3fc', b: '#5a99d6', lt: '#dcebf9' },
    { t: '#fcf2df', b: '#d6a449', lt: '#f8e9cb' },
    { t: '#e9f7ed', b: '#49a868', lt: '#dcf2e2' },
    { t: '#fdf0e6', b: '#df854b', lt: '#fae4d4' },
    { t: '#eaeeff', b: '#6978d8', lt: '#dfe5fc' },
    { t: '#e5f7fa', b: '#3ba3b8', lt: '#d6f0f5' },
    { t: '#f8ecfc', b: '#b862cc', lt: '#f2dff8' },
    { t: '#f1f8e4', b: '#7ea838', lt: '#e7f2d3' },
    { t: '#fdeaeb', b: '#d96a6a', lt: '#fadcdc' },
    { t: '#f7f3eb', b: '#b08b4f', lt: '#efe8da' }
  ];

  function esc(v) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(v);
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function todayYmd() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  function shiftMonth(ym, delta) {
    var p = String(ym || todayYmd().slice(0, 7)).split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1 + delta, 1));
    return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0');
  }

  function shiftDate(ymd, delta) {
    var p = String(ymd || todayYmd()).split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + delta));
    return dt.toISOString().slice(0, 10);
  }

  function formatMonthLabel(ym) {
    var p = String(ym || '').split('-').map(Number);
    return (MONTHS[(p[1] || 1) - 1] || '') + ' ' + (p[0] || '');
  }

  function formatPrettyDate(ymd) {
    if (!ymd) return '';
    var p = ymd.split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return DAY_SHORT[dt.getUTCDay()] + ' ' + p[2] + ' ' + (MONTHS[p[1] - 1] || '').slice(0, 3);
  }

  function formatFullDateTitle(ymd) {
    if (!ymd) return '';
    var p = ymd.split('-').map(Number);
    var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    var fullDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    return fullDays[dt.getUTCDay()] + ', ' + p[2] + ' ' + (MONTHS[p[1] - 1] || '');
  }

  function format12h(hhmm) {
    var m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return String(hhmm || '');
    var h = parseInt(m[1], 10);
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 || 12;
    return h12 + ':' + m[2] + ' ' + ap;
  }

  function baseKey(name) {
    return String(name || '').trim().toLowerCase()
      .replace(/\s*\(lab\)\s*$/i, '').replace(/\s+lab\s*$/i, '').replace(/-l$/i, '').trim();
  }

  async function apiGet(path) {
    var headers = { 'Accept': 'application/json' };
    try {
      var tok = (typeof global.getToken === 'function' ? global.getToken() : '')
        || sessionStorage.getItem('eams_token')
        || localStorage.getItem('eams_token')
        || localStorage.getItem('token')
        || sessionStorage.getItem('token');
      if (tok) headers['Authorization'] = 'Bearer ' + tok;
    } catch (_) {}
    var res = await fetch('/api' + path, { credentials: 'include', headers: headers });
    var json = await res.json().catch(function () { return {}; });
    if (!res.ok || json.ok === false) {
      throw new Error(json.error || json.message || ('Request failed (' + res.status + ')'));
    }
    return json.data || json;
  }

  function createInstance(container, opts) {
    var td = todayYmd();
    var state = {
      container: container,
      portal: (opts && opts.portal) || 'student',
      screen: (opts && opts.defaultScreen) || 'month',
      month: td.slice(0, 7),
      selectedDate: td,
      classId: (opts && opts.classId) || '',
      data: null,
      loading: false,
      error: ''
    };

    function notPublishedCard(label) {
      if (state.portal === 'student') {
        setTimeout(function () {
          var host = container.querySelector('[data-ro-weekly-fallback="1"]');
          if (!host || host.dataset.loaded) return;
          host.dataset.loaded = '1';
          apiGet('/student/timetable').then(function (tt) {
            var slots = Array.isArray(tt && tt.slots) ? tt.slots : (Array.isArray(tt && tt.weekSlots) ? tt.weekSlots : (Array.isArray(tt && tt.timetable) ? tt.timetable : []));
            if (!slots.length) return;
            var byDay = {};
            slots.forEach(function (s) {
              var dy = s.day || 'Other';
              if (!byDay[dy]) byDay[dy] = [];
              byDay[dy].push(s);
            });
            var html = '<div style="margin-top:12px;text-align:left;width:100%;max-width:720px;display:grid;gap:8px;">'
              + '<div style="font-size:12px;color:#475569;font-weight:700;">Showing your live weekly timetable (month view is not published yet):</div>';
            var WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
            var place = function (dy) { var i = WEEK.indexOf(dy); return i < 0 ? WEEK.length : i; };
            Object.keys(byDay).sort(function (a, b) { return place(a) - place(b); }).forEach(function (dy) {
              var row = byDay[dy].sort(function (a, b) { return Number(a.period || a.periodNumber || 0) - Number(b.period || b.periodNumber || 0); });
              html += '<div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:8px 12px;">'
                + '<div style="font-weight:700;font-size:12.5px;margin-bottom:4px;">' + esc(dy) + '</div>'
                + '<div style="display:flex;flex-wrap:wrap;gap:6px;">'
                + row.map(function (s) {
                  return '<span style="font-size:11.5px;background:#eef2ff;color:#3730a3;padding:2px 8px;border-radius:999px;">' + esc(formatPeriodRange(s, row)) + ' · ' + esc(s.subject || s.subjectName || '') + '</span>';
                }).join('')
                + '</div></div>';
            });
            html += '</div>';
            host.innerHTML = html;
          }).catch(function () {});
        }, 0);
        return '<div style="border:1.5px dashed #d3d0ee;border-radius:18px;padding:24px 20px;text-align:center;background:#faf9fe;display:flex;flex-direction:column;align-items:center;gap:8px;">'
          + '<b style="font-size:15px;color:var(--ink,#1d1b3a);">Published month not available for ' + esc(label) + '</b>'
          + '<div data-ro-weekly-fallback="1" style="width:100%;display:flex;justify-content:center;">'
          + '<p style="margin:0;max-width:440px;font-size:13px;color:var(--mut,#6b698a);line-height:1.5;">Loading your weekly timetable…</p>'
          + '</div></div>';
      }
      return '<div style="border:1.5px dashed #d3d0ee;border-radius:18px;padding:34px 22px;text-align:center;background:#faf9fe;display:flex;flex-direction:column;align-items:center;gap:8px;">'
        + '<b style="font-size:15.5px;color:var(--ink,#1d1b3a);">Timetable not published yet</b>'
        + '<p style="margin:0;max-width:440px;font-size:13px;color:var(--mut,#6b698a);line-height:1.5;">'
        + 'The timetable for <b>' + esc(label) + '</b> has not been published by the Timetable Coordinator yet.'
        + '</p></div>';
    }

    function renderToolbar(title, sub, rangeMode) {
      var classes = (state.data && state.data.classes) || [];
      var classSelect = classes.length > 1
        ? '<select class="btn sm lt" data-ro-class="1" style="height:34px;padding:0 10px;font-size:12.5px;" aria-label="Select class">'
          + classes.map(function (c) {
            return '<option value="' + esc(c._id) + '"' + (String(c._id) === String(state.classId || (state.data.classInfo && state.data.classInfo._id)) ? ' selected' : '') + '>' + esc(c.name) + '</option>';
          }).join('')
          + '</select>'
        : '';

      var shiftHtml = rangeMode === 'month'
        ? '<button type="button" class="ib" data-ro-shift-month="-1" aria-label="Previous month">&#8249;</button><button type="button" class="ib" data-ro-shift-month="1" aria-label="Next month">&#8250;</button><button type="button" class="btn sm lt" data-ro-today="1">Today</button>'
        : rangeMode === 'week'
          ? '<button type="button" class="ib" data-ro-shift-week="-7" aria-label="Previous week">&#8249;</button><button type="button" class="ib" data-ro-shift-week="7" aria-label="Next week">&#8250;</button><button type="button" class="btn sm lt" data-ro-today="1">Today</button>'
          : '<button type="button" class="ib" data-ro-shift-day="-1" aria-label="Previous day">&#8249;</button><button type="button" class="ib" data-ro-shift-day="1" aria-label="Next day">&#8250;</button><button type="button" class="btn sm lt" data-ro-today="1">Today</button>';

      return '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:18px;">'
        + '<div style="display:flex;align-items:center;gap:8px;flex:1;min-width:180px;flex-wrap:wrap;">'
        + '  <h2 style="margin:0;font-size:19px;font-weight:700;color:var(--ink,#1d1b3a);white-space:nowrap;">' + esc(title) + '</h2>'
        + (state.data && state.data.published ? '<span class="tag" style="background:#dcfce7;color:#166534;font-size:11px;">Published</span>' : '')
        + (sub ? '<span style="font-size:12px;color:var(--mut,#6b698a);white-space:nowrap;">' + esc(sub) + '</span>' : '')
        + '</div>'
        + classSelect
        + shiftHtml
        + '<div class="sg" style="width:200px;">'
        + '  <button type="button" class="' + (state.screen === 'month' ? 'on' : '') + '" data-ro-screen="month">Month</button>'
        + '  <button type="button" class="' + (state.screen === 'week' ? 'on' : '') + '" data-ro-screen="week">Week</button>'
        + '  <button type="button" class="' + (state.screen === 'day' ? 'on' : '') + '" data-ro-screen="day">Day</button>'
        + '</div>'
        + '</div>';
    }

    function formatPeriodRange(sl, allSlots) {
      var p = Number((sl && (sl.period || sl.periodNumber)) || 0);
      if (!p) return '';
      if (sl && sl.isSpanContinuation && sl.spanRootPeriod) {
        p = Number(sl.spanRootPeriod);
      }
      var endP = p + Math.max(1, Number((sl && sl.span) || 1)) - 1;
      if (Array.isArray(allSlots)) {
        for (var i = 0; i < allSlots.length; i++) {
          var cand = allSlots[i];
          if (cand && cand.isSpanContinuation && Number(cand.spanRootPeriod) === p) {
            var cp = Number(cand.period || cand.periodNumber || 0);
            if (cp > endP) endP = cp;
          }
        }
      }
      return endP > p ? ('P' + p + '–P' + endP) : ('P' + p);
    }

    function renderMonthView(d) {
      var monthLabel = formatMonthLabel(state.month);
      var clsName = d.classInfo ? d.classInfo.name : 'Class';
      var sub = state.portal === 'teacher' ? (clsName + (d.classInfo && d.classInfo.timingSetLabel ? ' · ' + d.classInfo.timingSetLabel : '')) : '';
      var header = renderToolbar(monthLabel, sub, 'month');

      if (!d.published) {
        return '<div class="mt"><section class="card" style="padding:20px 22px;">' + header + notPublishedCard(monthLabel) + '</section></div>';
      }

      var days = d.days || [];
      var firstDate = days[0] && days[0].date;
      var firstDow = firstDate ? new Date(firstDate + 'T00:00:00Z').getUTCDay() : 1;
      var leadCount = (firstDow + 6) % 7;
      var blanks = '';
      for (var i = 0; i < leadCount; i++) blanks += '<div></div>';

      var selDay = days.find(function (x) { return x.date === state.selectedDate; }) || days.find(function (x) { return x.date === d.today; }) || days[0];
      if (selDay) state.selectedDate = selDay.date;

      var calHtml = '<div class="mt-cal-grid">'
        + '<div class="mt-cal-wd">Mon</div><div class="mt-cal-wd">Tue</div><div class="mt-cal-wd">Wed</div><div class="mt-cal-wd">Thu</div><div class="mt-cal-wd">Fri</div><div class="mt-cal-wd wknd">Sat</div><div class="mt-cal-wd wknd">Sun</div>'
        + blanks
        + days.map(function (day, idx) {
          var cls = ['dy'];
          if (day.dayType === 'leave') cls.push('l');
          else if (day.dayType === 'exam') cls.push('x');
          else if (day.dayType === 'half') cls.push('h');
          if (day.editCount > 0) cls.push('ed');
          if (day.date === state.selectedDate) cls.push('sel');
          if (day.date === d.today) cls.push('td');
          var dayNum = Number(day.date.slice(8, 10));
          var lbl = day.dayType === 'leave' ? 'LEAVE' : (day.dayType === 'exam' ? 'EXAM' : (day.dayType === 'half' ? 'HALF DAY' : 'WORKING'));
          var dSub = day.dayType === 'leave' ? 'No timetable' : (day.dayType === 'exam' ? (day.examLabel || 'Exam') : (day.dayType === 'half' ? 'P1–P' + day.lunchAfter + ', to lunch' : day.activePeriods + ' periods'));
          return '<button type="button" class="' + cls.join(' ') + '" style="--i:' + idx + '" data-ro-select-day="' + esc(day.date) + '">'
            + '<span class="dn">' + dayNum + '</span>'
            + '<span class="dl">' + lbl + '</span>'
            + '<span style="font-size:11px;opacity:0.85">' + esc(dSub) + '</span>'
            + (day.notes && day.dayType !== 'leave' ? '<span style="font-size:10.5px;font-weight:600;margin-top:auto">' + esc(day.notes) + '</span>' : '')
            + '</button>';
        }).join('')
        + '</div>';

      var rawSelSlots = (selDay && selDay.slots) || [];
      var selSlots = rawSelSlots.filter(function (s) {
        return !s.isSpanContinuation && (s.now && s.now.subject || s.state === 'cancelled' || s.state === 'exam');
      });

      var sideHtml = '<aside class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:12px;">'
        + '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">'
        + '  <div><div style="font-size:10.5px;font-weight:700;letter-spacing:0.08em;color:var(--mut,#6b698a);">SELECTED DAY</div>'
        + '  <h3 style="margin:2px 0 0;font-size:20px;font-weight:700;">' + esc(selDay ? formatPrettyDate(selDay.date) : '') + '</h3></div>'
        + (selDay ? '<span class="tag lav">' + esc(selDay.dayType) + '</span>' : '')
        + '</div>'
        + '<div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto;">'
        + (selDay && selDay.dayType === 'leave'
          ? '<div class="cl l" style="min-height:84px;"><b>Leave</b><span>No timetable on this day</span></div>'
          : (selSlots.length ? selSlots.map(function (sl) {
            var isCan = sl.state === 'cancelled';
            var isEx = sl.state === 'exam';
            var bg = isCan ? 'background:repeating-linear-gradient(135deg,#fff0eb 0 6px,#fff 6px 12px);border:1.5px dashed #ff6b4a;'
              : isEx ? 'background:#1d1b3a;color:#fff;border:1px solid #1d1b3a;'
              : 'background:#f6f5fb;border:1px solid var(--line,#e4e3ee);';
            return '<div style="border-radius:14px;padding:10px 12px;display:flex;align-items:center;gap:10px;' + bg + '">'
              + '<span class="mono" style="font-size:11.5px;opacity:0.75;min-width:44px;white-space:nowrap;flex:none;">' + esc(formatPeriodRange(sl, rawSelSlots)) + '</span>'
              + '<div style="flex:1;min-width:0;"><b style="font-size:13px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc((sl.now && sl.now.subject) || (sl.base && sl.base.subject) || 'Slot') + '</b>'
              + '<div style="font-size:11.5px;opacity:0.8;">' + (isCan ? 'Cancelled' : esc(((sl.now && sl.now.teacher) || 'TBA') + ' · ' + ((sl.now && sl.now.hall) || 'TBA'))) + '</div></div>'
              + '</div>';
          }).join('') : '<div style="font-size:12.5px;color:var(--mut,#6b698a);padding:12px 0;">No periods scheduled on this day.</div>'))
        + '</div>'
        + (selDay ? '<button type="button" class="btn pri" data-ro-open-day="' + esc(selDay.date) + '">Open Day View</button>' : '')
        + '</aside>';

      return '<div class="mt"><div class="mt-month-layout" style="margin-top:0;"><section class="card" style="padding:20px 22px;display:flex;flex-direction:column;gap:14px;">'
        + header
        + '<div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;">'
        + '<span class="lk"><i style="background:#eeedf8;border:1px solid #d3d0ee"></i>Working</span>'
        + '<span class="lk"><i style="background:linear-gradient(180deg,#e4e2f5 52%,#fff 52%);border:1px solid #d3d0ee"></i>Half day</span>'
        + '<span class="lk"><i style="background:#1d1b3a"></i>Exam</span>'
        + '<span class="lk"><i style="background:repeating-linear-gradient(135deg,#f1f0f7 0 4px,#fbfbfe 4px 8px);border:1px solid #dedce9"></i>Leave</span>'
        + '</div>'
        + calHtml + '</section>' + sideHtml + '</div></div>';
    }

    function renderWeekView(d) {
      var days = d.days || [];
      var wDates = d.weekDates || [];
      var first = (days[0] && days[0].date) || wDates[0] || state.selectedDate;
      var last = (days[days.length - 1] && days[days.length - 1].date) || wDates[wDates.length - 1] || first;
      var rangeLabel = Number(first.slice(8, 10)) + ' – ' + Number(last.slice(8, 10)) + ' ' + formatMonthLabel(first.slice(0, 7));
      var clsName = d.classInfo ? d.classInfo.name : 'Class';
      var header = renderToolbar(clsName + ' · ' + rangeLabel, (d.classInfo && d.classInfo.timingSetLabel ? d.classInfo.timingSetLabel + ' · ' : '') + 'Read-only Weekly Matrix', 'week');

      if (!d.published) {
        return '<div class="mt"><section class="card" style="padding:20px 22px;">' + header + notPublishedCard(formatMonthLabel(first.slice(0, 7))) + '</section></div>';
      }

      var maxP = 9;
      function periodSE(pNum) {
        var tp = (d.timingSet && d.timingSet.periods || []).find(function (x) { return !x.isBreak && Number(x.periodNumber) === pNum; });
        if (tp) return [tp.start, tp.end];
        return DEFAULT_TIMES[pNum - 1] || ['', ''];
      }
      function toMin(hm) {
        var m = String(hm || '').match(/^(\d{1,2}):(\d{2})/);
        return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
      }

      var breakCols = [];
      var prevEnd = null;
      for (var p = 1; p <= maxP; p++) {
        var se = periodSE(p);
        var sMin = toMin(se[0]), eMin = toMin(se[1]);
        if (p > 1 && prevEnd !== null && sMin !== null && sMin > prevEnd) breakCols.push(p + 1);
        prevEnd = eMin;
      }

      var keys = [];
      var seen = {};
      days.forEach(function (day) {
        (day.slots || []).forEach(function (sl) {
          var k = baseKey((sl.now && sl.now.subject) || (sl.base && sl.base.subject));
          if (k && !seen[k]) { seen[k] = true; keys.push(k); }
        });
      });
      keys.sort();
      var colorMap = {};
      keys.forEach(function (k, idx) { colorMap[k] = idx; });

      var totalRows = days.length + 1;
      var breakHtml = breakCols.map(function (col) {
        return '<div class="mt-week-break" style="grid-column:' + col + ';grid-row:1/' + (totalRows + 1) + ';"></div>';
      }).join('');

      var pHeaders = '';
      for (var pIdx = 1; pIdx <= maxP; pIdx++) {
        var pse = periodSE(pIdx);
        pHeaders += '<div class="ph" style="grid-column:' + (pIdx + 1) + ';grid-row:1;"><b>Period ' + pIdx + '</b><span>' + esc(format12h(pse[0])) + ' – ' + esc(format12h(pse[1])) + '</span></div>';
      }

      var rowsHtml = days.map(function (day, dIdx) {
        var gridRow = dIdx + 2;
        var dayNum = Number(day.date.slice(8, 10));
        var dow = DAY_SHORT[new Date(day.date + 'T00:00:00Z').getUTCDay()];
        var pill = day.notPublished ? '<span class="tag peach">Not published</span>'
          : day.dayType === 'leave' ? '<span class="tag peach">Leave</span>'
          : day.dayType === 'exam' ? '<span class="tag dark">Exam</span>'
          : day.saturdayFollows ? '<span class="tag lav">Follows ' + esc(day.saturdayFollows.slice(0, 3)) + '</span>'
          : '<span class="tag lav">' + day.activePeriods + ' periods</span>';

        var dayHead = '<button type="button" class="dd" style="grid-column:1;grid-row:' + gridRow + ';" data-ro-open-day="' + esc(day.date) + '"><b>' + dayNum + ' ' + esc(dow) + '</b>' + pill + '</button>';

        if (day.notPublished) {
          return dayHead + '<div class="cl l" style="grid-column:2/' + (maxP + 2) + ';grid-row:' + gridRow + ';flex-direction:row;align-items:center;justify-content:center;gap:8px;"><b>Not published</b></div>';
        }
        if (day.dayType === 'leave') {
          return dayHead + '<div class="cl l" style="grid-column:2/' + (maxP + 2) + ';grid-row:' + gridRow + ';flex-direction:row;align-items:center;justify-content:center;gap:8px;"><b>Leave</b><span style="font-size:11.5px;">No timetable on this day</span></div>';
        }

        var cells = '';
        for (var p = 1; p <= maxP; p++) {
          var sl = (day.slots || []).find(function (s) { return Number(s.period) === p; });
          if (!sl || sl.isSpanContinuation) {
            if (!sl) cells += '<div class="cl f" style="grid-column:' + (p + 1) + ';grid-row:' + gridRow + ';justify-content:center;">&mdash;</div>';
            continue;
          }
          var span = Math.min(Math.max(1, Number(sl.span || 1)), maxP - p + 1);
          var sCol = p + 1, eCol = sCol + span;
          if (sl.state === 'exam') {
            cells += '<div class="cl x" style="grid-column:' + sCol + '/' + eCol + ';grid-row:' + gridRow + ';"><span style="font-size:9.5px;opacity:0.75;">EXAM</span><b>' + esc((sl.exam && sl.exam.title) || (sl.now && sl.now.subject) || 'Exam') + '</b></div>';
          } else if (sl.state === 'cancelled') {
            cells += '<div class="cl c" style="grid-column:' + sCol + '/' + eCol + ';grid-row:' + gridRow + ';"><b>' + esc((sl.now && sl.now.subject) || (sl.base && sl.base.subject) || '') + '</b><span style="font-size:10.5px;">Cancelled</span></div>';
          } else if (!sl.now || !sl.now.subject) {
            cells += '<div class="cl f" style="grid-column:' + sCol + '/' + eCol + ';grid-row:' + gridRow + ';justify-content:center;">&mdash;</div>';
          } else {
            var isLab = Boolean(sl.now.isLab || sl.kind === 'lab');
            var bk = baseKey(sl.now.subject);
            var pal = PALETTE[(colorMap[bk] || 0) % PALETTE.length];
            var bg = isLab ? pal.lt : pal.t;
            var tag = !isLab && span === 2 ? '<i>Double</i>' : (!isLab && span > 2 ? '<i>' + span + 'P</i>' : '');
            var subTag = sl.state === 'sub' ? '<span class="sb">SUB</span>' : '';
            cells += '<div class="cl t' + (isLab ? ' lab' : '') + '" style="grid-column:' + sCol + '/' + eCol + ';grid-row:' + gridRow + ';--t:' + bg + ';--b:' + pal.b + ';">'
              + '<div class="cd">' + esc(sl.now.subject) + subTag + '</div>'
              + '<div class="tc">' + esc(sl.now.teacher || '—') + '</div>'
              + '<div class="hl">' + esc(sl.now.hall || '—') + tag + '</div>'
              + '</div>';
          }
        }
        return dayHead + cells;
      }).join('');

      return '<div class="mt"><section class="card" style="padding:20px 22px;overflow-x:auto;">'
        + header
        + '<div class="mt-week-grid" style="--mxm-pcols:' + maxP + ';--mxm-days:' + Math.max(1, days.length) + ';">'
        + breakHtml + '<div class="mt-week-corner" style="grid-column:1;grid-row:1;"><b>Day /<br>Time</b></div>' + pHeaders + rowsHtml
        + '</div></section></div>';
    }

    function renderDayView(d) {
      var day = d.day || {};
      var dateStr = day.date || state.selectedDate;
      var clsName = d.classInfo ? d.classInfo.name : 'Class';
      var header = renderToolbar(formatFullDateTitle(dateStr), clsName + (d.classInfo && d.classInfo.timingSetLabel ? ' · ' + d.classInfo.timingSetLabel : '') + ' · Read-only', 'day');

      if (!d.published || day.notPublished) {
        return '<div class="mt"><section class="card" style="padding:22px 24px;">' + header + notPublishedCard(formatMonthLabel(dateStr.slice(0, 7))) + '</section></div>';
      }

      var lunchAfter = Number(day.lunchAfter || 5);
      var body = day.dayType === 'leave'
        ? '<div class="mt-day-slot" style="background:repeating-linear-gradient(135deg,#f1f0f7 0 8px,#fbfbfe 8px 16px)"><div><b>Leave day</b><div style="font-size:12.5px;color:var(--mut)">No timetable on this date</div></div></div>'
        : (day.slots || []).map(function (sl) {
          var tp = (day.timingSet && day.timingSet.periods || []).find(function (x) { return !x.isBreak && Number(x.periodNumber) === Number(sl.period); });
          var st = (tp && tp.start) || (DEFAULT_TIMES[sl.period - 1] && DEFAULT_TIMES[sl.period - 1][0]) || '';
          var en = (tp && tp.end) || (DEFAULT_TIMES[sl.period - 1] && DEFAULT_TIMES[sl.period - 1][1]) || '';
          var br = sl.period === lunchAfter + 1
            ? '<div style="display:flex;align-items:center;gap:10px;padding:4px 0;font-size:11px;font-weight:700;letter-spacing:0.06em;color:var(--mut)"><span style="width:78px;text-align:right">BREAK</span><span style="flex:1;height:1px;background:var(--line)"></span><span>Lunch break after P' + lunchAfter + '</span><span style="flex:1;height:1px;background:var(--line)"></span></div>'
            : '';
          var cls = 'mt-day-slot';
          if (sl.state === 'exam') cls += ' exam';
          else if (sl.state === 'cancelled') cls += ' cancelled';
          else if (['edited', 'sub', 'added'].indexOf(sl.state) !== -1) cls += ' edited';
          else if (!sl.now || !sl.now.subject) cls += ' free';

          return br + '<div class="mt-day-row"><div class="mt-day-time mono"><b style="color:var(--ink)">' + esc(st) + '</b><span>' + esc(en) + '</span></div>'
            + '<div class="' + cls + '"><div style="flex:1;min-width:0">'
            + '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">'
            + '<span class="mono" style="font-size:11.5px;opacity:0.7;white-space:nowrap;">' + esc(formatPeriodRange(sl, day.slots)) + '</span>'
            + '<b style="font-size:15px">' + esc((sl.now && sl.now.subject) || (sl.state === 'cancelled' && sl.base && sl.base.subject) || 'Free period') + '</b>'
            + (sl.state === 'sub' ? '<span class="tag dark">Substitute</span>' : '')
            + (sl.state === 'cancelled' ? '<span class="tag peach">Cancelled</span>' : '')
            + (sl.state === 'exam' ? '<span class="tag lav">Exam</span>' : '')
            + '</div>'
            + '<div style="font-size:12.5px;margin-top:3px;opacity:0.85">'
            + (sl.state === 'cancelled' ? 'Cancelled' : sl.state === 'sub' ? esc((sl.sub && sl.sub.toName) + ' for ' + (sl.sub && sl.sub.fromName) + ' · ' + ((sl.now && sl.now.hall) || 'TBA')) : (sl.now && sl.now.subject) ? esc((sl.now.teacher || 'TBA') + ' · ' + (sl.now.hall || 'TBA')) : 'Free period')
            + '</div></div></div></div>';
        }).join('');

      return '<div class="mt"><section class="card" style="padding:22px 24px;display:flex;flex-direction:column;gap:12px;">' + header + body + '</section></div>';
    }

    function bind() {
      var el = state.container;
      if (!el) return;
      el.querySelectorAll('[data-ro-screen]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.screen = b.dataset.roScreen;
          load();
        });
      });
      el.querySelectorAll('[data-ro-shift-month]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.month = shiftMonth(state.month, Number(b.dataset.roShiftMonth));
          load();
        });
      });
      el.querySelectorAll('[data-ro-shift-week]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.selectedDate = shiftDate(state.selectedDate, Number(b.dataset.roShiftWeek));
          state.month = state.selectedDate.slice(0, 7);
          load();
        });
      });
      el.querySelectorAll('[data-ro-shift-day]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.selectedDate = shiftDate(state.selectedDate, Number(b.dataset.roShiftDay));
          state.month = state.selectedDate.slice(0, 7);
          load();
        });
      });
      el.querySelectorAll('[data-ro-today]').forEach(function (b) {
        b.addEventListener('click', function () {
          var t = todayYmd();
          state.selectedDate = t;
          state.month = t.slice(0, 7);
          load();
        });
      });
      el.querySelectorAll('[data-ro-select-day]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.selectedDate = b.dataset.roSelectDay;
          render();
        });
      });
      el.querySelectorAll('[data-ro-open-day]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.selectedDate = b.dataset.roOpenDay;
          state.month = state.selectedDate.slice(0, 7);
          state.screen = 'day';
          load();
        });
      });
      var sel = el.querySelector('[data-ro-class]');
      if (sel) {
        sel.addEventListener('change', function () {
          state.classId = sel.value;
          load();
        });
      }
    }

    function renderSkeleton() {
      var header = '<div class="mt-ro-skel-hd">'
        + '<div class="mt-ro-skel-title"><span class="sk" style="width:170px;height:24px;"></span><span class="sk" style="width:74px;height:22px;border-radius:999px;"></span></div>'
        + '<div class="mt-ro-skel-tools"><span class="sk" style="width:34px;height:34px;border-radius:9px;"></span><span class="sk" style="width:34px;height:34px;border-radius:9px;"></span><span class="sk" style="width:62px;height:34px;border-radius:9px;"></span><span class="sk" style="width:196px;height:36px;border-radius:11px;"></span></div>'
        + '</div>';
      var body = '';
      if (state.screen === 'day') {
        var rows = '';
        for (var d = 0; d < 6; d++) {
          rows += '<div class="mt-ro-skel-day"><span class="sk" style="width:72px;height:40px;"></span><span class="sk" style="flex:1;height:56px;border-radius:12px;"></span></div>';
        }
        body = '<div class="mt-ro-skel-days">' + rows + '</div>';
      } else if (state.screen === 'week') {
        var wCells = '';
        for (var w = 0; w < 36; w++) wCells += '<span class="sk" style="height:58px;border-radius:10px;"></span>';
        body = '<div class="mt-ro-skel-week">' + wCells + '</div>';
      } else {
        var wkds = '';
        for (var k = 0; k < 7; k++) wkds += '<span class="sk" style="height:14px;width:44%;margin:0 auto;border-radius:6px;"></span>';
        var cells = '';
        for (var i = 0; i < 35; i++) cells += '<span class="sk mt-ro-skel-cell"></span>';
        body = '<div class="mt-ro-skel-wd">' + wkds + '</div><div class="mt-ro-skel-grid">' + cells + '</div>';
      }
      return '<div class="mt" aria-busy="true"><span class="sr-only">Loading published timetable…</span><section class="card mt-ro-skel-card">' + header + body + '</section></div>';
    }

    function render() {
      var el = state.container;
      if (!el) return;
      if (state.loading && !state.data) {
        el.innerHTML = renderSkeleton();
        return;
      }
      if (state.error && !state.data) {
        el.innerHTML = '<div class="card" style="padding:28px;text-align:center;color:#b91c1c;font-size:13px;">' + esc(state.error) + '</div>';
        return;
      }
      if (!state.data) return;
      if (state.screen === 'week') el.innerHTML = renderWeekView(state.data);
      else if (state.screen === 'day') el.innerHTML = renderDayView(state.data);
      else el.innerHTML = renderMonthView(state.data);
      bind();
    }

    async function load() {
      state.loading = true;
      state.error = '';
      render();
      try {
        var q = new URLSearchParams();
        if (state.classId) q.set('classId', state.classId);
        var endpoint = '/mxm/published/month';
        if (state.screen === 'month') {
          q.set('month', state.month);
          endpoint = '/mxm/published/month';
        } else if (state.screen === 'week') {
          q.set('date', state.selectedDate);
          endpoint = '/mxm/published/week';
        } else {
          q.set('date', state.selectedDate);
          endpoint = '/mxm/published/day';
        }
        state.data = await apiGet(endpoint + '?' + q.toString());
        if (state.data && state.data.classInfo && state.data.classInfo._id) {
          state.classId = String(state.data.classInfo._id);
        }
      } catch (err) {
        state.error = err.message || 'Unable to load published timetable';
      } finally {
        state.loading = false;
        render();
      }
    }

    load();
    return { reload: load, setScreen: function (s) { state.screen = s; load(); } };
  }

  global.MxmReadOnly = { mount: createInstance };
})(window);
