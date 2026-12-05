/**
 * bulk.store.js
 * Page state for Bulk imports. set() merges a patch and schedules one render.
 */
(function (root) {
  'use strict';
  root.Bulk = root.Bulk || {};

  var S = {
    me: null,              // getUser()
    caps: null,            // GET /capabilities payload
    role: null,            // 'advisor' | 'helper' | 'sudo' | 'super' | 'admin' | null
    mailEnabled: true,
    window: null,          // windowInfo
    view: 'loading',       // 'loading' | 'home' | 'conv' | 'new' | 'window' | 'mail' | 'restore' | 'noaccess'
    batches: [],
    batchesLoaded: false,
    q: '',
    flt: 'all',            // sudo filter chips: all | need | done
    sbOff: false,
    activeChatId: null,
    chat: null,            // { id, batch, messages, lastSeq, rows, counts, changes, catchup, loading, error }
    pane: { open: false, mode: 'list', rowNumber: null, tab: 'todo', who: 'mine', q: '', picked: {}, draftRow: null, draft: null },
    shareOpen: false,
    share: { q: '', candidates: [], loading: false },
    ui: {
      open: {},            // collapsed step lines opened: { '<batchId>:tpl': true }
      guide: false,
      backOpen: false,     // approval report "Send back" textarea
      reason: '',
      finBackOpen: false,
      mailPick: false,
      ftab: 'edits',
      rej: { rows: {}, edits: {} },
      dismissed: {},       // catch-up cards dismissed per batch
      attached: null,      // File waiting to be sent in the composer
      draft: ''
    },
    overview: null,
    mail: null,            // GET /mail-queue
    win: { data: null, sections: null, editing: false, form: null },
    restore: null,         // owned by bulk.restore.js
    schema: {}             // GET /schema by type
  };

  var scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    (root.requestAnimationFrame || setTimeout)(function () {
      scheduled = false;
      if (root.Bulk.render) root.Bulk.render();
    });
  }

  function set(patch) {
    if (patch) Object.assign(S, patch);
    schedule();
  }

  function setUi(patch) {
    Object.assign(S.ui, patch || {});
    schedule();
  }

  function setPane(patch) {
    Object.assign(S.pane, patch || {});
    schedule();
  }

  function resetChatUi() {
    S.ui.backOpen = false;
    S.ui.finBackOpen = false;
    S.ui.reason = '';
    S.ui.mailPick = false;
    S.ui.ftab = 'edits';
    S.ui.rej = { rows: {}, edits: {} };
    S.ui.attached = null;
    S.ui.draft = '';
    S.ui.guide = false;
    S.pane = { open: false, mode: 'list', rowNumber: null, tab: 'todo', who: 'mine', q: '', picked: {}, draftRow: null, draft: null };
    S.shareOpen = false;
  }

  root.Bulk.store = { S: S, set: set, setUi: setUi, setPane: setPane, render: schedule, resetChatUi: resetChatUi };

  // Action registry for delegated events (data-act / data-in / data-ch). Modules register here;
  // bulk.boot.js dispatches.
  var actions = {};
  root.Bulk.actions = actions;
  root.Bulk.on = function (name, fn) { actions[name] = fn; };
})(window);
