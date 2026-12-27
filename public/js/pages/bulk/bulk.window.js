/**
 * bulk.window.js
 * Import window (Sudo Admin, S6): open or schedule the yearly student import window, extend or
 * close it, choose who can import and which departments, and see every section with Open / Remind.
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

  function load() {
    S.win.error = null;
    return api.getWindow().then(function (res) {
      S.win.data = res.window;
      S.window = res.window;
      store.render();
      var wid = (res.window && res.window.id) || null;
      return api.windowSections(wid).then(function (r) {
        S.win.sections = r.sections || [];
        S.win.unassignedCount = Number(r.unassignedCount || 0);
        store.render();
      });
    }).catch(function (err) { S.win.error = err.message; store.render(); });
  }

  function deptList() {
    var map = {};
    (S.win.sections || []).forEach(function (s) { map[s.deptId] = s.deptCode || s.deptName; });
    return map;
  }

  function createForm() {
    var f = S.win.form || {};
    var now = new Date();
    var close = new Date(now.getTime() + 21 * 864e5);
    return '<div class="sect mb16"><div class="sect-h"><b>Open the student import</b><small>One window a year · advisors import only the classes they advise</small></div><div class="cb">' +
      '<div class="winform"><label>Opens<input type="datetime-local" id="win-open" value="' + esc(f.opensAt || util.localInput(now)) + '"></label>' +
      '<label>Closes<input type="datetime-local" id="win-close" value="' + esc(f.closesAt || util.localInput(close)) + '"></label></div>' +
      '<div class="errline" hidden></div></div><div class="cf"><span class="sp"></span><button class="btn pri" type="button" data-act="win-create">' + B.ic('calendar', 's') + 'Open the window</button></div></div>';
  }

  function render() {
    var w = S.win.data;
    if (S.win.error) return '<div class="page"><div class="page-in"><div class="errline">' + esc(S.win.error) + '</div></div></div>';
    if (!S.win.data && !S.win.sections) return window.MusterSkeleton ? window.MusterSkeleton.page(2, 4) : '<div class="loadp" role="status"><span class="spin" aria-hidden="true"></span>Loading the import window…</div>';
    var exists = w && w.id && w.status !== 'none';
    var open = exists && w.open;
    var pill = !exists ? ['Not set', ''] : open ? ['Open', 'done'] : w.status === 'scheduled' ? ['Scheduled', 'fin'] : ['Closed', ''];
    var h = '<header class="top"><div class="ttl"><span class="tic lg t-green">' + B.ic('calendar', 's') + '</span><h1>Yearly student import window</h1><span class="stp ' + pill[1] + '">' + esc(pill[0]) + '</span></div>';
    if (exists && w.status !== 'closed') {
      h += '<button class="btn sec sm" type="button" data-act="win-extend">' + B.ic('calendar', 's') + 'Extend</button>' +
        '<button class="btn danger sm" type="button" data-act="win-close">Close now</button>';
    }
    h += '</header><div class="page"><div class="page-in">';
    if (!exists || w.status === 'closed') h += createForm();

    if (exists) {
      var left = open ? util.plural(w.daysLeft || 0, 'day') + ' left' : w.status === 'scheduled' ? 'opens ' + util.day(w.opensAt) : 'closed' + (w.closedBy ? ' by ' + w.closedBy : '');
      var roles = w.roles && w.roles.length ? w.roles : ['classAdvisor', 'secondaryClassAdvisor'];
      var depts = deptList();
      var deptIds = Object.keys(depts);
      var chosen = w.deptIds && w.deptIds.length ? w.deptIds : deptIds;
      h += '<div class="sect mb16"><div class="form">' +
        '<div>Window</div><div><b>' + esc(util.day(w.opensAt) + ' – ' + util.day(w.closesAt)) + '</b> · ' + esc(left) +
        (S.win.editing ? '<div class="dtpick"><input type="datetime-local" id="win-new-close" value="' + esc(util.localInput(w.closesAt)) + '" aria-label="New closing date"><button class="btn pri sm" type="button" data-act="win-save-close">Save</button><button class="btn ghost sm" type="button" data-act="win-cancel">Cancel</button></div>' : '') + '</div>' +
        '<div>Who can import</div><div>' +
        '<span class="tg"><button class="sw' + (roles.indexOf('classAdvisor') >= 0 ? ' on' : '') + '" type="button" role="switch" aria-checked="' + (roles.indexOf('classAdvisor') >= 0) + '" aria-label="Class advisors" data-act="win-role" data-role="classAdvisor"></button>Class advisors</span>' +
        '<span class="tg"><button class="sw' + (roles.indexOf('secondaryClassAdvisor') >= 0 ? ' on' : '') + '" type="button" role="switch" aria-checked="' + (roles.indexOf('secondaryClassAdvisor') >= 0) + '" aria-label="Secondary advisors" data-act="win-role" data-role="secondaryClassAdvisor"></button>Secondary advisors</span></div>' +
        '<div>What they can import</div><div>Students only, into the classes they advise. The department and class are locked to their assignment.</div>' +
        '<div>Departments</div><div class="chips">' + (deptIds.length ? deptIds.map(function (id) {
          var on = chosen.indexOf(id) >= 0;
          return '<button class="chip" type="button" aria-pressed="' + on + '" data-act="win-dept" data-id="' + esc(id) + '">' + esc(depts[id]) + '</button>';
        }).join('') : '<span class="hintr">No class has an advisor yet</span>') + '</div>' +
        '<div>Approvals</div><div>' + B.ic('lock', 'xs') + ' You approve every file before verification, and again before anything is created. This can’t be turned off.</div>' +
        '<div>Login emails</div><div><div class="inf ' + (S.mailEnabled ? 'grn' : 'amb') + '">' + B.ic(S.mailEnabled ? 'mail' : 'mailoff', 's') + '<span>' + esc(S.mailEnabled
          ? 'Mail is on in Settings, so each approved student gets their login by email.'
          : 'Mail is off in Settings. Approved logins wait in Login emails waiting until you send them.') + '</span></div></div>' +
        '</div><div class="errline" hidden></div></div>';
    }

    var secs = S.win.sections || [];
    var unassigned = Number(S.win.unassignedCount || 0);
    var notStarted = secs.filter(function (s) { return s.status === 'none'; }).length;
    var done = secs.filter(function (s) { return s.status === 'committed'; }).length;
    h += '<div class="sect"><div class="sect-h"><b>Sections this year</b><small>' + esc(done + ' of ' + secs.length + ' done' + (unassigned ? ' · ' + unassigned + ' need advisor' : '')) + '</small><span class="sp"></span>' +
      (open && notStarted ? '<button class="btn sec sm" type="button" data-act="win-remind-all">' + B.ic('bell', 's') + '<span>' + esc('Remind ' + util.plural(notStarted, 'advisor')) + '</span></button>' : '') + '</div>';
    if (!secs.length) h += '<p class="emptyp">' + esc(unassigned ? util.plural(unassigned, 'section still needs', 'sections still need') + ' an advisor before importing. Set advisors in Admin › Classes.' : 'No class in these departments has an advisor yet. Set advisors in Admin › Classes.') + '</p>';
    secs.forEach(function (s) {
      var who = (s.advisor && s.advisor.name) || (s.secondary && s.secondary.name) || 'No advisor';
      var pl = cfg.classPill(s.status);
      h += '<div class="secrow"><b>' + esc(s.name) + '</b><span class="who3"><span class="av s ' + cfg.tone(who) + '">' + esc(util.ini(who)) + '</span>' + esc(who) + '</span>' +
        '<span class="stp ' + pl[1] + '">' + esc(s.status === 'verifying' ? 'Verifying · ' + s.verifiedCount + ' of ' + s.eligibleCount : pl[0]) + '</span>' +
        (s.batchId ? '<button class="btn ghost sm" type="button" data-act="open-chat" data-id="' + esc(s.batchId) + '">Open' + B.ic('right', 'xs') + '</button>' : '') +
        (s.status === 'none' && open ? '<button class="btn ghost sm" type="button" data-act="win-remind" data-id="' + esc(s.classId) + '">' + B.ic('bell', 'xs') + 'Remind</button>' : '') + '</div>';
    });
    h += '<div class="errline" hidden></div></div>';
    return h + '</div></div>';
  }

  function after(p) { return p.then(function (r) { if (r && r.message) B.toast(r.message); return B.loadCaps().then(load); }); }

  B.on('win-create', function (el) {
    var o = document.getElementById('win-open');
    var c = document.getElementById('win-close');
    S.win.form = { opensAt: o && o.value, closesAt: c && c.value };
    B.busy(el, function () {
      return after(api.createWindow({ opensAt: new Date(o.value).toISOString(), closesAt: new Date(c.value).toISOString() }));
    });
  });
  B.on('win-extend', function () { S.win.editing = true; store.render(); });
  B.on('win-cancel', function () { S.win.editing = false; store.render(); });
  B.on('win-save-close', function (el) {
    var v = document.getElementById('win-new-close');
    B.busy(el, function () { return after(api.updateWindow(S.win.data.id, { closesAt: new Date(v.value).toISOString() })).then(function () { S.win.editing = false; store.render(); }); });
  });
  B.on('win-close', function (el) {
    if (el.getAttribute('data-confirm') !== '1') {
      el.setAttribute('data-confirm', '1');
      el.textContent = 'Close it? Imports in progress can still finish';
      return;
    }
    B.busy(el, function () { return after(api.updateWindow(S.win.data.id, { status: 'closed' })); });
  });
  B.on('win-role', function (el) {
    var w = S.win.data;
    var roles = (w.roles && w.roles.length ? w.roles : ['classAdvisor', 'secondaryClassAdvisor']).slice();
    var r = el.getAttribute('data-role');
    var i = roles.indexOf(r);
    if (i >= 0) roles.splice(i, 1); else roles.push(r);
    if (!roles.length) { B.toast('At least one kind of advisor must be able to import.'); return; }
    B.busy(el, function () { return after(api.updateWindow(w.id, { roles: roles })); });
  });
  B.on('win-dept', function (el) {
    var w = S.win.data;
    var all = Object.keys(deptList());
    var chosen = (w.deptIds && w.deptIds.length ? w.deptIds : all).slice();
    var id = el.getAttribute('data-id');
    var i = chosen.indexOf(id);
    if (i >= 0) chosen.splice(i, 1); else chosen.push(id);
    if (!chosen.length) { B.toast('Pick at least one department.'); return; }
    B.busy(el, function () { return after(api.updateWindow(w.id, { deptIds: chosen.length === all.length ? [] : chosen })); });
  });
  B.on('win-remind', function (el) { B.busy(el, function () { return after(api.remind(S.win.data.id, [el.getAttribute('data-id')])); }); });
  B.on('win-remind-all', function (el) { B.busy(el, function () { return after(api.remind(S.win.data.id)); }); });

  B.windowPage = { render: render, load: load };
})(window);
