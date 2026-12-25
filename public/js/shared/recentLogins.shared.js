/**
 * "Recent sign-ins": the last 5, with Device, Location and Signed in, and a menu with "Unknown login".
 *   MusterRecentLogins.show(box, { onReported(message) })
 */
(function (window, document) {
  'use strict';

  function token() { return typeof window.getToken === 'function' ? window.getToken() : sessionStorage.getItem('eams_token'); }
  function call(method, url, body) {
    return fetch(url, {
      method: method,
      headers: Object.assign({ Authorization: 'Bearer ' + token() }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().then(function (data) { if (!r.ok || data.error) throw new Error(data.error || 'Failed'); return data; });
    });
  }
  function node(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function when(value) {
    var d = new Date(value);
    return isNaN(d) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  function closeMenus(except) {
    document.querySelectorAll('.rl-menu').forEach(function (m) {
      if (m !== except) { m.hidden = true; m.previousElementSibling.setAttribute('aria-expanded', 'false'); }
    });
  }
  document.addEventListener('click', function (e) { if (!e.target.closest('.rl-more')) closeMenus(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenus(); });

  function report(row, box, opts) {
    var text = 'Tell the sudo admin that this sign-in was not you? ' + row.device + ', ' + when(row.at) +
      '. You are signed out everywhere and choose a new password at the next sign-in.';
    var ask = typeof window.showConfirm === 'function'
      ? window.showConfirm(text, 'Unknown login', null, null, { danger: true, confirmText: 'Report it' })
      : Promise.resolve(window.confirm(text));
    Promise.resolve(ask).then(function (yes) {
      if (!yes) return;
      call('POST', '/api/auth/report-unknown', { sessionId: row.sessionId }).then(function (res) {
        if (window.dbToast) window.dbToast(res.message, 'success');
        if (opts.onReported) opts.onReported(res.message);
        setTimeout(function () { if (typeof window.doLogout === 'function') window.doLogout('manual'); else window.location.href = '/signin'; }, 1800);
      }).catch(function (err) { if (window.dbToast) window.dbToast(err.message || 'Reporting the sign-in didn’t work.', 'error'); });
    });
  }

  function draw(box, rows, opts) {
    box.textContent = '';
    if (!rows.length) { box.appendChild(node('p', 'rl-empty', 'No sign-ins to show yet.')); return; }
    var table = node('table', 'rl-table');
    var head = table.createTHead().insertRow();
    ['Device', 'Location', 'Signed in', ''].forEach(function (h) {
      var th = node('th', '', h);
      th.scope = 'col';
      if (!h) th.setAttribute('aria-label', 'Actions');
      head.appendChild(th);
    });
    var body = table.createTBody();
    rows.forEach(function (row) {
      var tr = body.insertRow();
      var device = tr.insertCell();
      device.appendChild(node('b', '', row.device));
      if (row.current) device.appendChild(node('span', 'rl-tag', 'This session'));
      if (row.reported) device.appendChild(node('span', 'rl-tag is-bad', 'Reported'));
      tr.insertCell().textContent = row.location || 'Not known';
      tr.insertCell().textContent = when(row.at);
      var more = tr.insertCell();
      if (row.reported || row.current) return; // the session in use is known
      more.className = 'rl-more';
      var btn = node('button', 'rl-dots', '⋮');
      btn.type = 'button';
      btn.setAttribute('aria-haspopup', 'true');
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-label', 'Actions for ' + row.device + ', ' + when(row.at));
      var menu = node('div', 'rl-menu');
      menu.hidden = true;
      var item = node('button', '', 'Unknown login');
      item.type = 'button';
      item.addEventListener('click', function () { menu.hidden = true; report(row, box, opts); });
      menu.appendChild(item);
      btn.addEventListener('click', function () {
        closeMenus(menu);
        menu.hidden = !menu.hidden;
        btn.setAttribute('aria-expanded', String(!menu.hidden));
        if (!menu.hidden) item.focus();
      });
      more.appendChild(btn);
      more.appendChild(menu);
    });
    box.appendChild(table);
  }

  function show(box, options) {
    if (!box) return Promise.resolve();
    box.textContent = '';
    box.appendChild(node('p', 'rl-empty', 'Loading…'));
    return call('GET', '/api/auth/recent-logins').then(function (res) { draw(box, res.data || [], options || {}); })
      .catch(function () { box.textContent = ''; box.appendChild(node('p', 'rl-empty', 'Couldn’t load your sign-ins. Reload the page to try again.')); });
  }

  window.MusterRecentLogins = { show: show };
})(window, document);
