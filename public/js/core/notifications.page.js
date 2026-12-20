/**
 * public/js/core/notifications.page.js
 * The Notifications page, shared by every portal (muster-features Notifications §7).
 * It reads only /api/inbox (the signed-in user's own rows) and writes every value with textContent.
 *
 *   MusterNotifications.mount({ el, portal })   build the page inside `el`
 *   MusterNotifications.unmount()               stop it and clear what it holds
 *   MusterNotifications.watchBell({ badgeId })  keep a portal's bell count current
 */
(function (global) {
  'use strict';

  var CATS = [
    { id: '', label: 'Everything', icon: 'bell' },
    { id: 'leave', label: 'Leave and OD', icon: 'send' },
    { id: 'att', label: 'Attendance', icon: 'check-circle' },
    { id: 'tt', label: 'Timetable', icon: 'calendar' },
    { id: 'grv', label: 'Grievances', icon: 'ticket' },
    { id: 'sub', label: 'Substitutions', icon: 'repeat' },
    { id: 'ann', label: 'Announcements', icon: 'info' },
    { id: 'acc', label: 'Access', icon: 'key' },
    { id: 'sec', label: 'Security', icon: 'lock' },
    { id: 'sys', label: 'System', icon: 'settings' },
    { id: 'bulk', label: 'Bulk uploads', icon: 'upload' }
  ];
  var ANN_TYPES = [
    { type: '', label: 'All Broadcasts', bcType: '', emergency: false },
    { type: 'ann.emergency', label: 'Emergency', bcType: 'alert', emergency: true },
    { type: 'ann.alert', label: 'Alert', bcType: 'alert', emergency: false },
    { type: 'ann.circular', label: 'Circular', bcType: 'circular', emergency: false },
    { type: 'ann.announcement', label: 'Announcement', bcType: 'announcement', emergency: false },
    { type: 'ann.reminder', label: 'Reminder', bcType: 'reminder', emergency: false },
    { type: 'ann.update', label: 'Update', bcType: 'update', emergency: false }
  ];
  var ANN_META = {};
  ANN_TYPES.forEach(function (a) { if (a.type) ANN_META[a.type] = a; });
  var ROLE_NAMES = { sudo: 'Sudo Admin', prin: 'Principal', adm: 'Admin', hod: 'HOD', tt: 'TT coordinator', fac: 'Faculty', stu: 'Student', sys: 'System', sec: 'Security' };
  var WHY = {
    own_request: 'It’s about your own request.',
    class_advisor: 'You are the class advisor of {className}, so its students’ requests come to you.',
    hod_of: 'You are the HOD of {dept}.',
    teaches_class: 'You teach {className}.',
    free_slot: 'You teach {className} and Muster found you free at that time.',
    grievance_filer: 'You filed this grievance. Only you and the admins handling it get its updates.',
    grievance_handler: 'You handle grievances for {dept}.',
    broadcast: 'It was sent to a group you belong to.',
    own_access: 'It changes your own access.',
    security: 'It’s about your own account. You can’t turn these off.',
    sudo_admin: 'You are a Sudo Admin.',
    chosen: 'It was addressed to you.'
  };
  var ACTION_LABEL = { approve: 'Approve', decline: 'Decline', accept: 'Accept', confirm: 'Confirm it’s fixed', reopen: 'It’s not fixed' };
  var NEEDS_NOTE = { reopen: true };

  var state = null;
  var bell = { timer: null, socket: null, badgeId: null, retry: 1000, last: null };

  // ── helpers ──
  function token() {
    return typeof global.getToken === 'function' ? global.getToken() : (global.sessionStorage.getItem('eams_token') || '');
  }
  function call(method, path, body) {
    return global.fetch('/api/inbox' + path, {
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
    var el = global.document.createElement(tag);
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
        el.appendChild(typeof child === 'string' ? global.document.createTextNode(child) : child);
      });
    }
    return el;
  }
  function icon(name, size) { return h('re-icon', { icon: name, size: String(size || 16), 'aria-hidden': 'true' }); }
  function initials(name) {
    var parts = String(name || '?').trim().split(/\s+/);
    return ((parts[0] || '?').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
  }
  function roleKeyOf(user, portal) {
    if (portal === 'student') return 'stu';
    if (!user) return 'fac';
    var has = function (option) { return (user.specials || []).some(function (s) { return s.option === option && s.value !== false; }); };
    if (user.isSudoAdmin) return 'sudo';
    if (user.isPrincipal || has('isPrincipal')) return 'prin';
    if (user.isAdmin) return 'adm';
    if (user.isHod || has('isHod')) return 'hod';
    return 'fac';
  }
  function timeText(iso) {
    var d = new Date(iso);
    var today = new Date();
    if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }
  function dayGroup(iso) {
    var start = function (d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    var days = Math.round((start(new Date()) - start(new Date(iso))) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return days < 7 ? 'Earlier this week' : 'Older';
  }
  function whyText(reason) {
    var text = WHY[reason && reason.code] || WHY.chosen;
    return text.replace(/\{(\w+)\}/g, function (_, key) { return (reason.params && reason.params[key]) || 'your class'; });
  }
  function category(id) { return CATS.filter(function (c) { return c.id === id; })[0] || CATS[0]; }

  // ── data ──
  function load(quiet) {
    var s = state;
    if (!s) return Promise.resolve();
    if (!quiet) { s.loading = true; s.error = false; draw(); }
    var qs = '?tab=' + s.tab + '&limit=' + s.limit + (s.cat ? '&cat=' + s.cat : '') + (s.cat === 'ann' && s.noticeType ? '&noticeType=' + encodeURIComponent(s.noticeType) : '') + (s.q ? '&q=' + encodeURIComponent(s.q) : '');
    var seq = ++s.seq;
    return Promise.all([call('GET', qs), call('GET', '/summary')]).then(function (out) {
      if (state !== s || seq !== s.seq) return;
      var rows = out[0].data || [];
      var pending = s.pendingRead || {};
      var pendingUnreadAdjust = 0;
      rows.forEach(function (r) {
        if (pending[r.id] && r.state === 'unread') {
          r.state = 'read';
          pendingUnreadAdjust += 1;
        }
      });
      s.rows = rows;
      s.total = out[0].meta.total;
      s.summary = out[1].data;
      if (s.summary && pendingUnreadAdjust > 0) {
        s.summary.unread = Math.max(0, (s.summary.unread || 0) - pendingUnreadAdjust);
      }
      s.loading = false;
      s.fresh = 0;
      if (s.open) {
        var openRow = rows.filter(function (r) { return r.id === s.open; })[0];
        if (openRow && openRow.state === 'unread') {
          markRead(openRow);
        }
      }
      setBadge(s.summary.unread);
      draw();
    }).catch(function () {
      if (state !== s || seq !== s.seq) return;
      s.loading = false;
      s.error = true;
      draw();
    });
  }
  function loadPrefs() {
    var s = state;
    return call('GET', '/prefs').then(function (out) {
      if (state !== s) return;
      s.prefs = out.data;
      draw();
    }).catch(function () { s.prefs = null; });
  }
  function loadCirculars() {
    var s = state;
    if (!s) return Promise.resolve();
    s.circularsLoading = true;
    s.circularsError = false;
    draw();
    return call('GET', '/circulars?limit=100').then(function (out) {
      if (state !== s) return;
      s.circulars = out.data || [];
      s.circularsLoading = false;
      draw();
    }).catch(function () {
      if (state !== s) return;
      s.circularsLoading = false;
      s.circularsError = true;
      draw();
    });
  }
  function savePrefs(patch) {
    call('PUT', '/prefs', patch).then(function (out) {
      if (!state) return;
      state.prefs = out.data;
      say('Saved');
      draw();
    }).catch(function () { say('Could not save that. Try again.'); loadPrefs(); });
  }
  function say(text) {
    if (typeof global.dbToast === 'function') global.dbToast(text);
  }

  function applySummaryUnreadDelta(delta) {
    if (!state || !state.summary) return;
    state.summary.unread = Math.max(0, (state.summary.unread || 0) + delta);
    setBadge(state.summary.unread);
  }
  function refreshSummaryOnly() {
    var s = state;
    if (!s) return Promise.resolve();
    return call('GET', '/summary').then(function (out) {
      if (state !== s) return;
      s.summary = out.data;
      setBadge(s.summary.unread);
      draw();
    }).catch(function () {});
  }

  // ── row actions ──
  function markRead(row) {
    if (!row || row.state !== 'unread') return;
    var s = state;
    if (!s) return;
    s.pendingRead = s.pendingRead || {};
    if (s.pendingRead[row.id]) return;
    row.state = 'read';
    s.pendingRead[row.id] = true;
    applySummaryUnreadDelta(-1);
    call('POST', '/read', { ids: [row.id] }).then(function () {
      if (state !== s) return;
      delete s.pendingRead[row.id];
      if (s.tab === 'unread' && s.open === row.id) {
        refreshSummaryOnly();
      } else {
        load(true);
      }
    }).catch(function () {
      if (state !== s) return;
      delete s.pendingRead[row.id];
      row.state = 'unread';
      applySummaryUnreadDelta(1);
      draw();
      say('Could not mark that read. Try again.');
    });
  }
  function toggle(row) {
    state.open = state.open === row.id ? null : row.id;
    state.noteFor = null;
    if (state.open) markRead(row);
    draw();
    var btn = state.el.querySelector('[data-row="' + row.id + '"]');
    if (btn) btn.focus({ preventScroll: true });
  }
  function act(row, action, note) {
    state.busy = row.id;
    draw();
    call('POST', '/' + row.id + '/act', note ? { action: action, note: note } : { action: action }).then(function () {
      say(ACTION_LABEL[action] + ': done');
    }).catch(function (err) {
      say(err.code === 'STALE' || err.code === 'ALREADY_DONE' || err.status === 403 ? err.message : 'That did not go through. Try again.');
    }).then(function () {
      if (!state) return;
      state.busy = null;
      state.noteFor = null;
      load(true);
    });
  }
  function openRecord(row) {
    if (row && row.state === 'unread') {
      row.state = 'read';
      applySummaryUnreadDelta(-1);
      draw();
    }
    call('GET', '/' + encodeURIComponent(row.id) + '/open').then(function (out) {
      var target = out && out.data && out.data.path;
      var safeTarget = (global.MusterRoute && typeof global.MusterRoute.safeReturn === 'function')
        ? global.MusterRoute.safeReturn(target)
        : (typeof global.safeHref === 'function' ? global.safeHref(target) : null);
      if (safeTarget && safeTarget !== '#') global.location.assign(safeTarget);
    })
      .catch(function (err) { say(err.status === 404 ? 'That record is no longer there or is out of your reach.' : 'Could not open it.'); });
  }
  function move(row, how) {
    call('POST', '/' + row.id + '/' + how, {}).then(function () {
      if (how === 'archive') say('Archived');
      state.open = null;
      load(true);
    }).catch(function () { say('Could not do that. Try again.'); });
  }

  // ── drawing ──
  function actionButtons(row) {
    if (row.actionDone) {
      var word = row.actionDone.result === 'stale' ? 'Already handled elsewhere' : (ACTION_LABEL[row.actionDone.action] || 'Done') + ' by you';
      return h('div', { class: 'nt-acts' }, h('span', { class: 'nt-done' }, icon('check', 13), word + ', ' + timeText(row.actionDone.at)));
    }
    if (!row.actions.length) return null;
    if (state.noteFor && state.noteFor.id === row.id) {
      var action = state.noteFor.action;
      var box = h('textarea', { class: 'nt-note', rows: '2', maxlength: '500', 'aria-label': 'Message', placeholder: 'Say what is still wrong' });
      return h('div', { class: 'nt-acts' }, box,
        h('button', { type: 'button', class: 'nt-btn pri sm', onclick: function () {
          if (!box.value.trim()) { box.focus(); return; }
          act(row, action, box.value.trim());
        } }, 'Send'),
        h('button', { type: 'button', class: 'nt-btn ghost sm', onclick: function () { state.noteFor = null; draw(); } }, 'Cancel'));
    }
    return h('div', { class: 'nt-acts' }, row.actions.map(function (name, i) {
      return h('button', { type: 'button', class: 'nt-btn sm ' + (i === 0 ? 'pri' : 'sec'), disabled: state.busy === row.id, onclick: function () {
        if (NEEDS_NOTE[name]) { state.noteFor = { id: row.id, action: name }; draw(); return; }
        act(row, name);
      } }, ACTION_LABEL[name] || name);
    }));
  }

  var ROLE_TEXT_MAP = {
    principal: 'Principal',
    hod: 'Head of Department',
    secondaryHod: 'Secondary HOD',
    superAdmin: 'Super Administrator',
    ttCoordinator: 'Timetable Coordinator',
    secondaryTtCoordinator: 'Secondary TT Coordinator',
    placementCoordinator: 'Placement Coordinator',
    classAdvisor: 'Class Advisor',
    secondaryClassAdvisor: 'Secondary Class Advisor',
    warden: 'Hostel Warden',
    sudoAdmin: 'Sudo Administrator'
  };

  function formatNoticeBody(text) {
    if (!text) return '';
    return String(text).replace(/\b(appointed as|appointment as)\s+([a-zA-Z]+)\b/g, function (_, prefix, key) {
      return prefix + ' ' + (ROLE_TEXT_MAP[key] || key);
    });
  }

  function rowNode(row, index) {
    var open = state.open === row.id;
    var cat = category(row.category);
    var roleKey = row.actor.roleKey || 'sys';
    var annMeta = row.type && ANN_META[row.type] ? ANN_META[row.type] : null;
    var annChip = annMeta
      ? h('span', { class: 'nt-bc-chip', 'data-bc-type': annMeta.bcType, 'data-bc-emergency': annMeta.emergency ? 'true' : 'false', text: annMeta.label })
      : null;
    var head = h('button', { type: 'button', class: 'nt-head', 'aria-expanded': String(open), 'data-row': row.id, onclick: function () { toggle(row); } },
      row.state === 'unread' ? h('span', { class: 'nt-dot', 'aria-hidden': 'true' }) : null,
      h('span', { class: 'av r-' + roleKey, 'aria-hidden': 'true' }, roleKey === 'sys' ? icon('bell', 18) : initials(row.actor.name)),
      h('span', { class: 'nt-mid' },
        h('span', { class: 'nt-l1' },
          h('b', { text: row.actor.name || 'Muster' }),
          h('span', { class: 'rp r-' + roleKey, text: ROLE_NAMES[roleKey] || 'System' }),
          h('span', { class: 'nt-cat' }, icon(cat.icon, 13), cat.label),
          annChip,
          row.priority === 'Urgent' ? h('span', { class: 'nt-tag u', text: 'Urgent' }) : null,
          row.priority === 'High' ? h('span', { class: 'nt-tag h', text: 'High' }) : null,
          row.state === 'unread' ? h('span', { class: 'nt-sr', text: 'Unread' }) : null),
        h('span', { class: 'nt-title', text: row.title }),
        open ? null : h('span', { class: 'nt-prev', text: formatNoticeBody(row.body) })),
      h('span', { class: 'nt-right' }, h('span', { text: timeText(row.createdAt) }), h('span', { class: 'nt-chev', 'aria-hidden': 'true' })));

    var details = open ? h('div', { class: 'nt-body' },
      h('p', { text: formatNoticeBody(row.body) }),
      h('div', { class: 'nt-why' }, icon('info', 16), h('span', {}, h('b', { text: 'Why you got this. ' }), whyText(row.reason))),
      row.subject && row.subject.kind ? h('div', { class: 'nt-link' },
        h('span', { class: 'nt-lic' }, icon(cat.icon, 16)),
        h('span', { class: 'nt-fill' }, h('small', { text: cat.label }), h('b', { text: row.subject.label || row.title })),
        h('button', { type: 'button', class: 'nt-btn sec xs', onclick: function () { openRecord(row); } }, 'Open', icon('external-link', 13))) : null,
      h('div', { class: 'nt-meta' },
        h('span', {}, icon('bell', 13), 'Delivered in Muster, ' + timeText(row.createdAt)),
        h('span', { class: 'nt-fill' }),
        h('button', { type: 'button', onclick: function () { move(row, 'unread'); } }, 'Mark as unread'),
        h('button', { type: 'button', onclick: function () { move(row, row.state === 'archived' ? 'restore' : 'archive'); } }, 'Archive'))) : null;

    return h('li', { class: 'nt-row' + (row.state === 'unread' ? ' unread' : '') + (open ? ' open' : '') + (row.priority === 'Urgent' ? ' urg' : ''), style: '--i:' + Math.min(index, 12) },
      head, details, actionButtons(row));
  }

  function feed() {
    if (state.loading) {
      return h('div', { class: 'nt-feed', 'aria-busy': 'true' }, [1, 2, 3, 4].map(function () { return h('div', { class: 'nt-skel' }); }));
    }
    if (state.error) {
      return h('div', { class: 'nt-empty', role: 'alert' }, h('b', { text: 'Could not load your notifications' }),
        h('span', { text: 'Check your connection and try again.' }),
        h('button', { type: 'button', class: 'nt-btn pri', onclick: function () { load(); } }, 'Retry'));
    }
    if (!state.rows.length) {
      return h('div', { class: 'nt-empty' }, h('span', { class: 'nt-eic' }, icon('check', 34)),
        h('b', { text: 'You’re all caught up' }),
        h('span', { text: state.q || state.cat ? 'Nothing matches that search or category.' : 'New notices addressed to you appear here.' }));
    }
    var groups = [];
    var byName = {};
    state.rows.forEach(function (row) {
      var name = row.actions.length ? 'Needs you' : dayGroup(row.createdAt);
      if (!byName[name]) { byName[name] = []; groups.push(name); }
      byName[name].push(row);
    });
    groups.sort(function (a, b) { return (b === 'Needs you') - (a === 'Needs you'); });
    var index = 0;
    var out = groups.map(function (name) {
      return h('section', {},
        h('h2', { class: 'nt-grp' + (name === 'Needs you' ? ' need' : ''), text: name === 'Needs you' ? name + ' · ' + byName[name].length : name }),
        h('ul', { class: 'nt-feed' }, byName[name].map(function (row) { return rowNode(row, index++); })));
    });
    if (state.rows.length < state.total && state.limit < 200) {
      out.push(h('button', { type: 'button', class: 'nt-btn sec', onclick: function () { state.limit = Math.min(200, state.limit + 50); load(true); } }, 'Load more'));
    }
    return h('div', {}, out);
  }

  function count(cat) {
    var by = (state.summary && state.summary.byCategory) || {};
    if (cat) return by[cat] || 0;
    return Object.keys(by).reduce(function (sum, key) { return sum + by[key]; }, 0);
  }
  function usedCats() { return CATS.filter(function (c) { return !c.id || count(c.id) || state.cat === c.id; }); }
  function pickCat(id) { state.cat = id; if (id !== 'ann') state.noticeType = ''; state.open = null; draw(); load(true); }
  function pickNoticeType(t) { state.noticeType = t; state.open = null; draw(); load(true); }

  function circularsView() {
    var s = state;
    if (s.circularsLoading) {
      return h('div', { class: 'nt-feed', 'aria-busy': 'true' }, [1, 2, 3].map(function () { return h('div', { class: 'nt-skel' }); }));
    }
    if (s.circularsError) {
      return h('div', { class: 'nt-empty', role: 'alert' }, h('b', { text: 'Could not load Circulars Archive' }),
        h('button', { type: 'button', class: 'nt-btn pri', onclick: function () { loadCirculars(); } }, 'Retry'));
    }
    if (!s.circulars || !s.circulars.length) {
      return h('div', { class: 'nt-empty' }, h('span', { class: 'nt-eic' }, icon('bookmark', 32)),
        h('b', { text: 'No official circulars archived yet' }),
        h('span', { text: 'Formal and policy circulars are stored here permanently and are not auto-purged after 90 days.' }));
    }
    return h('div', { class: 'muster-bc-archive' }, s.circulars.map(function (c) {
      var dtStr = c.dispatchedAt ? new Date(c.dispatchedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '';
      return h('div', { class: 'muster-bc-card', 'data-bc-type': 'circular' },
        h('div', { class: 'muster-bc-card-head' },
          h('div', { class: 'muster-bc-card-tags' },
            h('span', { class: 'muster-bc-pill', 'data-bc-type': 'circular', text: 'CIRCULAR' }),
            h('span', { class: 'muster-bc-status', 'data-bc-status': c.statusTier || 'normal', text: String(c.statusTier || 'normal').toUpperCase() }),
            c.deptCode ? h('span', { class: 'muster-bc-chip', 'data-bc-type': 'circular', text: c.deptCode }) : null,
            h('b', { text: c.senderName || 'Muster Administration' })),
          h('span', { class: 'muster-bc-meta', text: dtStr })),
        h('div', { class: 'muster-bc-card-msg', text: c.message }));
    }));
  }

  function inboxView() {
    var sum = state.summary || { unread: 0, needsYou: 0, week: 0 };
    var tabs = [['all', 'All', count('')], ['action', 'Needs you', sum.needsYou], ['unread', 'Unread', sum.unread]];
    var search = h('input', { type: 'search', maxlength: '80', placeholder: 'Search your notifications', 'aria-label': 'Search your notifications', value: state.q });
    search.addEventListener('input', function () {
      state.q = search.value.trim();
      global.clearTimeout(state.searchTimer);
      state.searchTimer = global.setTimeout(function () { state.focusSearch = true; load(true); }, 300);
    });
    return h('div', { class: 'nt-lay' },
      h('div', {},
        h('div', { class: 'nt-tool' },
          h('div', { class: 'nt-tabs', role: 'group', 'aria-label': 'Filter' }, tabs.map(function (t) {
            return h('button', { type: 'button', class: t[0] === 'action' ? 'need' : '', 'aria-pressed': String(state.tab === t[0]), onclick: function () { state.tab = t[0]; state.open = null; draw(); load(true); } },
              t[1], h('em', { text: String(t[2]) }));
          })),
          h('label', { class: 'nt-search' }, icon('search', 15), search)),
        h('div', { class: 'nt-chips' }, usedCats().map(function (c) {
          return h('button', { type: 'button', 'aria-pressed': String(state.cat === c.id), onclick: function () { pickCat(c.id); } }, icon(c.icon, 13), c.label, h('em', { text: String(count(c.id)) }));
        })),
        state.cat === 'ann' ? h('div', { class: 'nt-chips' }, ANN_TYPES.map(function (at) {
          return h('button', {
            type: 'button',
            'data-bc-type': at.bcType || null,
            'data-bc-emergency': at.emergency ? 'true' : null,
            'aria-pressed': String(state.noticeType === at.type),
            onclick: function () { pickNoticeType(at.type); }
          }, at.label);
        })) : null,
        state.fresh ? h('button', { type: 'button', class: 'nt-live', onclick: function () { load(true); } }, h('span', { class: 'nt-pulse', 'aria-hidden': 'true' }),
          state.fresh + ' new notice' + (state.fresh === 1 ? '' : 's'), h('span', { class: 'nt-show', text: 'Show' })) : null,
        feed()),
      h('aside', { class: 'nt-side' },
        h('div', { class: 'nt-card nt-sum', style: '--i:0' },
          h('div', { class: 'n' }, h('b', { text: String(sum.unread) }), h('span', { text: 'new' })),
          h('div', { class: 'a' }, h('b', { text: String(sum.needsYou) }), h('span', { text: 'need you' })),
          h('div', {}, h('b', { text: String(sum.week) }), h('span', { text: 'this week' }))),
        h('div', { class: 'nt-card', style: '--i:1' }, h('div', { class: 'nt-ch', text: 'Categories' }), h('div', { class: 'nt-cl' }, usedCats().map(function (c) {
          return h('button', { type: 'button', class: 'nt-co' + (state.cat === c.id ? ' on' : ''), onclick: function () { pickCat(c.id); } },
            h('span', { class: 'nt-cic' }, icon(c.icon, 14)), c.label, h('em', { text: String(count(c.id)) }));
        }))),
        h('div', { class: 'nt-card nt-priv', style: '--i:2' },
          h('div', { class: 'nt-r1' }, h('span', { class: 'av av-m r-' + state.roleKey, 'aria-hidden': 'true', text: initials(state.name) }),
            h('span', {}, h('b', { text: 'Private to you' }), h('small', { text: state.name + ' · ' + ROLE_NAMES[state.roleKey] }))),
          h('ul', {}, ['Muster decides who gets each notice. Your browser can’t ask for anyone else’s.',
            'Approve and decline are checked again when you press them.',
            'Signing out clears this page from the device.'].map(function (line) { return h('li', {}, icon('check', 13), line); }))),
        state.prefs ? h('div', { class: 'nt-card', style: '--i:3' }, h('div', { class: 'nt-ch', text: 'Quick settings' }), h('div', { class: 'nt-qs' },
          h('div', { class: 'nt-qr' }, h('span', { class: 'nt-fill' }, h('b', { text: 'Quiet hours' }), h('small', { text: state.prefs.quietHours.from + ' to ' + state.prefs.quietHours.to })),
            switchNode('Quiet hours', state.prefs.quietHours.on, function (on) { savePrefs({ quietHours: Object.assign({}, state.prefs.quietHours, { on: on }) }); })),
          h('div', { class: 'nt-qr' }, h('span', { class: 'nt-fill' }, h('b', { text: 'Daily digest' }), h('small', { text: 'One summary a day' })),
            switchNode('Daily digest', state.prefs.digest === 'daily', function (on) { savePrefs({ digest: on ? 'daily' : 'off' }); })))) : null));
  }

  function switchNode(label, on, change, disabled) {
    return h('button', { type: 'button', class: 'nt-sw', role: 'switch', 'aria-checked': String(Boolean(on)), 'aria-label': label, disabled: disabled,
      onclick: function () { if (!disabled && change) change(!on); } });
  }
  function timeInput(label, value, change) {
    var input = h('input', { type: 'time', class: 'nt-tp', value: value, 'aria-label': label });
    input.addEventListener('change', function () { if (input.value) change(input.value); });
    return input;
  }

  function settingsView() {
    var p = state.prefs;
    if (!p) {
      var skWrap = h('div', { class: 'nt-st ui-skeleton-form', 'aria-busy': 'true', 'aria-label': 'Loading your settings' });
      for (var si = 0; si < 4; si++) {
        skWrap.appendChild(h('div', { class: 'ui-skeleton-row' },
          h('div', { class: 'ui-skeleton ui-skeleton-avatar', style: 'width:32px;height:32px;border-radius:8px;' }),
          h('div', { style: 'flex:1;min-width:0;' },
            h('div', { class: 'ui-skeleton ui-skeleton-title', style: 'width:' + (42 + (si % 3) * 14) + '%;height:13px;' }),
            h('div', { class: 'ui-skeleton ui-skeleton-line', style: 'width:' + (28 + (si % 2) * 16) + '%;height:10px;' })),
          h('div', { class: 'ui-skeleton ui-skeleton-line', style: 'width:44px;height:24px;border-radius:99px;' })));
      }
      return skWrap;
    }
    var quiet = function (patch) { savePrefs({ quietHours: Object.assign({}, p.quietHours, patch) }); };
    var rows = CATS.filter(function (c) { return c.id; }).map(function (c, i) {
      var channel = p.channels[c.id] || {};
      var locked = c.id === 'sec';
      return h('div', { class: 'nt-pt', style: '--i:' + i },
        h('span', { class: 'nt-nm' }, h('span', { class: 'nt-cic' }, icon(locked ? 'lock' : c.icon, 15)),
          h('span', {}, h('b', { text: c.label }), locked ? h('small', { text: 'Always on: they protect your account.' }) : null)),
        h('span', { class: 'nt-cell' }, switchNode(c.label + ' in Muster', true, null, true)),
        h('span', { class: 'nt-cell' }, switchNode(c.label + ' by email', locked || channel.email, function (on) {
          var patch = {};
          patch[c.id] = { email: on };
          savePrefs({ channels: patch });
        }, locked)),
        h('span', { class: 'nt-cell' }, switchNode(c.label + ' on phone, coming soon', false, null, true)));
    });
    return h('div', { class: 'nt-st' },
      h('div', { class: 'nt-card', style: '--i:0' },
        h('div', { class: 'nt-pt nt-th' }, h('span', { text: 'Category' }), h('span', { text: 'In Muster' }), h('span', { text: 'Email' }), h('span', { text: 'Phone (soon)' })), rows),
      h('div', {},
        h('div', { class: 'nt-card nt-side2', style: '--i:1' }, h('h3', { text: 'Quiet hours' }), h('p', { text: 'No email copies in these hours. Muster still shows the notice.' }),
          h('div', { class: 'nt-row2' }, h('span', { class: 'nt-fill', text: 'On' }), switchNode('Quiet hours', p.quietHours.on, function (on) { quiet({ on: on }); })),
          h('div', { class: 'nt-row2' }, h('span', { class: 'nt-fill', text: 'From' }), timeInput('Quiet from', p.quietHours.from, function (v) { quiet({ from: v }); })),
          h('div', { class: 'nt-row2' }, h('span', { class: 'nt-fill', text: 'To' }), timeInput('Quiet to', p.quietHours.to, function (v) { quiet({ to: v }); }))),
        h('div', { class: 'nt-card nt-side2', style: '--i:2' }, h('h3', { text: 'Daily digest' }),
          h('div', { class: 'nt-row2' }, h('span', { class: 'nt-fill', text: 'Send one summary a day' }), switchNode('Daily digest', p.digest === 'daily', function (on) { savePrefs({ digest: on ? 'daily' : 'off' }); }))),
        h('div', { class: 'nt-card nt-side2', style: '--i:3' }, h('h3', { text: 'Phone alerts' }), h('p', { text: 'Coming soon. Muster has no phone alerts yet.' }))));
  }

  function draw() {
    var s = state;
    if (!s) return;
    var sum = s.summary || { unread: 0, needsYou: 0 };
    var root = h('div', { class: 'ntf' },
      h('div', { class: 'nt-hd' },
        h('div', {}, h('h1', { text: 'Notifications' }),
          h('div', { class: 'nt-sub' }, h('span', {}, h('b', { text: String(sum.unread) }), ' new'), h('span', { class: 'nt-sep' }),
            h('span', {}, h('b', { text: String(sum.needsYou) }), ' need you'), h('span', { class: 'nt-sep' }), h('span', { text: 'Kept for 90 days after you read them' }))),
        h('span', { class: 'nt-fill' }),
        h('div', { class: 'nt-seg', role: 'group', 'aria-label': 'View' },
          h('button', { type: 'button', 'aria-pressed': String(s.view === 'inbox'), onclick: function () { s.view = 'inbox'; draw(); } }, icon('inbox', 15), 'Inbox'),
          h('button', { type: 'button', 'aria-pressed': String(s.view === 'circulars'), onclick: function () { s.view = 'circulars'; draw(); loadCirculars(); } }, icon('bookmark', 15), 'Circulars'),
          h('button', { type: 'button', 'aria-pressed': String(s.view === 'settings'), onclick: function () { s.view = 'settings'; draw(); loadPrefs(); } }, icon('settings', 15), 'Settings')),
        h('button', { type: 'button', class: 'nt-btn sec', disabled: !sum.unread, onclick: function () {
          var s0 = state;
          call('POST', '/read', s0.cat ? { cat: s0.cat } : {}).then(function () {
            if (state !== s0) return;
            s0.rows.forEach(function (r) {
              if (!s0.cat || r.category === s0.cat) r.state = 'read';
            });
            if (!s0.cat && s0.summary) {
              s0.summary.unread = 0;
              setBadge(0);
            }
            load(true);
          }).catch(function () { say('Could not mark them read.'); });
        } }, icon('check', 15), 'Mark all read')),
      h('div', { class: 'nt-mine' }, icon('shield', 16), h('span', {}, 'Only notices addressed to ', h('b', { text: s.name })),
        h('span', { class: 'rp r-' + s.roleKey, text: ROLE_NAMES[s.roleKey] }), h('span', { class: 'nt-fill' }), h('span', { text: s.scope })),
      h('div', { class: 'nt-sr', 'aria-live': 'polite', text: s.fresh ? s.fresh + ' new notices' : '' }),
      s.view === 'settings' ? settingsView() : (s.view === 'circulars' ? circularsView() : inboxView()));
    // Entry animations only for the first paint and for rows arriving after the skeleton.
    var animate = !s.drawn || (s.wasLoading && !s.loading);
    if (s.drawn) root.classList.add('hd-still');
    s.drawn = true;
    s.wasLoading = s.loading;
    if (!animate) root.classList.add('still');
    var keepFocus = s.focusSearch || (global.document.activeElement && global.document.activeElement.type === 'search' && s.el.contains(global.document.activeElement));
    s.el.replaceChildren(root);
    if (keepFocus) {
      var input = s.el.querySelector('input[type="search"]');
      if (input) { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); }
      s.focusSearch = false;
    }
  }

  // ── bell and live updates ──
  function setBadge(count) {
    var badge = bell.badgeId && global.document.getElementById(bell.badgeId);
    if (!badge) return;
    badge.textContent = String(count);
    badge.style.display = count ? 'flex' : 'none';
    if (global.MusterSidebar && typeof global.MusterSidebar.sync === 'function') {
      global.MusterSidebar.sync();
    }
  }
  function refreshBell() {
    if (!token()) return;
    call('GET', '/summary').then(function (out) {
      var unread = out.data.unread;
      setBadge(unread);
      // New rows never push the list down while someone is reading: offer them instead.
      if (state && !state.loading && state.summary && unread > state.summary.unread) {
        state.fresh = unread - state.summary.unread;
        draw();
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
    };
    ws.onclose = function (event) {
      if (bell.socket !== ws) return;
      bell.socket = null;
      if (event.code === 4401) return; // the session ended
      global.setTimeout(function () { if (!bell.socket && bell.badgeId) connect(); }, bell.retry);
      bell.retry = Math.min(bell.retry * 2, 60000);
    };
  }
  function watchBell(opts) {
    bell.badgeId = opts.badgeId;
    if (bell.timer) return;
    bell.timer = global.setInterval(refreshBell, 60000);
    refreshBell();
    connect();
  }

  function mount(opts) {
    unmount();
    var user = typeof global.getUser === 'function' ? global.getUser() : null;
    state = {
      el: opts.el, portal: opts.portal, view: 'inbox', tab: 'all', cat: '', noticeType: '', q: '', limit: 50, seq: 0,
      rows: [], total: 0, summary: null, prefs: null, circulars: [], circularsLoading: false, circularsError: false, open: null, loading: true, error: false, fresh: 0,
      name: (user && (user.fullName || user.name || user.username)) || 'you',
      roleKey: roleKeyOf(user, opts.portal),
      scope: (user && (user.department || user.deptName || user.className)) || ''
    };
    var wanted = new URLSearchParams(global.location.search).get('n');
    if (wanted && /^[a-f0-9]{24}$/.test(wanted)) state.open = wanted;
    load();
    loadPrefs();
  }
  function unmount() {
    if (!state) return;
    state.el.replaceChildren();
    state = null;
  }
  global.addEventListener('pagehide', function () {
    if (bell.socket) { var ws = bell.socket; bell.socket = null; ws.close(); }
  });

  global.MusterNotifications = { mount: mount, unmount: unmount, watchBell: watchBell };
})(window);
