/* public/js/pages/teacher/griev.js
 * "My Grievances" (muster-features Grievances §6): the teacher's own tickets, each opened as a
 * conversation, plus the filing form. Everything shown comes from the filer view of the API.
 */
(function () {
  'use strict';

  var G = window.MusterGriev;
  var API = '/api/grievances';
  var list = [];
  var filter = 'all';
  var search = '';
  var current = null;
  var PREFILL_KEYS = ['gsubj', 'gcat', 'gpriority', 'gdetail', 'subject', 'category', 'priority', 'detail'];

  function readPrefillFromUrl() {
    try {
      var sp = new URLSearchParams(window.location.search || '');
      var subj = (sp.get('gsubj') || sp.get('subject') || '').trim();
      var cat = (sp.get('gcat') || sp.get('category') || '').trim();
      var prio = (sp.get('gpriority') || sp.get('priority') || '').trim();
      var det = (sp.get('gdetail') || sp.get('detail') || '').trim();
      if (!subj && !cat && !prio && !det) return null;
      return { subject: subj, category: cat, priority: prio, detail: det };
    } catch (_) {
      return null;
    }
  }

  function stripPrefillParamsFromUrl() {
    try {
      var url = new URL(window.location.href);
      var changed = false;
      PREFILL_KEYS.forEach(function (k) {
        if (url.searchParams.has(k)) {
          url.searchParams.delete(k);
          changed = true;
        }
      });
      if (changed && window.history && typeof window.history.replaceState === 'function') {
        var qs = url.searchParams.toString();
        var clean = url.pathname + (qs ? '?' + qs : '') + (url.hash || '');
        window.history.replaceState(window.history.state, '', clean);
      }
    } catch (_) {}
  }

  // Capture immediately on script load before any router canonicalization touches window.location.search
  var pendingPrefill = readPrefillFromUrl();

  function applyUrlPrefill() {
    var data = pendingPrefill || readPrefillFromUrl();
    if (!data) return false;
    var subjEl = el('gsubj');
    var catEl = el('gcat');
    var prioEl = el('gpriority');
    var detEl = el('gdetail');
    if (subjEl && data.subject) subjEl.value = data.subject;
    if (catEl && data.category) {
      var hasCat = Array.prototype.some.call(catEl.options || [], function (o) { return o.value === data.category; });
      if (hasCat) catEl.value = data.category;
    }
    if (prioEl && data.priority) {
      var hasPrio = Array.prototype.some.call(prioEl.options || [], function (o) { return o.value === data.priority; });
      if (hasPrio) prioEl.value = data.priority;
    }
    if (detEl && data.detail) detEl.value = data.detail;
    pendingPrefill = null;
    stripPrefillParamsFromUrl();
    return true;
  }

  var el = function (id) { return document.getElementById(id); };
  var esc = function (s) { return window.escapeHtml(s === null || s === undefined ? '' : String(s)); };

  /** Resolves with the response's `data`, or rejects with the server's sentence. */
  function call(path, options) {
    return window.api(API + path, options || {}).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok || body.error) throw new Error(body.error || ('Server error ' + r.status));
        return body.data;
      });
    });
  }
  function post(path, body) {
    var json = !(body instanceof FormData);
    return call(path, { method: 'POST', headers: json ? { 'Content-Type': 'application/json' } : {}, body: json ? JSON.stringify(body || {}) : body });
  }

  var statusLabel = function (status) { return status === 'waiting' ? 'Waiting on you' : G.STATUS[status] || status; };
  var pill = function (status) { return '<span class="gv-st gv-st-' + esc(status) + '">' + esc(statusLabel(status)) + '</span>'; };
  function chip(ticket) {
    var c = G.dueChip(ticket);
    if (!c) return '';
    var text = ticket.status === 'waiting' ? 'Waiting on you' : c.text;
    return '<span class="gv-due gv-due-' + c.tone + '"><re-icon icon="clock" size="12"></re-icon> ' + esc(text) + '</span>';
  }

  /* ── List ── */
  function render() {
    var box = el('grievlist');
    if (!box) return;
    box.innerHTML = (window.UIStates && typeof window.UIStates.skeletonCards === 'function')
      ? window.UIStates.skeletonCards(3)
      : '<div class="ui-skeleton-feed"><div class="ui-skeleton-card"><div class="ui-skeleton ui-skeleton-title" style="width:45%;"></div><div class="ui-skeleton ui-skeleton-line" style="width:80%;margin-top:8px;"></div></div></div>';
    call('?view=filed&limit=200').then(function (rows) {
      list = rows || [];
      stats();
      paint();
    }).catch(function (err) {
      box.innerHTML = '<div class="est"><span class="ei"><re-icon icon="x-circle"></re-icon></span><p style="font-size:12px;">Unable to load grievances right now.</p></div>';
      if (typeof dbToast === 'function') dbToast('Unable to load grievances right now', 'error', err);
    });
    loadLinks();
  }

  function stats() {
    var count = function (states) { return list.filter(function (g) { return states.indexOf(g.status) !== -1; }).length; };
    if (el('griev-stat-total')) el('griev-stat-total').textContent = list.length;
    if (el('griev-stat-pending')) el('griev-stat-pending').textContent = count(G.OPEN);
    if (el('griev-stat-resolved')) el('griev-stat-resolved').textContent = count(['resolved', 'closed']);
  }

  function matches(g) {
    if (filter === 'resolved' && g.status !== 'resolved' && g.status !== 'closed') return false;
    if (filter !== 'all' && filter !== 'resolved' && g.status !== filter) return false;
    if (!search) return true;
    return [g.ticketNo, g.subject, g.detail, g.categoryLabel].join(' ').toLowerCase().indexOf(search) !== -1;
  }

  function paint() {
    var box = el('grievlist');
    if (!box) return;
    var rows = list.filter(matches);
    if (!rows.length) {
      box.innerHTML = '<div class="est"><span class="ei"><re-icon icon="pin"></re-icon></span><p style="font-size:12px;">' +
        (list.length ? 'No grievances match your search or filter.' : 'No grievances raised yet.') + '</p></div>';
      return;
    }
    box.innerHTML = rows.map(function (g) {
      var priority = g.priority !== 'Normal' ? '<span class="gv-pr gv-pr-' + esc(g.priority) + '">' + esc(g.priority) + '</span>' : '';
      var ask = g.confirmAsked ? '<span class="gv-ask">Is it fixed? Open to answer</span>' : '';
      return '<button type="button" class="gcard gv-card" data-gv-open="' + esc(g.id) + '">' +
        '<div class="gv-top"><span class="gv-no">' + esc(g.ticketNo || '') + '</span>' + pill(g.status) +
        '<span class="bge">' + esc(g.categoryLabel) + '</span>' + priority + chip(g) + ask + '</div>' +
        '<div class="gv-subject">' + esc(g.subject) + '</div>' +
        '<div class="gv-meta">Filed ' + esc(G.dateTime(g.createdAt)) + ' · Last activity ' + esc(G.age(g.updatedAt)) + ' ago</div>' +
        '</button>';
    }).join('');
  }

  /* ── One ticket ── */
  function files(attachments) {
    return (attachments || []).map(function (a) {
      return '<button type="button" class="gv-file" data-gv-file="' + esc(a.id) + '" data-name="' + esc(a.name) + '">' + esc(a.name) + '</button>';
    }).join('');
  }

  function bubble(name, roleKey, when, body, attachments) {
    return '<div class="gv-msg rolec"><span class="av av-m r-' + esc(roleKey) + '">' + esc(G.initials(name)) + '</span><div>' +
      '<div class="gv-by"><b>' + esc(name) + '</b> <span class="rp r-' + esc(roleKey) + '">' + esc(G.ROLES[roleKey] || 'Faculty') + '</span> <span>' + esc(G.dateTime(when)) + '</span></div>' +
      (body ? '<div class="gv-body">' + esc(body) + '</div>' : '') + files(attachments) + '</div></div>';
  }

  function threadHtml(g) {
    var messages = (g.messages || []).slice();
    // Files sent with the ticket itself arrive as an empty first message: show them under the detail.
    var filed = messages.length && messages[0].kind === 'reply' && !messages[0].body ? messages.shift() : null;
    var me = (filed && filed.author.name) || 'You';
    var html = bubble(me === 'You' ? 'You' : me, 'fac', g.createdAt, g.detail, filed && filed.attachments);
    messages.forEach(function (m) {
      if (m.kind === 'event') {
        html += '<div class="gv-event">Status: ' + esc(statusLabel(m.event.to)) + ' · ' + esc(G.dateTime(m.createdAt)) + '</div>';
      } else {
        html += bubble(m.author.name, m.author.roleKey, m.createdAt, m.body, m.attachments);
      }
    });
    return html;
  }

  function actionsHtml(g) {
    var box = function (placeholder) {
      return '<textarea class="fc2" id="gv-text" rows="2" maxlength="4000" placeholder="' + esc(placeholder) + '"></textarea>';
    };
    var attach = '<label class="gv-attach">Attach (PDF, JPG, PNG, up to 3, 5 MB each)<input type="file" id="gv-files" multiple accept=".pdf,.jpg,.jpeg,.png"></label>';
    var button = function (action, label, ghost) {
      return '<button type="button" class="' + (ghost ? 'btn-form-ghost' : 'btn-form-pri') + '" data-gv-do="' + action + '">' + esc(label) + '</button>';
    };
    if (G.OPEN.indexOf(g.status) !== -1) {
      var asked = g.status === 'waiting';
      return (asked ? '<div class="gv-note gv-note-wait">The admin asked you something</div>' : '') +
        box(asked ? 'Your answer' : 'Add a reply') + attach + '<div class="gv-actions">' + button('reply', 'Send reply') + '</div>';
    }
    var html = '';
    if (g.outcome && g.outcome.type === 'declined') {
      return '<div class="gv-note gv-note-no"><b>Declined: ' + esc(g.outcome.reason) + '</b><br>' + esc(g.outcome.message) + '</div>';
    }
    if (g.confirmAsked) html += '<div class="gv-note gv-note-ok">Is your grievance fixed?</div>';
    else if (g.status === 'closed') html += '<div class="gv-note gv-note-ok">This grievance is closed.</div>';
    if (g.canReopen) html += box('If it is not fixed, say what is still wrong (needed to reopen)');
    var buttons = (g.canReopen ? button('reopen', 'It’s not fixed (reopen)', true) : '') + (g.canConfirm ? button('confirm', 'Confirm it’s fixed') : '');
    return html + (buttons ? '<div class="gv-actions">' + buttons + '</div>' : '');
  }

  function show(g) {
    current = g;
    el('gv-title').textContent = g.subject;
    el('gv-sub').textContent = [g.ticketNo, g.categoryLabel, g.priority + ' priority'].filter(Boolean).join(' · ');
    el('gv-state').innerHTML = pill(g.status) + chip(g) + (g.link ? '<span class="bge">' + esc(g.link.label) + '</span>' : '');
    el('gv-thread').innerHTML = threadHtml(g);
    el('gv-foot').innerHTML = actionsHtml(g);
    var thread = el('gv-thread');
    thread.scrollTop = thread.scrollHeight;
  }

  function open(id) {
    call('/' + encodeURIComponent(id)).then(function (g) {
      show(g);
      window.openModal('mgriev-thread');
    }).catch(function (_dbErr) { if (typeof dbToast === 'function') dbToast('Couldn’t open the grievance', 'error', _dbErr); });
  }

  function act(action, btn) {
    if (!current) return;
    var textBox = el('gv-text');
    var text = textBox ? textBox.value.trim() : '';
    var path = '/' + encodeURIComponent(current.id);
    var work;
    if (action === 'reply') {
      var picked = el('gv-files') ? el('gv-files').files : [];
      if (!text && !picked.length) { window.dbToast('Write a reply or attach a file', 'warn'); return; }
      var form = new FormData();
      form.append('kind', 'reply');
      form.append('body', text);
      Array.prototype.forEach.call(picked, function (f) { form.append('files', f); });
      work = function () { return post(path + '/messages', form); };
    } else if (action === 'reopen') {
      if (!text) { window.dbToast('Say what is still wrong', 'warn'); return; }
      work = function () { return post(path + '/reopen', { message: text }); };
    } else {
      work = function () { return post(path + '/confirm', {}); };
    }
    var buttons = Array.prototype.slice.call(el('gv-foot').querySelectorAll('button'));
    buttons.forEach(function (b) { if (b !== btn) b.disabled = true; });
    var labels = action === 'confirm'
      ? { busy: 'Confirming…', done: 'Confirmed' }
      : action === 'reopen'
        ? { busy: 'Reopening…', done: 'Reopened' }
        : { busy: 'Sending…', done: 'Sent' };
    var errMsg = action === 'confirm'
      ? 'Couldn’t confirm the grievance. Please try again.'
      : action === 'reopen'
        ? 'Reopening the grievance didn’t work. Please try again.'
        : 'Sending your reply didn’t work. Please try again.';
    withBtn(btn, labels, function () {
      return work().then(function () {
        return call(path).then(show).then(render);
      });
    }).catch(function () {
      buttons.forEach(function (b) { b.disabled = false; });
      if (typeof dbToast === 'function') dbToast(errMsg, 'error');
    });
  }

  function download(id, name) {
    window.api(API + '/' + encodeURIComponent(current.id) + '/attachments/' + encodeURIComponent(id))
      .then(function (r) { if (!r.ok) throw new Error('File is not available'); return r.blob(); })
      .then(function (blob) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      })
      .catch(function (_dbErr) { if (typeof dbToast === 'function') dbToast('The attachment wasn’t downloaded', 'error', _dbErr); });
  }

  /* ── Filing ── */
  function loadLinks() {
    var select = el('glink');
    if (!select) return;
    call('/link-options').then(function (options) {
      select.innerHTML = '<option value="">No linked record</option>' + (options || []).map(function (o) {
        return '<option value="' + esc(o.kind + ':' + o.id) + '">' + esc((o.kind === 'leave' ? 'Leave: ' : 'Class: ') + o.label) + '</option>';
      }).join('');
    }).catch(function () { /* the picker is optional */ });
  }

  var filing = false;
  function submit(btn) {
    if (filing) return;
    var subject = (el('gsubj').value || '').trim();
    var detail = (el('gdetail').value || '').trim();
    if (subject.length < 5 || !detail) { window.dbToast('Give a title of at least 5 characters and the details', 'warn'); return; }
    var form = new FormData();
    form.append('subject', subject);
    form.append('detail', detail);
    form.append('category', el('gcat').value);
    form.append('priority', el('gpriority').value);
    var link = (el('glink').value || '').split(':');
    if (link.length === 2) { form.append('linkKind', link[0]); form.append('linkId', link[1]); }
    Array.prototype.forEach.call(el('gfiles').files, function (f) { form.append('files', f); });

    filing = true;
    withBtn(btn, {
      busy: 'Submitting…',
      done: 'Submitted',
      doneMs: 700,
      onDone: function () {
        window.closeModal('mgriev');
        render();
      }
    }, function () {
      return post('', form).then(function (g) {
        el('gsubj').value = '';
        el('gdetail').value = '';
        el('gfiles').value = '';
        el('glink').value = '';
        return g;
      });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t submit the grievance', 'error', _dbErr);
    }).then(function () { filing = false; });
  }

  document.addEventListener('click', function (e) {
    var target = e.target.closest ? e.target.closest('[data-gv-open],[data-gv-do],[data-gv-file],[data-gv-filter],[data-gv-submit]') : null;
    if (!target) return;
    if (target.hasAttribute('data-gv-open')) return open(target.getAttribute('data-gv-open'));
    if (target.hasAttribute('data-gv-do')) return act(target.getAttribute('data-gv-do'), target);
    if (target.hasAttribute('data-gv-file')) return download(target.getAttribute('data-gv-file'), target.getAttribute('data-name'));
    if (target.hasAttribute('data-gv-submit')) return submit(target);
    filter = target.getAttribute('data-gv-filter');
    document.querySelectorAll('[data-gv-filter]').forEach(function (p) { p.classList.toggle('act', p === target); });
    paint();
  });
  document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'gv-search') {
      search = e.target.value.toLowerCase().trim();
      paint();
    }
  });

  window.applyGrievanceUrlPrefill = applyUrlPrefill;
  window.renderGrievances = function () {
    render();
    var m = el('mgriev');
    if (pendingPrefill && m && (m.classList.contains('open') || m.classList.contains('show') || m.style.display === 'flex')) {
      applyUrlPrefill();
    }
  };
})();
