/**
 * bulk.mailqueue.js
 * Login emails waiting (Sudo Admin, S4): queued logins per import, Send now / pick a day,
 * Send all, and the scheduled-and-sent list. Sending uses the configured mailer once.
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

  var picking = null; // batchId whose date picker is open

  function load() {
    S.mailError = null;
    return api.mailQueue().then(function (res) {
      S.mail = res;
      S.mailEnabled = res.mailEnabled !== false;
      store.render();
    }).catch(function (err) { S.mailError = err.message; store.render(); });
  }

  function render() {
    var m = S.mail;
    var h = '<header class="top"><div class="ttl"><span class="tic lg t-amber">' + B.ic('mail', 's') + '</span><h1>Login emails waiting</h1></div>';
    if (m && m.total) h += '<button class="btn pri sm" type="button" data-act="mq-send-all">' + B.ic('send', 's') + '<span>' + esc('Send all ' + m.total + ' now') + '</span></button>';
    h += '</header><div class="page"><div class="page-in">';
    if (S.mailError) return h + '<div class="errline">' + esc(S.mailError) + '</div></div></div>';
    if (!m) return h + (window.MusterSkeleton ? window.MusterSkeleton.list(4) : '<div class="loadp" role="status"><span class="spin" aria-hidden="true"></span>Loading…</div>') + '</div></div>';
    h += '<div class="inf flush ' + (S.mailEnabled ? 'grn' : 'amb') + '">' + B.ic(S.mailEnabled ? 'mail' : 'mailoff', 's') + '<span>' + esc(S.mailEnabled
      ? 'Mail is on, so logins go out as soon as advisors approve students. Anything that couldn’t be sent waits here.'
      : 'Mail notifications are off in Settings › Mail Notifications, so logins approved by advisors are held here. Turn Mail on in Settings before sending them.') + '</span></div>';
    h += '<div class="sect mb16"><div class="sect-h"><b>Waiting to be sent</b><small>' + esc(util.plural(m.total || 0, 'login') + ' from ' + util.plural((m.queue || []).length, 'import')) + '</small></div>';
    (m.queue || []).forEach(function (q) {
      var verifiers = (q.verifiers || []).map(util.firstName);
      var sub = q.advisor.name + ' · approved by ' + (verifiers.join(' and ') || q.advisor.name) + (q.oldest ? ' · oldest from ' + util.when(q.oldest) : '') +
        (q.failed ? ' · ' + q.failed + ' could not be sent before' : '') +
        (q.schedule.sendAt ? ' · scheduled ' + util.when(q.schedule.sendAt) : q.schedule.onFinalize ? ' · sends when finalized' : '');
      h += '<div class="mq"><span class="av ' + cfg.tone(q.advisor.name) + '">' + esc(util.ini(q.advisor.name)) + '</span><span><b>' + esc(q.title) + '</b><small>' + esc(sub) + '</small></span>' +
        '<span class="n">' + q.count + ' <small>waiting</small></span><span class="acts">' +
        '<button class="btn pri sm" type="button" data-act="mq-send" data-id="' + esc(q.batchId) + '">' + B.ic('send', 'xs') + 'Send now</button>' +
        (q.schedule.sendAt || q.schedule.onFinalize
          ? '<button class="btn sec sm" type="button" data-act="mq-unschedule" data-id="' + esc(q.batchId) + '">Cancel schedule</button>'
          : '<button class="btn sec sm" type="button" data-act="mq-pick" data-id="' + esc(q.batchId) + '" aria-expanded="' + (picking === q.batchId) + '">' + B.ic('calendar', 'xs') + 'Pick a day</button>') +
        '</span></div>';
      if (picking === q.batchId) {
        var tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(9, 0, 0, 0);
        h += '<div class="dtpick"><input type="datetime-local" id="mq-when" value="' + esc(util.localInput(tomorrow)) + '" aria-label="Send on"><button class="btn pri sm" type="button" data-act="mq-schedule" data-id="' + esc(q.batchId) + '">Schedule</button>' +
          '<button class="btn sec sm" type="button" data-act="mq-finalize" data-id="' + esc(q.batchId) + '">When it’s finalized</button></div>';
      }
    });
    if (!(m.queue || []).length) h += '<p class="mq-empty">Nothing is waiting.</p>';
    h += '<div class="errline" hidden></div></div>';
    h += '<div class="sect"><div class="sect-h"><b>Scheduled and sent</b></div>';
    var log = (m.scheduled || []).map(function (q) {
      return { title: q.title, who: q.advisor.name, sub: util.plural(q.count, 'login'), st: q.schedule.sendAt ? 'Scheduled ' + util.when(q.schedule.sendAt) : 'When finalized', cls: 'fin' };
    }).concat((m.history || []).map(function (x) {
      return { title: x.title, who: x.advisor, sub: util.plural(x.sent, 'login') + ' sent', st: 'Sent ' + util.when(x.at), cls: 'done' };
    }));
    log.forEach(function (r) {
      h += '<div class="mq"><span class="av ' + cfg.tone(r.who) + '">' + esc(util.ini(r.who)) + '</span><span><b>' + esc(r.title) + '</b><small>' + esc(r.who + ' · ' + r.sub) + '</small></span><span class="stp ' + r.cls + '">' + esc(r.st) + '</span><span></span></div>';
    });
    if (!log.length) h += '<p class="mq-empty">Nothing scheduled or sent yet.</p>';
    h += '</div><p class="small-note">Sending queued login emails requires Mail Notifications to be turned on in Settings › Mail Notifications.</p>';
    return h + '</div></div>';
  }

  function after(p) { return p.then(function (r) { if (r && r.message) B.toast(r.message); picking = null; return load(); }); }

  function warnIfMailOff() {
    if (S.mailEnabled === false) {
      if (typeof window.dbToast === 'function') {
        window.dbToast('Mail notifications are turned off in Settings › Mail Notifications. Turn Mail on to send queued login emails.', 'warn', '', { key: 'mail-off' });
      }
      return true;
    }
    return false;
  }

  B.on('mq-send', function (el) {
    if (warnIfMailOff()) return;
    B.busy(el, function () { return after(api.sendMail([el.getAttribute('data-id')])); });
  });
  B.on('mq-send-all', function (el) {
    if (warnIfMailOff()) return;
    B.busy(el, function () { return after(api.sendMail()); });
  });
  B.on('mq-pick', function (el) { var id = el.getAttribute('data-id'); picking = picking === id ? null : id; store.render(); });
  B.on('mq-schedule', function (el) {
    var v = document.getElementById('mq-when');
    B.busy(el, function () { return after(api.scheduleMail([el.getAttribute('data-id')], new Date(v.value).toISOString())); });
  });
  B.on('mq-finalize', function (el) { B.busy(el, function () { return after(api.scheduleMail([el.getAttribute('data-id')], 'finalize')); }); });
  B.on('mq-unschedule', function (el) { B.busy(el, function () { return after(api.unscheduleMail(el.getAttribute('data-id'))); }); });

  B.mailq = { render: render, load: load };
})(window);
