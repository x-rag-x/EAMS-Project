/**
 * bulk.cards.js
 * Muster's cards in an import chat, one per stage (PROMPT §3, §4):
 * tpl, checks, review, wait, approval-report, verify, mail-off, final-wait, final-review, done, error, catchup.
 * Every value from the server or the sheet goes through esc(). Actions use data-act (bulk.transcript.js).
 */
(function (root) {
  'use strict';
  var B = root.Bulk;
  var S = B.store.S;
  var util = B.util;
  var esc = util.esc;
  var plural = util.plural;
  var cfg = B.config;

  function bot(inner, time, key) {
    return '<div class="m"' + (key ? ' data-key="' + esc(key) + '"' : '') + '><span class="who">' + B.MARK + '</span><div><div class="nm">Muster <small>' + esc(time || '') + '</small></div>' + inner + '</div></div>';
  }
  function errline() { return '<div class="errline" hidden></div>'; }
  function stats(list) {
    return '<div class="stats">' + list.map(function (s) {
      return '<div class="stat' + (s.cls ? ' ' + s.cls : '') + '"><b>' + esc(s.n) + '</b><span>' + esc(s.l) + '</span></div>';
    }).join('') + '</div>';
  }
  function big(iconName, title, sub, tone) {
    return '<div class="big"><span class="ok' + (tone ? ' ' + tone : '') + '">' + B.ic(iconName) + '</span><span><b>' + esc(title) + '</b><span>' + esc(sub) + '</span></span></div>';
  }

  // ── helpers over the batch ──
  function scopeOf(b) { return (b.uploadedBy && b.uploadedBy.scope) || null; }
  function className(b) { var s = scopeOf(b); return (s && s.className) || ''; }
  function ownerName(b) { return (b.uploadedBy && b.uploadedBy.name) || 'the class advisor'; }
  function ownerFirst(b) { return util.firstName(ownerName(b)) || 'the class advisor'; }
  function isOwner(b) { return b.myRole === 'owner' || (S.caps && S.caps.user && b.uploadedBy && String(b.uploadedBy.userId) === String(S.caps.user._id)); }
  function sudoName(b) {
    var fa = b.finalApproval && b.finalApproval.approvedBy;
    var ia = b.sudoInitialApproval && b.sudoInitialApproval.approvedBy;
    return ia || fa || 'the Sudo Admin';
  }
  function security(b) { return (b.security && b.security.checks) || []; }
  function summary(b) { return b.summary || { fixed: [], edits: 0, mail: { sent: 0, queued: 0, failed: 0 }, returned: 0, active: b.eligibleCount || 0 }; }
  function nounFor(b, n) {
    var t = cfg.TYPES[b.type] || cfg.TYPES.student;
    return plural(n, t.singular.toLowerCase());
  }
  B.cardHelpers = { scopeOf: scopeOf, className: className, ownerName: ownerName, ownerFirst: ownerFirst, isOwner: isOwner, sudoName: sudoName, summary: summary };

  // ── tpl: template card while waiting for the file ──
  function tpl(b, schema) {
    var owner = isOwner(b);
    var locked = (S.caps && S.caps.lockedColumns) || [];
    var sc = scopeOf(b);
    var isLocked = Boolean(sc && sc.locked);
    var cols = ((schema && schema.columns) || []).filter(function (c) { return !(isLocked && locked.indexOf(c.key) >= 0); });
    var req = cols.filter(function (c) { return c.required; });
    var opt = cols.filter(function (c) { return !c.required; });
    var t = cfg.TYPES[b.type] || cfg.TYPES.student;
    var h = '<p>' + esc(owner
      ? 'Here’s what the ' + t.singular.toLowerCase() + ' sheet needs. Download the template, fill one row per ' + t.singular.toLowerCase() + ', then attach it below.'
      : ownerFirst(b) + ' is filling in the template.') + '</p>';
    h += '<div class="card pad"><div class="tplf"><span class="fi">' + B.ic('sheet') + '</span><span><b>' + esc(t.singular + '_Template.xlsx') + '</b><small>' +
      esc(cols.length + ' columns · 3 sample rows · a Notes sheet') + '</small></span>' +
      (owner ? '<button class="btn sec sm" type="button" data-act="tpl">' + B.ic('download', 's') + 'Download</button>' : '') + '</div>';
    h += '<div class="cols">' + req.map(function (c) { return '<span class="col">' + esc(c.label) + '</span>'; }).join('') +
      opt.map(function (c) { return '<span class="col o">' + esc(c.label) + '</span>'; }).join('') + '</div>';
    if (isLocked) {
      h += '<div class="inf grn">' + B.ic('lock', 's') + '<span>' + esc('Department, class and batch are filled in for you: ' + (sc.deptCode || sc.deptName || '') + ' · ' + sc.className + ', ' + util.dash(sc.batch) + '. Rows for any other class are skipped.') + '</span></div>';
    }
    h += '<button class="lnk mt10" type="button" data-act="guide"><span>' + (S.ui.guide ? 'Hide column guide' : 'Show column guide') + '</span>' + B.ic('down', 'xs') + '</button>';
    if (S.ui.guide) {
      h += '<div class="guide"><div><span>Column</span><span>Needed</span><span>What to put</span></div>' + cols.map(function (c) {
        return '<div><span class="mono">' + esc(c.label) + '</span><span class="' + (c.required ? 'req' : 'opt') + '">' + (c.required ? 'Required' : 'Optional') + '</span><span>' +
          esc(c.help + (c.example ? ' · e.g. ' + c.example : '')) + '</span></div>';
      }).join('') + '</div>';
    }
    if (!schema) h += (window.MusterSkeleton ? window.MusterSkeleton.list(2) : '<p class="small-note"><span class="spin" aria-hidden="true"></span> Loading the columns…</p>');
    return bot(h + '</div>', util.when(b.createdAt), 'card-tpl-' + b._id);
  }

  // ── checks: live checklist while processing ──
  function checks(b) {
    var p = b.progress || {};
    var ph = {};
    (p.phases || []).forEach(function (x) { ph[x.key] = x; });
    var c = p.counters || {};
    var stateOf = function (keys) {
      var list = keys.map(function (k) { return ph[k]; }).filter(Boolean);
      if (!list.length) return '';
      if (list.every(function (x) { return x.status === 'done' || x.status === 'warn'; })) return 'done';
      if (list.some(function (x) { return x.status === 'running' || x.status === 'done'; })) return 'run';
      if (list.some(function (x) { return x.status === 'error'; })) return 'run';
      return '';
    };
    var size = b.fileRef && b.fileRef.size ? util.formatBytes(b.fileRef.size) : '';
    var cls = className(b);
    var items = [
      ['Upload', stateOf(['receive']), size],
      ['Check the file is safe', stateOf(['safety']), 'macros, formulas, hidden sheets, links'],
      ['Read the sheet', stateOf(['read']), ''],
      ['Check each row', stateOf(['validate']), c.total ? (c.processed || 0) + ' of ' + c.total : ''],
      [cls ? 'Match every row to ' + cls : 'Match every row to its department and class', stateOf(['save']), ''],
      ['Look for duplicates in Muster', stateOf(['save']), '']
    ];
    var pct = Math.max(0, Math.min(100, Math.round(p.percent || 0)));
    var h = '<div class="card pad"><div class="chk-head"><b>' + esc('Checking ' + (b.originalFileName || 'the file')) + '</b><span>' + pct + '%</span></div>' +
      '<div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '" aria-label="Checking the file"><span data-w="' + pct + '%"></span></div>' +
      '<div class="chk" role="status">' + items.map(function (x) {
        return '<div class="' + x[1] + '"><span class="st">' + (x[1] === 'done' ? B.ic('check', 'xs') : '') + '</span>' + esc(x[0]) +
          '<span class="cd">' + esc(x[1] ? x[2] : '') + '</span></div>';
      }).join('') + '</div></div>';
    return bot(h, 'checking', 'card-checks-' + b._id);
  }

  // ── review: problem rows with Use {fix} / Skip row ──
  var HINTS = {
    duplicate: 'Already in Muster or earlier in the file, so skip this row.',
    outside_scope: 'Ask that class’s advisor to include them, then skip it here.',
    fixable: '',
    invalid: 'Fix it in the sheet and upload a corrected file, or skip it.'
  };
  function review(b) {
    var owner = isOwner(b);
    var canAct = (owner || b.myRole === 'sudo') && b.can && b.can.edit && (b.status === 'staged' || b.status === 'skipped_resolved');
    var sk = b.skippedRows || [];
    var fixed = summary(b).fixed || [];
    var left = sk.filter(function (r) { return !r.isDone && !r.isResolved; }).length;
    var total = b.totalRows || 0;
    var issuesN = sk.length + fixed.length;
    var h = '<p>' + esc(owner || b.myRole === 'sudo'
      ? (issuesN ? 'I checked all ' + total + ' rows. ' + (b.eligibleCount || 0) + ' are ready, and ' + issuesN + (issuesN === 1 ? ' needs' : ' need') + ' a quick decision.' : 'All ' + total + ' rows passed.')
      : ownerFirst(b) + ' is going through the problems the checks found.') + '</p>';
    h += '<div class="card"><div class="cb">' + stats([
      { n: b.eligibleCount || 0, l: 'ready to import', cls: 'g' },
      { n: issuesN, l: left ? 'need a decision' : 'handled', cls: left ? 'a' : '' },
      { n: total, l: 'rows in the file' }
    ]);
    h += '<div class="iss">';
    fixed.forEach(function (f) {
      h += '<div class="isr ok"><span class="rn">Row ' + esc(f.rowNumber) + '</span><div><b>' + esc(f.name) + '</b><p>' +
        esc((cfg.FIELD_LABELS[f.field] || f.field) + ' “' + f.from + '” fixed') + '</p></div><div class="acts"><span class="res">' + esc('Fixed · ' + f.to) + '</span>' +
        (canAct ? '<button class="btn ghost sm" type="button" aria-label="Undo" data-act="rv-unfix" data-row="' + esc(f.rowNumber) + '">' + B.ic('undo', 'xs') + '</button>' : '') + '</div></div>';
    });
    // Undecided problems first; decided ones collapse after the first few so long lists stay short.
    var open = sk.filter(function (r) { return !r.isDone && !r.isResolved; });
    var decided = sk.filter(function (r) { return r.isDone || r.isResolved; });
    var showAll = Boolean(S.ui.open[b._id + ':decided']);
    var shownDecided = showAll ? decided : decided.slice(0, 3);
    var openShown = S.ui.open[b._id + ':open'] ? open : open.slice(0, 60);
    openShown.concat(shownDecided).forEach(function (r) {
      var done = r.isDone || r.isResolved;
      var hasFix = r.kind === 'fixable' && r.fix && r.fix.to;
      h += '<div class="isr' + (done ? ' ok' : '') + '"><span class="rn">Row ' + esc(r.rowNumber) + '</span><div><b>' + esc(r.name || '(blank)') + '</b><p>' +
        esc((r.issues || []).join(' · ')) + '</p>' + (!done && HINTS[r.kind] ? '<small>' + esc(HINTS[r.kind]) + '</small>' : '') + '</div><div class="acts">';
      if (!done && canAct) {
        if (hasFix) h += '<button class="btn pri sm" type="button" data-act="rv-fix" data-row="' + esc(r.rowNumber) + '">' + B.ic('check', 'xs') + '<span>Use ' + esc(r.fix.to) + '</span></button>';
        h += '<button class="btn sec sm" type="button" data-act="rv-skip" data-row="' + esc(r.rowNumber) + '">' + B.ic('skip', 'xs') + 'Skip row</button>';
      }
      if (done) {
        h += '<span class="res sk">Skipped</span>' + (canAct ? '<button class="btn ghost sm" type="button" aria-label="Undo" data-act="rv-unskip" data-row="' + esc(r.rowNumber) + '">' + B.ic('undo', 'xs') + '</button>' : '');
      }
      h += '</div></div>';
    });
    if (open.length > openShown.length) {
      h += '<button class="lnk mt10" type="button" data-act="step" data-key="' + esc(b._id + ':open') + '">' + esc('Show ' + (open.length - openShown.length) + ' more problem rows') + '</button>';
    }
    if (decided.length > shownDecided.length || (showAll && decided.length > 3)) {
      h += '<button class="lnk mt10" type="button" data-act="step" data-key="' + esc(b._id + ':decided') + '">' +
        esc(showAll ? 'Show fewer decided rows' : 'Show ' + (decided.length - shownDecided.length) + ' more decided rows') + '</button>';
    }
    h += '</div>';
    var sec = security(b);
    var fx = sec.find(function (x) { return x.key === 'formulas' && x.status === 'fixed'; });
    h += '<div class="inf grn">' + B.ic('shield', 's') + '<span>' + esc(sec.length
      ? 'Passed all ' + sec.length + ' security checks.' + (fx ? ' ' + fx.detail + '.' : '')
      : 'This file was checked before the security checks existed. Check again to run them.') + '</span></div>';
    h += errline() + '</div>';
    if (canAct) {
      var direct = b.flow === 'direct';
      h += '<div class="cf"><button class="btn ghost sm" type="button" data-act="rescan">' + B.ic('refresh', 's') + 'Check again</button><span class="sp"></span>' +
        (left ? '<span class="left">' + esc(plural(left, 'row needs', 'rows need') + ' a decision') + '</span>' : '') +
        '<button class="btn pri" type="button" data-act="send-sudo"' + (left ? ' disabled' : '') + '>' + B.ic(direct ? 'check' : 'send', 's') +
        (direct ? 'Continue to verification' : 'Send to Sudo Admin') + '</button></div>';
    }
    return bot(h + '</div>', util.when(b.updatedAt), 'card-review-' + b._id);
  }

  // ── wait: advisor and staff while Sudo Admin approves ──
  function wait(b) {
    var owner = isOwner(b);
    var sec = security(b);
    var fx = sec.find(function (x) { return x.key === 'formulas' && x.status === 'fixed'; });
    var skipped = (b.skippedRows || []).filter(function (r) { return r.isDone || r.isResolved; });
    var fixed = summary(b).fixed || [];
    var cls = className(b);
    var line = function (l, d) {
      return '<div class="secr"><span class="st">' + B.ic('check', 'xs') + '</span><div><b>' + esc(l) + '</b><span>' + esc(d) + '</span></div></div>';
    };
    var h = '<div class="card"><div class="cb">' + big('clock', 'Waiting for Sudo Admin approval', 'A Sudo Admin will read the security report and approve it. You’ll get a notification.', 'vio') +
      '<div class="secl">' +
      line('Passed ' + sec.length + ' security checks', fx ? fx.detail : 'Nothing unsafe in the file') +
      line(plural(b.eligibleCount || 0, 'row') + (cls ? ' inside ' + cls : ' ready'), cls ? 'Department and class match your assignment' : 'Every row passed the checks') +
      line(plural(skipped.length, 'row') + ' skipped, ' + fixed.length + ' fixed', skipped.map(function (r) { return r.name; }).join(', ') || 'Nothing skipped') +
      '</div><div class="inf blu">' + B.ic('info', 's') + '<span>' + esc(owner
        ? 'Verification opens once it’s approved. Share the chat now so other staff can help you check the rows.'
        : 'Verification opens once it’s approved.') + '</span></div>' + errline() + '</div>';
    if (owner) {
      h += '<div class="cf"><button class="btn pri sm" type="button" data-act="share-open">' + B.ic('userplus', 's') + 'Share with staff</button>' +
        '<button class="btn ghost sm" type="button" data-act="pane-all">' + B.ic('rows', 's') + 'See the rows</button><span class="sp"></span>' +
        '<button class="btn ghost sm" type="button" data-act="withdraw">' + B.ic('x', 's') + 'Withdraw</button></div>';
    }
    return bot(h + '</div>', util.when(b.updatedAt), 'card-wait-' + b._id);
  }

  // ── approval report (S2) ──
  function bars(parts) {
    var total = parts.reduce(function (n, p) { return n + p.n; }, 0) || 1;
    return '<div class="bars">' + parts.filter(function (p) { return p.n > 0; }).map(function (p) {
      var w = Math.max(4, Math.round(100 * p.n / total));
      return '<span class="' + p.cls + '" data-w="' + w + '%" title="' + esc(p.n + ' ' + p.l) + '">' + esc(w < 14 ? String(p.n) : p.n + ' ' + p.l) + '</span>';
    }).join('') + '</div>';
  }
  function approvalReport(b) {
    var a = b.analysis || {};
    var sec = security(b);
    var fixedN = sec.filter(function (x) { return x.status === 'fixed'; }).length;
    var okN = sec.filter(function (x) { return x.status === 'ok'; }).length;
    var sc = scopeOf(b);
    var skipped = (b.skippedRows || []).filter(function (r) { return r.isDone || r.isResolved; });
    var fixed = summary(b).fixed || [];
    var scopeTxt = sc && sc.locked ? (sc.deptCode || sc.deptName) + ' · ' + esc(sc.className) + ' (' + util.dash(sc.batch) + ' batch)' : (cfg.TYPES[b.type] || {}).label;
    var h = '<p><b>' + esc(ownerName(b)) + '</b> wants to add <b>' + esc(nounFor(b, b.eligibleCount || 0)) + '</b> to ' + esc(scopeTxt) +
      '. I ran the security checks and read every row. Here’s what I found.</p>';
    h += '<div class="card"><div class="cb"><div class="sech">Security checks<span class="ok2">' + esc(okN + ' passed' + (fixedN ? ' · ' + fixedN + ' fixed' : '')) + '</span></div><div class="secl">';
    sec.forEach(function (x) {
      h += '<div class="secr"><span class="st' + (x.status === 'fixed' ? ' fix' : '') + '">' + B.ic(x.status === 'fixed' ? 'refresh' : x.status === 'fail' ? 'alert' : 'check', 'xs') + '</span><div><b>' + esc(x.label) + '</b><span>' + esc(x.detail) + '</span></div></div>';
    });
    if (!sec.length) h += '<p class="small-note">No security report was stored for this file (uploaded before the checks existed).</p>';
    h += '</div>';
    if (b.type === 'student' && a.gender) {
      h += '<div class="sech">What’s in the file</div>';
      h += '<div class="ana"><span>Gender</span>' + bars([{ n: a.gender.male, l: 'male', cls: 'b1' }, { n: a.gender.female, l: 'female', cls: 'b2' }, { n: a.gender.other, l: 'other', cls: 'b4' }]) + '</div>';
      h += '<div class="ana"><span>Residency</span>' + bars([{ n: a.residency.day, l: 'day scholars', cls: 'b1' }, { n: a.residency.hostel, l: 'hostellers', cls: 'b3' }]) + '</div>';
      h += '<div class="ana"><span>Admission</span>' + bars([{ n: a.admission.regular, l: 'regular', cls: 'b1' }, { n: a.admission.management, l: 'management', cls: 'b4' }, { n: a.admission.lateral, l: 'lateral', cls: 'b3' }]) + '</div>';
      var rr = a.regRange || {};
      var gapTxt = rr.gaps === null || rr.gaps === undefined ? '' : (rr.gaps ? ' · ' + plural(rr.gaps, 'gap') : ' · no gaps');
      h += '<div class="ana"><span>Register numbers</span><span>' + esc((rr.from || '–') + ' – ' + (rr.to || '–') + (rr.inOrder ? ' · in order' : ' · not in order') + gapTxt) + '</span></div>';
      var em = a.emails || {};
      h += '<div class="ana"><span>Emails</span><span>' + esc((em.onDomain || 0) + ' of ' + (em.total || 0) + (em.domain ? ' on @' + em.domain : '') + (em.unique === em.total ? ' · all different' : ' · ' + ((em.total || 0) - (em.unique || 0)) + ' repeated')) + '</span></div>';
      var du = a.duplicates || {};
      h += '<div class="ana"><span>Duplicates</span><span>' + esc((du.inFile || 0) + ' inside the file · ' + (du.inMuster || 0) + ' already in Muster (skipped)') + '</span></div>';
    }
    var driveOk = b.drive && (b.drive.status === 'uploaded' || b.drive.fileUrl);
    h += '<div class="sech">File</div><div class="facts">' + [
      ['File', b.originalFileName || '–'],
      ['Rows', (b.totalRows || 0) + ' in the file · ' + (b.eligibleCount || 0) + ' ready'],
      ['Skipped', plural(skipped.length, 'row')],
      ['Fixed', plural(fixed.length, 'row')],
      ['Uploaded by', ownerName(b)],
      ['Raw copy', driveOk ? 'Saved to Drive' : 'Not saved to Drive']
    ].map(function (f) { return '<div><span>' + esc(f[0]) + '</span><b>' + esc(f[1]) + '</b></div>'; }).join('') + '</div>';
    if (S.ui.backOpen) {
      h += '<textarea class="reason" id="reason-box" placeholder="' + esc('Tell ' + ownerFirst(b) + ' what to change. They’ll see this in the chat.') + '" aria-label="Reason for sending back" data-in="reason">' + esc(S.ui.reason) + '</textarea>';
    }
    h += errline() + '</div><div class="cf">';
    if (!S.ui.backOpen) {
      h += '<button class="btn pri" type="button" data-act="approve-initial">' + B.ic('check', 's') + 'Approve and open verification</button>' +
        '<button class="btn danger" type="button" data-act="back-open">' + B.ic('undo', 's') + 'Send back</button>';
    } else {
      h += '<button class="btn danger" type="button" data-act="send-back" id="send-back-btn"' + (S.ui.reason.trim().length < 3 ? ' disabled' : '') + '><span>' + esc('Send back to ' + ownerFirst(b)) + '</span></button>' +
        '<button class="btn ghost" type="button" data-act="back-close">Cancel</button>';
    }
    h += '<span class="sp"></span><button class="btn ghost sm" type="button" data-act="pane-all">' + B.ic('eye', 's') + 'Look at the rows</button></div>';
    return bot(h + '</div>', util.when(b.updatedAt), 'card-approval-' + b._id);
  }

  // ── verify ──
  function rangesOf(nums) {
    if (!nums.length) return 'no rows';
    var s = nums.slice().sort(function (a, b) { return a - b; });
    var out = [];
    var start = s[0];
    var prev = s[0];
    for (var i = 1; i <= s.length; i++) {
      if (i < s.length && s[i] === prev + 1) { prev = s[i]; continue; }
      out.push(start === prev ? String(start) : start + '–' + prev);
      if (i < s.length) { start = s[i]; prev = s[i]; }
    }
    return 'rows ' + out.join(', ');
  }
  B.rangesOf = rangesOf;

  function people(b) {
    var rows = (S.chat && S.chat.rows) || [];
    var active = rows.filter(function (r) { return !r.returned; });
    var verifiers = [{ userId: String(b.uploadedBy.userId), name: ownerName(b) }].concat((b.shares || []).filter(function (s) { return s.perm === 'verify'; }).map(function (s) { return { userId: String(s.userId), name: s.name }; }));
    var me = String((S.caps && S.caps.user && S.caps.user._id) || '');
    return verifiers.map(function (p) {
      var mine = active.filter(function (r) { return r.holder && String(r.holder.userId) === p.userId; });
      var n = mine.filter(function (r) { return r.isVerified; }).length;
      return { userId: p.userId, name: p.name, me: p.userId === me, of: mine.length, n: n, range: rangesOf(mine.map(function (r) { return r.rowNumber; })) };
    }).filter(function (p) { return p.of > 0; });
  }
  B.people = people;

  function mailLine(b) {
    var m = summary(b).mail || {};
    var sudo = sudoName(b);
    if (S.mailEnabled) return ['inf blu', 'mail', 'Each approval emails the student their username and a first password. ' + plural(m.sent || 0, 'login') + ' sent so far.'];
    if (b.mail && b.mail.sendAt) return ['inf amb', 'mailoff', 'Mail is off in Settings. ' + plural(m.queued || 0, 'login') + ' will be sent ' + util.when(b.mail.sendAt) + '.'];
    if (b.mail && b.mail.onFinalize) return ['inf amb', 'mailoff', 'Mail is off in Settings. ' + plural(m.queued || 0, 'login') + ' will be sent when the import is finalized.'];
    if (m.queued) return ['inf amb', 'mailoff', 'Mail is off in Settings. ' + plural(m.queued, 'login is', 'logins are') + ' waiting for ' + sudo + ' to send them.'];
    return ['inf amb', 'mailoff', 'Mail is off in Settings. Logins wait until ' + sudo + ' sends them.'];
  }
  B.mailLine = mailLine;

  function verify(b) {
    var role = b.myRole;
    var owner = isOwner(b);
    var total = summary(b).active || b.eligibleCount || 0;
    var verN = b.verifiedCount || 0;
    var pct = total ? Math.round(100 * verN / total) : 0;
    var ppl = people(b);
    var me = ppl.find(function (p) { return p.me; });
    var others = ppl.filter(function (p) { return p.userId !== String(b.uploadedBy.userId); }).map(function (p) { return util.firstName(p.name); });
    var p;
    if (owner) p = 'Approved by ' + sudoName(b) + '. Check each student, then approve them.' + (S.mailEnabled ? ' Approving emails them their login.' : '');
    else if (role === 'verifier') p = ownerFirst(b) + ' shared ' + (me ? me.range : 'rows') + ' with you. Check each student and approve them.';
    else p = ownerFirst(b) + (others.length ? ' and ' + others.join(', ') : '') + ' are verifying. ' + (role === 'sudo' ? 'You’ll review every change before anything is created.' : 'Sudo Admins review every change before anything is created.');
    var ml = mailLine(b);
    var canVerify = b.can && b.can.verify;
    var h = '<p>' + esc(p) + '</p><div class="card"><div class="cb">' +
      '<div class="ver-head"><b>' + verN + '</b><span class="of">of ' + total + ' approved</span><span class="pc">' + pct + '%</span></div>' +
      '<div class="prog"><span data-w="' + pct + '%"></span></div><div class="ppl">';
    ppl.forEach(function (x) {
      var xp = x.of ? Math.round(100 * x.n / x.of) : 0;
      h += '<div class="pp' + (x.me ? ' me' : '') + '"><span class="av s ' + cfg.tone(x.name) + '">' + esc(util.ini(x.name)) + '</span><span><b>' + esc(x.name) + '</b><small>' + esc(x.range) + '</small></span>' +
        '<div class="prog"><span data-w="' + xp + '%"></span></div><span>' + x.n + ' / ' + x.of + '</span></div>';
    });
    if (!ppl.length && !(S.chat && S.chat.rows)) h += (window.MusterSkeleton ? window.MusterSkeleton.list(2) : '<p class="small-note"><span class="spin" aria-hidden="true"></span> Loading progress…</p>');
    h += '</div><div class="' + ml[0] + '">' + B.ic(ml[1], 's') + '<span>' + esc(ml[2]) + '</span></div>' + errline() + '</div><div class="cf">';
    if (canVerify) h += '<button class="btn pri" type="button" data-act="pane-mine">' + B.ic('rows', 's') + '<span>Open my rows</span></button>';
    else h += '<button class="btn sec" type="button" data-act="pane-all">' + B.ic('eye', 's') + 'Look at the rows</button>';
    h += '<button class="btn ghost sm" type="button" data-act="pane-done"><span>' + esc(plural(summary(b).edits || 0, 'field') + ' edited so far') + '</span></button><span class="sp"></span>';
    if (owner) h += '<button class="btn ghost sm" type="button" data-act="share-open">' + B.ic('userplus', 's') + 'Share</button>';
    if (b.flow === 'direct' && owner && b.myRole === 'sudo') h += '<button class="btn ghost sm" type="button" data-act="verify-all">Approve all remaining</button>';
    return bot(h + '</div></div>', util.when(b.sudoInitialApproval && b.sudoInitialApproval.approvedAt), 'card-verify-' + b._id);
  }

  // ── mail-off card for Sudo Admins (S3) ──
  function mailOff(b) {
    var m = summary(b).mail || {};
    var q = (m.queued || 0) + (m.failed || 0);
    var names = people(b).map(function (p) { return util.firstName(p.name); });
    var h = '<div class="card mailc"><div class="cb">' + big('mailoff', plural(q, 'login is', 'logins are') + ' waiting to be emailed',
      'Mail is off in Settings, so nothing was sent when ' + (names.join(' and ') || 'the verifiers') + ' approved these students. Send them now, pick a day, or keep them waiting.');
    if (S.ui.mailPick) {
      var tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(9, 0, 0, 0);
      var monday = new Date(); monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7)); monday.setHours(9, 0, 0, 0);
      h += '<div class="days">' +
        '<button type="button" data-act="mail-day" data-when="' + tomorrow.toISOString() + '">' + B.ic('calendar', 'xs') + ' <span>Tomorrow, 9:00 AM</span></button>' +
        '<button type="button" data-act="mail-day" data-when="' + monday.toISOString() + '">' + B.ic('calendar', 'xs') + ' <span>' + esc(util.day(monday)) + ', 9:00 AM</span></button>' +
        '<button type="button" data-act="mail-day" data-when="finalize">' + B.ic('calendar', 'xs') + ' <span>When I finalize this import</span></button></div>';
    }
    h += errline() + '</div><div class="cf"><button class="btn pri" type="button" data-act="mail-now">' + B.ic('send', 's') + '<span>Send ' + q + ' now</span></button>' +
      '<button class="btn sec" type="button" data-act="mail-pick" aria-expanded="' + Boolean(S.ui.mailPick) + '">' + B.ic('calendar', 's') + 'Pick a day</button>' +
      '<button class="btn ghost" type="button" data-act="mail-keep">Keep waiting</button><span class="sp"></span><span class="hintr">Any day, from Login emails waiting</span></div></div>';
    return bot(h, 'just now', 'card-mailoff-' + b._id);
  }

  // ── final wait (advisor, staff) ──
  function finalWait(b) {
    var m = summary(b).mail || {};
    var total = summary(b).active || b.eligibleCount || 0;
    var h = '<div class="card"><div class="cb">' + big('shield', 'All ' + nounFor(b, total) + ' approved', 'Sent to ' + sudoName(b) + ' for final approval. Nothing is created until it’s finalized.', 'vio') +
      stats([{ n: total, l: (cfg.TYPES[b.type] || {}).label ? (cfg.TYPES[b.type].label.toLowerCase() + ' to create') : 'to create', cls: 'g' },
        { n: summary(b).edits || 0, l: 'fields edited' },
        { n: S.mailEnabled ? (m.sent || 0) : (m.queued || 0), l: S.mailEnabled ? 'logins emailed' : 'logins waiting' }]) + '</div></div>';
    return bot(h, util.when(b.updatedAt), 'card-finalwait-' + b._id);
  }

  // ── final review (S5) ──
  function finalReview(b) {
    var ch = S.chat && S.chat.changes;
    if (!ch) return bot(window.MusterSkeleton ? window.MusterSkeleton.list(4) : '<div class="card pad"><span class="spin" aria-hidden="true"></span> Loading every change…</div>', '', 'card-finalrev-' + b._id);
    var rej = S.ui.rej;
    var rejRows = Object.keys(rej.rows).filter(function (k) { return rej.rows[k]; });
    var rejEdits = Object.keys(rej.edits).filter(function (k) { return rej.edits[k]; });
    var anyRej = rejRows.length + rejEdits.length > 0;
    var toCreate = ch.newRows.length - rejRows.length;
    var noun = b.type === 'student' ? 'students' : 'records';
    var cls = className(b) || (cfg.TYPES[b.type] || {}).label;
    var tab = S.ui.ftab;
    var h = '<p><b>' + esc(ownerName(b)) + '</b> finished verifying ' + esc(cls) + '. Here’s everything that will change. Reject anything that shouldn’t go in, then finalize.</p>';
    h += '<div class="card"><div class="cb">' + stats([
      { n: toCreate, l: noun + ' to create', cls: 'g' },
      { n: ch.edits.length - rejEdits.length, l: 'edits to keep' },
      { n: rejRows.length + rejEdits.length, l: 'rejected', cls: anyRej ? 'a' : '' }
    ]);
    var tabBtn = function (key, label, n) {
      return '<button type="button" role="tab" aria-selected="' + (tab === key) + '" data-act="ftab" data-tab="' + key + '">' + esc(label) + '<span class="cnt">' + n + '</span></button>';
    };
    h += '<div class="ftabs" role="tablist">' + tabBtn('edits', 'Edits', ch.edits.length) + tabBtn('new', 'New ' + noun, ch.newRows.length) + tabBtn('skip', 'Skipped rows', ch.skipped.length) + '</div><div class="chl">';
    var list = '';
    if (tab === 'edits') {
      ch.edits.forEach(function (e) {
        var r = Boolean(rej.edits[e.id]);
        list += '<div class="chr' + (r ? ' rej' : '') + '"><span class="rn">Row ' + esc(e.rowNumber) + '</span><div><b>' + esc(e.name) + '</b><small>' + esc(e.label) + ': <span class="fr">' + esc(e.from || '(blank)') + '</span> → <span class="to">' + esc(e.to || '(blank)') + '</span> · ' + esc(e.by + ' · ' + util.when(e.at)) + '</small></div>' +
          '<button class="rej" type="button" aria-pressed="' + r + '" data-act="rej-edit" data-id="' + esc(e.id) + '">' + B.ic('minus', 'xs') + '<span>' + (r ? 'Rejected' : 'Reject') + '</span></button></div>';
      });
      if (!ch.edits.length) list = '<p class="emptyp">No fields were edited.</p>';
    } else if (tab === 'new') {
      ch.newRows.forEach(function (n) {
        var r = Boolean(rej.rows[n.rowNumber]);
        list += '<div class="chr' + (r ? ' rej' : '') + '"><span class="rn">Row ' + esc(n.rowNumber) + '</span><div><b>' + esc(n.name) + '</b><small><span class="mono">' + esc(n.regNo) + '</span>' + esc((n.summary ? ' · ' + n.summary : '') + (n.verifiedBy ? ' · approved by ' + util.firstName(n.verifiedBy) : '')) + '</small></div>' +
          '<button class="rej" type="button" aria-pressed="' + r + '" data-act="rej-row" data-row="' + esc(n.rowNumber) + '">' + B.ic('minus', 'xs') + '<span>' + (r ? 'Rejected' : 'Reject') + '</span></button></div>';
      });
      if (!ch.newRows.length) list = '<p class="emptyp">Nothing to create.</p>';
    } else {
      ch.skipped.forEach(function (s) {
        list += '<div class="chr"><span class="rn">Row ' + esc(s.rowNumber) + '</span><div><b>' + esc(s.name) + '</b><small>' + esc(s.reason) + '</small></div></div>';
      });
      if (!ch.skipped.length) list = '<p class="emptyp">No rows were skipped.</p>';
    }
    h += list + '</div>';
    if (anyRej || S.ui.finBackOpen) {
      h += '<textarea class="reason" id="reason-box" placeholder="' + esc('Tell ' + ownerFirst(b) + ' why (shown in the chat)') + '" aria-label="Reason" data-in="reason">' + esc(S.ui.reason) + '</textarea>';
    }
    h += errline() + '</div>';
    var noReason = S.ui.reason.trim().length < 3;
    if (b.status === 'committing') {
      var p = b.progress || {};
      var pct = Math.round(p.percent || 0);
      h += '<div class="cf"><span class="spin" aria-hidden="true"></span><span role="status">' + esc('Creating the ' + noun + '… ' + pct + '%') + '</span></div>';
    } else {
      h += '<div class="cf"><button class="btn pri" type="button" data-act="finalize"' + (anyRej && noReason ? ' disabled' : '') + '>' + B.ic('check', 's') + '<span>' +
        esc('Approve & finalize ' + plural(toCreate, b.type === 'student' ? 'student' : 'record')) + '</span></button>';
      if (b.flow !== 'direct') h += '<button class="btn danger" type="button" data-act="send-all-back"' + (S.ui.finBackOpen && noReason ? ' disabled' : '') + '>' + B.ic('undo', 's') + 'Send everything back</button>';
      h += '<span class="sp"></span><span class="hintr">' + esc(anyRej ? 'Rejected items go back to ' + ownerFirst(b) : 'Creates the accounts in ' + cls) + '</span></div>';
    }
    return bot(h + '</div>', util.when(b.updatedAt), 'card-finalrev-' + b._id);
  }

  // ── done ──
  function done(b) {
    var msgs = (S.chat && S.chat.messages) || [];
    var complete = msgs.filter(function (m) { return m.card === 'complete'; }).pop();
    var p = (complete && complete.payload) || {};
    var made = p.addedCount !== undefined ? p.addedCount : (summary(b).active || 0);
    var m = summary(b).mail || {};
    var cls = className(b) || (cfg.TYPES[b.type] || {}).label;
    var rejParts = (p.returnedRows || []).map(function (r) { return r.name + ' (row ' + r.rowNumber + ')'; });
    if (p.rejectedEdits) rejParts.push(plural(p.rejectedEdits, 'edit') + ' (kept as in the sheet)');
    var by = (b.finalApproval && b.finalApproval.approvedBy) || sudoName(b);
    var h = '<div class="card"><div class="cb">' + big('check', nounFor(b, made) + ' added to ' + cls, 'Finalized by ' + by + '. ' + (b.batchTrackId || '') + ' is closed, and the raw sheet and a report are in Drive.') +
      stats([{ n: made, l: (b.type === 'student' ? 'students' : 'records') + ' created', cls: 'g' },
        { n: p.editsApplied !== undefined ? p.editsApplied : (summary(b).edits || 0), l: 'edits applied' },
        { n: S.mailEnabled ? (m.sent || 0) : (m.queued || 0), l: S.mailEnabled ? 'logins emailed' : 'logins waiting' }]);
    if (rejParts.length) {
      h += '<div class="inf red">' + B.ic('minus', 's') + '<span>' + esc('Rejected and returned to ' + ownerFirst(b) + ': ' + rejParts.join(', ') + (p.reason ? ' · “' + p.reason + '”' : '')) + '</span></div>';
    }
    var drive = (b.backup && b.backup.driveWebViewLink) || (b.drive && b.drive.folderUrl) || '';
    h += '<div class="links"><button class="btn sec sm" type="button" data-act="report">' + B.ic('download', 's') + 'Import report</button>' +
      (drive && /^https:\/\//.test(drive) ? '<a class="btn sec sm" href="' + esc(drive) + '" target="_blank" rel="noopener noreferrer">' + B.ic('folder', 's') + 'Drive folder' + B.ic('ext', 'xs') + '</a>' : '') +
      '<a class="btn sec sm" href="/admin/student">' + B.ic('eye', 's') + 'See them in Admin</a></div>' + errline() + '</div></div>';
    return bot(h, util.when(complete && complete.createdAt), 'card-done-' + b._id);
  }

  // ── error ──
  function error(b) {
    var msg = (b.progress && b.progress.error) || 'The import stopped.';
    var msgs = (S.chat && S.chat.messages) || [];
    var last = msgs.filter(function (m) { return m.card === 'error'; }).pop();
    var found = last && last.payload && last.payload.foundColumns;
    var owner = isOwner(b) || b.myRole === 'sudo';
    var commit = b.progress && b.progress.jobKind === 'commit';
    var h = '<div class="card"><div class="cb">' + big('alert', commit ? 'Finalizing stopped' : 'Checking the file stopped', msg, 'red');
    if (found && found.length) h += '<div class="inf amb">' + B.ic('info', 's') + '<span>' + esc('Columns found in your file: ' + found.join(', ')) + '</span></div>';
    h += errline() + '</div>';
    if (owner) {
      h += '<div class="cf"><button class="btn pri" type="button" data-act="retry">' + B.ic('refresh', 's') + 'Retry</button>' +
        (!commit ? '<button class="btn sec" type="button" data-act="replace-file">' + B.ic('upload', 's') + 'Upload a corrected file</button>' : '') + '</div>';
    }
    return bot(h + '</div>', util.when(b.updatedAt), 'card-error-' + b._id);
  }

  function closed(b) {
    var txt = b.status === 'cancelled' ? 'This import was cancelled.'
      : 'This import was rejected' + (b.rejection && b.rejection.reason ? ': “' + esc(b.rejection.reason) + '”' : '.') + ' Start a new one when you’re ready.';
    return bot('<div class="card"><div class="cb">' + big('x', b.status === 'cancelled' ? 'Cancelled' : 'Rejected', txt) + '</div></div>', util.when(b.updatedAt), 'card-closed-' + b._id);
  }

  // ── catch-up ──
  var CATCH_ICON = { approved_rows: 'check', edit: 'edit', approval: 'shield', messages: 'msg', mail: 'mailoff' };
  function catchup(b) {
    var c = S.chat && S.chat.catchup;
    if (!c || !c.items || !c.items.length || S.ui.dismissed[b._id]) return '';
    var h = '<div class="catch" data-key="card-catchup-' + esc(b._id) + '" role="region" aria-label="While you were away"><h4>' + B.ic('history', 's') + 'While you were away<small>since ' + esc(util.when(c.since)) + '</small></h4>' +
      '<button class="ib" type="button" aria-label="Dismiss summary" data-act="catch-dismiss">' + B.ic('x', 's') + '</button><ul>';
    c.items.forEach(function (x) { h += '<li>' + B.ic(CATCH_ICON[x.kind] || 'info', 's') + '<span>' + esc(x.text) + '</span></li>'; });
    h += '</ul>';
    var mine = c.mine;
    var prog = '';
    var cont = '';
    if (b.status === 'committed') prog = 'Nothing left to do. The class list is live in Admin › Students.';
    else if (mine && mine.total) {
      prog = 'Your rows: ' + mine.done + ' of ' + mine.total + ' approved.' + (mine.nextRow ? ' Next is row ' + mine.nextRow.rowNumber + ', ' + mine.nextRow.name + '.' : '');
      if (mine.nextRow && (b.status === 'verifying' || b.status === 'sudo_initial_approved')) {
        cont = '<button class="btn pri sm" type="button" data-act="catch-continue" data-row="' + esc(mine.nextRow.rowNumber) + '"><span>Continue with row ' + esc(mine.nextRow.rowNumber) + '</span>' + B.ic('right', 'xs') + '</button>';
      }
    }
    h += '<div class="cf2"><span>' + esc(prog) + '</span><span class="sp"></span>' + cont + '</div></div>';
    return h;
  }

  B.cards = {
    tpl: tpl, checks: checks, review: review, wait: wait, approvalReport: approvalReport, verify: verify,
    mailOff: mailOff, finalWait: finalWait, finalReview: finalReview, done: done, error: error, closed: closed, catchup: catchup
  };
})(window);
