/**
 * public/js/shared/ttScratchpadMerge.shared.js
 * Item-by-item offline merge & cap enforcement for Workspace Scratchpad (Rules SCR-2, SCR-3, SCR-4, SCR-8).
 * UMD module: runs identically in the browser (window.TTScratchpadMerge) and on the server (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TTScratchpadMerge = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CAPS = {
    notes: 30,
    savedSlots: 100,
    clipboardHistory: 50
  };

  var MAX_MARKER_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  var MAX_MARKERS = 300;

  function toMs(val) {
    if (!val) return 0;
    var t = new Date(val).getTime();
    return Number.isFinite(t) ? t : 0;
  }

  function itemUpdatedMs(item, fallbackField) {
    if (!item) return 0;
    return Math.max(
      toMs(item.updatedAt),
      fallbackField ? toMs(item[fallbackField]) : 0,
      toMs(item.createdAt)
    );
  }

  function normText(v) {
    return String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  }

  function slotSignature(slot) {
    if (!slot) return '';
    return [
      normText(slot.subjectId || slot.subject),
      normText(slot.subjectCode),
      normText(slot.teacherId || slot.teacher),
      normText(slot.roomId || slot.room),
      String(Math.max(1, Number(slot.duration || slot.span || 1) || 1)),
      normText(slot.kind || slot.type || (slot.isLab ? 'lab' : 'theory')),
      slot.isLab ? '1' : '0'
    ].join('|');
  }

  function mergeMarkers(serverMarkers, clientMarkers, nowMs) {
    var map = new Map();
    var cutoff = (nowMs || Date.now()) - MAX_MARKER_AGE_MS;

    function ingest(list) {
      if (!Array.isArray(list)) return;
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (!m || !m.id || !m.scope) continue;
        if (!['notes', 'savedSlots', 'clipboardHistory'].includes(m.scope)) continue;
        var delMs = toMs(m.deletedAt);
        if (!delMs || delMs < cutoff) continue;
        var key = m.scope + '::' + String(m.id);
        var prev = map.get(key);
        if (!prev || delMs > prev.deletedAtMs) {
          map.set(key, {
            id: String(m.id),
            scope: m.scope,
            deletedAt: new Date(delMs).toISOString(),
            deletedAtMs: delMs
          });
        }
      }
    }

    ingest(serverMarkers);
    ingest(clientMarkers);

    var all = Array.from(map.values()).sort(function (a, b) {
      return b.deletedAtMs - a.deletedAtMs;
    });
    if (all.length > MAX_MARKERS) {
      all = all.slice(0, MAX_MARKERS);
    }
    return { map: map, list: all.map(function (x) { return { id: x.id, scope: x.scope, deletedAt: x.deletedAt }; }) };
  }

  function mergeCollectionById(serverList, clientList, markerMap, scope, fallbackField) {
    var byId = new Map();
    var sArr = Array.isArray(serverList) ? serverList : [];
    var cArr = Array.isArray(clientList) ? clientList : [];

    for (var i = 0; i < sArr.length; i++) {
      var sItem = sArr[i];
      if (!sItem || !sItem.id) continue;
      byId.set(String(sItem.id), sItem);
    }

    for (var j = 0; j < cArr.length; j++) {
      var cItem = cArr[j];
      if (!cItem || !cItem.id) continue;
      var id = String(cItem.id);
      var existing = byId.get(id);
      if (!existing) {
        byId.set(id, cItem);
      } else {
        var cMs = itemUpdatedMs(cItem, fallbackField);
        var sMs = itemUpdatedMs(existing, fallbackField);
        if (cMs >= sMs) {
          byId.set(id, cItem);
        }
      }
    }

    var merged = [];
    byId.forEach(function (item, id) {
      var marker = markerMap.get(scope + '::' + id);
      var itemMs = itemUpdatedMs(item, fallbackField);
      // Deletions win ONLY if strictly newer than the item's latest update
      if (marker && marker.deletedAtMs > itemMs) {
        return;
      }
      merged.push(item);
    });

    return merged;
  }

  function dedupeSlotsBySignature(slots, fallbackField) {
    var bySig = new Map();
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      var sig = slotSignature(s);
      if (!sig) continue;
      var prev = bySig.get(sig);
      if (!prev) {
        bySig.set(sig, s);
      } else if (itemUpdatedMs(s, fallbackField) >= itemUpdatedMs(prev, fallbackField)) {
        bySig.set(sig, s);
      }
    }
    return Array.from(bySig.values());
  }

  /**
   * Merges serverState and clientState item by item using updatedAt timestamps and deletion markers.
   * Never truncates over-limit collections; instead reports `overLimit` so caller can refuse (400).
   */
  function mergeScratchpadStates(serverState, clientState, opts) {
    var srv = serverState || {};
    var cli = clientState || {};
    var nowMs = (opts && opts.nowMs) || Date.now();

    var markerMerge = mergeMarkers(srv.deletedMarkers, cli.deletedMarkers, nowMs);
    var markerMap = markerMerge.map;

    var notes = mergeCollectionById(srv.notes, cli.notes, markerMap, 'notes', 'createdAt');
    notes.sort(function (a, b) {
      return toMs(a.createdAt) - toMs(b.createdAt);
    });

    var savedSlots = mergeCollectionById(srv.savedSlots, cli.savedSlots, markerMap, 'savedSlots', 'savedAt');
    savedSlots = dedupeSlotsBySignature(savedSlots, 'savedAt');
    savedSlots.sort(function (a, b) {
      return itemUpdatedMs(b, 'savedAt') - itemUpdatedMs(a, 'savedAt');
    });

    var clipboardHistory = mergeCollectionById(srv.clipboardHistory, cli.clipboardHistory, markerMap, 'clipboardHistory', 'copiedAt');
    clipboardHistory = dedupeSlotsBySignature(clipboardHistory, 'copiedAt');
    clipboardHistory.sort(function (a, b) {
      return itemUpdatedMs(b, 'copiedAt') - itemUpdatedMs(a, 'copiedAt');
    });

    // Ensure activeNoteId points to an open note when one exists
    var openNotes = notes.filter(function (n) { return n.isOpen !== false; });
    var activeNoteId = '';
    if (cli.activeNoteId && openNotes.some(function (n) { return n.id === cli.activeNoteId; })) {
      activeNoteId = cli.activeNoteId;
    } else if (srv.activeNoteId && openNotes.some(function (n) { return n.id === srv.activeNoteId; })) {
      activeNoteId = srv.activeNoteId;
    } else if (openNotes.length) {
      activeNoteId = openNotes[0].id;
    } else if (notes.length) {
      activeNoteId = notes[0].id;
    }

    var counts = {
      notes: notes.length,
      savedSlots: savedSlots.length,
      clipboardHistory: clipboardHistory.length
    };

    var ignoreNotesCap = Boolean(opts && opts.ignoreNotesCap);
    var ignoreSavedSlotsCap = Boolean(opts && opts.ignoreSavedSlotsCap);
    var ignoreClipboardCap = Boolean(opts && opts.ignoreClipboardCap);

    var overLimit = [];
    if (!ignoreNotesCap && counts.notes > CAPS.notes) {
      overLimit.push({ scope: 'notes', count: counts.notes, limit: CAPS.notes });
    }
    if (!ignoreSavedSlotsCap && counts.savedSlots > CAPS.savedSlots) {
      overLimit.push({ scope: 'savedSlots', count: counts.savedSlots, limit: CAPS.savedSlots });
    }
    if (!ignoreClipboardCap && counts.clipboardHistory > CAPS.clipboardHistory) {
      overLimit.push({ scope: 'clipboardHistory', count: counts.clipboardHistory, limit: CAPS.clipboardHistory });
    }

    return {
      ok: overLimit.length === 0,
      overLimit: overLimit,
      counts: counts,
      state: {
        notes: notes,
        savedSlots: savedSlots,
        clipboardHistory: clipboardHistory,
        deletedMarkers: markerMerge.list,
        activeNoteId: activeNoteId
      }
    };
  }

  return {
    CAPS: CAPS,
    slotSignature: slotSignature,
    mergeScratchpadStates: mergeScratchpadStates
  };
}));
