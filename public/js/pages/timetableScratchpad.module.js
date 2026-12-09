/**
 * EAMS · Timetable Scratchpad & Slot Clipboard Module (Win + V System)
 * ═══════════════════════════════════════════════════════════════════════
 * Rules SCR-1..SCR-9:
 * - Floating FAB, Alt+V / Ctrl+Shift+V shortcut, dockable drawer, 3 tabs.
 * - SCR-2: Closing a note moves it to Saved Notes; last open note cannot be closed;
 *          only owner deletes; max 30 notes.
 * - SCR-3/4: Saved Slots (max 100) & Clipboard history (max 50).
 * - SCR-5/6/7: Paste into last clicked cell, drag card, or active clipboard;
 *              keeps double/lab length; refuses Production/submitted; confirms overwrite;
 *              routes through TTRules + TTOps -> POST /workspaces/:id/ops (HIS-6).
 * - SCR-8: Local-first + item-by-item merge with deletion markers + server AES-256-GCM.
 * - SCR-9: Share whole tabs or single notes (view/edit) with staff who have timetable access.
 * ═══════════════════════════════════════════════════════════════════════
 */
(function (global) {
  'use strict';

  var syncDebounceTimer = null;
  var sharedSyncDebounceTimer = null;
  var shareSearchTimer = null;
  var SYNC_DELAY_MS = 800;
  var DEFAULT_EPOCH = '1970-01-01T00:00:00.000Z';

  var CAPS = {
    notes: 30,
    savedSlots: 100,
    clipboardHistory: 50
  };

  var state = {
    isOpen: false,
    isDocked: false,
    activeTab: 'notes', // 'notes' | 'stash' | 'clipboard'
    notes: [
      {
        id: 'note_default',
        title: 'General Notes',
        content: '',
        isOpen: true,
        closedAt: null,
        createdAt: DEFAULT_EPOCH,
        updatedAt: DEFAULT_EPOCH
      }
    ],
    activeNoteId: 'note_default',
    savedSlots: [],
    clipboardHistory: [],
    deletedMarkers: [],
    focusedCell: null, // { day, period, section }
    searchQuery: '',
    showSavedNotes: false,
    accessDenied: false,
    shares: { outgoing: [], incoming: [] },
    viewingShare: null // null or { shareId, share, ownerName, notes, savedSlots, clipboardHistory, activeNoteId }
  };

  function getUserObj() {
    try {
      if (typeof getUser === 'function') {
        var u = getUser();
        if (u) return u;
      }
      var stored = sessionStorage.getItem('eams_user');
      if (stored) return JSON.parse(stored);
    } catch (e) {}
    return null;
  }

  function isStudentUser() {
    var u = getUserObj();
    if (!u) return false;
    return u.role === 'student' || u.kind === 'student';
  }

  function getUserId() {
    var u = getUserObj();
    if (u) return String(u._id || u.id || u.username || 'user');
    return 'default_user';
  }

  function getStorageKey() {
    return 'eams_tt_scratchpad_' + getUserId();
  }

  function uid(prefix) {
    return (prefix || 'item') + '_' + Math.random().toString(36).substr(2, 9) + '_' + Date.now().toString(36);
  }

  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function timeAgo(dateInput) {
    if (!dateInput) return '';
    var d = new Date(dateInput);
    if (isNaN(d.getTime()) || d.getTime() === 0) return '';
    var diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
    if (diffSec < 45) return 'Just now';
    var diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return diffMin + 'm ago';
    var diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr + 'h ago';
    var diffDay = Math.floor(diffHr / 24);
    if (diffDay === 1) return 'Yesterday';
    if (diffDay < 7) return diffDay + 'd ago';
    return d.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
  }

  function currentViewData() {
    return state.viewingShare || state;
  }

  function isViewingShared() {
    return Boolean(state.viewingShare);
  }

  function canEditCurrentNotes() {
    if (!state.viewingShare) return true;
    var s = state.viewingShare.share || {};
    if (s.level !== 'edit') return false;
    if (s.scopeType === 'note') return true;
    return Array.isArray(s.tabs) && s.tabs.includes('notes');
  }

  function canManageCurrentNotesStructure() {
    if (!state.viewingShare) return true;
    var s = state.viewingShare.share || {};
    return s.level === 'edit' && s.scopeType === 'tabs' && Array.isArray(s.tabs) && s.tabs.includes('notes');
  }

  function canDeleteNotes() {
    // Rule SCR-2: only its owner deletes a note
    return !state.viewingShare;
  }

  function canEditCurrentTab(tabName) {
    if (!state.viewingShare) return true;
    var s = state.viewingShare.share || {};
    if (s.level !== 'edit') return false;
    return s.scopeType === 'tabs' && Array.isArray(s.tabs) && s.tabs.includes(tabName);
  }

  function isSharedTabVisible(tabName) {
    if (!state.viewingShare) return true;
    var s = state.viewingShare.share || {};
    if (s.scopeType === 'note') return tabName === 'notes';
    return Array.isArray(s.tabs) && s.tabs.includes(tabName);
  }

  function addDeletionMarker(scope, id, itemUpdatedAt) {
    if (!id || !scope) return;
    var itemMs = itemUpdatedAt ? new Date(itemUpdatedAt).getTime() : 0;
    var delMs = Math.max(Date.now(), (Number.isFinite(itemMs) ? itemMs : 0) + 1);
    var delIso = new Date(delMs).toISOString();
    state.deletedMarkers = (state.deletedMarkers || []).filter(function (m) {
      return !(m && m.scope === scope && m.id === id);
    });
    state.deletedMarkers.push({ id: String(id), scope: scope, deletedAt: delIso });
    if (state.deletedMarkers.length > 300) {
      state.deletedMarkers = state.deletedMarkers.slice(-300);
    }
  }

  function runMerge(serverData, localData) {
    if (global.TTScratchpadMerge && typeof global.TTScratchpadMerge.mergeScratchpadStates === 'function') {
      return global.TTScratchpadMerge.mergeScratchpadStates(serverData, localData);
    }
    return { ok: true, overLimit: [], state: serverData || localData };
  }

  var hasPersistedLocal = false;

  function isUntouchedDefaultPlaceholder(note) {
    return Boolean(
      note &&
      note.id === 'note_default' &&
      (note.title === 'General Notes' || !note.title) &&
      !note.content &&
      note.isOpen !== false &&
      note.updatedAt === DEFAULT_EPOCH
    );
  }

  /* ── Hybrid Persistence & Offline Merge Engine (SCR-8) ─── */
  function loadLocalState() {
    hasPersistedLocal = false;
    try {
      var raw = localStorage.getItem(getStorageKey());
      if (raw) {
        hasPersistedLocal = true;
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed.notes) && parsed.notes.length) {
          state.notes = parsed.notes.map(function (n) {
            return Object.assign({ isOpen: true, closedAt: null }, n);
          });
        }
        if (parsed.activeNoteId) state.activeNoteId = parsed.activeNoteId;
        if (Array.isArray(parsed.savedSlots)) state.savedSlots = parsed.savedSlots;
        if (Array.isArray(parsed.clipboardHistory)) state.clipboardHistory = parsed.clipboardHistory;
        if (Array.isArray(parsed.deletedMarkers)) state.deletedMarkers = parsed.deletedMarkers;
        if (parsed.isDocked !== undefined) state.isDocked = Boolean(parsed.isDocked);
      }
    } catch (err) {
      console.warn('[TimetableScratchpad] Error reading local state:', err);
    }
  }

  function saveLocalState() {
    try {
      var payload = {
        notes: state.notes,
        activeNoteId: state.activeNoteId,
        savedSlots: state.savedSlots,
        clipboardHistory: state.clipboardHistory,
        deletedMarkers: state.deletedMarkers,
        isDocked: state.isDocked,
        updatedAt: Date.now()
      };
      localStorage.setItem(getStorageKey(), JSON.stringify(payload));
      updateFabBadge();
    } catch (err) {
      console.warn('[TimetableScratchpad] Error saving local state:', err);
    }
  }

  function clearLocalState() {
    try {
      if (typeof localStorage !== 'undefined') {
        Object.keys(localStorage).forEach(function (k) {
          if (k && k.indexOf('eams_tt_scratchpad_') === 0) {
            localStorage.removeItem(k);
          }
        });
      }
    } catch (_) {}
  }

  function applyMergedOwnState(mergedState) {
    if (!mergedState) return;
    if (Array.isArray(mergedState.notes) && mergedState.notes.length) {
      state.notes = mergedState.notes;
    } else if (Array.isArray(mergedState.notes) && mergedState.notes.length === 0) {
      // Keep at least one placeholder open note if empty
      state.notes = [{
        id: uid('note'),
        title: 'General Notes',
        content: '',
        isOpen: true,
        closedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }];
    }
    if (mergedState.activeNoteId) state.activeNoteId = mergedState.activeNoteId;
    if (Array.isArray(mergedState.savedSlots)) state.savedSlots = mergedState.savedSlots;
    if (Array.isArray(mergedState.clipboardHistory)) state.clipboardHistory = mergedState.clipboardHistory;
    if (Array.isArray(mergedState.deletedMarkers)) state.deletedMarkers = mergedState.deletedMarkers;
    saveLocalState();
    if (!isViewingShared()) {
      renderActiveTabContent();
      updateTabBadges();
    }
  }

  function handleApiError(err, fallbackPrefix) {
    if (!err) return;
    var status = err.status || 0;
    if (status === 403) {
      state.accessDenied = true;
      unmountDOM();
      return;
    }
    if (status === 503 || status === 400) {
      if (typeof dbToast === 'function') dbToast('Something went wrong while syncing your scratchpad. Please try again.', 'error');
      return;
    }
    console.warn('[TimetableScratchpad]', fallbackPrefix || 'Sync warning:', err.message);
  }

  function queueServerSync() {
    if (isViewingShared()) {
      queueSharedServerSync();
      return;
    }
    saveLocalState();
    if (state.accessDenied || isStudentUser()) return;
    if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(function () {
      if (typeof apiCall !== 'function') return;
      if (state.notes.length > CAPS.notes || state.savedSlots.length > CAPS.savedSlots || state.clipboardHistory.length > CAPS.clipboardHistory) {
        if (typeof dbToast === 'function') dbToast('Scratchpad limit exceeded. Remove extra items before syncing.', 'error');
        return;
      }
      apiCall('PUT', '/timetable/user-scratchpad', {
        notes: state.notes,
        savedSlots: state.savedSlots,
        clipboardHistory: state.clipboardHistory,
        deletedMarkers: state.deletedMarkers,
        activeNoteId: state.activeNoteId
      }).then(function (res) {
        if (res && res.ok && res.data) {
          var merged = runMerge(res.data, {
            notes: state.notes,
            savedSlots: state.savedSlots,
            clipboardHistory: state.clipboardHistory,
            deletedMarkers: state.deletedMarkers,
            activeNoteId: state.activeNoteId
          });
          if (merged && merged.ok) {
            applyMergedOwnState(merged.state);
          }
        }
      }).catch(function (err) {
        handleApiError(err, 'Scratchpad sync failed');
      });
    }, SYNC_DELAY_MS);
  }

  function queueSharedServerSync() {
    if (!state.viewingShare || !state.viewingShare.shareId) return;
    var sv = state.viewingShare;
    var s = sv.share || {};
    if (s.level !== 'edit') return;

    if (sharedSyncDebounceTimer) clearTimeout(sharedSyncDebounceTimer);
    sharedSyncDebounceTimer = setTimeout(function () {
      if (typeof apiCall !== 'function') return;
      var payload = {};
      if (s.scopeType === 'note') {
        payload.notes = sv.notes.slice(0, 1);
      } else {
        var tabs = new Set(s.tabs || []);
        if (tabs.has('notes')) payload.notes = sv.notes;
        if (tabs.has('stash')) payload.savedSlots = sv.savedSlots;
        if (tabs.has('clipboard')) payload.clipboardHistory = sv.clipboardHistory;
        if (Array.isArray(sv.deletedMarkers) && sv.deletedMarkers.length) {
          payload.deletedMarkers = sv.deletedMarkers;
        }
      }
      apiCall('PUT', '/timetable/user-scratchpad/shared/' + encodeURIComponent(sv.shareId), payload)
        .then(function (res) {
          if (res && res.ok && res.data && state.viewingShare && state.viewingShare.shareId === sv.shareId) {
            var d = res.data;
            state.viewingShare.notes = d.notes || [];
            state.viewingShare.savedSlots = d.savedSlots || [];
            state.viewingShare.clipboardHistory = d.clipboardHistory || [];
            state.viewingShare.deletedMarkers = [];
            renderActiveTabContent();
            updateTabBadges();
          }
        })
        .catch(function (err) {
          if (typeof dbToast === 'function') dbToast('Couldn’t save changes to the shared scratchpad. Please try again.', 'error');
          if (err && (err.status === 403 || err.status === 404)) {
            exitSharedView();
          }
        });
    }, SYNC_DELAY_MS);
  }

  function fetchServerState(retryCount) {
    if (typeof apiCall !== 'function' || isStudentUser()) return;
    var attempts = Number(retryCount) || 0;
    apiCall('GET', '/timetable/user-scratchpad', undefined, { timeout: 10000, retries: 0, background: true })
      .then(function (res) {
        if (res && res.ok && res.data) {
          var s = res.data;
          var srvNotes = Array.isArray(s.notes) ? s.notes : [];
          var srvHasData = srvNotes.length > 0 || (s.savedSlots && s.savedSlots.length) || (s.clipboardHistory && s.clipboardHistory.length);
          if (!hasPersistedLocal && srvHasData) {
            // Fresh device cache: adopt server state cleanly so boot placeholder does not duplicate server notes
            hasPersistedLocal = true;
            applyMergedOwnState(s);
            return;
          }
          var localNotesForMerge = (state.notes || []).filter(function (n) {
            return !(srvNotes.length > 0 && isUntouchedDefaultPlaceholder(n));
          });
          var localSnapshot = {
            notes: localNotesForMerge,
            savedSlots: state.savedSlots,
            clipboardHistory: state.clipboardHistory,
            deletedMarkers: state.deletedMarkers,
            activeNoteId: state.activeNoteId
          };
          var merged = runMerge(s, localSnapshot);
          if (!merged.ok) {
            if (typeof dbToast === 'function') dbToast('Your scratchpad has too many items to sync. Remove extra items before syncing.', 'error');
            return;
          }
          applyMergedOwnState(merged.state);
          // Push local offline changes if local differed from server
          var srvJson = JSON.stringify({ n: s.notes, ss: s.savedSlots, c: s.clipboardHistory });
          var mJson = JSON.stringify({ n: merged.state.notes, ss: merged.state.savedSlots, c: merged.state.clipboardHistory });
          if (srvJson !== mJson) {
            queueServerSync();
          }
        }
      })
      .catch(function (err) {
        if (err && (err.status === 503 || err.status === 0) && attempts < 2) {
          setTimeout(function () {
            fetchServerState(attempts + 1);
          }, 2500);
          return;
        }
        handleApiError(err, 'Could not load scratchpad');
      });
  }

  function fetchSharesList(retryCount) {
    if (typeof apiCall !== 'function' || state.accessDenied || isStudentUser()) return Promise.resolve();
    var attempts = Number(retryCount) || 0;
    return apiCall('GET', '/timetable/user-scratchpad/shares', undefined, { timeout: 10000, retries: 0, background: true })
      .then(function (res) {
        if (res && res.ok && res.data) {
          state.shares = {
            outgoing: Array.isArray(res.data.outgoing) ? res.data.outgoing : [],
            incoming: Array.isArray(res.data.incoming) ? res.data.incoming : []
          };
          renderSharedBar();
        }
      })
      .catch(function (err) {
        if (err && (err.status === 503 || err.status === 0) && attempts < 2) {
          setTimeout(function () {
            fetchSharesList(attempts + 1);
          }, 2500);
        }
      });
  }

  function unmountDOM() {
    ['tt-scratchpad-fab', 'tt-scratchpad-backdrop', 'tt-scratchpad-drawer', 'tt-scratchpad-share-modal'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });
  }

  /* ── DOM Rendering & Template Construction  */
  function mountDOM() {
    if (state.accessDenied || isStudentUser()) return;
    if (document.getElementById('tt-scratchpad-fab')) return;

    var fab = document.createElement('button');
    fab.type = 'button';
    fab.id = 'tt-scratchpad-fab';
    fab.className = 'tt-scratchpad-fab';
    fab.setAttribute('aria-label', 'Open Timetable Notes and Slot Clipboard');
    fab.setAttribute('title', 'Workspace Notes & Slot Clipboard');
    fab.innerHTML = [
      '<span class="fab-icon"><re-icon icon="clipboard-list" size="18"></re-icon></span>',
      '<span class="fab-badge" id="tt-fab-badge">0</span>'
    ].join('');
    fab.addEventListener('click', function () {
      toggleDrawer();
    });
    fab.addEventListener('dragover', function (e) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      fab.classList.add('dragover');
    });
    fab.addEventListener('dragleave', function () {
      fab.classList.remove('dragover');
    });
    fab.addEventListener('drop', function (e) {
      e.preventDefault();
      fab.classList.remove('dragover');
      handleDropOnStash(e);
    });
    document.body.appendChild(fab);

    var backdrop = document.createElement('div');
    backdrop.id = 'tt-scratchpad-backdrop';
    backdrop.className = 'tt-scratchpad-backdrop';
    backdrop.addEventListener('click', function () {
      if (!state.isDocked) closeDrawer();
    });
    document.body.appendChild(backdrop);

    var drawer = document.createElement('aside');
    drawer.id = 'tt-scratchpad-drawer';
    drawer.className = 'tt-scratchpad-drawer';
    drawer.setAttribute('role', 'complementary');
    drawer.setAttribute('aria-label', 'Workspace Notes and Slot Clipboard');
    drawer.innerHTML = [
      '<div class="tt-drawer-hd">',
      '  <div class="tt-drawer-title-box">',
      '    <div class="tt-drawer-title"><re-icon icon="notebook" size="18"></re-icon> Workspace Scratchpad</div>',
      '    <div class="tt-drawer-scope" id="tt-drawer-scope"><re-icon icon="lock" size="12"></re-icon> Private to you · All Classes</div>',
      '  </div>',
      '  <div class="tt-drawer-actions">',
      '    <button type="button" class="tt-drawer-btn" id="tt-drawer-share-btn" title="Share Scratchpad (SCR-9)" aria-label="Share Scratchpad"><re-icon icon="users" size="14"></re-icon></button>',
      '    <button type="button" class="tt-drawer-btn" id="tt-drawer-dock-btn" title="Toggle Dock Side-by-Side" aria-label="Toggle Dock"><re-icon icon="layout" size="14"></re-icon></button>',
      '    <button type="button" class="tt-drawer-btn" id="tt-drawer-close-btn" title="Close Drawer" aria-label="Close dialog"><re-icon icon="x" size="16"></re-icon></button>',
      '  </div>',
      '</div>',
      '<div class="tt-shared-bar" id="tt-shared-bar" style="display:none;"></div>',
      '<div class="tt-drawer-tabs-bar" role="tablist">',
      '  <button type="button" class="tt-drawer-tab-btn active" data-tab="notes" role="tab" aria-selected="true"><re-icon icon="file-text" size="14"></re-icon> Notepad</button>',
      '  <button type="button" class="tt-drawer-tab-btn" data-tab="stash" role="tab" aria-selected="false"><re-icon icon="bookmark" size="14"></re-icon> Saved Slots <span class="tt-drawer-tab-badge" id="tt-stash-badge">0</span></button>',
      '  <button type="button" class="tt-drawer-tab-btn" data-tab="clipboard" role="tab" aria-selected="false"><re-icon icon="clipboard" size="14"></re-icon> Clipboard <span class="tt-drawer-tab-badge" id="tt-clip-badge">0</span></button>',
      '</div>',
      '<div class="tt-drawer-body">',
      '  <!-- TAB 1: NOTEPAD -->',
      '  <div class="tt-tab-pane active" id="tt-pane-notes">',
      '    <div class="tt-notes-doc-bar" id="tt-notes-doc-bar"></div>',
      '    <div class="tt-saved-notes-panel" id="tt-saved-notes-panel" style="display:none;"></div>',
      '    <div class="tt-notes-editor-wrap" id="tt-notes-editor-wrap">',
      '      <input type="text" class="tt-note-title-input" id="tt-note-title" placeholder="Note Title…">',
      '      <textarea class="tt-note-textarea" id="tt-note-textarea" placeholder="Type quick timetable notes, teacher substitution reminders, special room requirements, or draft plans here…"></textarea>',
      '    </div>',
      '    <div class="tt-notes-footer">',
      '      <span id="tt-note-stats">0 words · 0 chars</span>',
      '      <div class="tt-note-tools">',
      '        <button type="button" class="tt-note-tool-btn" id="tt-note-copy-btn"><re-icon icon="copy" size="12"></re-icon> Copy</button>',
      '        <button type="button" class="tt-note-tool-btn" id="tt-note-download-btn"><re-icon icon="download" size="12"></re-icon> Export</button>',
      '        <button type="button" class="tt-note-tool-btn" id="tt-note-clear-btn" style="color:#dc2626;"><re-icon icon="trash2" size="12"></re-icon> Clear</button>',
      '      </div>',
      '    </div>',
      '  </div>',
      '  <!-- TAB 2: SAVED SLOTS STASH -->',
      '  <div class="tt-tab-pane" id="tt-pane-stash">',
      '    <div class="tt-stash-dropzone" id="tt-stash-dropzone">',
      '      <re-icon icon="plus-circle" size="20"></re-icon>',
      '      <span>Drag any slot from timetable grid here to save</span>',
      '    </div>',
      '    <div class="tt-slot-list-controls">',
      '      <input type="text" class="tt-slot-search-input" id="tt-stash-search" placeholder="Search saved slots (subject, teacher, room)…">',
      '      <button type="button" class="tt-slot-clear-btn" id="tt-stash-clear-all" title="Clear all saved slots">Clear All</button>',
      '    </div>',
      '    <div class="tt-slot-card-feed" id="tt-stash-feed"></div>',
      '  </div>',
      '  <!-- TAB 3: CLIPBOARD HISTORY (Win + V) -->',
      '  <div class="tt-tab-pane" id="tt-pane-clipboard">',
      '    <div class="tt-slot-list-controls">',
      '      <span style="font-size:11.5px;color:var(--tmu,#557055);font-weight:600;" id="tt-clip-feed-count">Recent Copy History</span>',
      '      <button type="button" class="tt-slot-clear-btn" id="tt-clip-clear-all" title="Clear copy history">Clear History</button>',
      '    </div>',
      '    <div class="tt-slot-card-feed" id="tt-clip-feed"></div>',
      '  </div>',
      '</div>'
    ].join('');
    document.body.appendChild(drawer);

    if (state.isDocked) {
      drawer.classList.add('docked');
    }

    bindDrawerEvents();
    renderSharedBar();
    renderActiveTabContent();
    updateTabBadges();
    updateFabBadge();
  }

  /* ── Event Listeners ─ */
  function bindDrawerEvents() {
    var drawer = document.getElementById('tt-scratchpad-drawer');
    var closeBtn = document.getElementById('tt-drawer-close-btn');
    var dockBtn = document.getElementById('tt-drawer-dock-btn');
    var shareBtn = document.getElementById('tt-drawer-share-btn');

    if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
    if (shareBtn) shareBtn.addEventListener('click', openShareModal);
    if (dockBtn) {
      dockBtn.addEventListener('click', function () {
        state.isDocked = !state.isDocked;
        drawer.classList.toggle('docked', state.isDocked);
        var backdrop = document.getElementById('tt-scratchpad-backdrop');
        if (backdrop) backdrop.style.display = state.isDocked ? 'none' : (state.isOpen ? 'block' : 'none');
        dockBtn.title = state.isDocked ? 'Undock Drawer' : 'Toggle Dock Side-by-Side';
        dockBtn.style.color = state.isDocked ? 'var(--gD, #1b5e20)' : '';
        dockBtn.style.borderColor = state.isDocked ? 'var(--gM, #2e7d32)' : '';
        saveLocalState();
      });
    }

    if (drawer) {
      drawer.addEventListener('dragover', function (e) {
        if (isViewingShared() && !canEditCurrentTab('stash')) return;
        var types = e.dataTransfer && e.dataTransfer.types ? Array.from(e.dataTransfer.types) : [];
        if (types.includes('text/plain') || types.includes('application/json')) {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
          drawer.classList.add('drag-receiving');
        }
      });
      drawer.addEventListener('dragleave', function (e) {
        if (!drawer.contains(e.relatedTarget)) {
          drawer.classList.remove('drag-receiving');
        }
      });
      drawer.addEventListener('drop', function (e) {
        drawer.classList.remove('drag-receiving');
        if (isViewingShared() && !canEditCurrentTab('stash')) return;
        if (!e.target.closest('#tt-stash-dropzone')) {
          e.preventDefault();
          handleDropOnStash(e);
          if (state.activeTab !== 'stash') {
            switchTab('stash');
          }
        }
      });
    }

    var tabBtns = drawer.querySelectorAll('.tt-drawer-tab-btn');
    tabBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.dataset.tab);
      });
    });

    var titleInput = document.getElementById('tt-note-title');
    var textArea = document.getElementById('tt-note-textarea');
    if (titleInput) {
      titleInput.addEventListener('input', function () {
        if (!canEditCurrentNotes()) return;
        var activeNote = getActiveNote();
        if (activeNote) {
          activeNote.title = titleInput.value.trim() || 'Untitled Note';
          activeNote.updatedAt = new Date().toISOString();
          renderNoteDocTabs();
          queueServerSync();
        }
      });
    }
    if (textArea) {
      textArea.addEventListener('input', function () {
        if (!canEditCurrentNotes()) return;
        var activeNote = getActiveNote();
        if (activeNote) {
          activeNote.content = textArea.value;
          activeNote.updatedAt = new Date().toISOString();
          updateNoteStats(textArea.value);
          queueServerSync();
        }
      });
    }

    var copyNoteBtn = document.getElementById('tt-note-copy-btn');
    if (copyNoteBtn) {
      copyNoteBtn.addEventListener('click', function () {
        var note = getActiveNote();
        if (note && note.content && navigator.clipboard) {
          navigator.clipboard.writeText(note.content).then(function () {
            toast('Note copied to clipboard!', 'success');
          }).catch(function () {});
        }
      });
    }
    var exportNoteBtn = document.getElementById('tt-note-download-btn');
    if (exportNoteBtn) {
      exportNoteBtn.addEventListener('click', function () {
        var note = getActiveNote();
        if (!note) return;
        var blob = new Blob([note.content || ''], { type: 'text/plain;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = (note.title || 'timetable-note').replace(/[^a-zA-Z0-9_-]/g, '_') + '.txt';
        a.click();
        URL.revokeObjectURL(url);
      });
    }
    var clearNoteBtn = document.getElementById('tt-note-clear-btn');
    if (clearNoteBtn) {
      clearNoteBtn.addEventListener('click', async function () {
        if (!canEditCurrentNotes()) return;
        var note = getActiveNote();
        if (note && note.content) {
          var ok = await showConfirm('Clear all content from "' + (note.title || 'Untitled Note') + '"?', 'Clear Note', null, null, { danger: true, confirmText: 'Clear' });
          if (ok) {
            note.content = '';
            note.updatedAt = new Date().toISOString();
            if (textArea) textArea.value = '';
            updateNoteStats('');
            queueServerSync();
            toast('Note cleared.', 'info');
          }
        }
      });
    }

    var dropzone = document.getElementById('tt-stash-dropzone');
    if (dropzone) {
      dropzone.addEventListener('dragover', function (e) {
        if (isViewingShared() && !canEditCurrentTab('stash')) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        dropzone.classList.add('dragover');
      });
      dropzone.addEventListener('dragleave', function () {
        dropzone.classList.remove('dragover');
      });
      dropzone.addEventListener('drop', function (e) {
        if (isViewingShared() && !canEditCurrentTab('stash')) return;
        e.preventDefault();
        dropzone.classList.remove('dragover');
        handleDropOnStash(e);
      });
    }

    document.addEventListener('keydown', function (e) {
      if (state.accessDenied || isStudentUser()) return;
      if (((e.altKey && (e.key === 'v' || e.key === 'V')) || ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'v' || e.key === 'V'))) && !e.target.matches('input, textarea, select, [contenteditable="true"]')) {
        e.preventDefault();
        if (state.isOpen && state.activeTab === 'clipboard') {
          closeDrawer();
        } else {
          openDrawer('clipboard');
        }
      }
    });

    var stashSearch = document.getElementById('tt-stash-search');
    if (stashSearch) {
      stashSearch.addEventListener('input', function () {
        state.searchQuery = stashSearch.value.trim().toLowerCase();
        renderStashFeed();
      });
    }

    var clearStashBtn = document.getElementById('tt-stash-clear-all');
    if (clearStashBtn) {
      clearStashBtn.addEventListener('click', async function () {
        if (!canEditCurrentTab('stash')) return;
        var view = currentViewData();
        if (!view.savedSlots.length) return;
        var ok = await showConfirm('Clear all ' + view.savedSlots.length + ' saved slots from stash?', 'Clear Stash', null, null, { danger: true, confirmText: 'Clear All' });
        if (ok) {
          view.savedSlots.forEach(function (s) {
            if (isViewingShared()) {
              view.deletedMarkers = view.deletedMarkers || [];
              view.deletedMarkers.push({ id: s.id, scope: 'savedSlots', deletedAt: new Date(Date.now() + 1).toISOString() });
            } else {
              addDeletionMarker('savedSlots', s.id, s.updatedAt || s.savedAt);
            }
          });
          view.savedSlots = [];
          queueServerSync();
          renderStashFeed();
          updateTabBadges();
          toast('Saved slots stash cleared.', 'info');
        }
      });
    }

    var clearClipBtn = document.getElementById('tt-clip-clear-all');
    if (clearClipBtn) {
      clearClipBtn.addEventListener('click', async function () {
        if (!canEditCurrentTab('clipboard')) return;
        var view = currentViewData();
        if (!view.clipboardHistory.length) return;
        var ok = await showConfirm('Clear copy history?', 'Clear Clipboard History', null, null, { danger: true, confirmText: 'Clear' });
        if (ok) {
          view.clipboardHistory.forEach(function (s) {
            if (isViewingShared()) {
              view.deletedMarkers = view.deletedMarkers || [];
              view.deletedMarkers.push({ id: s.id, scope: 'clipboardHistory', deletedAt: new Date(Date.now() + 1).toISOString() });
            } else {
              addDeletionMarker('clipboardHistory', s.id, s.updatedAt || s.copiedAt);
            }
          });
          view.clipboardHistory = [];
          queueServerSync();
          renderClipboardFeed();
          updateTabBadges();
          toast('Clipboard history cleared.', 'info');
        }
      });
    }
  }

  /* ── Tab Switching & Open/Close ─── */
  function openDrawer(tab) {
    if (state.accessDenied || isStudentUser()) return;
    mountDOM();
    var drawer = document.getElementById('tt-scratchpad-drawer');
    var backdrop = document.getElementById('tt-scratchpad-backdrop');
    if (!drawer) return;

    state.isOpen = true;
    drawer.classList.add('open');
    if (!state.isDocked && backdrop) {
      backdrop.style.display = 'block';
      setTimeout(function () { backdrop.classList.add('open'); }, 10);
    }
    if (tab && isSharedTabVisible(tab)) switchTab(tab);
    else renderActiveTabContent();
  }

  function closeDrawer() {
    var drawer = document.getElementById('tt-scratchpad-drawer');
    var backdrop = document.getElementById('tt-scratchpad-backdrop');
    if (!drawer) return;

    state.isOpen = false;
    drawer.classList.remove('open');
    if (backdrop) {
      backdrop.classList.remove('open');
      setTimeout(function () {
        if (!state.isOpen) backdrop.style.display = 'none';
      }, 280);
    }
  }

  function toggleDrawer() {
    if (state.isOpen) closeDrawer();
    else openDrawer();
  }

  function switchTab(tabName) {
    if (!['notes', 'stash', 'clipboard'].includes(tabName)) tabName = 'notes';
    if (!isSharedTabVisible(tabName)) {
      if (isSharedTabVisible('notes')) tabName = 'notes';
      else if (isSharedTabVisible('stash')) tabName = 'stash';
      else tabName = 'clipboard';
    }
    state.activeTab = tabName;

    var drawer = document.getElementById('tt-scratchpad-drawer');
    if (!drawer) return;

    drawer.querySelectorAll('.tt-drawer-tab-btn').forEach(function (btn) {
      var visible = isSharedTabVisible(btn.dataset.tab);
      btn.style.display = visible ? '' : 'none';
      var isAct = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });

    drawer.querySelectorAll('.tt-tab-pane').forEach(function (pane) {
      pane.classList.remove('active');
    });

    var targetPane = document.getElementById('tt-pane-' + tabName);
    if (targetPane) targetPane.classList.add('active');

    renderActiveTabContent();
  }

  function renderActiveTabContent() {
    var scopeEl = document.getElementById('tt-drawer-scope');
    var shareBtn = document.getElementById('tt-drawer-share-btn');
    if (scopeEl) {
      if (isViewingShared()) {
        var s = state.viewingShare.share || {};
        var lvlLabel = s.level === 'edit' ? 'Edit access' : 'View-only';
        scopeEl.innerHTML = '<re-icon icon="users" size="12"></re-icon> Shared by ' + esc(state.viewingShare.ownerName || 'Staff') + ' · ' + esc(lvlLabel);
      } else {
        var countOut = (state.shares && state.shares.outgoing) ? state.shares.outgoing.length : 0;
        scopeEl.innerHTML = countOut > 0
          ? '<re-icon icon="users" size="12"></re-icon> Shared with ' + countOut + ' staff · All Classes'
          : '<re-icon icon="lock" size="12"></re-icon> Private to you · All Classes';
      }
    }
    if (shareBtn) {
      shareBtn.style.display = isViewingShared() ? 'none' : '';
    }

    var drawer = document.getElementById('tt-scratchpad-drawer');
    if (drawer) {
      drawer.querySelectorAll('.tt-drawer-tab-btn').forEach(function (btn) {
        btn.style.display = isSharedTabVisible(btn.dataset.tab) ? '' : 'none';
      });
    }

    if (state.activeTab === 'notes') {
      renderNoteDocTabs();
      renderSavedNotesPanel();
      loadActiveNoteContent();
    } else if (state.activeTab === 'stash') {
      var dz = document.getElementById('tt-stash-dropzone');
      var clearStashBtn = document.getElementById('tt-stash-clear-all');
      if (dz) dz.style.display = canEditCurrentTab('stash') ? '' : 'none';
      if (clearStashBtn) clearStashBtn.style.display = canEditCurrentTab('stash') ? '' : 'none';
      renderStashFeed();
    } else if (state.activeTab === 'clipboard') {
      var clearClipBtn = document.getElementById('tt-clip-clear-all');
      if (clearClipBtn) clearClipBtn.style.display = canEditCurrentTab('clipboard') ? '' : 'none';
      renderClipboardFeed();
    }
    updateTabBadges();
  }

  function updateTabBadges() {
    var view = currentViewData();
    var stashBadge = document.getElementById('tt-stash-badge');
    var clipBadge = document.getElementById('tt-clip-badge');
    if (stashBadge) stashBadge.textContent = (view.savedSlots || []).length;
    if (clipBadge) clipBadge.textContent = (view.clipboardHistory || []).length;
    updateFabBadge();
  }

  function updateFabBadge() {
    var badge = document.getElementById('tt-fab-badge');
    if (!badge) return;
    var total = state.clipboardHistory.length + state.savedSlots.length;
    badge.textContent = total;
    badge.style.display = total > 0 ? 'inline-block' : 'none';
  }

  function bumpFabBadge() {
    var badge = document.getElementById('tt-fab-badge');
    if (badge) {
      badge.classList.remove('bump');
      void badge.offsetWidth;
      badge.classList.add('bump');
    }
  }

  /* ── Shared Scratchpad Switcher Bar (SCR-9) ─── */
  function renderSharedBar() {
    var bar = document.getElementById('tt-shared-bar');
    if (!bar) return;
    var incoming = (state.shares && state.shares.incoming) ? state.shares.incoming : [];
    if (!incoming.length && !isViewingShared()) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }

    bar.style.display = 'flex';
    var html = '<button type="button" class="tt-shared-pill ' + (!isViewingShared() ? 'active' : '') + '" data-share-switch="mine">My Scratchpad</button>';
    incoming.forEach(function (sh) {
      var isAct = state.viewingShare && state.viewingShare.shareId === String(sh._id);
      var scopeTxt = sh.scopeType === 'note' ? 'Note' : (sh.tabs || []).join(', ');
      html += '<button type="button" class="tt-shared-pill ' + (isAct ? 'active' : '') + '" data-share-switch="' + esc(sh._id) + '" title="' + esc(sh.ownerName + ' (' + scopeTxt + ' · ' + sh.level + ')') + '">' +
        esc(sh.ownerName || 'Shared') + ' · ' + esc(sh.level) +
        '</button>';
    });
    bar.innerHTML = html;

    bar.querySelectorAll('[data-share-switch]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.dataset.shareSwitch;
        if (target === 'mine') {
          exitSharedView();
        } else {
          openSharedView(target);
        }
      });
    });
  }

  function exitSharedView() {
    state.viewingShare = null;
    state.showSavedNotes = false;
    renderSharedBar();
    switchTab('notes');
  }

  function openSharedView(shareId) {
    if (typeof apiCall !== 'function') return;
    apiCall('GET', '/timetable/user-scratchpad/shared/' + encodeURIComponent(shareId))
      .then(function (res) {
        if (!res || !res.ok || !res.data) return;
        var d = res.data;
        state.viewingShare = {
          shareId: String(shareId),
          share: d.share,
          ownerName: d.ownerName || 'Staff',
          notes: Array.isArray(d.notes) ? d.notes : [],
          savedSlots: Array.isArray(d.savedSlots) ? d.savedSlots : [],
          clipboardHistory: Array.isArray(d.clipboardHistory) ? d.clipboardHistory : [],
          deletedMarkers: [],
          activeNoteId: d.activeNoteId || ''
        };
        state.showSavedNotes = false;
        renderSharedBar();
        var s = d.share || {};
        var firstTab = s.scopeType === 'note' ? 'notes' : ((s.tabs && s.tabs[0]) || 'notes');
        switchTab(firstTab);
      })
      .catch(function () {
        if (typeof dbToast === 'function') dbToast('Couldn’t open the shared scratchpad. Please try again.', 'error');
        fetchSharesList();
      });
  }

  /* ── Tab 1: Notepad Multi-File Management + Saved Notes (SCR-2) ─── */
  function getOpenNotes(view) {
    return (view.notes || []).filter(function (n) { return n && n.isOpen !== false; });
  }

  function getActiveNote() {
    var view = currentViewData();
    var notes = view.notes || [];
    if (isViewingShared() && view.share && view.share.scopeType === 'note') {
      return notes[0] || null;
    }
    var openNotes = getOpenNotes(view);
    var note = openNotes.find(function (n) { return n.id === view.activeNoteId; });
    if (!note) {
      if (!openNotes.length && !isViewingShared()) {
        var nowIso = new Date().toISOString();
        var created = {
          id: uid('note'),
          title: 'General Notes',
          content: '',
          isOpen: true,
          closedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        view.notes.push(created);
        openNotes = [created];
      }
      if (openNotes.length) {
        view.activeNoteId = openNotes[0].id;
        note = openNotes[0];
      } else {
        note = notes[0] || null;
      }
    }
    return note;
  }

  function renderNoteDocTabs() {
    var container = document.getElementById('tt-notes-doc-bar');
    if (!container) return;

    var view = currentViewData();
    var openNotes = getOpenNotes(view);
    var canManage = canManageCurrentNotesStructure();
    var isSingleNoteShare = isViewingShared() && view.share && view.share.scopeType === 'note';

    if (isSingleNoteShare) {
      var sn = view.notes[0];
      container.innerHTML = sn
        ? '<div class="tt-note-doc-tab active" data-note-id="' + esc(sn.id) + '"><span>' + esc(sn.title || 'Shared Note') + '</span></div>'
        : '<span style="font-size:11.5px;color:var(--tmu);">Shared note was deleted by its owner.</span>';
      return;
    }

    var canClose = canManage && openNotes.length > 1;
    var html = openNotes.map(function (note) {
      var isActive = note.id === view.activeNoteId;
      return [
        '<div class="tt-note-doc-tab ' + (isActive ? 'active' : '') + '" data-note-id="' + esc(note.id) + '" title="' + (canEditCurrentNotes() ? 'Double-click to rename' : '') + '">',
        '  <span>' + esc(note.title || 'Untitled') + '</span>',
        canManage ? ('  <span class="tt-note-tab-close ' + (!canClose ? 'disabled' : '') + '" data-close-note="' + esc(note.id) + '" title="' + (canClose ? 'Close to Saved Notes' : 'Cannot close the last open note') + '">×</span>') : '',
        '</div>'
      ].join('');
    }).join('');

    if (canManage) {
      html += '<button type="button" class="tt-note-add-btn" id="tt-note-new-btn" title="Create New Note Area"><re-icon icon="plus" size="12"></re-icon> New Note</button>';
    }
    var savedCount = (view.notes || []).length;
    html += '<button type="button" class="tt-note-saved-btn ' + (state.showSavedNotes ? 'active' : '') + '" id="tt-note-saved-toggle" title="View all saved & closed notes"><re-icon icon="folder" size="12"></re-icon> Saved (' + savedCount + ')</button>';
    container.innerHTML = html;

    container.querySelectorAll('.tt-note-doc-tab').forEach(function (tabEl) {
      var noteId = tabEl.dataset.noteId;
      tabEl.addEventListener('click', function (e) {
        if (e.target.dataset.closeNote) return;
        view.activeNoteId = noteId;
        renderNoteDocTabs();
        loadActiveNoteContent();
        if (!isViewingShared()) saveLocalState();
      });
      tabEl.addEventListener('dblclick', function () {
        if (canEditCurrentNotes()) promptRenameNote(noteId);
      });
    });

    container.querySelectorAll('[data-close-note]').forEach(function (closeBtn) {
      closeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        closeNote(closeBtn.dataset.closeNote);
      });
    });

    var addBtn = document.getElementById('tt-note-new-btn');
    if (addBtn) {
      addBtn.addEventListener('click', function () {
        createNewNote();
      });
    }

    var savedBtn = document.getElementById('tt-note-saved-toggle');
    if (savedBtn) {
      savedBtn.addEventListener('click', function () {
        state.showSavedNotes = !state.showSavedNotes;
        renderNoteDocTabs();
        renderSavedNotesPanel();
      });
    }
  }

  function renderSavedNotesPanel() {
    var panel = document.getElementById('tt-saved-notes-panel');
    if (!panel) return;
    var view = currentViewData();
    var isSingleNoteShare = isViewingShared() && view.share && view.share.scopeType === 'note';
    if (!state.showSavedNotes || isSingleNoteShare) {
      panel.style.display = 'none';
      panel.innerHTML = '';
      return;
    }

    var list = (view.notes || []).slice().sort(function (a, b) {
      return new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime();
    });
    var canManage = canManageCurrentNotesStructure();
    var canDel = canDeleteNotes();

    panel.style.display = 'block';
    if (!list.length) {
      panel.innerHTML = '<div class="tt-saved-notes-empty">No saved notes yet.</div>';
      return;
    }

    panel.innerHTML = [
      '<div class="tt-saved-notes-hd">',
      '  <span>Saved Notes (' + list.length + ' / ' + CAPS.notes + ')</span>',
      '  <button type="button" class="tt-note-tool-btn" id="tt-saved-notes-close">Hide</button>',
      '</div>',
      '<div class="tt-saved-notes-list">',
      list.map(function (n) {
        var isOpen = n.isOpen !== false;
        var preview = (n.content || '').trim().slice(0, 70);
        return [
          '<div class="tt-saved-note-row" data-saved-note-id="' + esc(n.id) + '">',
          '  <div class="tt-saved-note-info">',
          '    <div class="tt-saved-note-title-row">',
          '      <span class="tt-saved-note-title">' + esc(n.title || 'Untitled Note') + '</span>',
          '      <span class="tt-saved-note-badge ' + (isOpen ? 'open' : 'closed') + '">' + (isOpen ? 'Open' : 'Closed') + '</span>',
          '    </div>',
          '    <div class="tt-saved-note-sub">' + esc(preview || 'Empty note') + (n.updatedAt ? ' · ' + esc(timeAgo(n.updatedAt)) : '') + '</div>',
          '  </div>',
          '  <div class="tt-saved-note-actions">',
          (!isOpen && canManage) ? ('<button type="button" class="tt-note-tool-btn" data-reopen-note="' + esc(n.id) + '">Reopen</button>') : '',
          (isOpen) ? ('<button type="button" class="tt-note-tool-btn" data-focus-note="' + esc(n.id) + '">Open</button>') : '',
          canDel ? ('<button type="button" class="tt-slot-icon-btn delete" data-delete-note="' + esc(n.id) + '" title="Permanently delete note"><re-icon icon="trash2" size="12"></re-icon></button>') : '',
          '  </div>',
          '</div>'
        ].join('');
      }).join(''),
      '</div>'
    ].join('');

    var hideBtn = document.getElementById('tt-saved-notes-close');
    if (hideBtn) {
      hideBtn.addEventListener('click', function () {
        state.showSavedNotes = false;
        renderNoteDocTabs();
        renderSavedNotesPanel();
      });
    }

    panel.querySelectorAll('[data-reopen-note]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        reopenNote(btn.dataset.reopenNote);
      });
    });
    panel.querySelectorAll('[data-focus-note]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        view.activeNoteId = btn.dataset.focusNote;
        state.showSavedNotes = false;
        renderNoteDocTabs();
        renderSavedNotesPanel();
        loadActiveNoteContent();
      });
    });
    panel.querySelectorAll('[data-delete-note]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        deleteNotePermanently(btn.dataset.deleteNote);
      });
    });
  }

  function createNewNote(customTitle) {
    if (!canManageCurrentNotesStructure()) {
      toast('You do not have permission to create notes here.', 'warn');
      return;
    }
    var view = currentViewData();
    if (view.notes.length >= CAPS.notes) {
      toast('Maximum ' + CAPS.notes + ' notes allowed (Rule SCR-2). Delete an unused note first.', 'error');
      return;
    }
    var num = view.notes.length + 1;
    var nowIso = new Date().toISOString();
    var newNote = {
      id: uid('note'),
      title: customTitle || ('Note ' + num),
      content: '',
      isOpen: true,
      closedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    view.notes.push(newNote);
    view.activeNoteId = newNote.id;
    state.showSavedNotes = false;
    renderNoteDocTabs();
    renderSavedNotesPanel();
    loadActiveNoteContent();
    queueServerSync();
    toast('New note area created.', 'success');
  }

  function closeNote(noteId) {
    if (!canManageCurrentNotesStructure()) return;
    var view = currentViewData();
    var openNotes = getOpenNotes(view);
    if (openNotes.length <= 1) {
      toast('Cannot close the last open note (Rule SCR-2).', 'warn');
      return;
    }
    var target = view.notes.find(function (n) { return n.id === noteId; });
    if (!target) return;
    var nowIso = new Date().toISOString();
    target.isOpen = false;
    target.closedAt = nowIso;
    target.updatedAt = nowIso;
    if (view.activeNoteId === noteId) {
      var remainingOpen = getOpenNotes(view);
      view.activeNoteId = remainingOpen[0] ? remainingOpen[0].id : '';
    }
    renderNoteDocTabs();
    renderSavedNotesPanel();
    loadActiveNoteContent();
    queueServerSync();
    toast('Note moved to Saved Notes.', 'info');
  }

  function reopenNote(noteId) {
    if (!canManageCurrentNotesStructure()) return;
    var view = currentViewData();
    var target = view.notes.find(function (n) { return n.id === noteId; });
    if (!target) return;
    target.isOpen = true;
    target.closedAt = null;
    target.updatedAt = new Date().toISOString();
    view.activeNoteId = target.id;
    state.showSavedNotes = false;
    renderNoteDocTabs();
    renderSavedNotesPanel();
    loadActiveNoteContent();
    queueServerSync();
    toast('Note reopened.', 'success');
  }

  async function deleteNotePermanently(noteId) {
    if (!canDeleteNotes()) {
      toast('Only the scratchpad owner can delete a note (Rule SCR-2).', 'error');
      return;
    }
    var target = state.notes.find(function (n) { return n.id === noteId; });
    if (!target) return;
    var ok = await showConfirm('Permanently delete "' + (target.title || 'Untitled Note') + '"?', 'Delete Note', null, null, { danger: true, confirmText: 'Delete' });
    if (!ok) return;

    addDeletionMarker('notes', target.id, target.updatedAt || target.createdAt);
    state.notes = state.notes.filter(function (n) { return n.id !== noteId; });

    var openNotes = getOpenNotes(state);
    if (!openNotes.length) {
      if (state.notes.length > 0) {
        state.notes[0].isOpen = true;
        state.notes[0].closedAt = null;
        state.notes[0].updatedAt = new Date().toISOString();
        state.activeNoteId = state.notes[0].id;
      } else {
        var nowIso = new Date().toISOString();
        var fresh = {
          id: uid('note'),
          title: 'General Notes',
          content: '',
          isOpen: true,
          closedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso
        };
        state.notes.push(fresh);
        state.activeNoteId = fresh.id;
      }
    } else if (state.activeNoteId === noteId) {
      state.activeNoteId = openNotes[0].id;
    }

    renderNoteDocTabs();
    renderSavedNotesPanel();
    loadActiveNoteContent();
    queueServerSync();
    toast('Note permanently deleted.', 'info');
  }

  async function promptRenameNote(noteId) {
    if (!canEditCurrentNotes()) return;
    var view = currentViewData();
    var note = view.notes.find(function (n) { return n.id === noteId; });
    if (!note) return;
    var newName = await showPrompt('Enter title for this note area:', note.title || '', 'Rename Note');
    if (newName && String(newName).trim()) {
      note.title = newName.trim().slice(0, 200);
      note.updatedAt = new Date().toISOString();
      renderNoteDocTabs();
      renderSavedNotesPanel();
      var titleInput = document.getElementById('tt-note-title');
      if (titleInput && view.activeNoteId === noteId) titleInput.value = note.title;
      queueServerSync();
    }
  }

  function loadActiveNoteContent() {
    var note = getActiveNote();
    var titleInput = document.getElementById('tt-note-title');
    var textArea = document.getElementById('tt-note-textarea');
    var clearBtn = document.getElementById('tt-note-clear-btn');
    var editable = canEditCurrentNotes() && Boolean(note);

    if (titleInput) {
      titleInput.value = note ? (note.title || '') : '';
      titleInput.readOnly = !editable;
    }
    if (textArea) {
      textArea.value = note ? (note.content || '') : '';
      textArea.readOnly = !editable;
    }
    if (clearBtn) {
      clearBtn.style.display = editable ? '' : 'none';
    }
    updateNoteStats(note ? (note.content || '') : '');
  }

  function updateNoteStats(text) {
    var statsEl = document.getElementById('tt-note-stats');
    if (!statsEl) return;
    text = text || '';
    var chars = text.length;
    var words = text.trim() ? text.trim().split(/\s+/).length : 0;
    statsEl.textContent = words + ' words · ' + chars + ' chars';
  }

  /* ── Tab 2 & 3: Slot Stash & Clipboard Feeds ─ */
  function renderStashFeed() {
    var feed = document.getElementById('tt-stash-feed');
    if (!feed) return;
    var view = currentViewData();

    var list = (view.savedSlots || []).slice();
    if (state.searchQuery) {
      var q = state.searchQuery;
      list = list.filter(function (s) {
        return (s.subject || '').toLowerCase().includes(q) ||
               (s.subjectCode || '').toLowerCase().includes(q) ||
               (s.teacher || '').toLowerCase().includes(q) ||
               (s.room || '').toLowerCase().includes(q);
      });
    }

    if (!list.length) {
      feed.innerHTML = [
        '<div class="tt-drawer-empty">',
        '  <div class="tt-drawer-empty-icon"><re-icon icon="bookmark" size="32"></re-icon></div>',
        '  <div class="tt-drawer-empty-title">No Saved Slots in Stash</div>',
        '  <div class="tt-drawer-empty-sub">Save commonly used subject/lab slots here for 1-click reuse across any class timetable. Drag a slot from the matrix or pin from Clipboard!</div>',
        '</div>'
      ].join('');
      return;
    }

    feed.innerHTML = list.map(function (slot) {
      return renderSlotCardHtml(slot, 'stash');
    }).join('');

    bindSlotCardActions(feed, 'stash');
  }

  function renderClipboardFeed() {
    var feed = document.getElementById('tt-clip-feed');
    var countEl = document.getElementById('tt-clip-feed-count');
    if (!feed) return;
    var view = currentViewData();

    var list = (view.clipboardHistory || []).slice();
    if (countEl) countEl.textContent = 'Recent Copy History (' + list.length + ')';

    if (!list.length) {
      feed.innerHTML = [
        '<div class="tt-drawer-empty">',
        '  <div class="tt-drawer-empty-icon"><re-icon icon="clipboard" size="32"></re-icon></div>',
        '  <div class="tt-drawer-empty-title">Clipboard History is Empty</div>',
        '  <div class="tt-drawer-empty-sub">Copy or cut any slot in any timetable matrix view (via Ctrl+C, Right-Click, or Entry Modal). It will appear right here!</div>',
        '</div>'
      ].join('');
      return;
    }

    feed.innerHTML = list.map(function (slot) {
      return renderSlotCardHtml(slot, 'clipboard');
    }).join('');

    bindSlotCardActions(feed, 'clipboard');
  }

  function renderSlotCardHtml(slot, source) {
    var isLab = Boolean(slot.isLab || (slot.type && /lab/i.test(slot.type)));
    var isPinned = state.savedSlots.some(function (s) { return isSameSlot(s, slot); });
    var isLocked = typeof window.isReadOnlyMode === 'function' && window.isReadOnlyMode();
    var isSubmittedLocked = Boolean(window.state && (window.state.draftState === 'submitted' || window.state.draftTemplateStatus === 'pending_approval'));
    var lockTitle = isSubmittedLocked
      ? 'Draft locked after submit for HoD approval (Rule SCR-6)'
      : 'Pasting is disabled in read-only mode (Rule SCR-6)';
    var timeTag = slot.copiedAt ? timeAgo(slot.copiedAt) : (slot.savedAt ? timeAgo(slot.savedAt) : '');
    var origin = slot.sourceSection ? ('From ' + slot.sourceSection + (slot.sourceDay ? ' · ' + slot.sourceDay + ' ' + (slot.sourcePeriod || '') : '')) : '';
    var canDeleteCard = source === 'stash' ? canEditCurrentTab('stash') : canEditCurrentTab('clipboard');

    var subjDisplay = slot.subject || slot.subjectName || 'Timetable Slot';
    if (/^[0-9a-fA-F]{24}$/.test(String(subjDisplay).trim())) {
      var cachedSub = window._masterData && window._masterData.subjects ? window._masterData.subjects.find(function(s) {
        return String(s._id) === String(slot.subjectId || subjDisplay);
      }) : null;
      subjDisplay = (cachedSub && (cachedSub.name || cachedSub.subjectName || cachedSub.shortForm || cachedSub.code)) || slot.subjectCode || 'Subject';
    }

    return [
      '<div class="tt-slot-card ' + (isLab ? 'is-lab' : '') + '" draggable="' + (isLocked ? 'false' : 'true') + '" data-slot-id="' + esc(slot.id) + '">',
      '  <div class="tt-slot-card-hd">',
      '    <div class="tt-slot-card-title-group">',
      '      <span class="tt-slot-subj-code">' + esc(slot.subjectCode || 'ELECTIVE') + '</span>',
      '      <span class="tt-slot-subj-name">' + esc(subjDisplay) + '</span>',
      '    </div>',
      '    <div class="tt-slot-badge-group">',
      '      <span class="tt-slot-type-badge ' + (isLab ? 'lab' : '') + '">' + (isLab ? 'Lab' : 'Theory') + '</span>',
      '      ' + (slot.duration > 1 ? '<span class="tt-slot-type-badge">' + esc(String(slot.duration)) + 'P</span>' : ''),
      '    </div>',
      '  </div>',
      '  <div class="tt-slot-meta-row">',
      '    <span class="tt-slot-meta-item"><re-icon icon="user" size="12"></re-icon> ' + esc(slot.teacher || 'Unassigned Faculty') + '</span>',
      '    <span class="tt-slot-meta-item"><re-icon icon="map-pin" size="12"></re-icon> ' + esc(slot.room || 'No Room') + '</span>',
      '  </div>',
      '  ' + (origin || timeTag ? '<div class="tt-slot-source-tag">' + esc(origin) + (origin && timeTag ? ' · ' : '') + esc(timeTag) + '</div>' : ''),
      '  <div class="tt-slot-actions-row">',
      '    <div class="tt-slot-actions-left">',
      '      <button type="button" class="tt-slot-paste-btn" data-action="paste" title="' + esc(isLocked ? lockTitle : 'Insert into active timetable slot') + '"' + (isLocked ? ' disabled style="opacity:0.5;cursor:not-allowed;"' : '') + '><re-icon icon="arrow-down-circle" size="12"></re-icon> ' + (isSubmittedLocked ? 'Locked (Submitted)' : 'Use / Paste') + '</button>',
      '      <button type="button" class="tt-slot-icon-btn" data-action="copy-sys" title="Set as active clipboard (Ctrl+V)"><re-icon icon="copy" size="12"></re-icon></button>',
      (!isViewingShared() ? (
        '      <button type="button" class="tt-slot-icon-btn pin ' + (isPinned ? 'active' : '') + '" data-action="toggle-pin" title="' + (isPinned ? 'Pinned in Stash' : 'Pin to Saved Slots') + '">' +
        '        <re-icon icon="star" size="12"></re-icon>' +
        '      </button>'
      ) : ''),
      '    </div>',
      (canDeleteCard ? '    <button type="button" class="tt-slot-icon-btn delete" data-action="delete" title="Delete slot"><re-icon icon="trash2" size="12"></re-icon></button>' : ''),
      '  </div>',
      '</div>'
    ].join('');
  }

  function bindSlotCardActions(container, source) {
    var view = currentViewData();
    container.querySelectorAll('.tt-slot-card').forEach(function (card) {
      var slotId = card.dataset.slotId;
      var slot = (source === 'stash' ? view.savedSlots : view.clipboardHistory).find(function (s) { return s.id === slotId; });
      if (!slot) return;

      card.addEventListener('dragstart', function (e) {
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'copy';
        var payload = JSON.stringify({ type: 'tt-scratchpad-slot', slot: slot });
        e.dataTransfer.setData('text/plain', payload);
        e.dataTransfer.setData('application/json', payload);
      });
      card.addEventListener('dragend', function () {
        card.classList.remove('dragging');
      });

      var pasteBtn = card.querySelector('[data-action="paste"]');
      if (pasteBtn) {
        pasteBtn.addEventListener('click', function () {
          applySlotToActiveCell(slot, pasteBtn);
        });
      }

      var copySysBtn = card.querySelector('[data-action="copy-sys"]');
      if (copySysBtn) {
        copySysBtn.addEventListener('click', function () {
          setSystemClipboard(slot);
          toast('Copied! Right-click any cell or press Paste.', 'success');
        });
      }

      var pinBtn = card.querySelector('[data-action="toggle-pin"]');
      if (pinBtn) {
        pinBtn.addEventListener('click', function () {
          toggleSlotPin(slot, pinBtn);
        });
      }

      var delBtn = card.querySelector('[data-action="delete"]');
      if (delBtn) {
        delBtn.addEventListener('click', function () {
          if (source === 'stash') {
            if (!canEditCurrentTab('stash')) return;
            if (isViewingShared()) {
              view.deletedMarkers = view.deletedMarkers || [];
              view.deletedMarkers.push({ id: slotId, scope: 'savedSlots', deletedAt: new Date(Date.now() + 1).toISOString() });
            } else {
              addDeletionMarker('savedSlots', slotId, slot.updatedAt || slot.savedAt);
            }
            view.savedSlots = view.savedSlots.filter(function (s) { return s.id !== slotId; });
            renderStashFeed();
          } else {
            if (!canEditCurrentTab('clipboard')) return;
            if (isViewingShared()) {
              view.deletedMarkers = view.deletedMarkers || [];
              view.deletedMarkers.push({ id: slotId, scope: 'clipboardHistory', deletedAt: new Date(Date.now() + 1).toISOString() });
            } else {
              addDeletionMarker('clipboardHistory', slotId, slot.updatedAt || slot.copiedAt);
            }
            view.clipboardHistory = view.clipboardHistory.filter(function (s) { return s.id !== slotId; });
            renderClipboardFeed();
          }
          queueServerSync();
          updateTabBadges();
          toast('Slot removed.', 'info');
        });
      }
    });
  }

  /* ── Public API Methods for Timetable Integration  */
  function normalizeSlotObject(rawSlot, sourceSection) {
    if (!rawSlot) return null;
    var nowIso = new Date().toISOString();
    var dur = Math.max(1, Math.min(3, Number(rawSlot.duration || rawSlot.span || 1) || 1));
    var isLab = Boolean(rawSlot.isLab || (rawSlot.type && /lab/i.test(rawSlot.type)));
    var kind = rawSlot.kind || (isLab ? 'lab' : (dur === 2 ? 'double' : 'single'));
    return {
      id: rawSlot.id && rawSlot.id.startsWith('stash_') ? rawSlot.id : uid('slot'),
      subject: rawSlot.subject || rawSlot.subjectName || 'Subject',
      subjectCode: rawSlot.subjectCode || rawSlot.code || '',
      subjectId: rawSlot.subjectId || null,
      teacher: rawSlot.teacher || rawSlot.teacherName || '',
      teacherId: rawSlot.teacherId || null,
      teacherTrackId: rawSlot.teacherTrackId || '',
      room: rawSlot.room || rawSlot.roomName || '',
      roomId: rawSlot.roomId || null,
      type: rawSlot.type || (isLab ? 'Lab' : 'Theory'),
      kind: kind,
      part: rawSlot.part || (isLab ? 'lab' : 'single'),
      duration: dur,
      isLab: isLab,
      sourceSection: sourceSection || rawSlot.section || rawSlot.sourceSection || '',
      sourceDay: rawSlot.day || rawSlot.sourceDay || '',
      sourcePeriod: rawSlot.period ? (typeof rawSlot.period === 'number' ? 'P' + rawSlot.period : String(rawSlot.period)) : '',
      comment: rawSlot.comment || '',
      copiedAt: nowIso,
      savedAt: nowIso,
      updatedAt: nowIso
    };
  }

  function isSameSlot(a, b) {
    if (!a || !b) return false;
    return a.subject === b.subject &&
           a.teacher === b.teacher &&
           a.room === b.room &&
           Number(a.duration || 1) === Number(b.duration || 1) &&
           a.type === b.type;
  }

  function recordSlotCopy(rawSlot, section) {
    if (state.accessDenied || isStudentUser()) return;
    var slot = normalizeSlotObject(rawSlot, section);
    if (!slot) return;

    var removed = state.clipboardHistory.filter(function (s) { return isSameSlot(s, slot); });
    removed.forEach(function (r) { addDeletionMarker('clipboardHistory', r.id, r.updatedAt || r.copiedAt); });
    state.clipboardHistory = state.clipboardHistory.filter(function (s) {
      return !isSameSlot(s, slot);
    });

    state.clipboardHistory.unshift(slot);
    if (state.clipboardHistory.length > CAPS.clipboardHistory) {
      var trimmed = state.clipboardHistory.slice(CAPS.clipboardHistory);
      trimmed.forEach(function (r) { addDeletionMarker('clipboardHistory', r.id, r.updatedAt || r.copiedAt); });
      state.clipboardHistory = state.clipboardHistory.slice(0, CAPS.clipboardHistory);
    }

    queueServerSync();
    updateTabBadges();
    bumpFabBadge();
    if (state.isOpen && state.activeTab === 'clipboard' && !isViewingShared()) {
      renderClipboardFeed();
    }
  }

  /* ── Smooth Drop Into Stash Animation Engine ─── */
  function resolveSourceCoordinates(options, slot) {
    if (options && typeof options.clientX === 'number' && options.clientX > 0) {
      return { x: options.clientX, y: options.clientY };
    }
    if (options && options.nodeType === 1 && typeof options.getBoundingClientRect === 'function') {
      var r = options.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    if (options && typeof options === 'object') {
      if (options.sourceEvent && typeof options.sourceEvent.clientX === 'number' && options.sourceEvent.clientX > 0) {
        return { x: options.sourceEvent.clientX, y: options.sourceEvent.clientY };
      }
      if (options.sourceEl && options.sourceEl.getBoundingClientRect) {
        var rel = options.sourceEl.getBoundingClientRect();
        if (rel.width > 0 && rel.height > 0) return { x: rel.left + rel.width / 2, y: rel.top + rel.height / 2 };
      }
      if (options.sourceMenu && options.sourceMenu.getBoundingClientRect) {
        var rm = options.sourceMenu.getBoundingClientRect();
        if (rm.width > 0 && rm.height > 0) return { x: rm.left + rm.width / 2, y: rm.top + rm.height / 2 };
      }
      if (options.id) {
        var elById = document.querySelector('.slot[data-entry-id="' + options.id + '"], .slot-item[data-id="' + options.id + '"], [data-slot-id="' + options.id + '"]');
        if (elById && elById.getBoundingClientRect) {
          var rib = elById.getBoundingClientRect();
          if (rib.width > 0 && rib.height > 0) return { x: rib.left + rib.width / 2, y: rib.top + rib.height / 2 };
        }
      }
      if (options.day && options.period) {
        var elByGrid = document.querySelector('[data-day="' + options.day + '"][data-period="' + options.period + '"]');
        if (elByGrid && elByGrid.getBoundingClientRect) {
          var rbg = elByGrid.getBoundingClientRect();
          if (rbg.width > 0 && rbg.height > 0) return { x: rbg.left + rbg.width / 2, y: rbg.top + rbg.height / 2 };
        }
      }
    }
    if (slot && slot.id) {
      var slotDom = document.querySelector('.slot[data-entry-id="' + slot.id + '"], [data-slot-id="' + slot.id + '"]');
      if (slotDom && slotDom.getBoundingClientRect) {
        var rsd = slotDom.getBoundingClientRect();
        if (rsd.width > 0 && rsd.height > 0) return { x: rsd.left + rsd.width / 2, y: rsd.top + rsd.height / 2 };
      }
    }
    return {
      x: Math.round(window.innerWidth * 0.45),
      y: Math.round(window.innerHeight * 0.4)
    };
  }

  function getStashTarget() {
    if (state.isOpen) {
      var drawer = document.getElementById('tt-scratchpad-drawer');
      if (drawer && drawer.classList.contains('open')) {
        if (state.activeTab === 'stash') {
          var dropzone = document.getElementById('tt-stash-dropzone');
          if (dropzone) {
            var rdz = dropzone.getBoundingClientRect();
            if (rdz.width > 0 && rdz.height > 0) {
              return { el: dropzone, x: rdz.left + rdz.width / 2, y: rdz.top + rdz.height / 2, isFab: false };
            }
          }
        }
        var stashTabBtn = drawer.querySelector('[data-tab="stash"]');
        if (stashTabBtn) {
          var rst = stashTabBtn.getBoundingClientRect();
          if (rst.width > 0 && rst.height > 0) {
            return { el: stashTabBtn, x: rst.left + rst.width / 2, y: rst.top + rst.height / 2, isFab: false };
          }
        }
      }
    }

    var fab = document.getElementById('tt-scratchpad-fab');
    if (fab) {
      var rf = fab.getBoundingClientRect();
      if (rf.width > 0 && rf.height > 0) {
        return { el: fab, x: rf.left + rf.width / 2, y: rf.top + rf.height / 2, isFab: true };
      }
    }
    return { el: null, x: window.innerWidth - 52, y: window.innerHeight - 50, isFab: true };
  }

  function triggerLandingReaction(target, isDuplicate) {
    var el = target.el || document.getElementById('tt-scratchpad-fab');
    try {
      var ripple = document.createElement('div');
      ripple.className = 'tt-stash-ripple' + (isDuplicate ? ' warn' : '');
      ripple.style.left = target.x + 'px';
      ripple.style.top = target.y + 'px';
      var w = el ? (el.offsetWidth || 48) : 48;
      var h = el ? (el.offsetHeight || 48) : 48;
      ripple.style.width = w + 'px';
      ripple.style.height = h + 'px';
      document.body.appendChild(ripple);
      setTimeout(function () { if (ripple.parentNode) ripple.parentNode.removeChild(ripple); }, 580);
    } catch (e) {}

    if (!el) return;
    if (!isDuplicate) {
      el.classList.remove('absorbing');
      void el.offsetWidth;
      el.classList.add('absorbing');
      setTimeout(function () { el.classList.remove('absorbing'); }, 540);
      bumpFabBadge();
    } else {
      el.classList.remove('shaking');
      void el.offsetWidth;
      el.classList.add('shaking');
      setTimeout(function () { el.classList.remove('shaking'); }, 500);
      var badge = document.getElementById('tt-fab-badge');
      if (badge) {
        badge.classList.remove('warn-flash');
        void badge.offsetWidth;
        badge.classList.add('warn-flash');
        setTimeout(function () { badge.classList.remove('warn-flash'); }, 700);
      }
    }
  }

  function highlightExistingStashCard(slot) {
    var feed = document.getElementById('tt-stash-feed');
    if (!feed) return;
    feed.querySelectorAll('.tt-slot-card').forEach(function (card) {
      var cId = card.dataset.slotId;
      var s = currentViewData().savedSlots.find(function (x) { return x.id === cId; });
      if (s && isSameSlot(s, slot)) {
        card.classList.remove('highlight-found');
        void card.offsetWidth;
        card.classList.add('highlight-found');
        try { card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
      }
    });
  }

  function triggerDropIntoStashAnimation(slot, sourceCoords, isDuplicate, onComplete) {
    var prefersReducedMotion = false;
    try { prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    var target = getStashTarget();

    if (prefersReducedMotion || !target) {
      triggerLandingReaction(target, isDuplicate);
      if (typeof onComplete === 'function') onComplete();
      return;
    }

    var ghost = document.createElement('div');
    ghost.className = 'tt-stash-ghost' + (slot.isLab ? ' is-lab' : '');
    ghost.innerHTML = [
      '<div class="tt-stash-ghost-hd">',
      '  <span class="tt-stash-ghost-code">' + esc(slot.subjectCode || 'SLOT') + '</span>',
      '  <span class="tt-stash-ghost-type">' + (slot.isLab ? 'Lab' : 'Theory') + '</span>',
      '</div>',
      '<div class="tt-stash-ghost-title">' + esc(slot.subject || 'Timetable Slot') + '</div>',
      '<div class="tt-stash-ghost-meta">',
      '  <span>' + esc(slot.teacher || 'Faculty') + '</span>',
      (slot.room ? '  <span>· ' + esc(slot.room) + '</span>' : ''),
      '</div>'
    ].join('');
    document.body.appendChild(ghost);

    var ghostWidth = ghost.offsetWidth || 175;
    var ghostHeight = ghost.offsetHeight || 55;
    var startX = sourceCoords.x - ghostWidth / 2;
    var startY = sourceCoords.y - ghostHeight / 2;
    var endX = target.x - ghostWidth / 2;
    var endY = target.y - ghostHeight / 2;

    var distX = Math.abs(endX - startX);
    var distY = Math.abs(endY - startY);
    var arcHeight = Math.max(80, Math.min(180, Math.sqrt(distX * distX + distY * distY) * 0.22));
    var controlX = (startX + endX) / 2;
    var controlY = Math.min(startY, endY) - arcHeight;
    var startTime = null;
    var duration = 520;

    function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
    function frame(now) {
      if (!startTime) startTime = now;
      var progress = Math.min(1, (now - startTime) / duration);
      var t = ease(progress);
      var curX = Math.round((1 - t) * (1 - t) * startX + 2 * (1 - t) * t * controlX + t * t * endX);
      var curY = Math.round((1 - t) * (1 - t) * startY + 2 * (1 - t) * t * controlY + t * t * endY);
      var scale = progress < 0.15 ? (0.95 + (progress / 0.15) * 0.15) : Math.max(0.12, 1.1 - 0.95 * t);
      var rot = (1 - t) * Math.sin(progress * Math.PI) * (endX >= startX ? 12 : -12);
      var opacity = progress < 0.72 ? 1 : Math.max(0, 1 - (progress - 0.72) / 0.28);

      ghost.style.transform = 'translate3d(' + curX + 'px, ' + curY + 'px, 0) scale(' + scale.toFixed(3) + ') rotate(' + rot.toFixed(2) + 'deg)';
      ghost.style.opacity = opacity.toFixed(3);
      if (progress < 1) {
        requestAnimationFrame(frame);
      } else {
        if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
        triggerLandingReaction(target, isDuplicate);
        if (typeof onComplete === 'function') onComplete();
      }
    }
    requestAnimationFrame(frame);
  }

  function saveSlotToStash(rawSlot, section, animOptions) {
    if (state.accessDenied || isStudentUser()) return;
    if (isViewingShared() && !canEditCurrentTab('stash')) {
      toast('Viewing a shared scratchpad: switch to your scratchpad to save slots.', 'warn');
      return;
    }
    var view = currentViewData();
    var slot = normalizeSlotObject(rawSlot, section);
    if (!slot) return;

    var alreadyExists = view.savedSlots.some(function (s) { return isSameSlot(s, slot); });
    if (!alreadyExists && view.savedSlots.length >= CAPS.savedSlots) {
      toast('Maximum ' + CAPS.savedSlots + ' saved slots reached (Rule SCR-3). Remove one first.', 'error');
      return;
    }

    var sourceCoords = resolveSourceCoordinates(animOptions, slot);
    triggerDropIntoStashAnimation(slot, sourceCoords, alreadyExists, function () {
      if (!alreadyExists) {
        view.savedSlots.unshift(slot);
        queueServerSync();
        updateTabBadges();
        if (state.isOpen) {
          if (state.activeTab === 'stash') renderStashFeed();
          else switchTab('stash');
        }
      } else {
        toast('Slot is already in your Stash library.', 'info');
        if (state.isOpen) {
          if (state.activeTab !== 'stash') switchTab('stash');
          highlightExistingStashCard(slot);
        }
      }
    });
  }

  function toggleSlotPin(slot, pinBtn) {
    var idx = state.savedSlots.findIndex(function (s) { return isSameSlot(s, slot); });
    if (idx >= 0) {
      var removed = state.savedSlots[idx];
      addDeletionMarker('savedSlots', removed.id, removed.updatedAt || removed.savedAt);
      state.savedSlots.splice(idx, 1);
      toast('Unpinned from Stash.', 'info');
      queueServerSync();
      updateTabBadges();
      renderActiveTabContent();
    } else {
      var nowIso = new Date().toISOString();
      var copy = Object.assign({}, slot, { id: uid('stash'), savedAt: nowIso, updatedAt: nowIso });
      saveSlotToStash(copy, copy.sourceSection, { sourceEl: pinBtn });
    }
  }

  function setSystemClipboard(slot) {
    if (window.state) {
      var dur = Math.max(1, Math.min(3, Number(slot.duration || slot.span || 1) || 1));
      var isLab = Boolean(slot.isLab || (slot.type && /lab/i.test(slot.type)));
      window.state.clipboard = {
        subject: slot.subject,
        subjectCode: slot.subjectCode,
        subjectId: slot.subjectId,
        teacher: slot.teacher,
        teacherId: slot.teacherId,
        teacherTrackId: slot.teacherTrackId,
        room: slot.room,
        roomId: slot.roomId,
        type: slot.type || (isLab ? 'Lab' : 'Theory'),
        kind: slot.kind || (isLab ? 'lab' : (dur === 2 ? 'double' : 'single')),
        part: slot.part || (isLab ? 'lab' : 'single'),
        duration: dur,
        span: dur,
        isLab: isLab,
        section: slot.sourceSection || slot.section,
        comment: slot.comment || '',
        id: null
      };
    }
  }

  function handleDropOnStash(e) {
    try {
      var rawJson = null;
      try { rawJson = e.dataTransfer.getData('application/json'); } catch (_) {}
      var rawText = null;
      try { rawText = e.dataTransfer.getData('text/plain'); } catch (_) {}
      var raw = rawJson || rawText;
      if (!raw) return;

      var parsed = null;
      try { parsed = JSON.parse(raw); } catch (err) {}

      if (parsed && (parsed.slot || (parsed.type === 'tt-scratchpad-slot' && parsed.slot))) {
        saveSlotToStash(parsed.slot, parsed.section || (window.state && window.state.filterSection), { sourceEvent: e });
        return;
      }

      var slotId = (parsed && parsed.entryId) ? parsed.entryId : (rawText || raw);
      if (typeof window.resolveSlotEntry === 'function') {
        var entryFromResolve = window.resolveSlotEntry(slotId);
        if (entryFromResolve) {
          saveSlotToStash(entryFromResolve, window.state ? window.state.filterSection : '', { sourceEvent: e });
          return;
        }
      }
      if (typeof window.activeEntries === 'function') {
        var active = window.activeEntries();
        if (Array.isArray(active)) {
          var entryInActive = active.find(function (x) { return String(x.id || x._id) === String(slotId); });
          if (entryInActive) {
            saveSlotToStash(entryInActive, window.state ? window.state.filterSection : '', { sourceEvent: e });
            return;
          }
        }
      }
      if (window.state && Array.isArray(window.state.entries)) {
        var entry = window.state.entries.find(function (x) { return String(x.id || x._id) === String(slotId); });
        if (entry) {
          saveSlotToStash(entry, window.state.filterSection, { sourceEvent: e });
        }
      }
    } catch (err) {
      console.warn('[TimetableScratchpad] drop error:', err);
    }
  }

  /* ── Applying / Pasting Slot to Grid Cell (SCR-5, SCR-6, SCR-7) ─ */
  function applySlotToActiveCell(slot, btn) {
    var cell = state.focusedCell;
    if (cell && cell.day && cell.period) {
      executeCellPaste(slot, cell.day, cell.period, cell.section, btn);
      return;
    }

    setSystemClipboard(slot);
    toast('Slot set as active clipboard! Click any cell in the timetable matrix or press Ctrl+V.', 'success');

    var cells = document.querySelectorAll('.slot-add, .slot[data-entry-id]');
    cells.forEach(function (node) { node.classList.add('paste-target-ready'); });
    setTimeout(function () {
      cells.forEach(function (node) { node.classList.remove('paste-target-ready'); });
    }, 4500);
  }

  function askReplaceConfirmation(day, period, candidate, colliding) {
    var replacedHtml = colliding.map(function (c) {
      var cStart = parseInt(String(c.period || '1').replace(/\D/g, ''), 10) || 1;
      var cSpan = Number(c.duration || c.span || 1) || 1;
      var pRange = cSpan > 1 ? ('P' + cStart + '-P' + (cStart + cSpan - 1)) : ('P' + cStart);
      return '<li><strong>' + esc(c.subject || 'Session') + '</strong> (' + esc(c.day) + ' ' + esc(pRange) + ' · ' + esc(c.teacher || 'Unassigned') + ' · ' + esc(c.room || 'No hall') + ')</li>';
    }).join('');

    var msgHtml = 'Replace the existing slot(s) on <strong>' + esc(day) + ' ' + esc(period) + '</strong> with <strong>' + esc(candidate.subject || 'Slot') + '</strong> (' + esc(String(candidate.duration)) + 'P)?' +
      '<ul style="margin:8px 0 0 18px;padding:0;font-size:12.5px;">' + replacedHtml + '</ul>';

    if (typeof window.confirmModal === 'function') {
      return window.confirmModal({
        eyebrow: 'REPLACE OCCUPIED SLOT (SCR-6)',
        title: 'Replace Existing Slot?',
        subtitle: 'Pasting here will replace the existing timetable entry.',
        messageHtml: msgHtml,
        hint: 'The draft action log will record this replacement.',
        confirmText: 'Replace Slot',
        danger: true
      });
    }
    var plainList = colliding.map(function (c) {
      return (c.subject || 'Session') + ' (' + c.day + ' ' + c.period + ')';
    }).join(', ');
    return showConfirm('Replace ' + plainList + ' with ' + (candidate.subject || 'Slot') + '?', 'Replace Slot', null, null, { danger: true, confirmText: 'Replace' });
  }

  async function executeCellPaste(slot, day, period, section, btn, opts) {
    var appState = window.state;
    if (!appState) {
      console.warn('[TimetableScratchpad] cannot paste: window.state not ready');
      return { ok: false };
    }
    if (typeof window.isReadOnlyMode === 'function' && window.isReadOnlyMode()) {
      var lockedBySubmit = Boolean(appState && (appState.draftState === 'submitted' || appState.draftTemplateStatus === 'pending_approval'));
      var lockMsg = lockedBySubmit
        ? 'Cannot paste: Draft is submitted for HoD approval and locked (Rule SCR-6).'
        : 'Cannot paste: Current timetable view is read-only (Rule SCR-6).';
      toast(lockMsg, 'warn');
      return { ok: false, reason: 'locked' };
    }

    var targetSection = section || appState.filterSection || slot.sourceSection;
    var dur = Math.max(1, Math.min(3, Number(slot.duration || slot.span || 1) || 1));
    var isLab = Boolean(slot.isLab || slot.type === 'Lab' || slot.kind === 'lab');
    var candKind = slot.kind || (isLab ? 'lab' : (dur === 2 ? 'double' : 'single'));
    var candidate = {
      id: (typeof uid === 'function' ? uid('slot') : ('slot_' + Date.now())),
      day: day,
      period: period,
      section: targetSection,
      subject: slot.subject,
      subjectCode: slot.subjectCode || '',
      subjectId: slot.subjectId || null,
      teacher: slot.teacher || '',
      teacherId: slot.teacherId || null,
      teacherTrackId: slot.teacherTrackId || '',
      room: slot.room || '',
      roomId: slot.roomId || null,
      type: slot.type || (candKind === 'lab' ? 'Lab' : 'Theory'),
      kind: candKind,
      part: slot.part || (candKind === 'lab' ? 'lab' : 'single'),
      duration: dur,
      span: dur,
      isLab: isLab,
      pinned: false,
      combinedGroupId: null,
      combinedWith: [],
      comment: slot.comment || ''
    };

    var validDays = { Monday: 1, Tuesday: 1, Wednesday: 1, Thursday: 1, Friday: 1, Saturday: 1 };
    var pNum = parseInt(String(period || '').replace(/\D/g, ''), 10);
    if (!validDays[day] || !Number.isInteger(pNum) || pNum < 1 || (pNum + dur - 1) > 9) {
      toast('Cannot paste: target period exceeds grid bounds (Mon–Sat, P1–P9).', 'error');
      return { ok: false, reason: 'off_grid' };
    }

    var entriesPool = (typeof window.activeEntries === 'function' ? window.activeEntries() : null) || appState.entries || [];
    var colliding = entriesPool.filter(function (x) {
      if (!x || x.day !== day || (targetSection && x.section && x.section !== targetSection)) return false;
      var xs = parseInt(String(x.period || '1').replace(/\D/g, ''), 10) || 1;
      var xe = xs + Number(x.duration || x.span || 1) - 1;
      return xs <= (pNum + dur - 1) && pNum <= xe;
    });
    if (colliding.some(function (x) { return Boolean(x.pinned); })) {
      toast('Cannot paste over a pinned slot (Rule PER-12).', 'error');
      return { ok: false, reason: 'pinned' };
    }

    var remaining = entriesPool.filter(function (x) {
      return !colliding.some(function (c) { return String(c.id || c._id) === String(x.id || x._id); });
    });

    // Rule SCR-6: ask before replacing any filled cell and show what will be replaced
    if (colliding.length > 0) {
      var confirmed = await askReplaceConfirmation(day, period, candidate, colliding);
      if (!confirmed) {
        return { ok: false, cancelled: true };
      }
    }

    var prevEntries = (appState.entries || []).slice();
    var curTabId = window.workspace && window.workspace.activeTabId;
    var prevTabEntries = (curTabId && appState.tabData && appState.tabData[curTabId] && Array.isArray(appState.tabData[curTabId].entries))
      ? appState.tabData[curTabId].entries.slice()
      : null;

    var pasteTask = async function () {
      if (typeof window.recordHistory === 'function') {
        window.recordHistory('Paste ' + candidate.subject + ' from Scratchpad');
      }
      appState.entries = remaining.concat([candidate]);
      if (curTabId && appState.tabData && appState.tabData[curTabId]) {
        appState.tabData[curTabId].entries = appState.entries.slice();
      }

      if (typeof window.markCurrentTabDirty === 'function') window.markCurrentTabDirty();
      if (typeof window.render === 'function') window.render();

      if (typeof window.persistState === 'function') {
        var saveRes = await window.persistState({ silentError: true });
        if (saveRes && saveRes.ok === false) {
          throw new Error(saveRes.error || 'Paste save failed');
        }
      }
      return { ok: true };
    };

    try {
      if (typeof withBtn === 'function') {
        return await withBtn(btn || null, { busy: 'Pasting…', done: 'Pasted' }, pasteTask);
      }
      return await pasteTask();
    } catch (_) {
      appState.entries = prevEntries;
      if (curTabId && appState.tabData && appState.tabData[curTabId] && prevTabEntries) {
        appState.tabData[curTabId].entries = prevTabEntries;
      }
      if (typeof window.render === 'function') window.render();
      if (typeof dbToast === 'function') {
        dbToast((opts && opts.errorMessage) || 'We couldn’t paste the slot just now. Give it another try.', 'error');
      }
      return { ok: false };
    }
  }

  /* ── SCR-9 Share Modal ─── */
  function closeShareModal() {
    var el = document.getElementById('tt-scratchpad-share-modal');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function openShareModal() {
    if (isViewingShared() || state.accessDenied || isStudentUser()) return;
    closeShareModal();

    var bg = document.createElement('div');
    bg.id = 'tt-scratchpad-share-modal';
    bg.className = 'modal-bg open';
    bg.innerHTML = [
      '<div class="modal" style="max-width:560px;width:94vw;max-height:88vh;display:flex;flex-direction:column;">',
      '  <div class="modal-hd">',
      '    <div>',
      '      <span class="modal-eyebrow">WORKSPACE SCRATCHPAD · SCR-9</span>',
      '      <h2 class="modal-title">Share Scratchpad</h2>',
      '      <div class="modal-sub">Share whole tabs or a single note with staff who have timetable page access. Lasts until removed; sends no email.</div>',
      '    </div>',
      '    <button type="button" class="modal-close" id="tt-sp-share-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>',
      '  </div>',
      '  <div class="modal-body" style="overflow-y:auto;padding:16px 20px;">',
      '    <div class="fg" style="position:relative;margin-bottom:12px;">',
      '      <label class="fl" for="tt-sp-share-search">Find Staff (with timetable page access)</label>',
      '      <input type="text" class="fc" id="tt-sp-share-search" placeholder="Search by name, employee ID, or email…" autocomplete="off">',
      '      <input type="hidden" id="tt-sp-share-recipient-id" value="">',
      '      <div id="tt-sp-share-chip" style="display:none;margin-top:6px;padding:6px 10px;border-radius:8px;background:var(--gLt,#e8f5e9);border:1px solid #a5d6a7;font-size:12px;color:var(--gD,#1b5e20);justify-content:space-between;align-items:center;"></div>',
      '      <div id="tt-sp-share-results" class="tt-sp-share-results" style="display:none;"></div>',
      '    </div>',
      '    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">',
      '      <div class="fg" style="margin:0;">',
      '        <label class="fl" for="tt-sp-share-scope">What to Share</label>',
      '        <select class="fc" id="tt-sp-share-scope">',
      '          <option value="tabs">Whole Tab(s)</option>',
      '          <option value="note">Single Note</option>',
      '        </select>',
      '      </div>',
      '      <div class="fg" style="margin:0;">',
      '        <label class="fl" for="tt-sp-share-level">Access Level</label>',
      '        <select class="fc" id="tt-sp-share-level">',
      '          <option value="view">View (Read-only + Paste)</option>',
      '          <option value="edit">Edit</option>',
      '        </select>',
      '      </div>',
      '    </div>',
      '    <div id="tt-sp-share-tabs-box" class="fg" style="margin-bottom:12px;">',
      '      <label class="fl">Select Tabs</label>',
      '      <div style="display:flex;gap:12px;flex-wrap:wrap;padding:6px 0;">',
      '        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;"><input type="checkbox" class="tt-sp-tab-cb" value="notes" checked> Notepad</label>',
      '        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;"><input type="checkbox" class="tt-sp-tab-cb" value="stash"> Saved Slots</label>',
      '        <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;"><input type="checkbox" class="tt-sp-tab-cb" value="clipboard"> Clipboard</label>',
      '      </div>',
      '    </div>',
      '    <div id="tt-sp-share-note-box" class="fg" style="display:none;margin-bottom:12px;">',
      '      <label class="fl" for="tt-sp-share-note-select">Select Note</label>',
      '      <select class="fc" id="tt-sp-share-note-select">' +
      state.notes.map(function (n) {
        return '<option value="' + esc(n.id) + '">' + esc(n.title || 'Untitled Note') + (n.isOpen === false ? ' (Closed)' : '') + '</option>';
      }).join('') +
      '</select>',
      '    </div>',
      '    <div style="display:flex;justify-content:flex-end;margin-bottom:14px;">',
      '      <button type="button" class="btn-pri" id="tt-sp-share-submit">Share Scratchpad</button>',
      '    </div>',
      '    <div style="border-top:1px solid var(--br);padding-top:12px;">',
      '      <div style="font-size:12px;font-weight:700;color:var(--td);margin-bottom:8px;">Active Shares</div>',
      '      <div id="tt-sp-share-outgoing-list" style="display:flex;flex-direction:column;gap:8px;"></div>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('');
    document.body.appendChild(bg);

    document.getElementById('tt-sp-share-close')?.addEventListener('click', closeShareModal);
    bg.addEventListener('click', function (e) { if (e.target === bg) closeShareModal(); });

    var scopeSel = document.getElementById('tt-sp-share-scope');
    var tabsBox = document.getElementById('tt-sp-share-tabs-box');
    var noteBox = document.getElementById('tt-sp-share-note-box');
    if (scopeSel) {
      scopeSel.addEventListener('change', function () {
        var isNote = scopeSel.value === 'note';
        if (tabsBox) tabsBox.style.display = isNote ? 'none' : '';
        if (noteBox) noteBox.style.display = isNote ? '' : 'none';
      });
    }

    var searchInp = document.getElementById('tt-sp-share-search');
    var resultsEl = document.getElementById('tt-sp-share-results');
    if (searchInp) {
      searchInp.addEventListener('input', function () {
        if (shareSearchTimer) clearTimeout(shareSearchTimer);
        var q = searchInp.value.trim();
        shareSearchTimer = setTimeout(function () {
          apiCall('GET', '/timetable/user-scratchpad/share-candidates?q=' + encodeURIComponent(q))
            .then(function (res) {
              var cands = (res && res.data && res.data.candidates) || [];
              if (!resultsEl) return;
              if (!cands.length) {
                resultsEl.innerHTML = '<div style="padding:8px 10px;font-size:12px;color:var(--tmu);">No eligible staff with timetable access found.</div>';
                resultsEl.style.display = 'block';
                return;
              }
              resultsEl.innerHTML = cands.map(function (c) {
                return '<button type="button" class="tt-sp-cand-row" data-cand-id="' + esc(c.recipientId) + '" data-cand-name="' + esc(c.name) + '">' +
                  '<span><strong>' + esc(c.name) + '</strong>' + (c.designation ? ' · ' + esc(c.designation) : '') + '</span>' +
                  '<span style="font-size:11px;color:var(--tmu);">' + esc(c.department) + '</span>' +
                  '</button>';
              }).join('');
              resultsEl.style.display = 'block';
              resultsEl.querySelectorAll('[data-cand-id]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                  document.getElementById('tt-sp-share-recipient-id').value = btn.dataset.candId;
                  var chip = document.getElementById('tt-sp-share-chip');
                  if (chip) {
                    chip.style.display = 'flex';
                    chip.innerHTML = '<span>Selected: <strong>' + esc(btn.dataset.candName) + '</strong></span>' +
                      '<button type="button" class="tt-note-tool-btn" id="tt-sp-clear-cand">Change</button>';
                    document.getElementById('tt-sp-clear-cand')?.addEventListener('click', function () {
                      document.getElementById('tt-sp-share-recipient-id').value = '';
                      chip.style.display = 'none';
                    });
                  }
                  resultsEl.style.display = 'none';
                });
              });
            })
            .catch(function () {});
        }, 250);
      });
    }

    document.getElementById('tt-sp-share-submit')?.addEventListener('click', function () {
      var recipientId = document.getElementById('tt-sp-share-recipient-id')?.value || '';
      if (!recipientId) {
        toast('Select a staff member with timetable page access first.', 'warn');
        return;
      }
      var scopeType = document.getElementById('tt-sp-share-scope')?.value || 'tabs';
      var level = document.getElementById('tt-sp-share-level')?.value || 'view';
      var payload = { recipientId: recipientId, scopeType: scopeType, level: level };
      if (scopeType === 'tabs') {
        var checked = Array.from(bg.querySelectorAll('.tt-sp-tab-cb:checked')).map(function (cb) { return cb.value; });
        if (!checked.length) {
          toast('Select at least one tab to share.', 'warn');
          return;
        }
        payload.tabs = checked;
      } else {
        payload.noteId = document.getElementById('tt-sp-share-note-select')?.value || '';
      }

      var shareBtn = document.getElementById('tt-sp-share-submit');
      var shareTask = function () {
        return apiCall('POST', '/timetable/user-scratchpad/shares', payload)
          .then(function () {
            return fetchSharesList().then(renderOutgoingSharesList);
          });
      };
      var sharePromise = typeof withBtn === 'function'
        ? withBtn(shareBtn, { busy: 'Sharing…', done: 'Shared' }, shareTask)
        : shareTask();
      sharePromise.catch(function () {
        if (typeof dbToast === 'function') dbToast('The item wasn’t shared. Try again, or reload the page if it keeps happening.', 'error');
      });
    });

    fetchSharesList().then(renderOutgoingSharesList);
  }

  function renderOutgoingSharesList() {
    var listEl = document.getElementById('tt-sp-share-outgoing-list');
    if (!listEl) return;
    var outgoing = (state.shares && state.shares.outgoing) ? state.shares.outgoing : [];
    if (!outgoing.length) {
      listEl.innerHTML = '<div style="font-size:12px;color:var(--tmu);">Not shared with anyone yet. Everything stays private.</div>';
      return;
    }

    listEl.innerHTML = outgoing.map(function (sh) {
      var scopeTxt = sh.scopeType === 'note'
        ? ('Note: ' + ((state.notes.find(function (n) { return n.id === sh.noteId; }) || {}).title || sh.noteId))
        : ('Tabs: ' + (sh.tabs || []).join(', '));
      return [
        '<div class="tt-sp-share-row" data-share-row="' + esc(sh._id) + '">',
        '  <div>',
        '    <div style="font-size:12.5px;font-weight:600;color:var(--td);">' + esc(sh.recipientName || 'Staff') + '</div>',
        '    <div style="font-size:11px;color:var(--tmu);">' + esc(scopeTxt) + '</div>',
        '  </div>',
        '  <div style="display:flex;align-items:center;gap:6px;">',
        '    <select class="fc" data-share-level="' + esc(sh._id) + '" style="padding:3px 6px;font-size:11.5px;width:auto;">',
        '      <option value="view"' + (sh.level === 'view' ? ' selected' : '') + '>View</option>',
        '      <option value="edit"' + (sh.level === 'edit' ? ' selected' : '') + '>Edit</option>',
        '    </select>',
        '    <button type="button" class="tt-slot-icon-btn delete" data-share-remove="' + esc(sh._id) + '" title="Remove share"><re-icon icon="trash2" size="12"></re-icon></button>',
        '  </div>',
        '</div>'
      ].join('');
    }).join('');

    listEl.querySelectorAll('[data-share-level]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        apiCall('PATCH', '/timetable/user-scratchpad/shares/' + encodeURIComponent(sel.dataset.shareLevel), { level: sel.value })
          .then(function () {
            return fetchSharesList().then(renderOutgoingSharesList);
          })
          .catch(function () {
            if (typeof dbToast === 'function') dbToast('The item wasn’t shared. Try again, or reload the page if it keeps happening.', 'error');
          });
      });
    });

    listEl.querySelectorAll('[data-share-remove]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var removeTask = function () {
          return apiCall('DELETE', '/timetable/user-scratchpad/shares/' + encodeURIComponent(btn.dataset.shareRemove))
            .then(function () {
              return fetchSharesList().then(function () {
                renderOutgoingSharesList();
                renderActiveTabContent();
              });
            });
        };
        var p = typeof withBtn === 'function'
          ? withBtn(btn, { busy: 'Removing…', done: 'Removed' }, removeTask)
          : removeTask();
        p.catch(function () {
          if (typeof dbToast === 'function') dbToast('Couldn’t remove the share. Please try again.', 'error');
        });
      });
    });
  }

  function setFocusedCell(day, period, section) {
    state.focusedCell = { day: day, period: period, section: section };
  }

  function getFocusedCell() {
    return state.focusedCell;
  }

  function refreshLockState() {
    if (state.activeTab === 'stash') renderStashFeed();
    else if (state.activeTab === 'clipboard') renderClipboardFeed();
  }

  function toast(msg, type) {
    if (type === 'error' && typeof window.dbToast === 'function') {
      window.dbToast(msg, 'error');
    } else if (typeof window.showToast === 'function') {
      window.showToast(msg, type === 'error' ? 'red' : (type === 'warn' ? 'amber' : 'green'));
    } else if (typeof window.notify === 'function') {
      window.notify(msg, type);
    } else {
      console.log('[Scratchpad Toast]', msg);
    }
  }

  /* ── Module Bootstrapping  */
  function init() {
    if (isStudentUser()) {
      clearLocalState();
      return;
    }
    loadLocalState();
    var triggerDeferredSync = function () {
      setTimeout(function () {
        fetchServerState();
        fetchSharesList();
      }, 450);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        mountDOM();
        triggerDeferredSync();
      });
    } else {
      mountDOM();
      triggerDeferredSync();
    }
  }

  global.TimetableScratchpad = {
    init: init,
    open: openDrawer,
    close: closeDrawer,
    toggle: toggleDrawer,
    recordSlotCopy: recordSlotCopy,
    saveSlotToStash: saveSlotToStash,
    animateDropToStash: triggerDropIntoStashAnimation,
    setFocusedCell: setFocusedCell,
    getFocusedCell: getFocusedCell,
    applySlotToActiveCell: applySlotToActiveCell,
    executeCellPaste: executeCellPaste,
    refreshLockState: refreshLockState,
    clearLocalState: clearLocalState
  };

  init();

})(typeof window !== 'undefined' ? window : this);
