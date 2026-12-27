/**
 * bulk.home.js
 * Home views: class advisor (screens/advisor/01, 11), shared staff, Sudo Admin overview (S1),
 * Super Admin / page-grant home, and the type picker for "New import" (Sudo Admin's own imports).
 */
(function (root) {
  'use strict';
  var B = root.Bulk;
  var store = B.store;
  var S = store.S;
  var api = B.api;
  var util = B.util;
  var esc = util.esc;
  var cfg = B.config;

  function hello() {
    var h = new Date().getHours();
    var part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    var name = util.firstName((S.me && (S.me.name || S.me.fullName)) || '');
    return part + (name ? ', ' + name : '');
  }

  function helloRow() {
    return '<div class="hello">' + B.MARK + '<h2>' + esc(hello()) + '</h2></div>';
  }

  // ── class advisor ──
  function advisorHome() {
    var scope = (S.caps && S.caps.advisorScope) || { classes: [] };
    var w = S.window || {};
    var open = Boolean(w.open);
    var h = '<div class="home">' + helloRow();
    h += '<p>' + (open ? 'Import this year’s student lists for the classes you advise.' : 'Bulk import opens once a year.') + '</p>';
    h += '<div class="banner' + (open ? '' : ' off') + '">' + B.ic(open ? 'calendar' : 'lock') + '<span>' +
      (open
        ? 'The ' + esc(w.year || new Date().getFullYear()) + ' student import is open until ' + esc(util.day(w.closesAt)) + '. ' + util.plural(w.daysLeft || 0, 'day') + ' left.'
        : (w.status === 'scheduled'
          ? 'Bulk import is closed. It opens ' + esc(util.day(w.opensAt)) + '. Your past imports stay readable.'
          : 'Bulk import is closed. It opens once a year when the Sudo Admin sets the dates. Your past imports stay readable.')) +
      '</span></div>';
    h += '<div class="scope">' + B.ic('lock', 'xs') + '<span>Department <b>' + esc(scope.deptName || '') + '</b> · set from your profile</span></div>';
    h += '<div class="cls">';
    scope.classes.forEach(function (c) {
      var pill = cfg.classPill(c.importStatus);
      var started = Boolean(c.importBatchId) && c.importStatus !== 'cancelled';
      var finished = c.importStatus === 'committed' || c.importStatus === 'rejected' || c.importStatus === 'failed';
      var canStart = c.windowAllows && (!started || c.importStatus === 'rejected');
      var label;
      if (started && !finished) label = 'Open the chat';
      else if (started && finished && !canStart) label = 'Open the chat';
      else if (canStart) label = 'Start import';
      else label = 'Opens with the next window';
      var act = label === 'Open the chat' ? 'open-chat' : 'start-class';
      var disabled = label === 'Opens with the next window';
      var desc = (c.deptCode || c.deptName || '') + ' · ' + util.dash(c.batch) + ' batch' +
        (c.importStatus === 'verifying' || c.importStatus === 'sudo_initial_approved' ? ' · ' + c.verifiedCount + ' of ' + c.eligibleCount + ' approved' : '');
      h += '<button class="clc" type="button" data-act="' + act + '" data-id="' + esc(c.importBatchId || '') + '" data-class="' + esc(c.classId) + '"' + (disabled ? ' disabled' : '') + '>' +
        '<span class="top2"><span class="tic t-stu">' + B.ic('student', 's') + '</span><b>' + esc(c.name) + '</b><span class="rt">' + (c.advisorKind === 'primary' ? 'Class advisor' : 'Secondary advisor') + '</span></span>' +
        '<span class="d">' + esc(desc) + '</span>' +
        '<span class="stp ' + pill[1] + '">' + esc(c.importStatus === 'verifying' ? 'Verifying · ' + c.verifiedCount + ' of ' + c.eligibleCount : pill[0]) + '</span>' +
        '<span class="go"><span>' + esc(label) + '</span>' + B.ic('right', 'xs') + '</span></button>';
    });
    h += '</div>';
    h += '<div class="errline" hidden></div>';
    h += '<p class="small-note">You can only import students into classes you advise. If a class is missing, ask the Sudo Admin to set you as its advisor in Admin › Classes.</p>';
    var yearStart = new Date(new Date().getFullYear(), 0, 1).getTime();
    var last = (S.batches || []).filter(function (b) { return b.status === 'committed' && new Date(b.createdAt).getTime() < yearStart; })[0];
    if (last) {
      h += '<button class="lastyr" type="button" data-act="open-chat" data-id="' + esc(last._id) + '">' + B.ic('history', 'xs') +
        '<span>Last year: ' + esc(last.title) + ' · ' + esc(last.eligibleCount || 0) + ' imported on ' + esc(util.when(last.lastMessageAt)) + '</span></button>';
    }
    return h + '</div>';
  }

  // ── shared staff ──
  function helperHome() {
    var me = String((S.caps && S.caps.user && S.caps.user._id) || '');
    var h = '<div class="home">' + helloRow();
    h += '<p>Imports other staff have shared with you. Only class advisors can start an import.</p><div class="cls">';
    var list = S.batches || [];
    if (!list.length) h += '<p class="small-note">Nothing has been shared with you yet.</p>';
    list.forEach(function (b) {
      var share = (b.shares || []).find(function (s) { return String(s.userId) === me; });
      var owner = (b.uploadedBy && b.uploadedBy.name) || '';
      var st = cfg.statusLabel(b, S.role);
      h += '<button class="clc" type="button" data-act="open-chat" data-id="' + esc(b._id) + '">' +
        '<span class="top2"><span class="av s ' + cfg.tone(owner) + '">' + esc(util.ini(owner)) + '</span><b>' + esc(b.title) + '</b>' +
        '<span class="rt help">' + (share && share.perm === 'verify' ? 'Can verify' : 'Can chat') + '</span></span>' +
        '<span class="d">Shared by ' + esc(owner) + ' · ' + esc(st[0]) + '</span>' +
        '<span class="go"><span>Open the chat</span>' + B.ic('right', 'xs') + '</span></button>';
    });
    return h + '</div></div>';
  }

  // ── Super Admin, page-grant holders ──
  function readerHome() {
    var h = '<div class="home">' + helloRow();
    h += S.role === 'super'
      ? '<p>You can read every import and chat in it. Sudo Admins approve and finalize.</p>'
      : '<p>Start an import with New import, or open one from the list.</p>';
    return h + '</div>';
  }

  // ── Sudo Admin overview (S1) ──
  function loadOverview() {
    S.overviewError = null;
    return api.overview().then(function (res) {
      S.overview = res;
      if (res.window) S.window = res.window;
      store.render();
    }).catch(function (err) { S.overviewError = err.message; store.render(); });
  }

  function sudoHome() {
    var ov = S.overview;
    var h = '<div class="page"><div class="page-in">';
    h += '<div class="ph"><div><h2>' + esc(hello()) + '</h2><p>Every class advisor’s import, in one place. You approve each file before verification, and again before anything is created.</p></div></div>';
    if (S.overviewError) return h + '<div class="errline">' + esc(S.overviewError) + '</div></div></div>';
    if (!ov) return h + (window.MusterSkeleton ? window.MusterSkeleton.page(4, 4) : '<div class="loadp"><span class="spin" aria-hidden="true"></span>Loading the overview…</div>') + '</div></div>';
    var k = ov.kpis || {};
    var kpi = function (cls, icon, n, label, act) {
      return '<button class="kpi' + (cls ? ' ' + cls : '') + '" type="button" data-act="' + act + '">' + B.ic(icon) + '<b>' + esc(n) + '</b><span>' + esc(label) + '</span></button>';
    };
    h += '<div class="kpis">' +
      kpi('amb', 'shield', k.approvals || 0, (k.approvals === 1 ? 'file' : 'files') + ' waiting for your approval', 'flt-need') +
      kpi('vio', 'filecheck', k.finalize || 0, (k.finalize === 1 ? 'import' : 'imports') + ' ready to finalize', 'flt-need') +
      kpi('', S.mailEnabled ? 'mail' : 'mailoff', k.mailWaiting || 0, 'login emails waiting' + (S.mailEnabled ? '' : ' (mail is off)'), 'go-mail') +
      kpi('', 'class', (k.sectionsDone || 0) + ' / ' + (k.sectionsTotal || 0), 'sections imported this year' + (k.sectionsUnassigned ? ' · ' + k.sectionsUnassigned + ' need advisor' : ''), 'go-window') +
      '</div>';
    var w = ov.window || {};
    h += '<div class="two"><div class="sect"><div class="sect-h"><b>' + esc(w.year || new Date().getFullYear()) + ' student import</b><small>' +
      esc((k.sectionsDone || 0) + ' of ' + (k.sectionsTotal || 0) + ' sections done' + (k.sectionsUnassigned ? ' · ' + k.sectionsUnassigned + ' need advisor' : '')) + '</small><span class="sp"></span>' +
      '<button class="btn ghost sm" type="button" data-act="go-window">Import window' + B.ic('right', 'xs') + '</button></div>';
    if (!(ov.departments || []).length) h += '<p class="note-faint">No class has an advisor yet. Set advisors in Admin › Classes.</p>';
    (ov.departments || []).forEach(function (d) {
      var dw = d.total ? Math.round(100 * d.done / d.total) : 0;
      var pw = d.total ? Math.round(100 * d.inProgress / d.total) : 0;
      h += '<div class="dep"><b>' + esc(d.code || d.name) + '</b><div class="seg3"><i class="d" data-w="' + dw + '%"></i><i class="p" data-w="' + pw + '%"></i></div>' +
        '<span>' + esc(d.done + ' / ' + d.total + (d.inProgress ? ' · ' + d.inProgress + ' going' : '')) + '</span></div>';
    });
    h += '</div><div class="sect"><div class="sect-h"><b>Needs you</b><span class="sp"></span></div>';
    if (!(ov.needs || []).length) h += '<p class="note-faint">Nothing needs you right now.</p>';
    (ov.needs || []).forEach(function (n) {
      var label = n.kind === 'approval' ? ['Needs your approval', 'dot amb'] : n.kind === 'finalize' ? ['Ready to finalize', 'dot vio'] : [util.plural(n.count || 0, 'login') + ' waiting to be emailed', 'dot amb'];
      h += '<button class="ch needrow" type="button" data-act="open-chat" data-id="' + esc(n.batchId) + '"><span class="av ' + cfg.tone(n.advisor) + '">' + esc(util.ini(n.advisor)) + '</span>' +
        '<span class="ch-b"><span class="ch-t">' + esc(n.title + ' · ' + n.advisor) + '</span><span class="ch-s"><i class="' + label[1] + '"></i><span>' + esc(label[0]) + '</span></span></span></button>';
    });
    h += '<div class="note-faint">Import other data (departments, teachers, classes, subjects) with New import.</div></div></div>';
    return h + '</div></div>';
  }

  // ── New import: type picker (Sudo Admin's own imports, page-grant holders) ──
  function renderNew() {
    var types = (S.caps && (S.caps.types || S.caps.capabilities)) || {};
    var h = '<div class="home">' + helloRow() + '<p>Pick what you are importing. You can download a template in the next step.</p><div class="cls">';
    ['dept', 'teacher', 'class', 'subject', 'student'].forEach(function (k) {
      var t = cfg.TYPES[k];
      var cap = types[k] || { enabled: false, reason: 'Not available' };
      h += '<button class="clc" type="button" data-act="start-type" data-type="' + k + '"' + (cap.enabled ? '' : ' disabled') + '>' +
        '<span class="top2"><span class="tic ' + t.tone + '">' + B.ic(t.icon, 's') + '</span><b>' + esc(t.label) + '</b></span>' +
        '<span class="d">' + esc(cap.enabled ? t.desc : (cap.reason || 'Not available')) + '</span>' +
        '<span class="go"><span>' + (cap.enabled ? 'Start import' : 'Not available') + '</span>' + B.ic('right', 'xs') + '</span></button>';
    });
    return h + '</div><div class="errline" hidden></div></div>';
  }

  function render() {
    if (S.role === 'advisor') return advisorHome();
    if (S.role === 'helper') return helperHome();
    if (S.role === 'sudo') return sudoHome();
    return readerHome();
  }

  // ── actions ──
  B.on('start-class', function (el) {
    var classId = el.getAttribute('data-class');
    B.busy(el, function () {
      return api.createBatch({ type: 'student', classId: classId }).then(function (res) {
        return B.loadBatches().then(function () {
          return B.loadCaps();
        }).then(function () { B.openChat(res.batch._id); });
      }).catch(function (err) {
        if (err.status === 409 && err.details && err.details.batchId) { B.openChat(err.details.batchId); return; }
        throw err;
      });
    });
  });

  B.on('start-type', function (el) {
    var type = el.getAttribute('data-type');
    B.busy(el, function () {
      return api.createBatch({ type: type }).then(function (res) {
        return B.loadBatches().then(function () { B.openChat(res.batch._id); });
      });
    });
  });

  B.on('flt-need', function () { store.set({ flt: 'need' }); });

  B.home = { render: render, renderNew: renderNew, loadOverview: loadOverview };
})(window);
