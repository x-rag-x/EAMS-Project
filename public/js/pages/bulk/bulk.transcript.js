/**
 * bulk.transcript.js
 * An import chat: top bar (title, locked scope chip, compact tracker, people, Share, Rows),
 * the transcript in order (scope chip → template → file → checks → review → events and messages →
 * stage card → catch-up) with finished steps collapsed, and the composer. Also the chat actions.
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
  var H = function () { return B.cardHelpers; };

  function myId() { return String((S.caps && S.caps.user && S.caps.user._id) || ''); }

  function ensureSchema(type) {
    if (S.schema[type] || S.schema['_loading_' + type]) return;
    S.schema['_loading_' + type] = true;
    api.getSchema(type).then(function (res) {
      var all = res.schemas || res;
      Object.keys(all || {}).forEach(function (k) { if (all[k] && all[k].columns) S.schema[k] = all[k]; });
      store.render();
    }).catch(function () { S.schema['_loading_' + type] = false; });
  }

  // ── pieces of the feed ──
  function scopeLabel(b) {
    var sc = H().scopeOf(b);
    if (sc && sc.locked) return (sc.deptCode || sc.deptName || '') + ' · ' + esc(sc.className) + ' · ' + util.dash(sc.batch);
    var t = cfg.TYPES[b.type] || cfg.TYPES.student;
    return t.label + ' import';
  }

  function personBubble(actor, inner, time, isMine, isNew, key) {
    var dk = key ? ' data-key="' + esc(key) + '"' : '';
    if (isMine) return '<div class="u"' + dk + '>' + inner + '<span class="meta">' + esc(time) + '</span></div>';
    var role = actor.role || 'system';
    var tag = cfg.ROLE_TAGS[role] || ['', ''];
    return '<div class="hm' + (isNew ? ' newm' : '') + '"' + dk + '><span class="av ' + cfg.tone(actor.name) + '">' + esc(util.ini(actor.name)) + '</span><div>' +
      '<div class="nm">' + esc(actor.name || 'Someone') + (tag[0] ? '<span class="rt' + tag[1] + '">' + esc(tag[0]) + '</span>' : '') + '<small>' + esc(time) + '</small></div>' +
      '<div class="stack">' + inner + '</div></div></div>';
  }

  function stepLine(b, key, lead, tail, detail) {
    var k = b._id + ':' + key;
    var open = Boolean(S.ui.open[k]);
    return '<button class="step' + (open ? ' open' : '') + '" type="button" data-act="step" data-key="' + esc(k) + '" aria-expanded="' + open + '">' +
      '<span class="ok">' + B.ic('check', 'xs') + '</span><span><b>' + esc(lead) + '</b>' + esc(tail) + '</span>' + B.ic('down', 's', 'chev') + '</button>' +
      (open ? '<div class="stepx" data-key="' + esc(k + ':x') + '">' + esc(detail) + '</div>' : '');
  }

  var EV_ICON = { sent: 'send', approved: 'shield', sentback: 'undo', shared: 'userplus', split: 'rows', withdrawn: 'undo', stopped: 'stop',
    mail: 'mail', complete: 'check', finalized: 'shield', rejected: 'minus', replace: 'upload' };

  function eventLine(m) {
    var p = m.payload || {};
    var text = String(p.text || '');
    var who = (m.actor && m.actor.name) || '';
    var body;
    if (who && who !== 'System' && text.indexOf(who) === 0) body = '<b>' + esc(who) + '</b>' + esc(text.slice(who.length));
    else body = esc(text);
    return '<div class="ev' + (p.tone === 'red' ? ' red' : p.tone === 'amber' ? ' amb' : '') + '" data-key="m' + esc(m.seq) + '">' + B.ic(EV_ICON[m.card] || EV_ICON[p.ev] || 'info', 'xs') +
      '<span>' + body + ' · ' + esc(util.when(m.createdAt)) + '</span></div>';
  }

  var PAST_REVIEW = ['pending_sudo_initial', 'sudo_initial_approved', 'verifying', 'verified_all', 'pending_final_approval', 'committing', 'committed'];

  function feed(b) {
    var msgs = (S.chat && S.chat.messages) || [];
    var me = myId();
    var ownerActor = { name: H().ownerName(b), role: 'advisor', userId: b.uploadedBy && b.uploadedBy.userId };
    var ownerMine = String(b.uploadedBy && b.uploadedBy.userId) === me;
    var t = cfg.TYPES[b.type] || cfg.TYPES.student;
    var out = '';
    var status = b.status;

    // 1 scope chip
    var lockedScope = Boolean(H().scopeOf(b) && H().scopeOf(b).locked);
    out += personBubble(ownerActor, '<span class="tpick ' + t.tone + '">' + B.ic(t.icon, 's') + '<span>' + esc(scopeLabel(b) + (lockedScope ? ' batch' : '')) + '</span>' + (lockedScope ? B.ic('lock', 'xs') : '') + '</span>',
      util.when(b.createdAt), ownerMine, false, 'scope-' + b._id);

    // 2 template
    var schema = S.schema[b.type];
    ensureSchema(b.type);
    if (status === 'draft' || status === 'uploading') {
      out += B.cards.tpl(b, schema);
    } else {
      var locked = (S.caps && S.caps.lockedColumns) || [];
      var sc = H().scopeOf(b);
      var cols = ((schema && schema.columns) || []).filter(function (c) { return !(sc && sc.locked && locked.indexOf(c.key) >= 0); });
      out += stepLine(b, 'tpl', 'Template', ' ' + t.singular + '_Template.xlsx · ' + cols.length + ' columns' + (sc && sc.locked ? ' · locked to ' + sc.className : ''),
        'Required: ' + cols.filter(function (c) { return c.required; }).map(function (c) { return c.label; }).join(', ') + '. Optional: ' + cols.filter(function (c) { return !c.required; }).map(function (c) { return c.label; }).join(', ') + '.');
    }

    // 3 file
    if (b.originalFileName && status !== 'draft') {
      var fileMsg = msgs.filter(function (m) { return m.card === 'file'; }).pop();
      var size = (fileMsg && fileMsg.payload && fileMsg.payload.size) || (b.fileRef && b.fileRef.size) || 0;
      out += personBubble(ownerActor, '<div class="file"><span class="fi">' + B.ic('sheet') + '</span><span><b>' + esc(b.originalFileName) + '</b><small>' +
        esc(util.formatBytes(size) + (b.totalRows ? ' · ' + b.totalRows + ' rows' : '')) + '</small></span></div>', util.when(fileMsg ? fileMsg.createdAt : b.updatedAt), ownerMine, false, 'file-' + b._id);
    }

    // 4 checks
    var sec = (b.security && b.security.checks) || [];
    if (status === 'processing') out += B.cards.checks(b);
    else if (sec.length && status !== 'draft' && !(status === 'failed' && sec.some(function (x) { return x.status === 'fail'; }))) {
      var fx = sec.find(function (x) { return x.key === 'formulas' && x.status === 'fixed'; });
      out += stepLine(b, 'chk', 'Passed ' + sec.length + ' security checks', ' · read ' + (b.totalRows || 0) + ' rows' + (fx ? ' · ' + fx.detail.split(' and now')[0].replace(/ started with.*$/, '') + ' turned into text' : ''),
        sec.map(function (x) { return x.label + ' (' + x.detail + ')'; }).join(' · '));
    }

    // 5 review (collapsed once past it)
    if (PAST_REVIEW.indexOf(status) >= 0) {
      var fixed = H().summary(b).fixed || [];
      var skipped = b.skippedRows || [];
      var issues = fixed.length + skipped.length;
      out += stepLine(b, 'rev', (H().summary(b).active || b.eligibleCount || 0) + ' ready',
        issues ? ' · ' + (fixed.length ? fixed.length + ' fixed, ' : '') + skipped.length + ' skipped' : ' · every row passed',
        fixed.map(function (f) { return 'Row ' + f.rowNumber + ' ' + f.name + ': Fixed · ' + f.to; }).concat(skipped.map(function (r) { return 'Row ' + r.rowNumber + ' ' + (r.name || '') + ': Skipped'; })).join(' · ') || 'Every row passed.');
    }

    // 6 events and people's messages, in order
    var catchSince = S.chat && S.chat.catchup && S.chat.catchup.since ? new Date(S.chat.catchup.since).getTime() : null;
    msgs.forEach(function (m) {
      if (m.kind === 'event') { out += eventLine(m); return; }
      if (m.kind === 'text') {
        var actor = m.actor || {};
        var mine = String(actor.userId) === me;
        var isNew = !mine && catchSince && new Date(m.createdAt).getTime() > catchSince && !S.ui.dismissed[b._id];
        out += personBubble(actor, '<div class="bub">' + esc(m.payload && m.payload.text) + '</div>', util.when(m.createdAt), mine, isNew, 'm' + m.seq);
      }
    });
    if (b.sentBack && b.sentBack.reason && !msgs.some(function (m) { return m.card === 'sentback'; }) && (status === 'staged' || status === 'skipped_resolved' || status === 'verifying')) {
      out += '<div class="ev red" data-key="sentback-' + esc(b._id) + '">' + B.ic('undo', 'xs') + '<span><b>' + esc(b.sentBack.by) + '</b> sent it back: “' + esc(b.sentBack.reason) + '” · ' + esc(util.when(b.sentBack.at)) + '</span></div>';
    }

    // 7 the current stage card
    var role = b.myRole;
    var sudoView = role === 'sudo';
    if (status === 'draft' || status === 'uploading' || status === 'processing') { /* already shown */ }
    else if (status === 'staged' || status === 'skipped_resolved') out += B.cards.review(b);
    else if (status === 'pending_sudo_initial') out += sudoView ? B.cards.approvalReport(b) : B.cards.wait(b);
    else if (status === 'sudo_initial_approved' || status === 'verifying') {
      out += B.cards.verify(b);
      var m = H().summary(b).mail || {};
      if (sudoView && !S.mailEnabled && (m.queued || m.failed) && !(b.mail && (b.mail.sendAt || b.mail.onFinalize || b.mail.keptAt))) out += B.cards.mailOff(b);
    } else if (status === 'verified_all' || status === 'pending_final_approval' || status === 'committing') {
      out += (sudoView || (b.flow === 'direct' && H().isOwner(b))) ? B.cards.finalReview(b) : B.cards.finalWait(b);
    } else if (status === 'committed') out += B.cards.done(b);
    else if (status === 'failed') out += B.cards.error(b);
    else out += B.cards.closed(b);

    // 8 catch-up at the end, the most visible spot
    out += B.cards.catchup(b);
    return out;
  }

  // ── top bar ──
  function topBar(b) {
    var t = cfg.TYPES[b.type] || cfg.TYPES.student;
    var st = cfg.stageFor(b);
    var track = st.steps.map(function (x, i) {
      var cls = i === st.index ? 'cur' : i < st.index ? 'done' : '';
      return (i > 0 ? '<em></em>' : '') + '<span class="' + cls + '" title="' + esc(x.label) + '"' + (i === st.index ? ' aria-current="step"' : '') + '><i></i>' + esc(x.label) + '</span>';
    }).join('');
    var people = [{ name: H().ownerName(b) }].concat((b.shares || []).map(function (s) { return { name: s.name }; }));
    var avs = people.slice(0, 4).map(function (p) { return '<span class="av s ' + cfg.tone(p.name) + '" title="' + esc(p.name) + '">' + esc(util.ini(p.name).charAt(0)) + '</span>'; }).join('');
    var owner = H().isOwner(b);
    var rowsBtn = '';
    var verifying = b.status === 'verifying' || b.status === 'sudo_initial_approved';
    if (['pending_sudo_initial', 'sudo_initial_approved', 'verifying', 'verified_all', 'pending_final_approval', 'committing', 'committed'].indexOf(b.status) >= 0) {
      var active = H().summary(b).active || b.eligibleCount || 0;
      var badge = verifying ? (active - (b.verifiedCount || 0)) + ' left' : String(active);
      rowsBtn = '<button class="btn sec sm" type="button" data-act="rows-toggle" aria-pressed="' + Boolean(S.pane.open) + '">' + B.ic('rows', 's') + 'Rows<span class="cnt">' + esc(badge) + '</span></button>';
    }
    return '<header class="top tight"><div class="ttl"><h1>' + esc(b.title || t.singular + ' import') + '</h1>' +
      '<span class="tchip ' + t.tone + '">' + (H().scopeOf(b) && H().scopeOf(b).locked ? B.ic('lock', 'xs') : B.ic(t.icon, 'xs')) + '<span>' + esc(scopeLabel(b)) + '</span></span></div>' +
      '<div class="trk" role="list" aria-label="' + esc('Step ' + (st.index + 1) + ' of ' + st.steps.length + ': ' + st.steps[st.index].label) + '">' + track + '</div>' +
      '<button class="avs" type="button" data-act="share-open" aria-label="' + esc('People in this chat: ' + people.map(function (p) { return p.name; }).join(', ')) + '">' + avs + '</button>' +
      (owner ? '<button class="btn sec sm" type="button" data-act="share-open">' + B.ic('userplus', 's') + 'Share</button>' : '') +
      rowsBtn + '</header>';
  }

  // ── composer ──
  function composer(b) {
    var owner = H().isOwner(b) || (b.myRole === 'sudo' && b.flow === 'direct');
    var status = b.status;
    var canAttach = owner && (status === 'draft' || status === 'staged' || status === 'skipped_resolved' || (status === 'failed' && !(b.progress && b.progress.jobKind === 'commit')));
    var processing = status === 'processing' || status === 'uploading';
    var canComment = b.can && b.can.comment;
    var others = [H().ownerName(b)].concat((b.shares || []).map(function (s) { return s.name; }))
      .filter(function (n) { return n && n !== ((S.me && (S.me.name || S.me.fullName)) || ''); }).map(util.firstName);
    var sugg = [];
    if (status === 'draft' && owner && !S.ui.attached) {
      sugg.push(['attach', 'clip', 'Attach the ' + ((cfg.TYPES[b.type] || {}).singular || '').toLowerCase() + ' sheet']);
      sugg.push(['guide', 'info', 'What goes in each column?']);
    }
    if ((status === 'staged' || status === 'skipped_resolved') && owner) {
      var left = (b.skippedRows || []).filter(function (r) { return !r.isDone && !r.isResolved; }).length;
      if (left) sugg.push(['skip-all', 'skip', 'Skip all ' + left + ' and continue']);
      sugg.push(['attach', 'upload', 'Upload a corrected file']);
    }
    if ((status === 'verifying' || status === 'sudo_initial_approved') && b.can && b.can.verify && !S.pane.open) sugg.push(['pane-mine', 'rows', 'Open my rows']);

    var ph = processing ? 'Checking the file…'
      : !canComment ? 'You can read this import, but not post in its chat'
      : 'Message ' + (others.concat(['Sudo Admins']).join(', '));
    var h = '<div class="dock" data-key="dock-' + esc(b._id) + '"><div class="dock-in">';
    if (sugg.length) {
      h += '<div class="sugg">' + sugg.map(function (s) { return '<button type="button" data-act="' + s[0] + '">' + B.ic(s[1], 's') + esc(s[2]) + '</button>'; }).join('') + '</div>';
    }
    h += '<div class="comp"' + (canAttach ? ' data-drop-attach="1"' : '') + '>';
    if (canAttach) {
      h += '<div class="drop-cue" aria-hidden="true">' + B.ic('upload', 's') + '<span>Drop .xlsx or .csv file to attach</span></div>';
    }
    if (S.ui.attached) {
      h += '<div class="att"><span class="fi">' + B.ic('sheet', 's') + '</span><span><b>' + esc(S.ui.attached.name) + '</b><small>' + esc(util.formatBytes(S.ui.attached.size) + ' · ready to send') + '</small></span>' +
        '<button class="ib" type="button" aria-label="Remove file" data-act="detach">' + B.ic('x', 'xs') + '</button></div>';
    }
    h += '<input id="composer-input" type="text" name="bulk_chat_message" placeholder="' + esc(ph) + '" aria-label="Message" data-in="draft" value="' + esc(S.ui.draft) + '"' + (processing || !canComment ? ' disabled' : '') + ' maxlength="1000" autocomplete="off" aria-autocomplete="none" autocorrect="off" autocapitalize="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other">';
    h += '<div class="crow">';
    if (canAttach) {
      h += '<button class="cbtn" type="button" data-act="attach">' + B.ic('clip', 's') + 'Attach</button><button class="cbtn" type="button" data-act="tpl">' + B.ic('download', 's') + 'Template</button>';
    } else {
      h += '<span class="cbtn">' + B.ic('msg', 's') + '<span>' + esc('Seen by ' + (others.length ? others.join(', ') + ', ' : '') + 'Sudo Admins and Super Admins') + '</span></span>';
    }
    h += '<span class="sp"></span>';
    if (processing && (H().isOwner(b) || b.myRole === 'sudo')) {
      h += '<button class="send stop" type="button" aria-label="Stop checking" data-act="stop">' + B.ic('stop', 's') + '</button>';
    } else {
      var off = processing || (!S.ui.attached && !S.ui.draft.trim()) || (!canComment && !S.ui.attached);
      h += '<button class="send" id="composer-send" type="button" aria-label="Send" data-act="send"' + (off ? ' disabled' : '') + '>' + B.ic('up', 's') + '</button>';
    }
    h += '</div></div><div class="errline" hidden></div></div></div>';
    return h;
  }

  function render() {
    var c = S.chat;
    if (!c || c.loading) return '<div class="loadp" role="status"><span class="spin" aria-hidden="true"></span>Opening the import…</div>';
    if (c.error && !c.batch) return '<div class="noacc">' + B.ic('alert', 'l') + '<b>This import could not be opened.</b><span>' + esc(c.error) + '</span></div>';
    var b = c.batch;
    return topBar(b) + '<div class="body"><div class="conv" data-key="conv-' + esc(b._id) + '"><div class="scroll"><div class="thread">' + feed(b) + '</div></div>' + composer(b) + '</div></div>';
  }

  // ── template download (built from the server's column list; locked columns dropped for advisors) ──
  function downloadTemplate() {
    var b = S.chat && S.chat.batch;
    if (!b) return;
    var schema = S.schema[b.type];
    if (!schema || typeof root.XLSX === 'undefined') { B.toast('The template is still loading. Try again in a moment.'); return; }
    var sc = H().scopeOf(b);
    var locked = (S.caps && S.caps.lockedColumns) || [];
    var cols = schema.columns.filter(function (col) { return !(sc && sc.locked && locked.indexOf(col.key) >= 0); });
    var header = cols.map(function (col) { return col.label; });
    var rows = [0, 1, 2].map(function (i) {
      return cols.map(function (col) {
        var ex = String(col.example || '');
        if (!ex) return '';
        if (/^\d+$/.test(ex)) return String(BigInt(ex) + BigInt(i));
        if (i && /@/.test(ex)) return ex.replace('@', i + '@');
        if (i && (col.key === 'username' || col.key === 'fullName' || col.key === 'name')) return ex + ' ' + (i + 1);
        return ex;
      });
    });
    var wb = root.XLSX.utils.book_new();
    var ws = root.XLSX.utils.aoa_to_sheet([header].concat(rows));
    ws['!cols'] = header.map(function (x) { return { wch: Math.max(x.length + 4, 16) }; });
    root.XLSX.utils.book_append_sheet(wb, ws, (cfg.TYPES[b.type] || {}).label || 'Sheet1');
    var notes = [['Column', 'Needed', 'What to put']].concat(cols.map(function (col) { return [col.label, col.required ? 'Required' : 'Optional', col.help || '']; }));
    if (sc && sc.locked) notes.push(['', '', ''], ['Note', '', 'Department, class and batch are filled in for you: ' + esc(sc.className) + ', ' + sc.batch + '. Rows for any other class are skipped.']);
    var ns = root.XLSX.utils.aoa_to_sheet(notes);
    ns['!cols'] = [{ wch: 18 }, { wch: 10 }, { wch: 70 }];
    root.XLSX.utils.book_append_sheet(wb, ns, 'Notes');
    var name = ((cfg.TYPES[b.type] || {}).singular || 'Import') + '_Template' + (sc && sc.className ? '_' + encodeURIComponent(sc.className.replace(/[^A-Za-z0-9-]+/g, '_')) : '') + '.xlsx';
    root.XLSX.writeFile(wb, name);
  }

  // ── import report (created, edited, skipped, rejected; never passwords) ──
  function downloadReport() {
    var b = S.chat && S.chat.batch;
    if (!b || typeof root.XLSX === 'undefined') return;
    var rows = (S.chat.rows || []);
    var ch = S.chat.changes || { edits: [], skipped: [], returned: [] };
    var wb = root.XLSX.utils.book_new();
    var add = function (name, data) { root.XLSX.utils.book_append_sheet(wb, root.XLSX.utils.aoa_to_sheet(data), name); };
    add('Created', [['Row', 'Name', 'Register / ID', 'Email', 'Approved by']].concat(rows.filter(function (r) { return !r.returned; }).map(function (r) {
      var d = r.data || {};
      return [r.rowNumber, d.fullName || d.name || '', d.registerNo || d.employeeNo || d.code || '', d.email || '', r.verifiedBy || ''];
    })));
    add('Edited', [['Row', 'Name', 'Field', 'From', 'To', 'By']].concat((ch.edits || []).map(function (e) { return [e.rowNumber, e.name, e.label, e.from, e.to, e.by]; })));
    add('Skipped', [['Row', 'Name', 'Reason']].concat((ch.skipped || []).map(function (s) { return [s.rowNumber, s.name, s.reason]; })));
    add('Rejected', [['Row', 'Name', 'Reason']].concat((ch.returned || []).map(function (s) { return [s.rowNumber, s.name, s.reason]; })));
    root.XLSX.writeFile(wb, (b.batchTrackId || 'Import') + '_report.xlsx');
  }

  // ── actions ──
  function chatId() { return S.chat && S.chat.id; }
  function after(p) { return p.then(function () { return B.refreshBatch(); }); }

  B.on('step', function (el) { var k = el.getAttribute('data-key'); S.ui.open[k] = !S.ui.open[k]; store.render(); });
  B.on('guide', function () { store.setUi({ guide: !S.ui.guide }); });
  B.on('tpl', function () { downloadTemplate(); });
  B.on('report', function () { downloadReport(); });
  B.on('attach', function () { document.getElementById('bulk-file').click(); });
  B.on('detach', function () { store.setUi({ attached: null }); });
  B.on('draft', function (el) {
    S.ui.draft = el.value;
    var send = document.getElementById('composer-send');
    if (send) send.disabled = !S.ui.attached && !el.value.trim();
  });

  B.on('send', function (el) {
    var b = S.chat && S.chat.batch;
    if (!b || !el) return;
    if (S.ui.attached) {
      var file = S.ui.attached;
      B.busy(el, function () {
        var prep = b.status === 'draft' ? Promise.resolve() : api.replaceFile(b._id);
        return prep.then(function () { return api.upload(b._id, file); }).then(function () {
          S.ui.attached = null;
          return B.refreshBatch();
        });
      });
      return;
    }
    var text = S.ui.draft.trim();
    if (!text) return;
    B.busy(el, function () {
      return api.comment(b._id, text).then(function () {
        S.ui.draft = '';
        var input = document.getElementById('composer-input');
        if (input) input.value = '';
        store.render();
      });
    });
  });

  B.on('stop', function (el) { B.busy(el, function () { return after(api.stop(chatId())).then(function () { B.toast('Stopped. Attach the file again when you’re ready.'); }); }); });
  B.on('rescan', function (el) { B.busy(el, function () { return after(api.rescan(chatId())); }); });
  B.on('retry', function (el) { B.busy(el, function () { return after(api.retry(chatId())); }); });
  B.on('replace-file', function (el) { B.busy(el, function () { return after(api.replaceFile(chatId())); }); });

  function doneRows(b) { return (b.skippedRows || []).filter(function (r) { return r.isDone || r.isResolved; }).map(function (r) { return r.rowNumber; }); }
  B.on('rv-skip', function (el) {
    var b = S.chat.batch;
    var n = Number(el.getAttribute('data-row'));
    B.busy(el, function () { return after(api.resolveSkipped(b._id, doneRows(b).concat([n]))); });
  });
  B.on('rv-unskip', function (el) {
    var b = S.chat.batch;
    var n = Number(el.getAttribute('data-row'));
    B.busy(el, function () { return after(api.resolveSkipped(b._id, doneRows(b).filter(function (x) { return x !== n; }))); });
  });
  B.on('rv-fix', function (el) { B.busy(el, function () { return after(api.reviewFix(chatId(), Number(el.getAttribute('data-row')), false)); }); });
  B.on('rv-unfix', function (el) { B.busy(el, function () { return after(api.reviewFix(chatId(), Number(el.getAttribute('data-row')), true)); }); });
  B.on('skip-all', function (el) {
    var b = S.chat.batch;
    B.busy(el, function () { return after(api.resolveSkipped(b._id, (b.skippedRows || []).map(function (r) { return r.rowNumber; }))); });
  });
  B.on('send-sudo', function (el) {
    var direct = S.chat.batch.flow === 'direct';
    B.busy(el, function () {
      return after(api.forwardSudo(chatId())).then(function () {
        B.toast(direct ? 'Ready. Verification is open.' : 'Sent to Sudo Admin. You’ll be notified when it’s approved.');
        B.loadBatches();
      });
    });
  });
  B.on('withdraw', function (el) { B.busy(el, function () { return after(api.withdraw(chatId())).then(function () { B.toast('Withdrawn. You can change it and send it again.'); }); }); });

  B.on('approve-initial', function (el) {
    var b = S.chat.batch;
    B.busy(el, function () { return after(api.approveInitial(b._id)).then(function () { B.toast('Approved. ' + H().ownerFirst(b) + ' can start verifying.'); B.loadBatches(); }); });
  });
  B.on('back-open', function () { store.setUi({ backOpen: true }); setTimeout(function () { var r = document.getElementById('reason-box'); if (r) r.focus(); }, 30); });
  B.on('back-close', function () { store.setUi({ backOpen: false, reason: '' }); });
  B.on('reason', function (el) {
    S.ui.reason = el.value;
    var ok = el.value.trim().length >= 3;
    var sb = document.getElementById('send-back-btn');
    if (sb) sb.disabled = !ok;
    var anyRej = Object.keys(S.ui.rej.rows).some(function (k) { return S.ui.rej.rows[k]; }) || Object.keys(S.ui.rej.edits).some(function (k) { return S.ui.rej.edits[k]; });
    var fin = document.querySelector('#bulk-app [data-act="finalize"]');
    if (fin && anyRej) fin.disabled = !ok;
    var allBack = document.querySelector('#bulk-app [data-act="send-all-back"]');
    if (allBack && S.ui.finBackOpen) allBack.disabled = !ok;
  });
  B.on('send-back', function (el) {
    var b = S.chat.batch;
    B.busy(el, function () {
      return after(api.sendBack(b._id, S.ui.reason.trim())).then(function () {
        store.setUi({ backOpen: false, reason: '' });
        B.toast('Sent back to ' + H().ownerFirst(b) + '.');
        B.loadBatches();
      });
    });
  });

  B.on('share-open', function () { B.share.open(); });
  B.on('rows-toggle', function () { if (S.pane.open) B.pane.close(); else B.pane.open({ tab: 'all', who: 'all' }); });
  B.on('pane-all', function () { B.pane.open({ tab: 'all', who: 'all' }); });
  B.on('pane-mine', function () { B.pane.open({ tab: 'todo', who: 'mine' }); });
  B.on('pane-done', function () { B.pane.open({ tab: 'done', who: 'all' }); });
  B.on('verify-all', function (el) {
    B.busy(el, function () {
      return api.verifyAll(chatId()).then(function (r) {
        if (r && r.mailDispatching) B.toast('All remaining rows approved. Login emails are being sent in the background.');
        else if (r && r.queued) B.toast('All remaining rows approved. Logins are waiting (mail is off).');
        else B.toast((r && r.message) || 'All remaining rows approved.');
        return B.refreshBatch();
      });
    });
  });

  // mail-off card (Sudo Admin)
  B.on('mail-now', function (el) {
    B.busy(el, function () { return api.sendMail([chatId()]).then(function (r) { B.toast(r.message || 'Sent.'); return B.refreshBatch(); }); });
  });
  B.on('mail-pick', function () { store.setUi({ mailPick: !S.ui.mailPick }); });
  B.on('mail-day', function (el) {
    var when = el.getAttribute('data-when');
    B.busy(el, function () { return api.scheduleMail([chatId()], when).then(function (r) { store.setUi({ mailPick: false }); B.toast(r.message || 'Scheduled.'); return B.refreshBatch(); }); });
  });
  B.on('mail-keep', function (el) { B.busy(el, function () { return api.keepMail(chatId()).then(function () { return B.refreshBatch(); }); }); });

  // final review (Sudo Admin)
  B.on('ftab', function (el) { store.setUi({ ftab: el.getAttribute('data-tab') }); });
  B.on('rej-edit', function (el) { var k = el.getAttribute('data-id'); S.ui.rej.edits[k] = !S.ui.rej.edits[k]; store.render(); });
  B.on('rej-row', function (el) { var k = el.getAttribute('data-row'); S.ui.rej.rows[k] = !S.ui.rej.rows[k]; store.render(); });
  B.on('finalize', function (el) {
    var b = S.chat.batch;
    var rows = Object.keys(S.ui.rej.rows).filter(function (k) { return S.ui.rej.rows[k]; }).map(Number);
    var edits = Object.keys(S.ui.rej.edits).filter(function (k) { return S.ui.rej.edits[k]; });
    var body = { rejectRows: rows, rejectEdits: edits, reason: S.ui.reason.trim() };
    B.busy(el, function () {
      return api.finalize(b._id, body).then(function (r) {
        B.toast('Finalized. ' + util.plural(r.toCreate || 0, b.type === 'student' ? 'student' : 'record') + ' are being created' + (H().className(b) ? ' in ' + H().className(b) : '') + '.');
        store.setUi({ rej: { rows: {}, edits: {} }, reason: '' });
        B.loadBatches();
        return B.refreshBatch();
      });
    });
  });
  B.on('send-all-back', function (el) {
    var b = S.chat.batch;
    if (!S.ui.finBackOpen) { store.setUi({ finBackOpen: true }); setTimeout(function () { var r = document.getElementById('reason-box'); if (r) r.focus(); }, 30); return; }
    B.busy(el, function () {
      return after(api.sendBack(b._id, S.ui.reason.trim())).then(function () {
        store.setUi({ finBackOpen: false, reason: '' });
        B.toast('Sent back to ' + H().ownerFirst(b) + ' for verification.');
        B.loadBatches();
      });
    });
  });

  // catch-up
  B.on('catch-dismiss', function () { S.ui.dismissed[chatId()] = true; store.render(); });
  B.on('catch-continue', function (el) { B.pane.open({ tab: 'todo', who: 'mine', rowNumber: Number(el.getAttribute('data-row')) }); });

  B.transcript = { render: render, downloadTemplate: downloadTemplate };
})(window);
