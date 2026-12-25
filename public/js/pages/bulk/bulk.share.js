/**
 * bulk.share.js
 * Share dialog (PROMPT §4 Share dialog). The owner adds staff from the same department, sets
 * Can verify / Can chat, removes people and splits rows evenly. Everyone else sees it read-only.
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

  var searchTimer = null;
  function batch() { return S.chat && S.chat.batch; }
  function isOwner(b) { return B.cardHelpers.isOwner(b); }

  function render() {
    var b = batch();
    if (!b) return '';
    var owner = isOwner(b);
    var title = owner ? 'Share this import' : 'People in this chat';
    var h = '<div class="modal"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="share-title">' +
      '<div class="dlg-h"><div><b id="share-title">' + esc(title) + '</b><small>' + esc(b.title) + '</small></div>' +
      '<button class="ib" type="button" aria-label="Close" data-act="share-close">' + B.ic('x') + '</button></div><div class="dlg-b">';
    if (owner) {
      var dept = (b.uploadedBy && b.uploadedBy.scope && (b.uploadedBy.scope.deptCode || b.uploadedBy.scope.deptName)) || (b.uploadedBy && b.uploadedBy.deptName) || 'department';
      h += '<div class="addp">' + B.ic('userplus', 's') + '<input id="share-q" type="text" placeholder="' + esc('Add ' + dept + ' staff by name or ID') + '" aria-label="Add people" data-in="share-q" value="' + esc(S.share.q) + '" autocomplete="off"></div>';
      h += '<div class="sugp" role="list">';
      if (S.share.loading) h += (window.MusterSkeleton ? window.MusterSkeleton.list(2) : '<p class="emptyp"><span class="spin" aria-hidden="true"></span> Searching…</p>');
      (S.share.candidates || []).forEach(function (p) {
        h += '<button type="button" role="listitem" data-act="share-add" data-id="' + esc(p.userId) + '" data-name="' + esc(p.name) + '"><span class="av s ' + cfg.tone(p.name) + '">' + esc(util.ini(p.name)) + '</span>' +
          '<span><b>' + esc(p.name) + '</b> <small>· ' + esc(p.designation || 'Staff') + '</small></span>' + B.ic('plus', 's') + '</button>';
      });
      if (!S.share.loading && S.share.q && !(S.share.candidates || []).length) h += '<p class="emptyp">No staff in this department match.</p>';
      h += '</div>';
    }
    h += '<div class="plist2"><h5>People in this chat</h5>';
    var ownerName = (b.uploadedBy && b.uploadedBy.name) || '';
    h += '<div class="pr2"><span class="av s ' + cfg.tone(ownerName) + '">' + esc(util.ini(ownerName)) + '</span><span><b>' + esc(ownerName) + '</b><small>Class advisor · started this import</small></span><span class="own">Owner</span><span></span></div>';
    (b.shares || []).forEach(function (s) {
      var assigned = (b.assignments || []).filter(function (a) { return String(a.userId) === String(s.userId); });
      var sub = (s.role || 'Staff') + (s.perm === 'verify' ? (assigned.length ? ' · rows ' + assigned.map(function (a) { return a.fromRow + '–' + a.toRow; }).join(', ') : ' · no rows yet') : '');
      h += '<div class="pr2"><span class="av s ' + cfg.tone(s.name) + '">' + esc(util.ini(s.name)) + '</span><span><b>' + esc(s.name) + '</b><small>' + esc(sub) + '</small></span>';
      if (owner) {
        h += '<span class="perm" role="group" aria-label="' + esc('Permission for ' + s.name) + '">' +
          '<button type="button" aria-pressed="' + (s.perm === 'verify') + '" data-act="share-perm" data-id="' + esc(s.userId) + '" data-perm="verify">Can verify</button>' +
          '<button type="button" aria-pressed="' + (s.perm === 'chat') + '" data-act="share-perm" data-id="' + esc(s.userId) + '" data-perm="chat">Can chat</button></span>' +
          '<button class="ib" type="button" aria-label="' + esc('Remove ' + s.name) + '" data-act="share-remove" data-id="' + esc(s.userId) + '">' + B.ic('x', 'xs') + '</button>';
      } else {
        h += '<span class="own">' + (s.perm === 'verify' ? 'Can verify' : 'Can chat') + '</span><span></span>';
      }
      h += '</div>';
    });
    h += '<h5 class="mt12">Always in every import</h5>' +
      '<div class="pr2"><span class="av s t3">SA</span><span><b>Sudo Admins</b><small>Approve, review and finalize</small></span><span class="own">' + B.ic('lock', 'xs') + '</span><span></span></div>' +
      '<div class="pr2"><span class="av s t4">SU</span><span><b>Super Admins</b><small>Read and chat</small></span><span class="own">' + B.ic('lock', 'xs') + '</span><span></span></div></div>';

    var people = B.people(b);
    if (people.length > 1) {
      var me = String((S.caps && S.caps.user && S.caps.user._id) || '');
      h += '<div class="split">' + B.ic('rows', 's') + '<span>' + esc('Rows: ' + people.map(function (p) { return (p.userId === me ? 'You' : p.name) + ' ' + p.range.replace('rows ', ''); }).join(' · ')) + '</span><span class="grow"></span>' +
        (owner ? '<button class="btn sec sm" type="button" data-act="share-split">Split evenly</button>' : '') + '</div>';
    } else if (owner && (b.shares || []).some(function (s) { return s.perm === 'verify'; })) {
      h += '<div class="split">' + B.ic('rows', 's') + '<span>Every row is yours until you split them.</span><span class="grow"></span><button class="btn sec sm" type="button" data-act="share-split">Split evenly</button></div>';
    }
    h += '<div class="errline" hidden></div></div><div class="dlg-f"><span class="hintr">People who can verify see only this import. They can’t approve or finalize.</span><span class="sp"></span>' +
      '<button class="btn pri" type="button" data-act="share-close">Done</button></div></div></div>';
    return h;
  }

  function search(q) {
    var b = batch();
    if (!b || !isOwner(b)) return;
    S.share.loading = true;
    store.render();
    api.shareCandidates(b._id, q).then(function (res) {
      S.share.candidates = res.candidates || [];
      S.share.loading = false;
      store.render();
    }).catch(function (_dbErr) {
      S.share.loading = false;
      S.share.candidates = [];
      store.render();
      if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while searching staff', 'error', _dbErr);
    });
  }

  function open() {
    S.share = { q: '', candidates: [], loading: false };
    store.set({ shareOpen: true });
    search('');
    setTimeout(function () { var el = document.getElementById('share-q') || document.querySelector('#share-dialog .dlg button'); if (el) el.focus(); }, 40);
  }

  function reload() {
    return B.refreshBatch().then(function () { return B.loadRows(); });
  }

  B.on('share-close', function () { store.set({ shareOpen: false }); });
  B.on('share-q', function (el) {
    S.share.q = el.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { search(el.value.trim()); }, 250);
  });
  B.on('share-add', function (el) {
    var name = el.getAttribute('data-name');
    B.busy(el, function () {
      return api.addShare(batch()._id, el.getAttribute('data-id'), 'chat').then(function () {
        S.share.q = '';
        search('');
        return reload();
      });
    });
  });
  B.on('share-perm', function (el) {
    if (el.getAttribute('aria-pressed') === 'true') return;
    B.busy(el, function () { return api.setShare(batch()._id, el.getAttribute('data-id'), el.getAttribute('data-perm')).then(reload); });
  });
  B.on('share-remove', function (el) {
    B.busy(el, function () { return api.removeShare(batch()._id, el.getAttribute('data-id')).then(function () { search(S.share.q); return reload(); }); });
  });
  B.on('share-split', function (el) {
    B.busy(el, function () { return api.splitRows(batch()._id).then(reload); });
  });

  B.share = { render: render, open: open };
})(window);
