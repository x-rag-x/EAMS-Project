/* public/js/pages/admin.grievance.js
 * Admin "Grievances" (muster-features Grievances §5): inbox, board and insights over /api/grievances.
 * The server decides scope and rights; this file only draws what it answers.
 * Every value written into HTML goes through esc().
 */
(function () {
  'use strict';

  var G = window.MusterGriev;
  var API = '/api/grievances';

  var state = {
    view: 'inbox', tab: 'inbox', q: '', status: '', category: '', priority: '', showFilters: false,
    rows: [], meta: null, summary: null, selected: {}, current: null, canEdit: false,
    compose: 'reply', menu: '', modal: null, drafts: {}, files: [], insights: null, board: [], tables: {},
    loading: false, error: ''
  };
  var root = null;
  var searchTimer = null;
  var loadSeq = 0;
  var lastRenderedView = null;

  var TEMPLATES = [
    'We are looking into it and will update you today.',
    'Could you share the date, class and period?',
    'This has been corrected. Please check the record and confirm.'
  ];

  /* ── helpers ── */
  var esc = function (s) { return window.escapeHtml(s === null || s === undefined ? '' : String(s)); };
  var icon = function (name, size) { return '<re-icon icon="' + name + '" size="' + (size || 14) + '"></re-icon>'; };
  var toast = function (text, kind) { if (window.showToast) window.dbToast(text, kind); };
  var errToast = function (text, err) { if (window.dbToast) window.dbToast(text, 'error', err); };

  function request(path, options) {
    return window.api(API + path, options || {}).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok || body.error) {
          var err = new Error(body.error || ('Server error ' + r.status));
          err.status = r.status;
          throw err;
        }
        return body;
      });
    });
  }
  function send(method, path, body) {
    var json = !(body instanceof FormData);
    return request(path, { method: method, headers: json ? { 'Content-Type': 'application/json' } : {}, body: json ? JSON.stringify(body || {}) : body });
  }

  function query(extra) {
    var params = [];
    var add = function (k, v) { if (v) params.push(k + '=' + encodeURIComponent(v)); };
    add('view', state.tab);
    add('q', state.q.length >= 2 ? state.q : '');
    add('status', state.status);
    add('category', state.category);
    add('priority', state.priority);
    Object.keys(extra || {}).forEach(function (k) { add(k, extra[k]); });
    return params.length ? '?' + params.join('&') : '';
  }

  function avatar(name, roleKey, size) {
    return '<span class="av av-' + (size || 's') + ' r-' + esc(roleKey || 'fac') + '">' + esc(G.initials(name)) + '</span>';
  }

  function chip(ticket) {
    if (ticket.status === 'resolved' || ticket.status === 'closed') {
      return '<span class="sla done">' + (ticket.status === 'closed' ? 'Closed' : 'Resolved') + (ticket.resolvedAt ? ' ' + esc(G.shortDate(ticket.resolvedAt)) : '') + '</span>';
    }
    if (ticket.status === 'declined') return '<span class="sla dec">Declined' + (ticket.decline ? ' ' + esc(G.shortDate(ticket.decline.at)) : '') + '</span>';
    var c = G.dueChip(ticket);
    return c ? '<span class="sla ' + c.tone + '">' + (c.tone === 'over' ? icon('alert-triangle', 12) : icon('clock', 12)) + ' ' + esc(c.text) + '</span>' : '';
  }

  /* ── loading ── */
  function loadSummary() {
    return request('/summary').then(function (b) {
      state.summary = b.data;
      badge(b.data.open);
    }).catch(function () { state.summary = null; });
  }

  function badge(count) {
    var el = document.getElementById('sn-grievance-badge');
    if (!el) return;
    el.textContent = count;
    el.style.display = count > 0 ? 'inline-block' : 'none';
  }

  /** The sidebar badge, from the list itself so people without the tab cause no refused calls. */
  function fetchBadge() {
    request('?limit=1').then(function (b) {
      badge(b.meta && b.meta.counts ? b.meta.counts.inbox : 0);
    }).catch(function () {});
  }

  function loadList(keepCurrent) {
    var seq = ++loadSeq;
    state.loading = true;
    return request(query({ limit: 100 })).then(function (b) {
      if (seq !== loadSeq) return;
      state.rows = b.data;
      state.meta = b.meta;
      state.loading = false;
      state.error = '';
      var ids = state.rows.map(function (r) { return r.id; });
      Object.keys(state.selected).forEach(function (id) { if (ids.indexOf(id) === -1) delete state.selected[id]; });
      var wanted = keepCurrent && state.current ? state.current.id : ids[0];
      if (wanted) return openTicket(wanted);
      state.current = null;
      render();
    }).catch(function (err) {
      if (seq !== loadSeq) return;
      state.loading = false;
      state.error = err.status === 403 ? 'Grievances are not part of your access.' : 'Could not load grievances. Please try again.';
      render();
      if (err.status !== 403) errToast('Couldn’t load the grievances. Please try again.');
    });
  }

  function openTicket(id) {
    return request('/' + encodeURIComponent(id)).then(function (b) {
      if (!state.current || state.current.id !== b.data.id) {
        state.compose = 'reply';
        state.files = [];
      }
      state.current = b.data;
      state.canEdit = Boolean(b.meta && b.meta.canEdit);
      state.menu = '';
      render();
    }).catch(function (_dbErr) {
      state.current = null;
      render();
      errToast('Couldn’t open that grievance', _dbErr);
    });
  }

  function loadBoard() {
    var open = request('?view=inbox&limit=200');
    var done = request('?view=inbox&status=done&sortBy=updated&sortDir=desc&limit=100');
    return Promise.all([open, done]).then(function (res) {
      var weekAgo = Date.now() - 7 * 86400000;
      state.meta = res[0].meta;
      state.board = res[0].data.concat(res[1].data.filter(function (t) {
        return new Date(t.resolvedAt || (t.decline && t.decline.at) || t.updatedAt) >= weekAgo;
      }));
      render();
    }).catch(function (_dbErr) {
      state.error = 'Could not load the grievance board. Please try again.';
      render();
      errToast('Couldn’t load the grievances', _dbErr);
    });
  }

  function loadInsights() {
    return request('/insights').then(function (b) { state.insights = b.data; render(); })
      .catch(function () {
        state.error = 'Could not load grievance insights. Please try again.';
        render();
        errToast('Couldn’t load the grievance insights. Please try again.');
      });
  }

  function reload(keepCurrent) {
    var view = state.view === 'board' ? loadBoard() : state.view === 'insights' ? loadInsights() : loadList(keepCurrent);
    return Promise.all([view, loadSummary().then(render)]);
  }

  /* ── header and KPIs ── */
  function headerHtml() {
    var scope = state.meta && state.meta.scope ? state.meta.scope.label : '';
    var tab = function (key, label, ic) {
      var active = state.view === key;
      return '<button type="button" class="tab exec-tab-btn' + (active ? ' act' : '') + '" data-view="' + key + '" aria-pressed="' + active + '">' + icon(ic, 18) + '<span>' + label + '</span></button>';
    };
    return '<div class="grv-head"><div><h1>Grievances</h1>' +
      '<p>Requests and complaints from staff. Reply, assign and resolve in one place; teachers are told at every step.</p></div>' +
      '<div class="grv-head-r">' + (scope ? '<span class="scope">' + icon('shield') + ' Scope <b>' + esc(scope) + '</b></span>' : '') +
      '<div class="sw exec-sw grv-sw' + (lastRenderedView === state.view ? ' grv-no-pop' : '') + '" id="grv-view-sw" role="group" aria-label="Grievances view">' +
      '<i class="ind exec-tab-ind" id="grv-tab-ind" aria-hidden="true"></i>' +
      tab('inbox', 'Inbox', 'inbox') + tab('board', 'Board', 'layout') + tab('insights', 'Insights', 'bar-chart-2') +
      '</div>' +
      '<button type="button" class="btn sec" data-act="export">' + icon('download') + 'Export</button></div></div>';
  }

  function kpisHtml() {
    var s = state.summary;
    if (!s || state.view === 'insights') return '';
    var tile = function (cls, ic, value, label, act) {
      return '<button type="button" class="kpi ' + cls + '" data-kpi="' + act + '"><span class="kic">' + icon(ic, 18) + '</span><span><b>' + esc(value) + '</b><span>' + esc(label) + '</span></span></button>';
    };
    return '<div class="kpis">' +
      tile('', 'inbox', s.open, 'Open', 'open') +
      tile(s.overdue ? 'r' : '', 'alert-triangle', s.overdue, 'Past their target', 'overdue') +
      tile('a', 'user', s.unassigned, 'Nobody assigned', 'unassigned') +
      tile('b', 'clock', G.duration(s.medianFirstReplyMs), 'Median first reply', 'reply') +
      tile('', 'check-circle', s.closedThisMonth, 'Closed in ' + s.month, 'closed') + '</div>';
  }

  /* ── inbox: list ── */
  function listHtml() {
    var counts = (state.meta && state.meta.counts) || {};
    var tab = function (key, label) {
      return '<button type="button" data-tab="' + key + '" aria-pressed="' + (state.tab === key && !state.status) + '" class="' + (key === 'overdue' && counts[key] ? 'r' : '') + '">' + label + ' <em>' + (counts[key] || 0) + '</em></button>';
    };
    var options = function (map, current, all) {
      return '<option value="">' + all + '</option>' + Object.keys(map).map(function (k) {
        return '<option value="' + esc(k) + '"' + (current === k ? ' selected' : '') + '>' + esc(map[k]) + '</option>';
      }).join('');
    };
    var priorities = {};
    G.PRIORITIES.forEach(function (p) { priorities[p] = p; });
    var statuses = Object.assign({ done: 'Resolved, declined and closed' }, G.STATUS);
    var filters = state.showFilters
      ? '<div class="frow"><select data-filter="status" aria-label="Status">' + options(statuses, state.status, 'Open') + '</select>' +
        '<select data-filter="category" aria-label="Category">' + options(G.CATEGORIES, state.category, 'All categories') + '</select>' +
        '<select data-filter="priority" aria-label="Priority">' + options(priorities, state.priority, 'All priorities') + '</select></div>' : '';

    var items = state.rows.map(function (t) {
      var on = state.current && state.current.id === t.id;
      var checked = Boolean(state.selected[t.id]);
      return '<div class="tk' + (on ? ' on' : '') + (checked ? ' sel' : '') + '">' +
        '<input type="checkbox" class="cb2" data-check="' + esc(t.id) + '"' + (checked ? ' checked' : '') + ' aria-label="Select ' + esc(t.ticketNo) + '">' +
        '<button type="button" class="tkb" data-open="' + esc(t.id) + '">' +
        '<span class="r1"><span class="pd ' + esc(t.priority) + '"></span><span class="mono">' + esc(t.ticketNo || '—') + '</span><span>· ' + esc(t.priority) + '</span><span class="ago">' + esc(G.age(t.createdAt)) + '</span></span>' +
        '<span class="sj">' + esc(t.subject) + '</span>' +
        '<span class="r3 rolec">' + avatar(t.filer.name, t.filer.roleKey) + '<span class="nm">' + esc(t.filer.name) + (t.filer.dept ? ' · ' + esc(t.filer.dept) : '') + '</span>' + chip(t) + '</span>' +
        '<span class="r3 rolec"><span class="cat">' + esc(t.categoryLabel) + '</span><span class="who">' +
        (t.assignee ? avatar(t.assignee.name, t.assignee.roleKey) : '<span class="nobody" title="Nobody assigned">?</span>') + '</span></span>' +
        '</button></div>';
    }).join('');

    var listBody;
    if (state.loading && !state.rows.length) {
      var skRows = [];
      for (var s = 0; s < 6; s++) {
        skRows.push(
          '<div class="ui-skeleton-row" style="margin:8px 10px;border-radius:12px;" aria-hidden="true">'
          + '<div class="ui-skeleton ui-skeleton-avatar" style="width:32px;height:32px;"></div>'
          + '<div style="flex:1;min-width:0;">'
          + '<div class="ui-skeleton ui-skeleton-title" style="width:' + (55 + (s % 3) * 12) + '%;height:12px;"></div>'
          + '<div class="ui-skeleton ui-skeleton-line" style="width:' + (35 + (s % 2) * 15) + '%;height:10px;"></div>'
          + '</div>'
          + '</div>'
        );
      }
      listBody = '<div class="ui-skeleton-list" aria-busy="true" aria-label="Loading grievances">' + skRows.join('') + '</div>';
    } else {
      listBody = items || '<p class="none">No grievances match.</p>';
    }

    return '<section class="pane lst" aria-label="Grievance list"><div class="ltool"><div class="tabs">' +
      tab('inbox', 'Open') + tab('mine', 'Mine') + tab('unassigned', 'Unassigned') + tab('overdue', 'Overdue') +
      '</div><div class="srow"><label class="srch">' + icon('search', 15) + '<input type="search" id="grv-q" maxlength="64" placeholder="Search ID, teacher or words" value="' + esc(state.q) + '"></label>' +
      '<button type="button" class="ib" data-act="filters" aria-expanded="' + state.showFilters + '" aria-label="Filters">' + icon('filter', 15) + '</button></div>' + filters + '</div>' +
      '<div class="list">' + listBody + '</div>' +
      '<div class="lfoot">Sorted by due time · ' + ((state.meta && state.meta.total) || 0) + ' shown</div></section>';
  }

  /* ── inbox: conversation ── */
  function menuHtml(name, items, right) {
    if (state.menu !== name) return '';
    return '<div class="menu' + (right ? ' r' : '') + '" role="menu">' + items + '</div>';
  }

  function allowedStatuses(t) {
    if (G.OPEN.indexOf(t.status) === -1) return [];
    var list = ['resolved', 'declined'];
    if (t.status === 'new') list.push('progress', 'waiting');
    if (t.status === 'progress') list.push('waiting');
    return list;
  }

  function messagesHtml(t) {
    var messages = (t.messages || []).slice();
    var filed = messages.length && messages[0].kind === 'reply' && !messages[0].body ? messages.shift() : null;
    var files = function (list) {
      if (!list || !list.length) return '';
      return '<div class="att">' + list.map(function (a) {
        return '<button type="button" data-file="' + esc(a.id) + '" data-name="' + esc(a.name) + '">' + esc(a.name) + '</button>';
      }).join('') + '</div>';
    };
    var msg = function (name, roleKey, when, body, attachments, note) {
      var staff = roleKey !== 'fac';
      return '<article class="msg rolec' + (note ? ' note' : staff ? ' adm' : '') + '">' + avatar(name, roleKey, 'm') + '<div>' +
        '<div class="mh"><b>' + esc(name) + '</b><span class="rp r-' + esc(roleKey) + '">' + esc(G.ROLES[roleKey] || 'Faculty') + '</span>' +
        (note ? '<span class="internal">Internal</span>' : '') + '<span>' + esc(G.dateTime(when)) + '</span></div>' +
        (body ? '<div class="bub">' + esc(body) + '</div>' : '') + files(attachments) + '</div></article>';
    };
    var eventText = function (m) {
      var e = m.event;
      if (e.type === 'status') return 'Status: ' + (G.STATUS[e.to] || e.to);
      if (e.type === 'assignee') return e.to ? 'Assigned to ' + e.to : 'Unassigned';
      if (e.type === 'priority') return 'Priority set to ' + e.to;
      return 'Category: ' + e.to;
    };
    return msg(t.filer.name, t.filer.roleKey, t.createdAt, t.detail, filed && filed.attachments) +
      messages.map(function (m) {
        if (m.kind === 'event') return '<div class="sys">' + esc(eventText(m)) + ' · ' + esc(m.author.name) + ' · ' + esc(G.dateTime(m.createdAt)) + '</div>';
        return msg(m.author.name, m.author.roleKey, m.createdAt, m.body, m.attachments, m.kind === 'note');
      }).join('');
  }

  function composerHtml(t) {
    if (!state.canEdit) return '<div class="comp"><p class="none">You can read this grievance. Replying needs edit access.</p></div>';
    var canReply = G.OPEN.indexOf(t.status) !== -1 || t.status === 'resolved';
    var kind = canReply ? state.compose : 'note';
    var first = String(t.filer.name).replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, '').split(' ')[0];
    var tabs = (canReply ? '<button type="button" data-compose="reply" aria-pressed="' + (kind === 'reply') + '">' + icon('send', 13) + 'Reply to ' + esc(first) + '</button>' : '') +
      '<button type="button" data-compose="note" aria-pressed="' + (kind === 'note') + '">' + icon('edit-3', 13) + 'Internal note</button>' +
      '<span class="vis">' + icon('eye', 12) + ' ' + (kind === 'note' ? 'Only admins see this' : esc(first) + ' sees this reply') + '</span>';

    var primary;
    if (kind === 'note') primary = '<button type="button" class="btn noteb" data-send="note">' + icon('edit-3') + 'Add note</button>';
    else if (t.status === 'new' || t.status === 'progress') {
      primary = '<span class="split"><button type="button" class="btn pri" data-send="waiting">' + icon('send') + 'Send, set to Waiting on teacher</button>' +
        '<button type="button" class="more" data-menu="send" aria-label="Send with another status">' + '<i class="caret"></i>' + '</button></span>' +
        menuHtml('send', '<button type="button" class="mi" data-send="reply">' + (t.status === 'new' ? 'Send, set to In progress' : 'Send, keep In progress') + '</button>', true);
    } else primary = '<button type="button" class="btn pri" data-send="reply">' + icon('send') + 'Send reply</button>';

    var names = state.files.map(function (f) { return f.name; }).join(', ');
    return '<div class="comp' + (kind === 'note' ? ' note' : '') + '"><div class="ctabs">' + tabs + '</div>' +
      '<textarea class="ta" id="grv-text" maxlength="4000" placeholder="' + (kind === 'note' ? 'A note for the other admins' : 'Write your reply') + '">' + esc(state.drafts[t.id + ':' + kind] || '') + '</textarea>' +
      '<div class="crow"><span class="ddw"><button type="button" class="btn ghost sm" data-menu="templates">' + icon('zap', 13) + 'Templates</button>' +
      (state.menu === 'templates' ? '<div class="tpl"><h6>Templates</h6>' + TEMPLATES.map(function (text, i) { return '<button type="button" class="mi" data-template="' + i + '">' + esc(text) + '</button>'; }).join('') + '</div>' : '') +
      '</span><label class="btn ghost sm attach" title="PDF, JPG or PNG, up to 3 files of 5 MB">Attach<input type="file" id="grv-files" multiple accept=".pdf,.jpg,.jpeg,.png" hidden></label>' +
      '<span class="picked">' + esc(names) + '</span><span class="push ddw">' + primary + '</span></div></div>';
  }

  function conversationHtml() {
    var t = state.current;
    if (!t) return '<section class="pane cv"><p class="none">Choose a grievance to read it.</p></section>';
    var allowed = state.canEdit ? allowedStatuses(t) : [];
    var statusItems = ['new', 'progress', 'waiting', 'resolved', 'declined'].map(function (key) {
      var on = t.status === key;
      return '<button type="button" class="mi' + (on ? ' on' : '') + '" data-status="' + key + '"' + (!on && allowed.indexOf(key) === -1 ? ' disabled' : '') + '><span>' + esc(G.STATUS[key]) + '<small>' + esc(G.STATUS_HELP[key]) + '</small></span></button>';
    }).join('');
    var assignItems = state.assignees
      ? '<button type="button" class="mi" data-assign="">Unassigned</button>' + state.assignees.map(function (p) {
        return '<button type="button" class="mi rolec' + (t.assigneeId === p.id ? ' on' : '') + '" data-assign="' + esc(p.id) + '">' + avatar(p.name, p.roleKey) + esc(p.name) + '</button>';
      }).join('')
      : (window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<p class="none">Loading…</p>');
    var priorityItems = G.PRIORITIES.map(function (p) {
      return '<button type="button" class="mi' + (t.priority === p ? ' on' : '') + '" data-priority="' + p + '"><span class="pd ' + p + '"></span>' + p + '</button>';
    }).join('');
    var open = G.OPEN.indexOf(t.status) !== -1;
    var link = t.link ? '<div class="lk"><span class="lic">' + icon('check-circle', 18) + '</span><span><small>Linked · ' + esc(t.link.kind === 'leave' ? 'Leave' : 'Class') + '</small><b>' + esc(t.link.label) + '</b></span></div>' : '';
    var dis = state.canEdit ? '' : ' disabled';

    return '<section class="pane cv" aria-label="Conversation"><div class="cvh"><div class="r1"><span class="mono">' + esc(t.ticketNo || '—') + '</span><span>· Filed ' + esc(G.dateTime(t.createdAt)) + '</span><span>· ' + esc(t.categoryLabel) + '</span></div>' +
      '<h2>' + esc(t.subject) + '</h2><div class="r3 rolec">' +
      '<span class="ddw"><button type="button" class="dd" data-menu="status"' + dis + '><span class="dot ' + esc(t.status) + '"></span>' + esc(G.STATUS[t.status]) + '<i class="caret"></i>' + '</button>' + menuHtml('status', statusItems) + '</span>' +
      '<span class="ddw"><button type="button" class="dd" data-menu="assign"' + dis + '>' + (t.assignee ? avatar(t.assignee.name, t.assignee.roleKey) + esc(t.assignee.name) : 'Unassigned') + '<i class="caret"></i>' + '</button>' + menuHtml('assign', assignItems) + '</span>' +
      '<span class="ddw"><button type="button" class="dd" data-menu="priority"' + dis + '><span class="pd ' + esc(t.priority) + '"></span>' + esc(t.priority) + '</button>' + menuHtml('priority', priorityItems) + '</span>' +
      (state.canEdit && open ? '<span class="push"><button type="button" class="btn ghost sm" data-act="decline">Decline</button><button type="button" class="btn pri sm" data-act="resolve">' + icon('check') + 'Resolve</button></span>' : '') +
      '</div></div><div class="thread">' + link + messagesHtml(t) + '</div>' + composerHtml(t) + '</section>';
  }

  /* ── inbox: details ── */
  function detailsHtml() {
    var t = state.current;
    if (!t) return '<aside class="pane det"></aside>';
    var s = t.filer.stats || {};
    var due = '';
    if (G.OPEN.indexOf(t.status) !== -1 && t.due) {
      var used = G.timeUsed(t);
      var c = G.dueChip(t);
      var tone = c && c.tone === 'over' ? 'over' : used < 50 ? 'ok' : '';
      due = '<div class="dsec"><h6>Due</h6><div class="slab"><span class="ring ' + tone + '" style="--p:' + used + '"><svg viewBox="0 0 52 52"><circle class="bg" cx="26" cy="26" r="21"></circle><circle class="fgc" cx="26" cy="26" r="21"></circle></svg><em>' + used + '%</em></span>' +
        '<span><b>' + esc(c ? c.text : '') + '</b><span>' + esc(t.priority) + ': resolve by ' + esc(G.dateTime(t.due.resolveBy)) + '</span></span></div></div>';
    }
    var kv = function (k, v) { return '<div class="kv"><span>' + k + '</span><b>' + esc(v) + '</b></div>'; };
    var history = [['Filed', 'by ' + t.filer.name + ' · ' + G.dateTime(t.createdAt)]].concat((t.messages || []).filter(function (m) { return m.kind === 'event'; }).map(function (m) {
      var e = m.event;
      var what = e.type === 'status' ? G.STATUS[e.to] || e.to : e.type === 'assignee' ? (e.to ? 'Assigned to ' + e.to : 'Unassigned') : e.type === 'priority' ? 'Priority ' + e.to : e.to;
      return [what, m.author.name + ' · ' + G.dateTime(m.createdAt)];
    }));
    return '<aside class="pane det"><div class="dsec"><h6>Teacher</h6><div class="tch rolec">' + avatar(t.filer.name, t.filer.roleKey, 'm') + '<span><b>' + esc(t.filer.name) + '</b><span>' + esc([t.filer.designation, t.filer.dept].filter(Boolean).join(' · ')) + '</span></span></div>' +
      '<div class="tstats"><div><b>' + (s.open || 0) + '</b><span>open</span></div><div><b>' + (s.thisYear || 0) + '</b><span>this year</span></div><div><b>' + esc(G.duration(s.avgCloseMs)) + '</b><span>avg. close</span></div></div></div>' + due +
      '<div class="dsec"><h6>Details</h6>' + kv('Category', t.categoryLabel) + kv('Priority', t.priority) + kv('Department', t.filer.dept || '—') +
      (t.watchers && t.watchers.length ? kv('Also told', t.watchers.map(function (w) { return w.name; }).join(', ')) : '') + '</div>' +
      '<div class="dsec"><h6>History</h6><ul class="hist">' + history.map(function (h) { return '<li><span><b>' + esc(h[0]) + '</b> ' + esc(h[1]) + '</span></li>'; }).join('') + '</ul></div></aside>';
  }

  function inboxHtml() {
    var filtered = state.q || state.status || state.category || state.priority || state.tab !== 'inbox';
    if (!state.loading && !state.rows.length && !filtered) {
      return '<div class="empty"><span class="eic">' + icon('check-circle', 34) + '</span><b>Nothing waiting for you</b><span>Every grievance in your reach has been dealt with.</span><button type="button" class="btn sec" data-kpi="closed">See closed grievances</button></div>';
    }
    return '<div class="inbox">' + listHtml() + conversationHtml() + detailsHtml() + '</div>';
  }

  /* ── board ── */
  function boardHtml() {
    var columns = [['new', 'New'], ['progress', 'In progress'], ['waiting', 'Waiting on teacher'], ['done', 'Closed this week']];
    return '<div class="board">' + columns.map(function (col) {
      var cards = state.board.filter(function (t) { return col[0] === 'done' ? G.OPEN.indexOf(t.status) === -1 : t.status === col[0]; });
      return '<section class="col" data-col="' + col[0] + '"><div class="colh">' + col[1] + ' <em>' + cards.length + '</em></div><div class="colb">' + cards.map(function (t) {
        return '<button type="button" class="bcard" draggable="' + (G.OPEN.indexOf(t.status) !== -1) + '" data-card="' + esc(t.id) + '">' +
          '<span class="r1"><span class="pd ' + esc(t.priority) + '"></span><span class="mono">' + esc(t.ticketNo || '—') + '</span></span><b>' + esc(t.subject) + '</b>' +
          '<span class="r3 rolec">' + avatar(t.filer.name, t.filer.roleKey) + '<span class="nm">' + esc(t.filer.name) + '</span>' + chip(t) + '</span></button>';
      }).join('') + '</div></section>';
    }).join('') + '</div>';
  }

  /* ── insights: single-series charts, one axis each, with a hover value and a table ── */
  function tableHtml(head, rows) {
    return '<table class="vtbl"><thead><tr>' + head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
  }

  function chartCard(key, title, note, chart, head, rows) {
    var table = state.tables[key];
    return '<section class="card2"><div class="chd"><b>' + title + '</b><span>' + esc(note) + '</span></div>' +
      (rows.length ? (table ? tableHtml(head, rows) : chart) : '<p class="none">Nothing to show yet.</p>') +
      (rows.length ? '<div class="tview"><button type="button" data-table="' + key + '">' + (table ? 'View as chart' : 'View as table') + '</button></div>' : '') + '</section>';
  }

  function categoryChart(list) {
    var max = Math.max.apply(null, list.map(function (c) { return c.count; }).concat(1));
    return '<div class="hbs">' + list.map(function (c) {
      var width = Math.round(c.count / max * 100);
      return '<div class="hb" title="' + esc(c.label + ': ' + c.count) + '"><span>' + esc(c.label) + '</span><span class="tr"><i style="width:' + width + '%"></i></span><em>' + c.count + '</em></div>';
    }).join('') + '</div>';
  }

  function weeklyChart(weeks) {
    var hours = weeks.map(function (w) { return Math.round(w.medianMs / 360000) / 10; });
    var top = Math.max(1, Math.ceil(Math.max.apply(null, hours.concat(1))));
    var x = function (i) { return weeks.length === 1 ? 50 : 3 + i * (94 / (weeks.length - 1)); };
    var y = function (h) { return 100 - h / top * 100; };
    var grid = [0, 0.25, 0.5, 0.75, 1].map(function (f) {
      return '<div class="gl" style="bottom:' + (f * 100) + '%"><span>' + Math.round(top * f * 10) / 10 + ' h</span></div>';
    }).join('');
    var path = hours.map(function (h, i) { return (i ? 'L' : 'M') + x(i) + ' ' + y(h); }).join(' ');
    var dots = hours.map(function (h, i) {
      return '<span class="pt" style="left:' + x(i) + '%;top:' + y(h) + '%" title="' + esc('Week of ' + G.shortDate(weeks[i].week) + ': ' + h + ' h, ' + weeks[i].count + ' replied') + '">' +
        (i === hours.length - 1 ? '<span class="vl">' + h + ' h</span>' : '') + '</span>';
    }).join('');
    return '<div class="lc">' + grid + '<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="' + path + '" vector-effect="non-scaling-stroke"></path></svg>' + dots + '</div>' +
      '<div class="xl">' + weeks.map(function (w) { return '<span>' + esc(G.shortDate(w.week)) + '</span>'; }).join('') + '</div>';
  }

  function deptChart(list) {
    var max = Math.max.apply(null, list.map(function (d) { return d.count; }).concat(1));
    return '<div class="vbs">' + list.map(function (d) {
      return '<div class="vb" title="' + esc(d.dept + ': ' + d.count + ' open') + '"><em>' + d.count + '</em><i style="height:' + Math.round(d.count / max * 85) + '%"></i></div>';
    }).join('') + '</div><div class="vbl">' + list.map(function (d) { return '<span title="' + esc(d.dept) + '">' + esc(d.dept) + '</span>'; }).join('') + '</div>';
  }

  function insightsHtml() {
    var d = state.insights;
    if (!d) return window.MusterSkeleton ? window.MusterSkeleton.page(4, 3) : '<p class="none">Loading…</p>';
    var tile = function (label, value, note) { return '<div class="it"><span>' + label + '</span><b>' + esc(value) + '</b><small>' + esc(note) + '</small></div>'; };
    var weeks = d.weekly.slice(-8);
    var open = d.openByDept.reduce(function (n, x) { return n + x.count; }, 0);
    var repeats = d.repeats.map(function (r) {
      return '<div class="rep"><span class="ric">' + icon('refresh', 17) + '</span><span><b>' + esc(r.link || r.category) + '</b><small>' + r.count + ' grievances · ' + esc(r.filer) + ' · ' + esc(r.category) + '</small></span>' +
        '<button type="button" class="btn sec sm" data-goto="' + esc(r.latestId) + '">See latest</button></div>';
    }).join('');
    return '<div class="ins"><div class="itiles">' +
      tile('Filed', d.tiles.filed, 'since ' + G.shortDate(d.from)) +
      tile('Median time to resolve', G.duration(d.tiles.medianResolveMs), d.tiles.resolved + ' resolved') +
      tile('Closed within target', d.tiles.withinTargetPct === null ? '—' : d.tiles.withinTargetPct + '%', 'target set per priority') +
      tile('Reopened', d.tiles.reopened, 'reopened by the teacher') + '</div><div class="igrid">' +
      chartCard('cat', 'By category', 'last 6 months', categoryChart(d.byCategory), ['Category', 'Grievances'], d.byCategory.map(function (c) { return [c.label, c.count]; })) +
      chartCard('week', 'Median first reply', 'hours, by week filed', weeklyChart(weeks), ['Week of', 'Median first reply', 'Replied'], weeks.map(function (w) { return [G.shortDate(w.week), G.duration(w.medianMs), w.count]; })) +
      chartCard('dept', 'Open now, by department', open + ' open', deptChart(d.openByDept), ['Department', 'Open'], d.openByDept.map(function (x) { return [x.dept, x.count]; })) +
      '<section class="card2"><div class="chd"><b>Keeps coming back</b><span>same record, 3 or more times</span></div>' + (repeats || '<p class="none">Nothing repeats.</p>') + '</section></div></div>';
  }

  /* ── bulk bar and modals ── */
  function bulkHtml() {
    var ids = Object.keys(state.selected);
    if (!ids.length || state.view !== 'inbox') return '';
    var priorities = G.PRIORITIES.map(function (p) { return '<button type="button" class="mi" data-bulk="priority" data-value="' + p + '">' + p + '</button>'; }).join('');
    return '<div class="bulk" role="toolbar" aria-label="Selected grievances"><b>' + ids.length + ' selected</b>' +
      '<button type="button" data-bulk="assign_me">' + icon('user') + 'Assign to me</button><button type="button" data-bulk="progress">' + icon('refresh') + 'Mark in progress</button>' +
      '<span class="ddw"><button type="button" data-menu="bulkpri">' + icon('flag') + 'Priority</button>' + (state.menu === 'bulkpri' ? '<div class="menu up">' + priorities + '</div>' : '') + '</span>' +
      '<hr><button type="button" data-act="clear">Clear</button></div>';
  }

  function modalHtml() {
    var m = state.modal;
    var t = state.current;
    if (!m || !t) return '';
    var first = String(t.filer.name).replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, '').split(' ')[0];
    var resolving = m.type === 'resolve';
    var head = '<div class="dh"><span class="hic' + (resolving ? '' : ' red') + '">' + icon(resolving ? 'check-circle' : 'x-circle', 20) + '</span><div><h3>' + (resolving ? 'Resolve ' : 'Decline ') + esc(t.ticketNo || '') + '</h3><p>' + esc(t.subject) + '</p></div>' +
      '<button type="button" class="ib x" data-act="close" aria-label="Close">' + icon('x', 16) + '</button></div>';
    var body;
    if (resolving) {
      body = '<label class="fl" for="grv-m-text">What you did <i>· ' + esc(first) + ' sees this</i></label><textarea class="ta" id="grv-m-text" maxlength="4000">' + esc(m.text) + '</textarea>' +
        '<label class="chk"><input type="checkbox" id="grv-m-ask"' + (m.ask ? ' checked' : '') + '><span>Ask ' + esc(first) + ' to confirm<small>If there is no reply in 3 days it closes by itself. ' + esc(first) + ' can still reopen it.</small></span></label>' +
        '<label class="fl">Tell ' + esc(first) + ' by</label><div class="chans"><span class="chan on">' + icon('bell') + 'Muster notification</span>' +
        '<button type="button" class="chan' + (m.email ? ' on' : '') + '" data-act="email" aria-pressed="' + m.email + '">' + icon('mail') + 'Email</button></div>' +
        '<div class="prev"><h6>What ' + esc(first) + ' will see</h6><div class="pn"><span class="pic">' + icon('ticket', 16) + '</span><div><b>' + esc(t.ticketNo || '') + ' resolved' + (m.ask ? ' · please confirm' : '') + '</b><span id="grv-m-prev">' + esc(m.text || 'Your summary appears here.') + '</span></div></div></div>';
    } else {
      body = '<label class="fl">Reason</label><div class="rsn">' + Object.keys(G.DECLINE).map(function (k) {
        return '<button type="button" data-reason="' + k + '" aria-pressed="' + (m.reason === k) + '">' + esc(G.DECLINE[k]) + '</button>';
      }).join('') + '</div><label class="fl" for="grv-m-text">Message to ' + esc(first) + ' <i>· needed</i></label><textarea class="ta" id="grv-m-text" maxlength="4000">' + esc(m.text) + '</textarea>';
    }
    var ready = m.text.trim() && (resolving || m.reason) && !m.busy;
    return '<div class="mscrim"><div class="dlg" role="dialog" aria-modal="true">' + head + '<div class="db">' + body + '</div>' +
      '<div class="df"><span class="lft">Logged with your name. Internal notes are not shared.</span><span class="push"><button type="button" class="btn sec" data-act="close">Cancel</button>' +
      '<button type="button" class="btn ' + (resolving ? 'pri' : 'dangerS') + '" data-act="confirm"' + (ready ? '' : ' disabled') + '>' + (resolving ? 'Resolve and notify' : 'Decline and notify') + '</button></span></div></div></div>';
  }

  function syncViewIndicator(animate, prevRect) {
    var switcher = document.getElementById('grv-view-sw');
    var ind = document.getElementById('grv-tab-ind');
    if (!switcher || !ind) return;
    var actBtn = switcher.querySelector('.exec-tab-btn.act') || switcher.querySelector('.tab.act');
    if (!actBtn || actBtn.offsetWidth === 0) return;

    var x = actBtn.offsetLeft;
    var w = actBtn.offsetWidth;

    if (animate && prevRect && prevRect.w > 0) {
      ind.classList.add('no-anim');
      ind.style.transform = 'translateX(' + prevRect.x + 'px)';
      ind.style.setProperty('width', prevRect.w + 'px', 'important');
      void ind.offsetWidth;
      requestAnimationFrame(function () {
        ind.classList.remove('no-anim');
        ind.style.transform = 'translateX(' + x + 'px)';
        ind.style.setProperty('width', w + 'px', 'important');
      });
      return;
    }

    ind.classList.add('no-anim');
    ind.style.transform = 'translateX(' + x + 'px)';
    ind.style.setProperty('width', w + 'px', 'important');
    void ind.offsetWidth;
    requestAnimationFrame(function () {
      ind.classList.remove('no-anim');
    });
  }

  function render() {
    if (!root) return;
    var prevBtn = root.querySelector('#grv-view-sw .exec-tab-btn.act');
    var prevRect = prevBtn && prevBtn.offsetWidth > 0 ? { x: prevBtn.offsetLeft, w: prevBtn.offsetWidth } : null;
    var viewChanged = lastRenderedView !== null && lastRenderedView !== state.view;

    var focused = document.activeElement && root.contains(document.activeElement) ? document.activeElement : null;
    var focusId = focused && focused.id;
    var caret = focusId && 'selectionStart' in focused ? focused.selectionStart : null;
    var thread = root.querySelector('.thread');
    var list = root.querySelector('.list');
    var scroll = { thread: thread && thread.scrollTop, list: list && list.scrollTop, id: root.getAttribute('data-ticket') };

    var body = state.error ? '<div class="empty"><b>Grievances did not load</b><span>' + esc(state.error) + '</span><button type="button" class="btn sec" data-act="retry">Try again</button></div>'
      : state.view === 'board' ? boardHtml() : state.view === 'insights' ? insightsHtml() : inboxHtml();
    root.innerHTML = headerHtml() + kpisHtml() + body + bulkHtml() + modalHtml();
    lastRenderedView = state.view;
    syncViewIndicator(viewChanged, prevRect);

    var ticketId = state.current ? state.current.id : '';
    root.setAttribute('data-ticket', ticketId);
    thread = root.querySelector('.thread');
    list = root.querySelector('.list');
    if (list && scroll.list) list.scrollTop = scroll.list;
    if (thread) thread.scrollTop = scroll.id === ticketId && scroll.thread !== null ? scroll.thread : thread.scrollHeight;
    if (focusId) {
      var again = document.getElementById(focusId);
      if (again) {
        again.focus();
        if (caret !== null) { try { again.setSelectionRange(caret, caret); } catch (e) { /* not a text field */ } }
      }
    }
  }

  /* ── actions ── */
  function after(promise) {
    return promise.then(function () {
      return reload(true);
    }).catch(function (_dbErr) {
      errToast('Couldn’t save that change', _dbErr);
      return reload(true);
    });
  }

  var path = function () { return '/' + encodeURIComponent(state.current.id); };

  function sendMessage(mode) {
    var t = state.current;
    var kind = mode === 'note' ? 'note' : 'reply';
    var textBox = document.getElementById('grv-text');
    var text = textBox ? textBox.value.trim() : '';
    if (!text && !state.files.length) { toast('Write a message or attach a file', 'warn'); return; }
    var form = new FormData();
    form.append('kind', kind);
    form.append('body', text);
    if (mode === 'waiting') form.append('status', 'waiting');
    state.files.forEach(function (f) { form.append('files', f); });
    state.menu = '';
    send('POST', path() + '/messages', form).then(function () {
      delete state.drafts[t.id + ':' + kind];
      state.files = [];
      if (textBox) textBox.value = '';
      root.setAttribute('data-ticket', ''); // show the new message
      return reload(true);
    }).catch(function (_dbErr) { errToast('Couldn’t send your message', _dbErr); });
  }

  function confirmModal() {
    var m = state.modal;
    if (!m || m.busy) return;
    m.busy = true;
    render();
    var request_ = m.type === 'resolve'
      ? send('POST', path() + '/resolve', { summary: m.text.trim(), askConfirm: m.ask, notify: m.email ? ['muster', 'email'] : ['muster'] })
      : send('POST', path() + '/decline', { reason: m.reason, message: m.text.trim() });
    request_.then(function () {
      state.modal = null;
      return reload(true);
    }).catch(function (_dbErr) {
      m.busy = false;
      errToast('Couldn’t save your decision', _dbErr);
      render();
    });
  }

  function openModalFor(type) {
    state.menu = '';
    state.modal = { type: type, text: '', ask: true, email: false, reason: '', busy: false };
    render();
    var box = document.getElementById('grv-m-text');
    if (box) box.focus();
  }

  function download(url, name) {
    window.api(url).then(function (r) {
      if (!r.ok) throw new Error(r.status === 403 ? 'Your access does not include this' : 'File is not available');
      return r.blob();
    }).then(function (blob) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }).catch(function (_dbErr) { errToast('Couldn’t download the file', _dbErr); });
  }

  function bulk(op, value) {
    var ids = Object.keys(state.selected).slice(0, 100);
    state.menu = '';
    send('POST', '/bulk', value ? { ids: ids, op: op, value: value } : { ids: ids, op: op }).then(function () {
      state.selected = {};
      return reload(true);
    }).catch(function (_dbErr) { errToast('Couldn’t update the selected grievances', _dbErr); });
  }

  function showInbox(change) {
    Object.assign(state, { view: 'inbox', tab: 'inbox', status: '', q: '', category: '', priority: '', selected: {}, menu: '' }, change);
    render();
    return reload(false);
  }

  var CLICKS = {
    view: function (v) { state.view = v; state.menu = ''; state.error = ''; if (v === 'insights') state.insights = null; render(); reload(true); },
    tab: function (tab) { state.tab = tab; state.status = ''; state.selected = {}; loadList(false); },
    kpi: function (k) {
      if (k === 'reply') return CLICKS.view('insights');
      if (k === 'closed') return showInbox({ status: 'done', showFilters: true });
      showInbox({ tab: k === 'open' ? 'inbox' : k });
    },
    open: function (id) { openTicket(id); },
    goto: function (id) { state.view = 'inbox'; openTicket(id).then(function () { loadList(true); }); },
    menu: function (name) {
      state.menu = state.menu === name ? '' : name;
      if (state.menu === 'assign') {
        state.assignees = null;
        request(path() + '/assignees').then(function (b) { state.assignees = b.data; render(); }).catch(function (_dbErr) { errToast('Couldn’t load the staff list', _dbErr); });
      }
      render();
    },
    status: function (status) {
      state.menu = '';
      if (status === 'resolved') return openModalFor('resolve');
      if (status === 'declined') return openModalFor('decline');
      if (status === state.current.status) return render();
      after(send('PATCH', path(), { status: status }), 'Status: ' + G.STATUS[status]);
    },
    assign: function (id) { state.menu = ''; after(send('PATCH', path(), { assigneeId: id || null }), 'Assignee saved'); },
    priority: function (p) { state.menu = ''; after(send('PATCH', path(), { priority: p }), 'Priority saved'); },
    compose: function (kind) { state.compose = kind; render(); },
    template: function (i) {
      var kind = state.compose;
      var key = state.current.id + ':' + kind;
      state.drafts[key] = ((state.drafts[key] || '') + ' ' + TEMPLATES[i]).trim();
      var box = document.getElementById('grv-text');
      if (box) box.value = state.drafts[key];
      state.menu = '';
      render();
    },
    send: function (mode) { sendMessage(mode); },
    reason: function (reason) { state.modal.reason = reason; render(); },
    table: function (key) { state.tables[key] = !state.tables[key]; render(); },
    bulk: function (op, el) { bulk(op, el.getAttribute('data-value')); },
    file: function (id, el) { download(API + path() + '/attachments/' + encodeURIComponent(id), el.getAttribute('data-name')); },
    card: function (id) { state.view = 'inbox'; state.tab = 'inbox'; openTicket(id).then(function () { loadList(true); }); },
    act: function (act, el) {
      if (act === 'export') return window.MusterExport.trigger({ button: el, reportType: 'grievances-export', format: 'xlsx', sourcePortal: 'admin', sourcePage: window.location.pathname, title: 'Grievances Register', options: { status: state.filter.status, category: state.filter.category, priority: state.filter.priority, dept: state.filter.dept } });
      if (act === 'filters') { state.showFilters = !state.showFilters; return render(); }
      if (act === 'resolve' || act === 'decline') return openModalFor(act);
      if (act === 'close') { state.modal = null; return render(); }
      if (act === 'email') { state.modal.email = !state.modal.email; return render(); }
      if (act === 'confirm') return confirmModal();
      if (act === 'clear') { state.selected = {}; return render(); }
      if (act === 'retry') { state.error = ''; return reload(false); }
    }
  };
  var CLICK_KEYS = Object.keys(CLICKS);

  function onClick(e) {
    var el = e.target.closest('button');
    if (el && !el.disabled) {
      for (var i = 0; i < CLICK_KEYS.length; i++) {
        var key = CLICK_KEYS[i];
        if (el.hasAttribute('data-' + key)) return CLICKS[key](el.getAttribute('data-' + key), el);
      }
    }
    if (state.menu && !e.target.closest('.menu, .tpl')) { state.menu = ''; render(); }
  }

  function onInput(e) {
    var el = e.target;
    if (el.id === 'grv-q') {
      state.q = el.value.trim();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { loadList(false); }, 300);
    } else if (el.id === 'grv-text' && state.current) {
      var kind = el.closest('.comp').classList.contains('note') ? 'note' : 'reply';
      state.drafts[state.current.id + ':' + kind] = el.value;
    } else if (el.id === 'grv-m-text' && state.modal) {
      state.modal.text = el.value;
      var preview = document.getElementById('grv-m-prev');
      if (preview) preview.textContent = el.value || 'Your summary appears here.';
      var ok = root.querySelector('[data-act="confirm"]');
      if (ok) ok.disabled = !(el.value.trim() && (state.modal.type === 'resolve' || state.modal.reason));
    }
  }

  function onChange(e) {
    var el = e.target;
    if (el.hasAttribute('data-filter')) {
      state[el.getAttribute('data-filter')] = el.value;
      state.selected = {};
      loadList(false);
    } else if (el.hasAttribute('data-check')) {
      if (el.checked) state.selected[el.getAttribute('data-check')] = true;
      else delete state.selected[el.getAttribute('data-check')];
      render();
    } else if (el.id === 'grv-files') {
      state.files = Array.prototype.slice.call(el.files, 0, 3);
      render();
    } else if (el.id === 'grv-m-ask') {
      state.modal.ask = el.checked;
      render();
    }
  }

  // Board drag: only along allowed moves; dropping on "Closed" asks for the resolution.
  function onDragStart(e) {
    var card = e.target.closest('[data-card]');
    if (card) e.dataTransfer.setData('text/plain', card.getAttribute('data-card'));
  }
  function onDragOver(e) { if (e.target.closest('[data-col]')) e.preventDefault(); }
  function onDrop(e) {
    var column = e.target.closest('[data-col]');
    if (!column) return;
    e.preventDefault();
    var id = e.dataTransfer.getData('text/plain');
    var ticket = state.board.filter(function (t) { return t.id === id; })[0];
    if (!ticket) return;
    var to = column.getAttribute('data-col');
    if (to === 'done') {
      state.view = 'inbox';
      return openTicket(id).then(function () { loadList(true); if (state.canEdit) openModalFor('resolve'); });
    }
    if (to === ticket.status) return;
    if (allowedStatuses(ticket).indexOf(to) === -1) return toast('That move is not allowed', 'warn');
    send('PATCH', '/' + encodeURIComponent(id), { status: to }).then(function () { return reload(true); })
      .catch(function (_dbErr) { errToast('Couldn’t update the grievance status', _dbErr); });
  }

  function init() {
    var host = document.getElementById('pg-grievance');
    if (!host) return;
    if (!root) {
      root = document.createElement('div');
      root.className = 'grv';
      host.innerHTML = '';
      host.appendChild(root);
      root.addEventListener('click', onClick);
      root.addEventListener('input', onInput);
      root.addEventListener('change', onChange);
      root.addEventListener('dragstart', onDragStart);
      root.addEventListener('dragover', onDragOver);
      root.addEventListener('drop', onDrop);
      document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' || !host.classList.contains('act') && !state.modal && !state.menu) return;
        if (state.modal || state.menu) { state.modal = null; state.menu = ''; render(); }
      });
      window.addEventListener('resize', function () { syncViewIndicator(false); });
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function () { syncViewIndicator(false); });
      }
    }
    render();
    setTimeout(function () { syncViewIndicator(false); }, 30);
    reload(true);
  }

  window.initGrievancesPage = init;
  window.fetchAdminGrievanceBadge = fetchBadge;
})();
