/**
 * Logs page, "Sign-in security" tab (Sudo Admin only): sign-ins, refused sign-ins, blocks, password changes and
 * "unknown login" reports. Opening a row answers who else uses that device and address.
 */
(function (window, document) {
  'use strict';

  var KIND = {
    login: ['Signed in', 'ok'], login_failed: ['Failed', 'bad'], login_blocked: ['Blocked', 'bad'], logout: ['Signed out', ''],
    password_changed: ['Password changed', ''], reset_requested: ['Asked for a code', 'warn'], reset_done: ['Password reset', 'warn'],
    unknown_reported: ['Reported unknown', 'bad']
  };
  var REASON = {
    no_account: 'No such username', wrong_password: 'Wrong password', wrong_password_locked: 'Wrong password, account locked',
    too_many_failed: 'Too many wrong passwords', 'login-pace': 'Signed in and out too often', locked: 'Account was locked', inactive: 'Account not active',
    restricted: 'Account restricted', location: 'Location missing', email_mismatch: 'Email did not match', too_many: 'Too many requests',
    code_sent: 'Code sent', mail_failed: 'The email could not be sent', reset_code_tries: 'Wrong code 5 times', reported_by_owner: 'By the account owner', manual: '', timeout: 'Timed out'
  };
  var state = { rows: [], next: null, timer: 0, ready: false, asked: 0 };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; }
  function when(value) {
    var d = new Date(value);
    return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  function get(path) {
    return fetch('/api/logs/security' + path, { headers: { Authorization: 'Bearer ' + getToken() } }).then(function (r) {
      return r.json().then(function (d) { if (!r.ok || d.error) throw new Error(d.error || 'Failed'); return d.data; });
    });
  }
  function reasonText(e) { return REASON[e.reason] !== undefined ? REASON[e.reason] : (e.reason || '').replace(/[_-]/g, ' '); }
  function badge(e) { var k = KIND[e.kind] || [e.kind, '']; return el('span', 'ss-kind' + (k[1] ? ' is-' + k[1] : ''), k[0]); }
  function person(e) { return e.name || (e.username ? '@' + e.username : 'Unknown'); }

  function query(before) {
    var p = new URLSearchParams();
    [['q', 'ss-q'], ['kind', 'ss-kind'], ['role', 'ss-role'], ['only', 'ss-only'], ['from', 'ss-from'], ['to', 'ss-to']].forEach(function (f) {
      var v = $(f[1]).value.trim();
      if (v) p.set(f[0], v);
    });
    if (window.logsPerson) p.set('trackId', window.logsPerson.trackId);
    if (before) p.set('before', before);
    var s = p.toString();
    return s ? '?' + s : '';
  }

  function drawRows(rows, append) {
    var body = $('ss-rows');
    if (!append) body.textContent = '';
    if (!rows.length && !append) {
      var none = body.insertRow().insertCell();
      none.colSpan = 6;
      none.className = 'ss-none';
      none.textContent = 'Nothing matches these filters.';
      return;
    }
    rows.forEach(function (e) {
      var tr = body.insertRow();
      var who = tr.insertCell();
      var open = el('button', 'ss-open', person(e));
      open.type = 'button';
      open.addEventListener('click', function () { openDetail(e.id); });
      who.appendChild(open);
      if (e.name && e.username) who.appendChild(el('span', 'ss-sub', '@' + e.username));
      var what = tr.insertCell();
      what.appendChild(badge(e));
      if (e.reported && e.kind === 'login') what.appendChild(el('span', 'ss-kind is-bad', 'Reported'));
      else if (e.newDevice) what.appendChild(el('span', 'ss-kind is-warn', 'New device'));
      var why = reasonText(e);
      if (why) what.appendChild(el('span', 'ss-sub', why));
      tr.insertCell().textContent = e.device;
      tr.insertCell().textContent = e.location || 'Not known';
      var ip = tr.insertCell();
      ip.textContent = e.ip || '';
      ip.className = 'ss-num';
      tr.insertCell().textContent = when(e.at);
    });
  }

  function load(before) {
    var ask = ++state.asked;
    if (!before) {
      $('ss-rows').innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(6, 5) : '';
      $('ss-more').hidden = true;
    }
    $('ss-note').textContent = '';
    return get('/' + query(before)).then(function (data) {
      if (ask !== state.asked) return;
      $('ss-note').textContent = '';
      state.next = data.next;
      $('ss-more').hidden = !data.next;
      drawRows(data.rows, Boolean(before));
    }).catch(function (err) {
      if (ask === state.asked) $('ss-note').textContent = 'Couldn’t load the sign-ins. ' + err.message;
    });
  }

  function loadCounts() {
    return get('/counts').then(function (c) {
      ['signIns', 'failed', 'blocked', 'reported'].forEach(function (k) { $('ss-n-' + k).textContent = c[k]; });
    }).catch(function () {});
  }

  function facts(pairs) {
    var dl = el('dl', 'ss-facts');
    pairs.forEach(function (p) {
      if (p[1] === undefined || p[1] === null || p[1] === '') return;
      dl.appendChild(el('dt', '', p[0]));
      dl.appendChild(el('dd', '', String(p[1])));
    });
    return dl;
  }

  function peopleBlock(title, empty, list) {
    var box = el('section', 'ss-block');
    box.appendChild(el('h3', '', title));
    if (!list.length) { box.appendChild(el('p', 'ss-sub', empty)); return box; }
    var ul = el('ul', 'ss-people');
    list.forEach(function (o) {
      var li = el('li');
      var b = el('button', 'ss-open', o.name || '@' + o.username);
      b.type = 'button';
      b.title = 'Show this account’s sign-ins';
      b.addEventListener('click', function () { $('ss-dialog').close(); $('ss-q').value = o.username || o.trackId; load(); });
      li.appendChild(b);
      li.appendChild(el('span', 'ss-sub', [o.role, o.times + (o.times === 1 ? ' time' : ' times'), 'last ' + when(o.last)].filter(Boolean).join(', ')));
      ul.appendChild(li);
    });
    box.appendChild(ul);
    return box;
  }

  function drawDetail(d) {
    var box = $('ss-detail');
    box.textContent = '';
    var e = d.event, info = e.deviceInfo || {};
    var head = el('div', 'ss-head');
    head.appendChild(el('h2', '', person(e)));
    head.appendChild(badge(e));
    box.appendChild(head);
    box.appendChild(el('p', 'ss-verdict is-' + d.verdict.tone, d.verdict.text));
    if (d.report || e.reported) {
      box.appendChild(el('p', 'ss-verdict is-bad', 'Reported by the account owner' + (d.report ? ' on ' + when(d.report.at) + ', ' + d.report.ticketNo : '') + '. Their sessions were ended and a new password is needed.'));
    }
    var a = d.account;
    var cols = el('div', 'ss-cols');
    var left = el('section', 'ss-block');
    left.appendChild(el('h3', '', 'This event'));
    left.appendChild(facts([['When', when(e.at)], ['Result', reasonText(e)], ['Device', e.device], ['Browser', [info.browser, info.os].filter(Boolean).join(' on ')], ['Screen', info.screen],
      ['Language', info.language], ['Time zone', info.timezone], ['IP address', e.ip], ['Location', e.location], ['Location is within', e.accuracy ? Math.round(e.accuracy) + ' m' : ''],
      ['Device number', info.installId], ['Session', e.sessionId]]));
    var right = el('section', 'ss-block');
    right.appendChild(el('h3', '', 'The account'));
    right.appendChild(a ? facts([['Name', a.name], ['Username', a.username], ['Role', a.role], ['Number', a.number], ['Class or department', a.group], ['Status', a.status],
      ['Password', a.mustChangePassword ? 'Must be changed at the next sign-in' : '']]) : el('p', 'ss-sub', 'No account has the username “' + e.username + '”.'));
    d.registered.forEach(function (r) { right.appendChild(el('p', 'ss-sub', r.type + ' ' + r.name)); });
    cols.appendChild(left);
    cols.appendChild(right);
    box.appendChild(cols);
    box.appendChild(peopleBlock('Also used this device', 'No other account has used this device.', d.sameDevice));
    box.appendChild(peopleBlock('Also signed in from this address, last 30 days', 'No other account used this address.', d.sameIp));
    var time = el('section', 'ss-block');
    time.appendChild(el('h3', '', 'One day before and after'));
    var ol = el('ol', 'ss-time');
    d.around.forEach(function (r) {
      var li = el('li', r.id === e.id ? 'is-this' : '');
      li.appendChild(el('span', 'ss-num', when(r.at)));
      li.appendChild(badge(r));
      li.appendChild(el('span', 'ss-sub', [reasonText(r), r.device, r.ip].filter(Boolean).join(', ')));
      ol.appendChild(li);
    });
    time.appendChild(ol);
    box.appendChild(time);
  }

  function openDetail(id) {
    var dialog = $('ss-dialog');
    $('ss-detail').innerHTML = window.MusterSkeleton ? window.MusterSkeleton.modal(4) : 'Loading…';
    if (!dialog.open) dialog.showModal();
    get('/' + encodeURIComponent(id)).then(drawDetail).catch(function (err) { $('ss-detail').textContent = 'Couldn’t open this record. ' + err.message; });
  }

  function setup() {
    if (state.ready) return;
    state.ready = true;
    ['ss-kind', 'ss-role', 'ss-only', 'ss-from', 'ss-to'].forEach(function (id) { $(id).addEventListener('change', function () { load(); }); });
    $('ss-q').addEventListener('input', function () { clearTimeout(state.timer); state.timer = setTimeout(load, 350); });
    $('ss-clear').addEventListener('click', function () {
      ['ss-q', 'ss-kind', 'ss-role', 'ss-only', 'ss-from', 'ss-to'].forEach(function (id) { $(id).value = ''; });
      load();
    });
    $('ss-more').addEventListener('click', function () { load(state.next); });
    $('ss-close').addEventListener('click', function () { $('ss-dialog').close(); });
    $('ss-dialog').addEventListener('click', function (e) {
      if (e.target === this) {
        if (typeof window.highlightModalCloseButton === 'function') window.highlightModalCloseButton(this);
      }
    });
    document.querySelectorAll('[data-ss-set]').forEach(function (b) {
      b.addEventListener('click', function () { $('ss-kind').value = b.getAttribute('data-ss-set'); $('ss-only').value = ''; load(); });
    });
  }

  window.LogsSecurity = {
    show: function () { setup(); return Promise.all([loadCounts(), load()]); }
  };
})(window, document);
