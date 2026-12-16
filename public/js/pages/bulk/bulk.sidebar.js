/**
 * bulk.sidebar.js
 * Sidebar: brand, advisor window card, New import, Sudo Admin nav, search, filter chips,
 * and the chat list grouped per role (PROMPT §4 Shell). The account menu is static markup
 * in bulk.html (shared sidebar.shared.js menu).
 */
(function (root) {
  'use strict';
  var B = root.Bulk;
  var util = B.util;
  var esc = util.esc;
  var cfg = B.config;

  function isNeed(b) {
    return b.status === 'pending_sudo_initial' || b.status === 'pending_final_approval' || b.status === 'verified_all';
  }

  function groupsFor(S) {
    var role = S.role;
    var yearStart = new Date(new Date().getFullYear(), 0, 1).getTime();
    if (role === 'advisor') {
      return [
        ['This year', 'grp', function (b) { return new Date(b.createdAt).getTime() >= yearStart; }],
        ['Earlier', 'grp', function (b) { return new Date(b.createdAt).getTime() < yearStart; }]
      ];
    }
    if (role === 'helper') return [['Shared with you', 'grp', function () { return true; }]];
    var sudo = role === 'sudo';
    return [
      [sudo ? 'Needs your approval' : 'Waiting for Sudo Admin', 'grp need', function (b) { return b.status === 'pending_sudo_initial'; }],
      [sudo ? 'Ready to finalize' : 'Waiting for final approval', 'grp fin', function (b) { return b.status === 'pending_final_approval' || b.status === 'verified_all' || b.status === 'committing'; }],
      ['Advisors verifying', 'grp', function (b) { return b.status === 'sudo_initial_approved' || b.status === 'verifying'; }],
      ['Getting ready', 'grp', function (b) { return ['draft', 'uploading', 'processing', 'staged', 'skipped_resolved', 'failed'].indexOf(b.status) >= 0; }],
      ['Done', 'grp', function (b) { return ['committed', 'rejected', 'cancelled'].indexOf(b.status) >= 0; }]
    ];
  }

  function item(S, b) {
    var t = cfg.TYPES[b.type] || cfg.TYPES.student;
    var cur = S.view === 'conv' && String(S.activeChatId) === String(b._id);
    var st = cfg.statusLabel(b, S.role);
    var sub = S.role === 'sudo' || S.role === 'super'
      ? ' · ' + ((b.uploadedBy && b.uploadedBy.name) || '')
      : ' · ' + util.when(b.lastMessageAt || b.createdAt);
    return '<button class="ch' + (cur ? ' on' : '') + '" type="button" data-act="open-chat" data-key="ch-' + esc(b._id) + '" data-id="' + esc(b._id) + '"' + (cur ? ' aria-current="page"' : '') + '>' +
      '<span class="tic ' + t.tone + '">' + B.ic(t.icon, 's') + '</span>' +
      '<span class="ch-b"><span class="ch-t">' + esc(b.title || (t.singular + ' import')) + '</span>' +
      '<span class="ch-s"><i class="' + st[1] + '"></i><span>' + esc(st[0]) + '<span class="who2">' + esc(sub) + '</span></span></span></span>' +
      (b.hasUnread && !cur ? '<span class="unr" aria-label="Unread"></span>' : '') +
    '</button>';
  }

  function render(S) {
    var role = S.role;
    var h = '';
    h += '<div class="msb-head">' +
      '<div class="msb-brand">' +
        '<div class="msb-brand-row">' +
          '<svg class="msb-logo" viewBox="416 584 1215 961" width="34" height="27" aria-hidden="true"><polygon points="444,612.1 963,936.4 963,1517 444,1517" fill="#1B5E20" stroke="#1B5E20" stroke-width="56" stroke-linejoin="round"></polygon><polygon points="1603,612.1 1084,936.4 1084,1517 1603,1517" fill="#66BB6A" stroke="#66BB6A" stroke-width="56" stroke-linejoin="round"></polygon><path d="M576 1108.5H831M576 1300.5H831" fill="none" stroke="#A5D6A7" stroke-width="74" stroke-linecap="round"></path><path d="M1213 1212 1318 1346 1495 1085" fill="none" stroke="#0C3311" stroke-width="90" stroke-linecap="round" stroke-linejoin="round"></path></svg>' +
          '<span class="msb-wordmark">Muster</span>' +
        '</div>' +
        '<span class="msb-sub">Bulk imports</span>' +
      '</div>' +
      '<button class="ib bulk-sb-hide" type="button" aria-label="Hide sidebar" data-act="sb-hide">' + B.ic('sidebar') + '</button>' +
    '</div>';

    if (!role) return h;

    // Advisor: the window card
    if (role === 'advisor') {
      var w = S.window || {};
      var open = Boolean(w.open);
      var sub = open
        ? 'Until ' + util.day(w.closesAt) + ' · ' + util.plural(w.daysLeft || 0, 'day') + ' left'
        : (w.status === 'scheduled' ? 'Opens ' + util.day(w.opensAt) + ' · set by the Sudo Admin' : 'Opens once a year · set by the Sudo Admin');
      h += '<button class="winb' + (open ? '' : ' off') + '" type="button" data-act="go-home"><span class="wdot"></span><span><b>' +
        (open ? 'Student import is open' : 'Student import is closed') + '</b><small>' + esc(sub) + '</small></span></button>';
    }

    if (role === 'advisor' || role === 'sudo' || role === 'admin') {
      h += '<button class="newb" type="button" data-act="go-new">' + B.ic('plus') + '<span>New import</span></button>';
    }

    if (role === 'sudo') {
      var waiting = (S.overview && S.overview.kpis) ? S.overview.kpis.mailWaiting : (S.mail ? S.mail.total : 0);
      var winOpen = S.window && S.window.open;
      var nav = function (label, icon, view, act, badge, badgeCls) {
        var on = S.view === view;
        return '<button class="navl' + (on ? ' on' : '') + '" type="button" data-act="' + act + '"' + (on ? ' aria-current="page"' : '') + '>' +
          B.ic(icon, 's') + '<span>' + esc(label) + '</span>' +
          (badge ? '<span class="nb ' + (badgeCls || '') + '">' + esc(badge) + '</span>' : '') + '</button>';
      };
      h += nav('Overview', 'grid', 'home', 'go-home');
      h += nav('Import window', 'calendar', 'window', 'go-window', winOpen ? 'Open' : '', 'grn');
      h += nav('Login emails waiting', S.mailEnabled ? 'mail' : 'mailoff', 'mail', 'go-mail', waiting ? String(waiting) : '', 'amb');
      h += nav('Restore from backup', 'history', 'restore', 'go-restore');
    }

    var ph = role === 'sudo' ? 'Search imports, advisors or IDs' : role === 'helper' ? 'Search imports shared with you' : 'Search your imports';
    h += '<div class="srch">' + B.ic('search', 's') + '<input id="sb-search" type="search" placeholder="' + esc(ph) + '" aria-label="Search imports" data-in="search" value="' + esc(S.q) + '" autocomplete="off" data-lpignore="true" data-form-type="other"></div>';

    var all = S.batches || [];
    if (role === 'sudo') {
      var needN = all.filter(isNeed).length;
      var chip = function (key, label, n) {
        return '<button type="button" data-act="flt" data-f="' + key + '" aria-pressed="' + (S.flt === key) + '">' + esc(label) + (n ? '<span class="n">' + n + '</span>' : '') + '</button>';
      };
      h += '<div class="flt" role="group" aria-label="Filter imports">' + chip('all', 'All', 0) + chip('need', 'Needs you', needN) + chip('done', 'Done', 0) + '</div>';
    }

    var q = String(S.q || '').trim().toLowerCase();
    var shown = all.filter(function (b) {
      if (S.flt === 'need' && !isNeed(b)) return false;
      if (S.flt === 'done' && b.status !== 'committed') return false;
      if (!q) return true;
      var hay = [b.title, b.batchTrackId, b.originalFileName, b.uploadedBy && b.uploadedBy.name].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });

    h += '<nav class="list" aria-label="Import chats">';
    if (!S.batchesLoaded) {
      h += (window.MusterSkeleton ? window.MusterSkeleton.list(4) : '<p class="nochats"><span class="spin" aria-hidden="true"></span> Loading imports…</p>');
    } else {
      var any = false;
      groupsFor(S).forEach(function (g) {
        var items = shown.filter(g[2]);
        if (!items.length) return;
        any = true;
        h += '<div class="' + g[1] + '" data-key="grp-' + esc(g[0]) + '">' + esc(g[0]) + '</div>';
        items.forEach(function (b) { h += item(S, b); });
      });
      if (!any) {
        h += '<p class="nochats">' + (q ? 'No imports match.' : role === 'advisor' ? 'No imports yet. Pick a class to start.' : 'Nothing here yet.') + '</p>';
      }
    }
    h += '</nav>';
    return h;
  }

  B.sidebar = { render: render, isNeed: isNeed };
})(window);
