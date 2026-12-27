/**
 * public/js/core/notifications.page.js
 * The Notifications page (list on the left, reading pane on the right) and the bell, shared by every portal.
 * It reads only /api/inbox (the signed-in user's own rows) and writes every value with textContent.
 *
 *   MusterNotifications.mount({ el, portal })   build the page inside `el`
 *   MusterNotifications.unmount()               stop it and clear what it holds
 *   MusterNotifications.openNext(id)            the next mount opens this notice
 *   MusterNotifications.watchBell({ badgeId })  keep a portal's bell count current
 *
 * A page without its own Notifications screen only needs <a data-muster-bell>: the link finds the reader's portal.
 * A portal marks its own bell with data-ntf-bell: while the page is open the bell is green and leads back.
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var PAGE = 50;
  var MAX = 200; // the most rows one request may ask for
  var FILTER_DELAY = 300;
  var OWN_TITLE = ['controller', 'student', 'timetable']; // these portals already show the page title in their top bar

  var CATS = [
    { id: 'leave', label: 'Leave and OD', icon: 'send' },
    { id: 'att', label: 'Attendance', icon: 'check-circle' },
    { id: 'tt', label: 'Timetable', icon: 'calendar' },
    { id: 'sub', label: 'Substitutions', icon: 'repeat' },
    { id: 'ann', label: 'Announcements', icon: 'info' },
    { id: 'grv', label: 'Grievances', icon: 'ticket' },
    { id: 'acc', label: 'Access', icon: 'key' },
    { id: 'sec', label: 'Security', icon: 'lock' },
    { id: 'bulk', label: 'Bulk uploads', icon: 'upload' },
    { id: 'sys', label: 'System', icon: 'settings' }
  ];
  var STUDENT_CATS = ['leave', 'att', 'tt', 'ann', 'sec'];
  var ANN_TYPES = [
    { type: 'ann.emergency', label: 'Emergency', bcType: 'alert', emergency: true },
    { type: 'ann.alert', label: 'Alert', bcType: 'alert', emergency: false },
    { type: 'ann.circular', label: 'Circular', bcType: 'circular', emergency: false },
    { type: 'ann.announcement', label: 'Announcement', bcType: 'announcement', emergency: false },
    { type: 'ann.reminder', label: 'Reminder', bcType: 'reminder', emergency: false },
    { type: 'ann.update', label: 'Update', bcType: 'update', emergency: false }
  ];
  var ROLE_NAMES = { sudo: 'Sudo Admin', prin: 'Principal', adm: 'Admin', hod: 'HOD', tt: 'Timetable coordinator', fac: 'Faculty', stu: 'Student' };
  var WHY = {
    own_request: 'It is about your own request.',
    class_advisor: 'You are the class advisor of {className}.',
    hod_of: 'You are the HOD of {dept}.',
    coordinator_of: 'You are the timetable coordinator of {dept}.',
    teaches_class: 'You teach {className}.',
    free_slot: 'You teach {className} and are free at that time.',
    grievance_filer: 'You filed this grievance. Only you and the people handling it get its updates.',
    grievance_handler: 'You handle grievances for {dept}.',
    broadcast: 'It was sent to a group you belong to.',
    emergency: 'It is an emergency notice, sent to everyone it concerns.',
    low_attendance: 'Your attendance is below the limit.',
    falling_attendance: 'Your attendance fell and is close to the limit or below it.',
    approver: 'This request needs your decision.',
    approver_sla: 'This request has been waiting for your decision.',
    own_access: 'It changes your own access.',
    security: 'It is about your own account. These notices cannot be turned off.',
    sudo_admin: 'You are a Sudo Admin.',
    chosen: 'It was addressed to you.'
  };
  var ACTIONS = {
    approve: { label: 'Approve', done: 'You approved this' },
    decline: { label: 'Decline', done: 'You declined this', ask: 'Reason for declining', send: 'Decline' },
    accept: { label: 'Accept', done: 'You accepted this' },
    confirm: { label: 'Confirm it’s fixed', done: 'You confirmed it’s fixed' },
    cancel: { label: 'Cancel the swap', done: 'You cancelled this swap', ask: 'Reason for cancelling', send: 'Cancel the swap' },
    reopen: { label: 'It’s not fixed', done: 'You said it’s not fixed', ask: 'What is still wrong?', send: 'Send' }
  };
  var RESULT_TEXT = { stale: 'Already handled elsewhere', settled: 'Already handled elsewhere', resolved: 'No longer a problem', pending: 'Being processed' };
  var ROLE_KEYS_IN_TEXT = {
    principal: 'Principal', hod: 'Head of Department', secondaryHod: 'Secondary HOD', superAdmin: 'Super Administrator',
    ttCoordinator: 'Timetable Coordinator', secondaryTtCoordinator: 'Secondary TT Coordinator', placementCoordinator: 'Placement Coordinator',
    classAdvisor: 'Class Advisor', secondaryClassAdvisor: 'Secondary Class Advisor', warden: 'Hostel Warden', sudoAdmin: 'Sudo Administrator'
  };
  var EMPTY = {
    action: ['Nothing needs your answer', 'Requests that wait for you appear here.'],
    unread: ['You’re all caught up', 'New notices appear here.'],
    all: ['No notices yet', 'Notices addressed to you appear here.'],
    circulars: ['No circulars yet', 'Official circulars stay here permanently.']
  };

  var state = null;
  var next = null; // the notice the next mount opens
  var ui = null; // the page's fixed parts; only their contents are redrawn
  var bell = { timer: null, socket: null, badgeId: null, home: null, retry: 1000 };

  // ── helpers ──
  function token() {
    return typeof global.getToken === 'function' ? global.getToken() : (global.sessionStorage.getItem('eams_token') || '');
  }
  function call(method, path, body) {
    return (global.confirmFetch || global.fetch)('/api/inbox' + path, {
      method: method,
      cache: 'no-store',
      headers: { 'Authorization': 'Bearer ' + token(), 'Content-Type': 'application/json', 'X-Background-Request': method === 'GET' ? 'true' : 'false' },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || data.error) {
          var err = new Error(data.error || 'Request failed');
          err.status = res.status;
          err.code = data.code;
          throw err;
        }
        return data;
      });
    });
  }
  function h(tag, attrs) {
    var el = doc.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value === null || value === undefined || value === false) return;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key.indexOf('on') === 0) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : value);
    });
    for (var i = 2; i < arguments.length; i++) {
      [].concat(arguments[i]).forEach(function (child) {
        if (child === null || child === undefined || child === false) return;
        el.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
      });
    }
    return el;
  }
  function icon(name, size) { return h('re-icon', { icon: name, size: String(size || 16), 'aria-hidden': 'true' }); }
  function button(cls, label, onclick, iconName, attrs) {
    return h('button', Object.assign({ type: 'button', class: cls, onclick: onclick }, attrs), iconName ? icon(iconName, 15) : null, label);
  }
  function say(text, kind) {
    if (typeof global.dbToast === 'function') global.dbToast(text, kind || 'info');
  }
  function daysAgo(iso) {
    var start = function (d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    return Math.round((start(new Date()) - start(new Date(iso))) / 86400000);
  }
  function timeOf(iso) { return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); }
  function shortTime(iso) {
    return daysAgo(iso) <= 0 ? timeOf(iso) : new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }
  function longTime(iso) {
    var days = daysAgo(iso);
    var day = days <= 0 ? 'Today' : days === 1 ? 'Yesterday'
      : new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    return day + ', ' + timeOf(iso);
  }
  function dayName(iso) {
    var days = daysAgo(iso);
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'Earlier this week' : 'Older';
  }
  function category(id) { return CATS.filter(function (c) { return c.id === id; })[0] || { id: id, label: 'Notice', icon: 'bell' }; }
  function whyText(reason) {
    var text = WHY[reason && reason.code] || WHY.chosen;
    return text.replace(/\{(\w+)\}/g, function (_, key) {
      return (reason.params && reason.params[key]) || (key === 'dept' ? 'your department' : 'your class');
    });
  }
  function bodyText(text) {
    return String(text || '').replace(/\b(appointed as|appointment as)\s+([a-zA-Z]+)\b/g, function (_, prefix, key) {
      return prefix + ' ' + (ROLE_KEYS_IN_TEXT[key] || key);
    });
  }
  function idsOf(item) { return item.rows.map(function (r) { return r.id; }); }
  function isUnread(item) { return item.rows.some(function (r) { return r.state === 'unread'; }); }

  /**
   * One list entry per notice. Repeats of the same notice (same type and title) share an entry, newest first.
   * A request that waits for an answer always stands alone, and so does every announcement: their texts differ.
   */
  function groupRows(rows) {
    var items = [];
    var byKey = {};
    rows.forEach(function (row) {
      var alone = row.actions.length || row.category === 'ann' || !row.type;
      var key = alone ? row.id : row.type + '|' + row.title;
      if (byKey[key]) { byKey[key].rows.push(row); return; }
      byKey[key] = { key: key, rows: [row] };
      items.push(byKey[key]);
    });
    return items;
  }

  // ── data ──
  function query(page, limit) {
    var s = state;
    var parts = s.filter.split(':'); // "ann" or "ann:ann.alert"
    return '?tab=' + s.tab + '&page=' + page + '&limit=' + limit +
      (parts[0] ? '&cat=' + parts[0] : '') + (parts[1] ? '&noticeType=' + encodeURIComponent(parts[1]) : '') +
      (s.q ? '&q=' + encodeURIComponent(s.q) : '');
  }
  function setSummary(data) {
    state.summary = data;
    setBadge(data.unread);
  }
  function refreshSummary() {
    var s = state;
    return call('GET', '/summary').then(function (out) {
      if (state !== s) return;
      setSummary(out.data);
      drawHead();
    }).catch(function () {});
  }
  /** quiet: keep the current list on screen while the new one loads. */
  function load(quiet) {
    var s = state;
    var seq = ++s.seq;
    s.error = false;
    if (!quiet) { s.loading = true; s.rows = []; s.total = 0; }
    drawHead();
    drawList();
    var ask = s.tab === 'circulars'
      ? call('GET', '/circulars?limit=100')
      : call('GET', query(1, Math.min(MAX, Math.max(PAGE, Math.ceil(s.rows.length / PAGE) * PAGE))));
    return Promise.all([ask, call('GET', '/summary')]).then(function (out) {
      if (state !== s || seq !== s.seq) return;
      s.rows = out[0].data || [];
      s.total = (out[0].meta && out[0].meta.total) || s.rows.length;
      s.fresh = 0;
      setSummary(out[1].data);
    }).catch(function () {
      if (state === s && seq === s.seq) s.error = true;
    }).then(function () {
      if (state !== s || seq !== s.seq) return;
      s.loading = false;
      if (s.wanted) openWanted();
      drawHead();
      drawList();
      drawPane();
    });
  }
  function loadOlder() {
    var s = state;
    var seq = s.seq;
    s.more = true;
    drawList();
    call('GET', query(Math.floor(s.rows.length / PAGE) + 1, PAGE)).then(function (out) {
      if (state !== s || seq !== s.seq) return;
      var have = {};
      s.rows.forEach(function (r) { have[r.id] = true; });
      s.rows = s.rows.concat((out.data || []).filter(function (r) { return !have[r.id]; }));
      s.total = out.meta.total;
    }).catch(function () { say('Could not load older notices. Try again.', 'error'); }).then(function () {
      if (state !== s) return;
      s.more = false;
      drawList();
    });
  }
  /** The first screen is the first tab that has something in it. */
  function start() {
    var s = state;
    call('GET', '/summary').then(function (out) {
      if (state !== s) return;
      if (!s.wanted) s.tab = out.data.needsYou ? 'action' : out.data.unread ? 'unread' : 'all';
      return load();
    }).catch(function () {
      if (state !== s) return;
      s.loading = false;
      s.error = true;
      drawList();
    });
  }
  function openWanted() {
    var id = state.wanted;
    state.wanted = null;
    var item = groupRows(state.rows).filter(function (it) { return idsOf(it).indexOf(id) !== -1; })[0];
    if (item) select(item);
  }

  // ── what the reader does ──
  function goTab(tab) {
    state.tab = tab;
    state.current = null;
    state.settings = false;
    load();
    drawPane();
  }
  function select(item) {
    var s = state;
    s.current = item;
    s.asking = null;
    s.archived = false;
    var unread = item.circular ? [] : item.rows.filter(function (r) { return r.state === 'unread'; });
    if (unread.length) {
      unread.forEach(function (r) { r.state = 'read'; });
      if (s.summary) setSummary(Object.assign({}, s.summary, { unread: Math.max(0, s.summary.unread - unread.length) }));
      // The entry stays where it is: on the Unread tab it leaves at the next refresh, not under the reader's hand.
      call('POST', '/read', { ids: unread.slice(0, MAX).map(function (r) { return r.id; }) }).then(refreshSummary).catch(function () {
        unread.forEach(function (r) { r.state = 'unread'; });
        say('Could not mark that as read.', 'error');
        if (state === s) { drawList(); refreshSummary(); }
      });
    }
    drawHead();
    drawList();
    drawPane();
    ui.paneBody.scrollTop = 0;
  }
  function act(row, action, note) {
    var s = state;
    s.busy = true;
    drawPane();
    call('POST', '/' + row.id + '/act', note ? { action: action, note: note } : { action: action }).then(function (out) {
      row.actionDone = { action: action, at: new Date().toISOString(), result: out.data.result };
      say(ACTIONS[action].done, 'success');
    }).catch(function (err) {
      if (err.code === 'STALE' || err.code === 'ALREADY_DONE') row.actionDone = { action: action, at: new Date().toISOString(), result: 'stale' };
      say(err.status && err.status < 500 ? err.message : 'That did not go through. Try again.', 'error');
    }).then(function () {
      if (state !== s) return;
      if (row.actionDone) { row.actions = []; s.asking = null; }
      s.busy = false;
      drawPane();
      load(true);
    });
  }
  function openRecord(row) {
    call('GET', '/' + row.id + '/open').then(function (out) {
      var target = out.data.path;
      var safe = global.MusterRoute && typeof global.MusterRoute.safeReturn === 'function' ? global.MusterRoute.safeReturn(target) : null;
      if (safe && safe !== '#') global.location.assign(safe);
    }).catch(function (err) {
      say(err.status === 404 ? 'That record is no longer there, or you can no longer open it.' : 'Could not open it. Try again.', 'error');
    });
  }
  function move(item, to) {
    var s = state;
    call('POST', '/move', { ids: idsOf(item).slice(0, MAX), to: to }).then(function () {
      if (state !== s) return;
      item.rows.forEach(function (r) { r.state = to === 'unread' ? 'unread' : to === 'archive' ? 'archived' : 'read'; });
      s.archived = to === 'archive';
      if (to === 'unread') s.current = null;
      drawPane();
      load(true);
    }).catch(function () { say('Could not do that. Try again.', 'error'); });
  }
  function readAll() {
    var s = state;
    var cat = s.filter.split(':')[0];
    call('POST', '/read', cat ? { cat: cat } : {}).then(function () {
      if (state === s) load(true);
    }).catch(function () { say('Could not mark them as read. Try again.', 'error'); });
  }
  function savePrefs(patch) {
    var s = state;
    call('PUT', '/prefs', patch).then(function (out) {
      if (state !== s) return;
      s.prefs = out.data;
      say('Saved', 'success');
      drawSettings();
    }).catch(function () { say('Could not save that. Try again.', 'error'); if (state === s) drawSettings(); });
  }
  function toggleSettings() {
    var s = state;
    s.settings = !s.settings;
    drawHead();
    if (!s.settings) { fit(); return; }
    drawSettings();
    call('GET', '/prefs').then(function (out) {
      if (state !== s) return;
      s.prefs = out.data;
      drawSettings();
    }).catch(function () {
      if (state !== s || s.prefs) return;
      ui.settings.replaceChildren(message('Could not load your settings', 'Check your connection and try again.', button('nt-btn', 'Try again', function () { s.settings = false; toggleSettings(); })));
    });
  }

  // ── drawing ──
  function message(title, text, extra, iconName) {
    return h('div', { class: 'nt-empty' }, iconName ? h('span', { class: 'nt-eic' }, icon(iconName, 24)) : null, h('b', { text: title }), h('span', { text: text }), extra);
  }

  function drawHead() {
    var s = state;
    var sum = s.summary || { unread: 0, needsYou: 0 };
    var counts = { action: sum.needsYou, unread: sum.unread };
    ui.tabs.forEach(function (t) {
      t.el.setAttribute('aria-pressed', String(!s.settings && s.tab === t.id));
      t.count.textContent = counts[t.id] ? String(counts[t.id]) : '';
      t.count.hidden = !counts[t.id];
    });
    ui.leave.hidden = s.settings; // the Settings button is the way back there
    ui.readAll.disabled = !sum.unread;
    ui.readAll.hidden = s.settings || s.tab === 'circulars';
    ui.settingsBtn.replaceChildren(icon(s.settings ? 'arrow-left' : 'settings', 15), s.settings ? 'Back to notices' : 'Settings');
    ui.tabs.forEach(function (t) { t.el.hidden = s.settings; });
    ui.card.hidden = s.settings;
    ui.settings.hidden = !s.settings;
    ui.tools.hidden = s.tab === 'circulars';
    ui.fresh.hidden = !s.fresh;
    ui.freshText.textContent = s.fresh + ' new notice' + (s.fresh === 1 ? '' : 's');
    drawFilter(sum.byCategory || {});
  }

  function drawFilter(counts) {
    var chosen = state.filter;
    var options = [['', 'All categories']];
    CATS.forEach(function (c) {
      if (!counts[c.id] && chosen.split(':')[0] !== c.id) return;
      options.push([c.id, c.label + (counts[c.id] ? ' (' + counts[c.id] + ')' : '')]);
      if (c.id === 'ann') ANN_TYPES.forEach(function (a) { options.push(['ann:' + a.type, '\u2003' + a.label]); });
    });
    var signature = JSON.stringify(options);
    if (ui.filter.dataset.options !== signature) {
      ui.filter.dataset.options = signature;
      ui.filter.replaceChildren.apply(ui.filter, options.map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
    }
    ui.filter.value = chosen;
  }

  function entry(item) {
    var s = state;
    var row = item.rows[0];
    var unread = !item.circular && isUnread(item);
    var on = Boolean(s.current && s.current.key === item.key);
    var cat = category(row.category);
    var asks = row.asks && state.tab !== 'action'; // on Needs you every row asks
    return h('li', {}, h('button', { type: 'button', class: 'nt-item' + (unread ? ' unread' : '') + (on ? ' on' : ''), 'data-key': item.key, 'aria-current': on ? 'true' : null, onclick: function () { select(item); } },
      h('span', { class: 'nt-ic' }, icon(item.circular ? 'bookmark' : cat.icon, 16)),
      h('span', { class: 'nt-mid' },
        h('span', { class: 'nt-line' },
          h('b', { class: 'nt-title', text: row.title }),
          item.rows.length > 1 ? h('span', { class: 'nt-n', text: String(item.rows.length), title: item.rows.length + ' notices' }) : null),
        row.body ? h('span', { class: 'nt-prev', text: bodyText(row.body) }) : null,
        row.priority === 'Urgent' || asks ? h('span', { class: 'nt-tags' },
          row.priority === 'Urgent' ? h('span', { class: 'nt-tag u', text: 'Urgent' }) : null,
          asks ? h('span', { class: 'nt-tag a', text: 'Needs you' }) : null) : null),
      h('span', { class: 'nt-when' }, shortTime(row.createdAt), unread ? h('span', { class: 'nt-dot' }, h('span', { class: 'nt-sr', text: 'Unread' })) : null)));
  }

  function items() {
    if (state.tab !== 'circulars') return groupRows(state.rows);
    return state.rows.map(function (c) {
      // A circular is one text: its first line is the title, unless that line is a whole paragraph.
      var text = String(c.message || '').trim();
      var first = text.split('\n')[0].trim();
      var isTitle = first.length <= 120;
      return { key: c.id, circular: c, rows: [{
        id: c.id, title: isTitle ? first : first.slice(0, 117) + '…', body: isTitle ? text.slice(first.length).trim() : text, category: 'ann', type: 'ann.circular',
        actions: [], priority: 'Normal', createdAt: c.dispatchedAt, actor: { name: c.senderName, roleKey: '' }
      }] };
    });
  }

  function drawList() {
    var s = state;
    var focused = ui.list.contains(doc.activeElement) && doc.activeElement.getAttribute('data-key');
    var top = ui.list.scrollTop;
    ui.list.setAttribute('aria-busy', String(s.loading));
    if (s.loading) {
      ui.list.replaceChildren.apply(ui.list, [1, 2, 3, 4, 5, 6].map(function () { return h('div', { class: 'nt-skel' }, h('i'), h('span', {}, h('i'), h('i'))); }));
      return;
    }
    if (s.error) {
      ui.list.replaceChildren(message('Could not load your notices', 'Check your connection and try again.', button('nt-btn', 'Try again', function () { load(); })));
      return;
    }
    var list = items();
    if (!list.length) {
      var filtered = s.tab !== 'circulars' && (s.q || s.filter);
      ui.list.replaceChildren(filtered
        ? message('Nothing matches', 'Try another word or category.', button('nt-btn', 'Clear search', clearFilters))
        : message(EMPTY[s.tab][0], EMPTY[s.tab][1], null, 'check'));
      return;
    }
    var out = [];
    var day = null;
    var ul = null;
    list.forEach(function (item) {
      var name = dayName(item.rows[0].createdAt);
      if (name !== day) {
        day = name;
        ul = h('ul', {});
        out.push(h('h2', { class: 'nt-day', text: name }), ul);
      }
      ul.appendChild(entry(item));
    });
    if (s.tab !== 'circulars' && s.rows.length < s.total) {
      out.push(button('nt-btn nt-older', s.more ? 'Loading…' : 'Show older', loadOlder, null, { disabled: s.more }));
    } else if (s.tab === 'all') {
      out.push(h('p', { class: 'nt-foot', text: 'Notices are kept for 90 days after you read them.' }));
    }
    ui.list.replaceChildren.apply(ui.list, out);
    ui.list.scrollTop = top;
    if (focused) {
      var again = ui.list.querySelector('[data-key="' + global.CSS.escape(focused) + '"]');
      if (again) again.focus({ preventScroll: true });
    }
  }
  function clearFilters() {
    state.q = '';
    state.filter = '';
    ui.search.value = '';
    load();
  }

  function answerBar(row) {
    var s = state;
    var done = row.actionDone;
    if (done) {
      return h('span', { class: 'nt-done' }, icon('check', 14), (RESULT_TEXT[done.result] || (ACTIONS[done.action] || { done: 'Done' }).done) + ', ' + longTime(done.at));
    }
    if (s.asking) {
      var action = s.asking;
      var box = h('textarea', { class: 'nt-note', id: 'nt-note', rows: '2', maxlength: '500', disabled: s.busy });
      box.value = s.note;
      box.addEventListener('input', function () { s.note = box.value; });
      return h('div', { class: 'nt-ask' }, h('label', { for: 'nt-note', text: ACTIONS[action].ask }), box,
        h('div', { class: 'nt-acts' },
          button('nt-btn pri', ACTIONS[action].send, function () {
            if (!box.value.trim()) { box.focus(); return; }
            act(row, action, box.value.trim());
          }, null, { disabled: s.busy }),
          button('nt-btn', 'Cancel', function () { s.asking = null; drawPane(); }, null, { disabled: s.busy })));
    }
    if (!row.actions.length) return null;
    return h('div', { class: 'nt-acts' }, row.actions.filter(function (name) { return ACTIONS[name]; }).map(function (name, i) {
      return button('nt-btn' + (i === 0 && name !== 'cancel' ? ' pri' : ''), ACTIONS[name].label, function () {
        if (!ACTIONS[name].ask) { act(row, name); return; }
        s.asking = name;
        s.note = '';
        drawPane();
        ui.pane.querySelector('.nt-note').focus();
      }, null, { disabled: s.busy });
    }));
  }

  function drawPane() {
    var s = state;
    var item = s.current;
    ui.card.classList.toggle('reading', Boolean(item));
    ui.paneFoot.hidden = true;
    if (!item) {
      ui.paneBody.replaceChildren(message('Choose a notice to read it', 'It opens here, with everything you can do about it.', null, 'inbox'));
      return;
    }
    var row = item.rows[0];
    var cat = category(row.category);
    var ann = ANN_TYPES.filter(function (a) { return a.type === row.type; })[0];
    var actorRole = ROLE_NAMES[row.actor.roleKey];
    var from = row.actor.name && row.actor.name !== 'Muster' ? row.actor.name + (actorRole ? ', ' + actorRole : '') : 'Muster';

    ui.paneBody.replaceChildren(
      h('div', { class: 'nt-top' },
        button('nt-btn nt-btn-sm nt-back', 'All notices', function () { s.current = null; drawList(); drawPane(); }, 'arrow-left'),
        h('span', { class: 'nt-cat' }, icon(cat.icon, 14), item.circular ? 'Circular' : cat.label),
        ann && !item.circular ? h('span', { class: 'nt-bc-chip', 'data-bc-type': ann.bcType, 'data-bc-emergency': String(ann.emergency), text: ann.label }) : null,
        row.priority === 'Urgent' ? h('span', { class: 'nt-tag u', text: 'Urgent' }) : null,
        h('span', { class: 'nt-fill' }),
        item.circular || s.archived ? null : button('nt-btn nt-btn-sm', 'Mark as unread', function () { move(item, 'unread'); }, 'mail'),
        item.circular || s.archived ? null : button('nt-btn nt-btn-sm', 'Archive', function () { move(item, 'archive'); }, 'archive')),
      s.archived ? h('p', { class: 'nt-archived', role: 'status' }, item.rows.length > 1 ? 'Archived ' + item.rows.length + ' notices.' : 'Archived.', button('nt-btn nt-btn-sm', 'Undo', function () { move(item, 'restore'); }, 'rotate-ccw')) : '',
      h('h2', { class: 'nt-h', text: row.title }),
      h('p', { class: 'nt-from', text: (item.rows.length > 1 ? item.rows.length + ' notices, latest ' : '') + longTime(row.createdAt) + ' from ' + from }),
      row.body ? h('div', { class: 'nt-text', text: bodyText(row.body) }) : '',
      item.rows.length > 1 ? h('section', { class: 'nt-same' }, h('h3', { text: 'Earlier' }), h('ol', {}, item.rows.slice(1).map(function (r) {
        return h('li', {}, h('time', { datetime: r.createdAt, text: longTime(r.createdAt) }), h('span', { text: bodyText(r.body) }));
      }))) : '',
      item.circular ? '' : h('p', { class: 'nt-why' }, h('b', { text: 'Why you got this' }), whyText(row.reason)));

    var answer = item.circular ? null : answerBar(row);
    var open = row.canOpen ? button('nt-btn', 'Open', function () { openRecord(row); }, 'external-link') : null;
    if (!answer && !open) return;
    ui.paneFoot.hidden = false;
    ui.paneFoot.replaceChildren(answer || '', h('span', { class: 'nt-fill' }), s.asking ? '' : open || '');
  }

  // ── settings ──
  function switchNode(label, on, change) {
    return h('button', { type: 'button', class: 'nt-sw', role: 'switch', 'aria-checked': String(Boolean(on)), 'aria-label': label, disabled: !change,
      onclick: function () { if (change) change(!on); } });
  }
  function timeInput(label, value, change) {
    var input = h('input', { type: 'time', class: 'nt-tp', value: value, 'aria-label': label });
    input.addEventListener('change', function () { if (input.value) change(input.value); });
    return input;
  }
  function setting(title, text, control) {
    return h('div', { class: 'nt-set' }, h('span', { class: 'nt-fill' }, h('b', { text: title }), text ? h('small', { text: text }) : null), control);
  }
  function drawSettings() {
    var s = state;
    var p = s.prefs;
    if (!p) {
      ui.settings.replaceChildren(h('div', { class: 'nt-panel', 'aria-busy': 'true' }, [1, 2, 3, 4, 5].map(function () { return h('div', { class: 'nt-skel' }, h('i'), h('span', {}, h('i'), h('i'))); })));
      return;
    }
    var quiet = function (patch) { savePrefs({ quietHours: Object.assign({}, p.quietHours, patch) }); };
    var cats = CATS.filter(function (c) { return s.portal !== 'student' || STUDENT_CATS.indexOf(c.id) !== -1; });
    ui.settings.replaceChildren(
      h('section', { class: 'nt-panel' }, h('h2', { text: 'Email copies' }),
        h('p', { text: 'Every notice shows in Muster. Choose the ones you also want by email. An email carries the title only.' }),
        cats.map(function (c) {
          var locked = c.id === 'sec';
          return setting(c.label, locked ? 'Always emailed, to protect your account.' : '', switchNode(c.label + ' by email', locked || (p.channels[c.id] || {}).email, locked ? null : function (on) {
            var patch = {};
            patch[c.id] = { email: on };
            savePrefs({ channels: patch });
          }));
        })),
      h('section', { class: 'nt-panel' }, h('h2', { text: 'When emails come' }),
        setting('Daily summary', 'One email after 18:00 with the titles of that day’s unread notices. None on a day without any.', switchNode('Daily summary', p.digest === 'daily', function (on) { savePrefs({ digest: on ? 'daily' : 'off' }); })),
        setting('Quiet hours', 'No email copies in these hours, except security notices.', switchNode('Quiet hours', p.quietHours.on, function (on) { quiet({ on: on }); })),
        p.quietHours.on ? h('div', { class: 'nt-hours' }, 'From', timeInput('Quiet from', p.quietHours.from, function (v) { quiet({ from: v }); }), 'to', timeInput('Quiet to', p.quietHours.to, function (v) { quiet({ to: v }); })) : null));
  }

  // ── the way back ──
  var LEFT = 'muster_pages_left'; // where in this tab's history the pages before this one stand
  function isPlace(path) { return !/\/notifications\/?$/.test(path) && !/^\/(index\.html|signin\/?)?$/.test(path); }
  function pagesLeft() {
    try { return JSON.parse(global.sessionStorage.getItem(LEFT)) || []; } catch (_) { return []; }
  }
  /** The browser hides the address of an earlier page (our pages send no referrer), so each page notes its place as it is left. */
  function noteLeaving() {
    var entry = global.navigation && global.navigation.currentEntry;
    if (!entry || !isPlace(global.location.pathname)) return;
    var keys = pagesLeft().filter(function (key) { return key !== entry.key; }).concat(entry.key).slice(-30);
    try { global.sessionStorage.setItem(LEFT, JSON.stringify(keys)); } catch (_) { /* Back then leads to the portal's first screen */ }
  }
  /** Steps back to the last address that was not this page (or the sign-in page); without one, to the portal's first screen. */
  function goBack() {
    var nav = global.navigation;
    var home = '/' + global.location.pathname.split('/')[1];
    if (!nav || typeof nav.entries !== 'function' || !nav.currentEntry) { // a browser that does not tell where it has been
      if (global.history.length > 1) global.history.back(); else global.location.assign(home);
      return;
    }
    var at = nav.currentEntry.index;
    var past = nav.entries().slice(0, at);
    var left = pagesLeft();
    for (var i = at - 1; i >= 0; i--) {
      if (past[i].url ? isPlace(new URL(past[i].url).pathname) : left.indexOf(past[i].key) !== -1) { global.history.go(i - at); return; }
    }
    global.location.assign(home);
  }
  function setAttr(el, name, value) {
    if (value) el.setAttribute(name, value); else el.removeAttribute(name);
  }
  /** While the page is open the portal's bell stays green, shows a back arrow under the pointer, and leads back. */
  function markOpen(open) {
    [].forEach.call(doc.querySelectorAll('[data-ntf-bell]'), function (el) {
      var arrow = el.querySelector('.ntf-bk');
      if (open === Boolean(arrow)) return;
      el.classList.toggle('ntf-on', open);
      if (open) {
        el._ntfWas = { label: el.getAttribute('aria-label'), title: el.getAttribute('title') };
        arrow = icon('arrow-left', 18);
        arrow.className = 'ntf-bk';
        el.appendChild(arrow);
      } else {
        arrow.remove();
      }
      setAttr(el, 'aria-label', open ? 'Go back' : el._ntfWas.label);
      setAttr(el, 'title', open ? 'Go back' : el._ntfWas.title);
    });
    [].forEach.call(doc.querySelectorAll('[data-msb="notifications"]'), function (el) { setAttr(el, 'aria-current', open && 'page'); });
  }
  /** Runs before the portal's own handler, which would open the page once more. */
  function onOpenBell(event) {
    var el = event.target.closest && event.target.closest('.ntf-on');
    if (!el || (event.type === 'keydown' && (el.tagName === 'BUTTON' || (event.key !== 'Enter' && event.key !== ' ')))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.detail > 1 || event.repeat) return; // the second half of a double click that opened the page
    goBack();
  }
  doc.addEventListener('click', onOpenBell, true);
  doc.addEventListener('keydown', onOpenBell, true);

  // ── the page ──
  /** The list and the pane scroll on their own, so the card fills what is left of the window. */
  function fit() {
    if (!ui || ui.card.hidden) return;
    var narrow = global.matchMedia('(max-width: 980px)').matches;
    var top = ui.card.getBoundingClientRect().top + (global.scrollY || 0);
    var below = 0; // the space the portal keeps under the card
    for (var el = ui.card.parentElement; el; el = el.parentElement) below += parseFloat(global.getComputedStyle(el).paddingBottom) || 0;
    var height = narrow || top <= 0 ? '' : Math.max(420, global.innerHeight - top - Math.max(24, below)) + 'px';
    if (ui.card.style.height !== height) ui.card.style.height = height;
  }
  function moveFocus(event) {
    var step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    var all = [].slice.call(ui.list.querySelectorAll('.nt-item'));
    if (!all.length || (!step && event.key !== 'Home' && event.key !== 'End')) return;
    event.preventDefault();
    var at = all.indexOf(doc.activeElement);
    var next = step ? Math.min(all.length - 1, Math.max(0, at + step)) : event.key === 'Home' ? 0 : all.length - 1;
    all[next].focus();
  }
  function build() {
    ui = {};
    ui.tabs = [['action', 'Needs you'], ['unread', 'Unread'], ['all', 'All'], ['circulars', 'Circulars']].map(function (t) {
      var count = h('em', { hidden: true });
      return { id: t[0], count: count, el: h('button', { type: 'button', onclick: function () { goTab(t[0]); } }, t[1], count) };
    });
    ui.leave = button('nt-btn nt-leave', 'Back', goBack, 'arrow-left');
    ui.readAll = button('nt-btn', 'Mark all read', readAll, 'check');
    ui.settingsBtn = button('nt-btn', 'Settings', toggleSettings);
    ui.tabBar = h('div', { class: 'nt-tabs', role: 'group', 'aria-label': 'Show' },
      ui.tabs.map(function (t) { return t.el; }), ui.leave, h('span', { class: 'nt-fill' }), ui.readAll, ui.settingsBtn);
    ui.search = h('input', { type: 'search', maxlength: '80', placeholder: 'Search notices', 'aria-label': 'Search notices' });
    ui.search.addEventListener('input', function () {
      var s = state;
      global.clearTimeout(s.timer);
      s.timer = global.setTimeout(function () { if (state === s) { s.q = ui.search.value.trim(); load(true); } }, FILTER_DELAY);
    });
    ui.filter = h('select', { 'aria-label': 'Category' });
    ui.filter.addEventListener('change', function () { state.filter = ui.filter.value; load(); });
    ui.tools = h('div', { class: 'nt-tools' }, h('label', { class: 'nt-search' }, icon('search', 15), ui.search), ui.filter);
    ui.freshText = h('span', {});
    ui.fresh = h('button', { type: 'button', class: 'nt-fresh', hidden: true, onclick: function () { load(true); } }, ui.freshText, h('b', { text: 'Show' }));
    ui.list = h('div', { class: 'nt-list' });
    ui.list.addEventListener('keydown', moveFocus);
    ui.paneBody = h('div', { class: 'nt-read' });
    ui.paneFoot = h('div', { class: 'nt-bar', hidden: true });
    ui.pane = h('section', { class: 'nt-pane', 'aria-label': 'Notice' }, ui.paneBody, ui.paneFoot);
    ui.card = h('div', { class: 'nt-card' }, h('div', { class: 'nt-side' }, ui.tools, ui.fresh, ui.list), ui.pane);
    ui.settings = h('div', { class: 'nt-settings', hidden: true });
    state.el.replaceChildren(h('div', { class: 'ntf' },
      h('h1', { class: OWN_TITLE.indexOf(state.portal) === -1 ? 'nt-h1' : 'nt-sr', text: 'Notifications' }),
      ui.tabBar, ui.card, ui.settings));
    if (typeof global.ResizeObserver === 'function') {
      ui.observer = new global.ResizeObserver(fit); // also runs when the portal first shows this screen
      ui.observer.observe(state.el);
    }
    global.addEventListener('resize', fit);
    fit();
  }
  function mount(opts) {
    unmount();
    state = {
      el: opts.el, portal: opts.portal, tab: 'all', filter: '', q: '', seq: 0,
      rows: [], total: 0, summary: null, prefs: null, current: null, asking: null, note: '', archived: false, busy: false, more: false,
      loading: true, error: false, settings: false, fresh: 0, wanted: null, timer: null
    };
    var wanted = next || new URLSearchParams(global.location.search).get('n');
    next = null;
    if (wanted && /^[a-f0-9]{24}$/.test(wanted)) state.wanted = wanted;
    build();
    markOpen(true);
    drawHead();
    drawList();
    drawPane();
    start();
  }
  function unmount() {
    if (!state) return;
    global.clearTimeout(state.timer);
    if (ui.observer) ui.observer.disconnect();
    global.removeEventListener('resize', fit);
    state.el.replaceChildren();
    markOpen(false);
    state = null;
    ui = null;
  }

  // ── bell and live updates ──
  function setBadge(count) {
    var badge = bell.badgeId && doc.getElementById(bell.badgeId);
    if (badge) {
      badge.textContent = String(count);
      badge.style.display = count ? 'flex' : 'none';
    }
    [].forEach.call(doc.querySelectorAll('[data-muster-bell]'), function (link) {
      if (bell.home) link.setAttribute('href', bell.home);
      link.setAttribute('aria-label', count ? 'Notifications, ' + count + ' unread' : 'Notifications');
      var number = link.querySelector('.mbell-n');
      if (!number) return;
      number.textContent = count > 99 ? '99+' : String(count);
      number.hidden = !count;
    });
    if (global.MusterSidebar && typeof global.MusterSidebar.sync === 'function') global.MusterSidebar.sync();
  }
  function refreshBell() {
    if (!token()) return;
    call('GET', '/summary').then(function (out) {
      bell.home = out.data.home || bell.home;
      setBadge(out.data.unread);
      // New rows never push the list down while someone is reading: offer them instead.
      if (state && !state.loading && state.summary && out.data.unread > state.summary.unread) {
        state.fresh = out.data.unread - state.summary.unread;
        drawHead();
      }
    }).catch(function () {});
  }
  function connect() {
    if (!global.WebSocket || !token()) return;
    global.__musterNotifyWsActive = true;
    var url = (global.location.protocol === 'https:' ? 'wss://' : 'ws://') + global.location.host + '/ws/notify';
    var ws;
    try { ws = new global.WebSocket(url, ['muster', token()]); } catch (e) { return; }
    bell.socket = ws;
    ws.onopen = function () { bell.retry = 1000; };
    ws.onmessage = function (evt) {
      try {
        var msg = evt && typeof evt.data === 'string' ? JSON.parse(evt.data) : null;
        if (msg && msg.kind === 'settings') {
          if (global.Guard && typeof global.Guard.refreshSettings === 'function') {
            global.Guard.refreshSettings({ source: 'ws', key: msg.key, version: msg.version });
          }
          return;
        }
      } catch (_) {}
      refreshBell();
      try {
        global.dispatchEvent(new CustomEvent('muster:inbox-update', { detail: msg || {} }));
      } catch (_) {}
    };
    ws.onclose = function (event) {
      if (bell.socket !== ws) return;
      bell.socket = null;
      if (event.code === 4401) return; // the session ended
      global.setTimeout(function () { if (!bell.socket && bell.timer) connect(); }, bell.retry);
      bell.retry = Math.min(bell.retry * 2, 60000);
    };
  }
  function watchBell(opts) {
    if (opts && opts.badgeId) bell.badgeId = opts.badgeId;
    if (bell.timer) return;
    bell.timer = global.setInterval(function () { if (!doc.hidden) refreshBell(); }, 60000);
    doc.addEventListener('visibilitychange', function () { if (!doc.hidden) refreshBell(); });
    refreshBell();
    connect();
  }
  global.addEventListener('pagehide', function () {
    noteLeaving();
    if (bell.socket) { var ws = bell.socket; bell.socket = null; ws.close(); }
  });
  function wireLinks() {
    if (!doc.querySelector('[data-muster-bell]')) return;
    watchBell();
    // A click before the first answer: ask which portal is the reader's own, then go.
    doc.addEventListener('click', function (event) {
      var link = event.target.closest && event.target.closest('[data-muster-bell]');
      if (!link || bell.home) return;
      event.preventDefault();
      call('GET', '/summary').then(function (out) { return out.data.home; }).catch(function () { return ''; })
        .then(function (home) { global.location.href = home || link.getAttribute('href'); });
    });
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', wireLinks);
  else wireLinks();

  global.MusterNotifications = { mount: mount, unmount: unmount, openNext: function (id) { next = id; }, watchBell: watchBell };
})(window);
