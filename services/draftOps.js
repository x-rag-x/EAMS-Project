/**
 * services/draftOps.js
 * Cell-Level Operation Engine, 30-Minute IST Version Bucketing, 20-Day TTL, and Reversible Restore.
 * Invariants:
 * - Append-only operation log (DraftOp) with monotonic sequencing.
 * - Idempotency through unique clientOpId.
 * - Per-cell optimistic locking via baseRev on DraftClass.slotRevs.
 * - 30-minute IST clock-window version grouping based on server receivedAt.
 * - 20-day retention TTL on auto versions unless permanently saved (pinned: true, expiresAt: null).
 * - Invariant Z10: Closing job or new bucket arrival closes prior open version with pre-edit snapshot.
 * - Restores append forward operations (type: 'restore') so all restores are completely undoable.
 */

'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../models');
const TTBlocks = require('../utils/spanBlocks');
const { todayIST } = require('../utils/institutionTime');
const { targetOf } = require('./terms/target');

const DEFAULT_BUCKET_MINUTES = 30;
const VERSION_TTL_DAYS = 20;
const VERSION_TTL_MS = VERSION_TTL_DAYS * 24 * 60 * 60 * 1000;

const isMethodStubbed = (model, method) => Boolean(
  model && typeof model[method] === 'function' && (
    mongoose.Model ? model[method] !== mongoose.Model[method] : Object.prototype.hasOwnProperty.call(model, method)
  )
);

const isRoomStoreQueryable = () => {
  if (!M.Room || typeof M.Room.findById !== 'function') return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return isMethodStubbed(M.Room, 'findById');
};

const canUseBatchMethod = (model, batchMethod, singleMethod) => Boolean(
  model && typeof model[batchMethod] === 'function' && (
    isMethodStubbed(model, batchMethod) ||
    (mongoose.connection && mongoose.connection.readyState === 1 && !isMethodStubbed(model, singleMethod))
  )
);

/**
 * Normalizes a slot key into canonical "Day_Period" format (e.g. "Monday_1")
 */
function normalizeSlotKey(day, period) {
  if (!day || period === undefined || period === null) return '';
  const d = String(day).trim();
  const capDay = d.charAt(0).toUpperCase() + d.slice(1).toLowerCase();
  return `${capDay}_${period}`;
}

/** A class outside the workspace of a coming semester has no draft there, and its live timetable must not become one. */
async function refuseUndrafted(workspaceId) {
  if (await targetOf(workspaceId)) {
    throw Object.assign(new Error('This class is not in the workspace of the new semester. Open the workspace again after its dates are entered.'), { statusCode: 409, code: 'TERM_NOT_PLANNED' });
  }
}

const isStoreQueryable = (model, methods = ['findOne']) => {
  if (!model) return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) return true;
  return methods.some(m => isMethodStubbed(model, m));
};

function getCallerActorIds(actor = {}) {
  return [...new Set([actor._id, actor.teacherId, actor.roleId, actor.id].filter(Boolean).map(String))];
}

function isVersionEditableByCaller(version, actor = {}) {
  if (!version) return false;
  const callerIds = new Set(getCallerActorIds(actor));
  if (!callerIds.size) return false;
  if (version.ownerUserId) {
    return callerIds.has(String(version.ownerUserId));
  }
  const authors = Array.isArray(version.authors) ? version.authors : [];
  const authorIds = authors.map(a => String(a && (a.userId || a) || '')).filter(Boolean);
  if (!authorIds.length) return false;
  return authorIds.every(id => callerIds.has(id));
}

function getVersionExpiresAt(baseDate = new Date()) {
  return new Date(baseDate.getTime() + VERSION_TTL_MS);
}

/**
 * Calculates IST bucket metadata for a given Date (default 30 minutes)
 * IST is UTC + 5:30 (330 minutes)
 */
function getIstBucket(date = new Date(), bucketMinutes = DEFAULT_BUCKET_MINUTES) {
  const ms = date.getTime();
  const istOffsetMs = (5 * 60 + 30) * 60 * 1000;
  const istTimeMs = ms + istOffsetMs;
  const istDate = new Date(istTimeMs);

  const year = istDate.getUTCFullYear();
  const month = String(istDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(istDate.getUTCDate()).padStart(2, '0');
  const hour = istDate.getUTCHours();
  const minute = istDate.getUTCMinutes();

  const bucketStartMin = Math.floor(minute / bucketMinutes) * bucketMinutes;

  const startHourStr = String(hour).padStart(2, '0');
  const startMinStr = String(bucketStartMin).padStart(2, '0');
  const bucketKey = `${year}-${month}-${day}T${startHourStr}:${startMinStr}`;

  // Calculate UTC start and end bounds
  const istBucketStart = new Date(Date.UTC(year, istDate.getUTCMonth(), istDate.getUTCDate(), hour, bucketStartMin, 0, 0));
  const startedAt = new Date(istBucketStart.getTime() - istOffsetMs);
  const endedAt = new Date(startedAt.getTime() + bucketMinutes * 60 * 1000);

  return { bucketKey, startedAt, endedAt };
}

/**
 * Formats user-friendly label for version (e.g. "4:15 PM version", "Yesterday · 4:15 PM")
 */
function formatVersionLabel(startedAt) {
  const d = new Date(startedAt);
  const timeStr = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

  const day = todayIST(d);
  const isToday = day === todayIST();
  const isYesterday = day === todayIST(new Date(Date.now() - 24 * 60 * 60 * 1000));

  if (isToday) return `${timeStr} version`;
  if (isYesterday) return `Yesterday · ${timeStr}`;
  const dateStr = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  return `${dateStr} · ${timeStr}`;
}

/**
 * Applies a batch of cell operations to a draft
 * @param {Object} draftRef { draftId, workspaceId }
 * @param {Array} ops Array of operations: [{ clientOpId, classId, slotKey, baseRev, type, before?, after, editedAt }]
 * @param {Object} actor { _id, name, deviceId, offline }
 * @returns {Promise<Object>} { ok: true, seq, results: [{ clientOpId, status, rev, seq, error? }] }
 */
async function applyDraftOps(draftRef, ops, actor = {}) {
  const draftId = draftRef.draftId;
  const workspaceId = draftRef.workspaceId;

  if (!Array.isArray(ops) || !ops.length) {
    return { ok: true, results: [] };
  }

  // Cap at 50 ops per batch
  const batch = ops.slice(0, 50);
  const results = [];
  const serverReceivedAt = new Date();

  // Find or determine workspace settings (e.g. versionBucketMinutes, default 30)
  let bucketMinutes = DEFAULT_BUCKET_MINUTES;
  if (workspaceId && M.TimetableWorkspace) {
    const ws = await M.TimetableWorkspace.findById(workspaceId).select('versionBucketMinutes seq').lean();
    if (ws && ws.versionBucketMinutes) {
      bucketMinutes = ws.versionBucketMinutes;
    }
  }

  const { bucketKey, startedAt, endedAt } = getIstBucket(serverReceivedAt, bucketMinutes);

  // Group operations by classId for batch loading
  const classIds = [...new Set(batch.map(op => op && op.classId ? String(op.classId) : '').filter(Boolean))];
  const draftClasses = classIds.length
    ? await M.WorkspaceClassDraft.find({
        workspaceId: workspaceId || draftId,
        classId: { $in: classIds }
      })
    : [];
  const classMap = new Map();
  draftClasses.forEach(dc => classMap.set(String(dc.classId), dc));

  // Determine current max seq
  const latestOp = await M.DraftOp.findOne({ draftId }).sort({ seq: -1 }).select('seq').lean();
  let currentSeq = latestOp ? latestOp.seq : 0;

  // Check for currently open DraftVersion for this editor (Invariant Z10)
  const openVerQuery = { draftId, status: 'open' };
  if (actor && actor._id) {
    openVerQuery.ownerUserId = actor._id;
  }
  let currentVersion = await M.DraftVersion.findOne(openVerQuery);
  const versionOwnerMismatch = Boolean(
    currentVersion && actor && actor._id && currentVersion.ownerUserId &&
    String(currentVersion.ownerUserId) !== String(actor._id)
  );
  if (currentVersion && (currentVersion.bucketKey !== bucketKey || versionOwnerMismatch)) {
    // Invariant Z10: Close previous bucket when edit in a later bucket arrives, capturing endSnapshot
    currentVersion.status = 'closed';
    await currentVersion.save();
    currentVersion = null;
  }

  const hasAutogenOp = batch.some(o => o && String(o.type || '').startsWith('autogen'));
  const defaultExpiresAt = getVersionExpiresAt(serverReceivedAt);

  if (!currentVersion) {
    // Only an open version takes new actions. A closed one, in particular a named version made by a
    // Save/Force Save, is a snapshot and never changes afterwards: the next edit starts a new one.
    currentVersion = new M.DraftVersion({
      draftId,
      workspaceId,
      ownerUserId: actor._id || null,
      bucketKey,
      startedAt,
      endedAt,
      firstSeq: currentSeq + 1,
      lastSeq: currentSeq + 1,
      opCount: 0,
      status: 'open',
      authors: [{ userId: actor._id, name: actor.name || 'Coordinator' }],
      classIds: [],
      stats: { added: 0, changed: 0, removed: 0, moved: 0, comments: 0, autogen: 0 },
      endSnapshot: {},
      expiresAt: defaultExpiresAt,
      label: formatVersionLabel(startedAt),
      source: hasAutogenOp ? 'autogen' : 'auto'
    });
  } else {
    if (!currentVersion.ownerUserId && actor._id) {
      currentVersion.ownerUserId = actor._id;
    }
    if (!currentVersion.pinned && !currentVersion.expiresAt) {
      currentVersion.expiresAt = defaultExpiresAt;
    }
    currentVersion.stats = currentVersion.stats || {};
    for (const k of ['added', 'changed', 'removed', 'moved', 'comments', 'autogen']) {
      if (typeof currentVersion.stats[k] !== 'number') currentVersion.stats[k] = 0;
    }
  }

  // Pre-fetch idempotency records and referenced rooms in batch when running on real MongoDB (avoids N+1 Atlas roundtrips)
  const batchClientOpIds = [...new Set(batch.map(o => o && o.clientOpId).filter(Boolean))];
  const existingOpMap = new Map();
  const canBatchFindOps = canUseBatchMethod(M.DraftOp, 'find', 'findOne');
  if (canBatchFindOps && batchClientOpIds.length) {
    const existingQ = M.DraftOp.find({ draftId, clientOpId: { $in: batchClientOpIds } });
    const existingRows = await (typeof existingQ?.select === 'function'
      ? existingQ.select('clientOpId seq').lean()
      : (typeof existingQ?.lean === 'function' ? existingQ.lean() : existingQ));
    for (const row of existingRows || []) {
      if (row && row.clientOpId) existingOpMap.set(String(row.clientOpId), row);
    }
  }

  const roomCache = new Map();
  if (isRoomStoreQueryable() && canUseBatchMethod(M.Room, 'find', 'findById')) {
    const neededRoomIds = [...new Set(
      batch
        .filter(o => o && (o.type === 'slot.set') && o.after && o.after.roomId)
        .map(o => String(o.after.roomId))
    )];
    if (neededRoomIds.length) {
      const rq = M.Room.find({ _id: { $in: neededRoomIds } });
      const foundRooms = await (typeof rq?.select === 'function'
        ? rq.select('_id').lean()
        : (typeof rq?.lean === 'function' ? rq.lean() : rq));
      const foundSet = new Set((foundRooms || []).map(r => String(r._id)));
      for (const rid of neededRoomIds) {
        roomCache.set(rid, foundSet.has(rid));
      }
    }
  }

  const newClassIds = [];
  const dirtyClassMap = new Map();
  const draftOpsToInsert = [];

  for (const op of batch) {
    const { clientOpId, classId, slotKey, baseRev, type, after } = op;

    // Idempotency Check via clientOpId
    let existingOp = clientOpId ? existingOpMap.get(String(clientOpId)) : null;
    if (!existingOp && !canBatchFindOps && clientOpId && typeof M.DraftOp.findOne === 'function') {
      const fq = M.DraftOp.findOne({ draftId, clientOpId });
      existingOp = await (typeof fq?.lean === 'function' ? fq.lean() : fq);
      if (existingOp) existingOpMap.set(String(clientOpId), existingOp);
    }
    if (existingOp) {
      results.push({
        clientOpId,
        status: 'duplicate',
        seq: existingOp.seq,
        rev: baseRev
      });
      continue;
    }

    // Resolve DraftClass
    let draftClass = classMap.get(String(classId));
    if (!draftClass) {
      // First action on a class: fork its draft from Production (task 1.3). Starting from an empty
      // grid would drop every period the class already has, and the Development view shows
      // Production until a draft exists.
      await refuseUndrafted(workspaceId || draftId);
      const sec = await M.SectionTimetable.findOne({ classId }).select('className headTrackId headSeq slots').lean();
      const cls = sec && sec.className ? null : await M.Class.findById(classId).select('name').lean();
      draftClass = new M.WorkspaceClassDraft({
        workspaceId: workspaceId || draftId,
        classId,
        className: (sec && sec.className) || (cls && cls.name) || '',
        grid: sec ? TTBlocks.blocksOf(sec.slots || {}) : [],
        baseTrackId: (sec && sec.headTrackId) || null,
        baseSeq: (sec && sec.headSeq) || 0,
        slotRevs: {},
        revision: 1,
        seq: 0,
        state: 'editing'
      });
      classMap.set(String(classId), draftClass);
      newClassIds.push(classId);
    }

    if (draftClass && draftClass.state === 'submitted') {
      throw Object.assign(new Error('Draft is locked after submit for HoD approval (Rule SCR-6)'), { statusCode: 409, code: 'SCR-6' });
    }

    draftClass.slotRevs = draftClass.slotRevs || {};
    const rawRev = draftClass.slotRevs[slotKey];
    const currentRev = (rawRev !== undefined && rawRev !== null && Number.isFinite(Number(rawRev))) ? Number(rawRev) : 1;

    // Per-Cell Concurrency Control (baseRev validation, bypassed on force push)
    if (!op.force && baseRev !== undefined && baseRev !== null && Number(baseRev) !== currentRev) {
      const [cDay, cPeriod] = String(slotKey).split('_');
      const currentSlot = TTBlocks.blockAt(TTBlocks.blocksOf(draftClass.grid || []), cDay, cPeriod) || null;
      results.push({
        clientOpId,
        status: 'conflict',
        currentRev,
        currentSlot,
        error: `Revision mismatch on slot ${slotKey}: server is at revision ${currentRev}, proposed was ${baseRev}`
      });
      continue;
    }

    // Apply Slot Delta on whole blocks: the slot key may name any period of a lab or double.
    let grid = TTBlocks.blocksOf(draftClass.grid || []);
    const [keyDay, keyPeriod] = String(slotKey).split('_');
    const existingBlock = TTBlocks.blockAt(grid, keyDay, keyPeriod);
    const beforeSlot = existingBlock ? { ...existingBlock } : null;

    let replacedBlocks = [];
    const opTypeStr = String(type || 'slot.set');
    const isCommentOp = opTypeStr === 'slot.comment' || opTypeStr === 'comment.add' || opTypeStr === 'comment.resolve' || op.meta?.kind === 'comment';
    const isMoveOp = opTypeStr === 'slot.move' || opTypeStr === 'slot.swap' || op.meta?.movement === 'move' || op.meta?.movement === 'swap';
    const isAutogenOp = opTypeStr.startsWith('autogen') || op.meta?.source === 'autogen';

    if (opTypeStr === 'autogen' && op.decision === 'rejected') {
      // HIS-6: Record rejected Autogen Improve move in draft action log without mutating grid
      currentVersion.stats.changed++;
      currentVersion.stats.autogen = (currentVersion.stats.autogen || 0) + 1;
    } else if (opTypeStr === 'slot.clear') {
      if (existingBlock) {
        grid = TTBlocks.removeAt(grid, keyDay, keyPeriod).blocks;
        if (isMoveOp) {
          currentVersion.stats.moved = (currentVersion.stats.moved || 0) + 1;
        } else {
          currentVersion.stats.removed++;
        }
      }
    } else if (
      opTypeStr === 'slot.set' || opTypeStr === 'slot.move' || opTypeStr === 'slot.swap' ||
      opTypeStr === 'slot.span' || opTypeStr === 'slot.pin' || opTypeStr === 'slot.comment' ||
      opTypeStr === 'restore' || opTypeStr === 'merge' || opTypeStr === 'autogen' || opTypeStr === 'autogen.apply'
    ) {
      if ((opTypeStr === 'autogen' || opTypeStr === 'slot.move' || opTypeStr === 'slot.swap') && op.fromSlotKey) {
        const [fDay, fPeriod] = String(op.fromSlotKey).split('_');
        grid = TTBlocks.removeAt(grid, fDay, fPeriod).blocks;
        if (op.swapPartnerAfter) {
          const swapped = TTBlocks.place(grid, { ...op.swapPartnerAfter, day: fDay, period: Number(fPeriod) });
          grid = swapped.blocks;
        }
      }
      if (after) {
        const roomUnchanged = existingBlock
          && String(existingBlock.room || '') === String(after.room || '')
          && String(existingBlock.roomId || '') === String(after.roomId || '');
        if ((opTypeStr === 'slot.set' || opTypeStr === 'slot.move') && after.roomId && !roomUnchanged && isRoomStoreQueryable()) {
          const ridStr = String(after.roomId);
          let exists = roomCache.get(ridStr);
          if (exists === undefined) {
            const roomQ = M.Room.findById(after.roomId);
            const roomDoc = typeof roomQ?.lean === 'function' ? await roomQ.lean() : await roomQ;
            exists = Boolean(roomDoc);
            roomCache.set(ridStr, exists);
          }
          if (!exists) {
            throw Object.assign(new Error(`Room ID '${after.roomId}' does not exist in the campus facility registry.`), { code: 'ROOM_NOT_REGISTERED', statusCode: 400 });
          }
        }
        const placed = TTBlocks.place(grid, {
          ...after,
          day: after.day || keyDay,
          period: after.period !== undefined && after.period !== null ? after.period : keyPeriod
        });
        grid = placed.blocks;
        replacedBlocks = placed.replaced.map(b => ({ ...b }));
        if (isMoveOp) {
          currentVersion.stats.moved = (currentVersion.stats.moved || 0) + 1;
        } else if (isCommentOp) {
          currentVersion.stats.comments = (currentVersion.stats.comments || 0) + 1;
        } else if (existingBlock || placed.replaced.length) {
          currentVersion.stats.changed++;
        } else {
          currentVersion.stats.added++;
        }
        if (isAutogenOp) {
          currentVersion.stats.autogen = (currentVersion.stats.autogen || 0) + 1;
        }
      }
    }

    draftClass.grid = grid;
    const nextRev = currentRev + 1;
    draftClass.slotRevs[slotKey] = nextRev;
    draftClass.markModified('slotRevs');
    draftClass.markModified('grid');
    draftClass.revision = (draftClass.revision || 1) + 1;

    currentSeq++;
    draftClass.seq = currentSeq;
    dirtyClassMap.set(String(classId), draftClass);

    const opDoc = {
      draftId,
      workspaceId,
      classId,
      seq: currentSeq,
      slotKey,
      type: type || 'slot.set',
      actionLabel: op.actionLabel ? String(op.actionLabel).slice(0, 200) : '',
      meta: op.meta || null,
      before: beforeSlot,
      after: after || null,
      userId: actor._id,
      userName: actor.name || '',
      deviceId: actor.deviceId || '',
      clientOpId,
      editedAt: op.editedAt ? new Date(op.editedAt) : serverReceivedAt,
      receivedAt: serverReceivedAt,
      groupId: op.groupId || null,
      kind: op.kind || 'edit',
      revertsGroup: op.revertsGroup || null,
      replaced: replacedBlocks,
      offline: Boolean(actor.offline || op.offline),
      expiresAt: currentVersion.pinned ? null : (currentVersion.expiresAt || defaultExpiresAt)
    };
    draftOpsToInsert.push(opDoc);
    if (clientOpId) {
      existingOpMap.set(String(clientOpId), { clientOpId, seq: currentSeq });
    }

    // Update Version Metadata
    currentVersion.lastSeq = currentSeq;
    currentVersion.opCount = (currentVersion.opCount || 0) + 1;
    if (!currentVersion.classIds.some(cid => String(cid) === String(classId))) {
      currentVersion.classIds.push(classId);
    }
    if (actor._id && !currentVersion.authors.some(a => String(a.userId) === String(actor._id))) {
      currentVersion.authors.push({ userId: actor._id, name: actor.name || '' });
    }
    currentVersion.endSnapshot = currentVersion.endSnapshot || {};
    currentVersion.endSnapshot[String(classId)] = grid;
    currentVersion.markModified('endSnapshot');
    currentVersion.markModified('stats');

    results.push({
      clientOpId,
      status: 'applied',
      rev: nextRev,
      seq: currentSeq
    });
  }

  for (const dc of dirtyClassMap.values()) {
    await dc.save();
  }

  if (draftOpsToInsert.length) {
    if (canUseBatchMethod(M.DraftOp, 'insertMany', 'create')) {
      await M.DraftOp.insertMany(draftOpsToInsert, { ordered: true });
    } else {
      for (const opDoc of draftOpsToInsert) {
        await M.DraftOp.create(opDoc);
      }
    }
  }

  if (dirtyClassMap.size > 0 || draftOpsToInsert.length > 0 || currentVersion.isNew) {
    await currentVersion.save();
  }

  // Update Workspace lastActivityAt & seq
  if (workspaceId && M.TimetableWorkspace) {
    const wsUpdate = { $set: { seq: currentSeq, lastActivityAt: serverReceivedAt } };
    if (newClassIds.length) wsUpdate.$addToSet = { classIds: { $each: newClassIds } };
    await M.TimetableWorkspace.updateOne({ _id: workspaceId }, wsUpdate);
  }

  return {
    ok: true,
    seq: currentSeq,
    results
  };
}

/**
 * Returns dictionary-encoded full snapshot for a draft
 */
async function getDraftSnapshot(draftId, workspaceId) {
  const draftClasses = await M.WorkspaceClassDraft.find({
    workspaceId: workspaceId || draftId
  }).lean();

  const classes = {};
  const slotRevs = {};

  for (const dc of draftClasses) {
    classes[String(dc.classId)] = TTBlocks.blocksOf(dc.grid || []);
    slotRevs[String(dc.classId)] = dc.slotRevs || {};
  }

  const latestOp = await M.DraftOp.findOne({ draftId }).sort({ seq: -1 }).select('seq').lean();

  return {
    ok: true,
    draftId,
    workspaceId,
    seq: latestOp ? latestOp.seq : 0,
    classes,
    slotRevs
  };
}

/**
 * Encodes snapshot classes into dictionary-compressed representation
 */
function encodeDictionarySnapshot(snapshot) {
  const teacherMap = new Map();
  const subjectMap = new Map();
  const roomMap = new Map();

  const teachers = [];
  const subjects = [];
  const rooms = [];

  function getIdx(val, list, map) {
    if (!val) return -1;
    const key = String(val).trim();
    if (!key) return -1;
    if (map.has(key)) return map.get(key);
    const idx = list.length;
    list.push(key);
    map.set(key, idx);
    return idx;
  }

  const encodedClasses = [];
  const classesObj = snapshot.classes || {};

  for (const [classId, grid] of Object.entries(classesObj)) {
    const slots = {};
    if (Array.isArray(grid)) {
      for (const slot of grid) {
        if (!slot) continue;
        const key = `${slot.day || 'Monday'}_${slot.period || 1}`;
        const tIdx = getIdx(slot.teacher || slot.teacherName, teachers, teacherMap);
        const sIdx = getIdx(slot.subject || slot.subjectName, subjects, subjectMap);
        const rIdx = getIdx(slot.room || slot.hallNo, rooms, roomMap);
        const span = Number(slot.span || 1);
        const isLab = Boolean(slot.isLab || slot.type === 'Lab');
        slots[key] = [tIdx, sIdx, rIdx, span, isLab ? 1 : 0];
      }
    }
    encodedClasses.push({ classId, slots });
  }

  return {
    ok: true,
    format: 'dict',
    seq: snapshot.seq,
    draftId: snapshot.draftId,
    workspaceId: snapshot.workspaceId,
    dict: {
      teachers,
      subjects,
      rooms
    },
    classes: encodedClasses
  };
}

/**
 * Decodes dictionary-compressed representation back to standard snapshot
 */
function decodeDictionarySnapshot(dictSnapshot) {
  if (!dictSnapshot || dictSnapshot.format !== 'dict') return dictSnapshot;
  const { teachers, subjects, rooms } = dictSnapshot.dict || {};
  const classes = {};

  for (const c of dictSnapshot.classes || []) {
    const grid = [];
    for (const [key, tuple] of Object.entries(c.slots || {})) {
      const parts = key.split('_');
      const day = parts[0] || 'Monday';
      const period = parseInt(parts[1], 10) || 1;
      const [tIdx, sIdx, rIdx, span, isLabNum] = tuple;
      grid.push({
        day,
        period,
        span: span || 1,
        isLab: Boolean(isLabNum),
        teacher: (tIdx >= 0 && teachers) ? teachers[tIdx] : '',
        subject: (sIdx >= 0 && subjects) ? subjects[sIdx] : '',
        room: (rIdx >= 0 && rooms) ? rooms[rIdx] : ''
      });
    }
    classes[c.classId] = grid;
  }

  return {
    ok: true,
    seq: dictSnapshot.seq,
    draftId: dictSnapshot.draftId,
    workspaceId: dictSnapshot.workspaceId,
    classes
  };
}

/**
 * Returns delta changes since specified seq
 */
async function getDraftChanges(draftId, sinceSeq = 0) {
  const ops = await M.DraftOp.find({
    draftId,
    seq: { $gt: Number(sinceSeq) || 0 }
  })
    .sort({ seq: 1 })
    .lean();

  return {
    ok: true,
    draftId,
    sinceSeq: Number(sinceSeq) || 0,
    count: ops.length,
    ops
  };
}

/**
 * Reversible Restore of Draft, Class, or Slot (Section 9.3)
 * Calculates the delta from the selected version and appends forward DraftOp operations.
 */
async function restoreDraftVersion(draftRef, versionId, options = {}, actor = {}) {
  const { draftId, workspaceId } = draftRef;
  const { scope = 'draft', classId = null, slotKey = null } = options;

  const version = await M.DraftVersion.findById(versionId).lean();
  if (!version) {
    throw new Error('Version snapshot not found');
  }

  const targetSnapshot = version.endSnapshot || {};
  const forwardOps = [];

  if (scope === 'slot' && classId && slotKey) {
    const classGrid = TTBlocks.blocksOf(targetSnapshot[String(classId)] || []);
    const [rDay, rPeriod] = String(slotKey).split('_');
    const targetSlot = TTBlocks.blockAt(classGrid, rDay, rPeriod) || null;
    forwardOps.push({
      clientOpId: `rst_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      classId,
      slotKey,
      type: targetSlot ? 'restore' : 'slot.clear',
      after: targetSlot,
      editedAt: new Date()
    });
  } else if (scope === 'class' && classId) {
    const targetGrid = targetSnapshot[String(classId)] || [];
    const currentClassDraft = await M.WorkspaceClassDraft.findOne({
      workspaceId: workspaceId || draftId,
      classId
    }).lean();
    const currentGrid = currentClassDraft?.grid || [];

    // Find slots to set or clear
    const targetSlotMap = new Map();
    TTBlocks.blocksOf(targetGrid).forEach(s => targetSlotMap.set(normalizeSlotKey(s.day, s.period), s));

    const currentSlotMap = new Map();
    TTBlocks.blocksOf(currentGrid).forEach(s => currentSlotMap.set(normalizeSlotKey(s.day, s.period), s));

    // Slots present in target
    for (const [sk, targetSlot] of targetSlotMap.entries()) {
      forwardOps.push({
        clientOpId: `rst_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        classId,
        slotKey: sk,
        type: 'restore',
        after: targetSlot,
        editedAt: new Date()
      });
    }

    // Slots cleared in target
    for (const sk of currentSlotMap.keys()) {
      if (!targetSlotMap.has(sk)) {
        forwardOps.push({
          clientOpId: `rst_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
          classId,
          slotKey: sk,
          type: 'slot.clear',
          after: null,
          editedAt: new Date()
        });
      }
    }
  } else {
    // Whole draft scope
    for (const [cId, targetGrid] of Object.entries(targetSnapshot)) {
      const currentClassDraft = await M.WorkspaceClassDraft.findOne({
        workspaceId: workspaceId || draftId,
        classId: cId
      }).lean();
      const currentGrid = currentClassDraft?.grid || [];

      const targetSlotMap = new Map();
      TTBlocks.blocksOf(targetGrid).forEach(s => targetSlotMap.set(normalizeSlotKey(s.day, s.period), s));

      const currentSlotMap = new Map();
      TTBlocks.blocksOf(currentGrid).forEach(s => currentSlotMap.set(normalizeSlotKey(s.day, s.period), s));

      for (const [sk, targetSlot] of targetSlotMap.entries()) {
        forwardOps.push({
          clientOpId: `rst_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
          classId: cId,
          slotKey: sk,
          type: 'restore',
          after: targetSlot,
          editedAt: new Date()
        });
      }

      for (const sk of currentSlotMap.keys()) {
        if (!targetSlotMap.has(sk)) {
          forwardOps.push({
            clientOpId: `rst_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
            classId: cId,
            slotKey: sk,
            type: 'slot.clear',
            after: null,
            editedAt: new Date()
          });
        }
      }
    }
  }

  // Clears first, then restores: with block ops, clearing a period after a restored lab was placed
  // over it would remove the lab that was just restored.
  forwardOps.sort((a, b) => (a.type === 'slot.clear' ? 0 : 1) - (b.type === 'slot.clear' ? 0 : 1));

  // One restore is one step for undo (task 1.4): all its actions share a groupId.
  const restoreGroupId = `restore-${require('crypto').randomUUID()}`;
  forwardOps.forEach(o => { o.groupId = restoreGroupId; });

  // Execute restore forward operations. The engine applies at most 50 actions per call, so a
  // restore of a full week (54 periods and more) goes in several calls (task 1.5).
  let result = { seq: 0 };
  for (let i = 0; i < forwardOps.length; i += 50) {
    result = await applyDraftOps(draftRef, forwardOps.slice(i, i + 50), {
      _id: actor._id,
      name: actor.name || 'System Restore'
    });
  }

  return {
    ok: true,
    restoredVersionId: versionId,
    operationsApplied: forwardOps.length,
    seq: result.seq
  };
}

/**
 * Reverses a single operation by appending its inverse operation (Section 9.3)
 */
async function undoDraftOp(draftRef, targetSeq, actor = {}) {
  const { draftId, workspaceId } = draftRef;
  const op = await M.DraftOp.findOne({ draftId, seq: Number(targetSeq) }).lean();
  if (!op) {
    throw new Error(`Operation with seq ${targetSeq} not found`);
  }

  const inverseOp = {
    clientOpId: `undo_${op.seq}_${Date.now()}`,
    classId: op.classId,
    slotKey: op.slotKey,
    type: op.before ? 'slot.set' : 'slot.clear',
    after: op.before || null,
    editedAt: new Date()
  };

  const result = await applyDraftOps(draftRef, [inverseOp], actor);
  return {
    ok: true,
    undoneSeq: op.seq,
    newSeq: result.seq
  };
}

/**
 * Records non-grid or external-mutation history events (comments, autogen runs/options/clash fixes,
 * PATCH /slots, PUT /grid) into DraftOp + the active 30-minute DraftVersion bucket.
 * Safely skips when DraftOp/DraftVersion are unstubbed in isolated unit tests.
 */
async function recordHistoryEvents(draftRef = {}, events = [], actor = {}) {
  const workspaceId = draftRef.workspaceId || draftRef.draftId || null;
  const draftId = draftRef.draftId || workspaceId;
  if (!draftId || !Array.isArray(events) || !events.length) return { ok: true, recorded: 0 };
  if (!isStoreQueryable(M.DraftOp, ['create']) && !isStoreQueryable(M.DraftOp, ['insertMany'])) {
    return { ok: true, skipped: true, recorded: 0 };
  }
  if (!isStoreQueryable(M.DraftVersion, ['findOne'])) {
    return { ok: true, skipped: true, recorded: 0 };
  }

  const actorId = actor._id || actor.teacherId || actor.roleId || null;
  if (!actorId) return { ok: true, skipped: true, recorded: 0 };

  const serverReceivedAt = new Date();
  let bucketMinutes = DEFAULT_BUCKET_MINUTES;
  if (workspaceId && isStoreQueryable(M.TimetableWorkspace, ['findById'])) {
    try {
      const ws = await M.TimetableWorkspace.findById(workspaceId).select('versionBucketMinutes').lean();
      if (ws && ws.versionBucketMinutes) bucketMinutes = ws.versionBucketMinutes;
    } catch (_) {}
  }

  const { bucketKey, startedAt, endedAt } = getIstBucket(serverReceivedAt, bucketMinutes);
  const defaultExpiresAt = getVersionExpiresAt(serverReceivedAt);

  const latestOpQ = M.DraftOp.findOne({ draftId });
  const latestOp = latestOpQ && typeof latestOpQ.sort === 'function'
    ? await latestOpQ.sort({ seq: -1 }).select('seq').lean()
    : null;
  let currentSeq = latestOp ? Number(latestOp.seq || 0) : 0;

  let currentVersion = await M.DraftVersion.findOne({
    draftId,
    status: 'open',
    ownerUserId: actorId
  });
  if (currentVersion && currentVersion.bucketKey !== bucketKey) {
    currentVersion.status = 'closed';
    await currentVersion.save();
    currentVersion = null;
  }

  const firstType = String(events[0]?.type || '');
  const inferredSource = firstType.startsWith('autogen')
    ? 'autogen'
    : (firstType.startsWith('comment') ? 'comment' : (firstType === 'slot.move' || firstType === 'slot.swap' ? 'move' : 'auto'));

  if (!currentVersion) {
    currentVersion = new M.DraftVersion({
      draftId,
      workspaceId,
      ownerUserId: actorId,
      bucketKey,
      startedAt,
      endedAt,
      firstSeq: currentSeq + 1,
      lastSeq: currentSeq + 1,
      opCount: 0,
      status: 'open',
      authors: [{ userId: actorId, name: actor.name || 'Coordinator' }],
      classIds: [],
      stats: { added: 0, changed: 0, removed: 0, moved: 0, comments: 0, autogen: 0 },
      endSnapshot: {},
      expiresAt: defaultExpiresAt,
      label: formatVersionLabel(startedAt),
      source: inferredSource
    });
  } else {
    currentVersion.stats = currentVersion.stats || {};
    for (const k of ['added', 'changed', 'removed', 'moved', 'comments', 'autogen']) {
      if (typeof currentVersion.stats[k] !== 'number') currentVersion.stats[k] = 0;
    }
  }

  const touchedClassIds = [...new Set(events.map(e => e && e.classId ? String(e.classId) : '').filter(Boolean))];
  if (touchedClassIds.length && isStoreQueryable(M.WorkspaceClassDraft, ['find'])) {
    try {
      const classDrafts = await M.WorkspaceClassDraft.find({
        workspaceId: workspaceId || draftId,
        classId: { $in: touchedClassIds }
      }).lean();
      currentVersion.endSnapshot = currentVersion.endSnapshot || {};
      for (const cd of classDrafts || []) {
        currentVersion.endSnapshot[String(cd.classId)] = TTBlocks.blocksOf(cd.grid || []);
      }
      currentVersion.markModified('endSnapshot');
    } catch (_) {}
  }

  const opsToInsert = [];
  for (const ev of events) {
    if (!ev) continue;
    currentSeq++;
    const opType = String(ev.type || 'slot.set');
    const cid = ev.classId || null;
    if (cid && !currentVersion.classIds.some(x => String(x) === String(cid))) {
      currentVersion.classIds.push(cid);
    }

    if (opType === 'comment.add' || opType === 'comment.resolve' || opType === 'slot.comment') {
      currentVersion.stats.comments = (currentVersion.stats.comments || 0) + 1;
    } else if (opType.startsWith('autogen')) {
      currentVersion.stats.autogen = (currentVersion.stats.autogen || 0) + 1;
      if (ev.deltaAdded) currentVersion.stats.added += Number(ev.deltaAdded) || 0;
      if (ev.deltaChanged) currentVersion.stats.changed += Number(ev.deltaChanged) || 0;
      if (ev.deltaRemoved) currentVersion.stats.removed += Number(ev.deltaRemoved) || 0;
    } else if (opType === 'slot.move' || opType === 'slot.swap') {
      currentVersion.stats.moved = (currentVersion.stats.moved || 0) + 1;
    } else if (opType === 'slot.clear') {
      currentVersion.stats.removed += 1;
    } else if (ev.before) {
      currentVersion.stats.changed += 1;
    } else {
      currentVersion.stats.added += 1;
    }

    currentVersion.lastSeq = currentSeq;
    currentVersion.opCount = (currentVersion.opCount || 0) + 1;
    if (!currentVersion.authors.some(a => String(a.userId) === String(actorId))) {
      currentVersion.authors.push({ userId: actorId, name: actor.name || '' });
    }

    opsToInsert.push({
      draftId,
      workspaceId,
      classId: cid,
      seq: currentSeq,
      slotKey: ev.slotKey ? String(ev.slotKey) : '',
      type: opType,
      actionLabel: ev.actionLabel ? String(ev.actionLabel).slice(0, 200) : '',
      meta: ev.meta || null,
      before: ev.before !== undefined ? ev.before : null,
      after: ev.after !== undefined ? ev.after : null,
      userId: actorId,
      userName: actor.name || '',
      deviceId: actor.deviceId || '',
      clientOpId: ev.clientOpId || `hist_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
      editedAt: ev.editedAt ? new Date(ev.editedAt) : serverReceivedAt,
      receivedAt: serverReceivedAt,
      groupId: ev.groupId || null,
      kind: 'edit',
      revertsGroup: null,
      replaced: [],
      offline: false,
      expiresAt: currentVersion.pinned ? null : (currentVersion.expiresAt || defaultExpiresAt)
    });
  }

  if (opsToInsert.length) {
    if (canUseBatchMethod(M.DraftOp, 'insertMany', 'create')) {
      await M.DraftOp.insertMany(opsToInsert, { ordered: true });
    } else {
      for (const doc of opsToInsert) {
        await M.DraftOp.create(doc);
      }
    }
    currentVersion.markModified('stats');
    await currentVersion.save();
  }

  return { ok: true, seq: currentSeq, recorded: opsToInsert.length };
}

/**
 * Permanently saves a DraftVersion (clears 20-day TTL so it never expires).
 */
async function saveDraftVersionPermanently(draftRef, versionId, actor = {}, options = {}) {
  const version = await M.DraftVersion.findById(versionId);
  if (!version) {
    throw Object.assign(new Error('Version not found'), { statusCode: 404 });
  }
  const wsMismatch = version.workspaceId && draftRef.workspaceId && String(version.workspaceId) !== String(draftRef.workspaceId);
  const draftMismatch = !version.workspaceId && version.draftId && draftRef.draftId && String(version.draftId) !== String(draftRef.draftId);
  if (wsMismatch || draftMismatch) {
    throw Object.assign(new Error('Version not found in this workspace'), { statusCode: 404 });
  }

  if (version.status === 'open' && Array.isArray(version.classIds) && version.classIds.length && isStoreQueryable(M.WorkspaceClassDraft, ['find'])) {
    try {
      const classDrafts = await M.WorkspaceClassDraft.find({
        workspaceId: version.workspaceId || version.draftId,
        classId: { $in: version.classIds }
      }).lean();
      version.endSnapshot = version.endSnapshot || {};
      for (const cd of classDrafts || []) {
        version.endSnapshot[String(cd.classId)] = TTBlocks.blocksOf(cd.grid || []);
      }
      version.markModified('endSnapshot');
    } catch (_) {}
  }

  const customLabel = String(options.name || options.label || '').trim();
  if (customLabel) version.label = customLabel.slice(0, 120);
  version.status = 'closed';
  version.pinned = true;
  version.expiresAt = null;
  version.savedAt = new Date();
  version.savedBy = actor._id || actor.teacherId || null;
  version.savedByName = actor.name || '';
  await version.save();

  if (isStoreQueryable(M.DraftOp, ['updateMany'])) {
    await M.DraftOp.updateMany(
      { draftId: version.draftId, seq: { $gte: version.firstSeq, $lte: version.lastSeq } },
      { $set: { expiresAt: null } }
    ).catch(() => {});
  }

  return version;
}

/**
 * Deletes a DraftVersion only if the caller authored/edited it.
 */
async function deleteDraftVersion(draftRef, versionId, actor = {}) {
  const version = await M.DraftVersion.findById(versionId);
  if (!version) {
    throw Object.assign(new Error('Version not found'), { statusCode: 404 });
  }
  const wsMismatch = version.workspaceId && draftRef.workspaceId && String(version.workspaceId) !== String(draftRef.workspaceId);
  const draftMismatch = !version.workspaceId && version.draftId && draftRef.draftId && String(version.draftId) !== String(draftRef.draftId);
  if (wsMismatch || draftMismatch) {
    throw Object.assign(new Error('Version not found in this workspace'), { statusCode: 404 });
  }
  if (!isVersionEditableByCaller(version, actor)) {
    throw Object.assign(new Error('Only the editor who created or edited this version can delete it.'), { statusCode: 403, code: 'VERSION_DELETE_FORBIDDEN' });
  }

  await M.DraftVersion.deleteOne({ _id: version._id });
  return { ok: true, deletedVersionId: String(version._id), label: version.label || '' };
}

module.exports = {
  DEFAULT_BUCKET_MINUTES,
  VERSION_TTL_DAYS,
  VERSION_TTL_MS,
  normalizeSlotKey,
  getIstBucket,
  formatVersionLabel,
  getCallerActorIds,
  isVersionEditableByCaller,
  getVersionExpiresAt,
  applyDraftOps,
  getDraftSnapshot,
  encodeDictionarySnapshot,
  decodeDictionarySnapshot,
  getDraftChanges,
  restoreDraftVersion,
  undoDraftOp,
  recordHistoryEvents,
  saveDraftVersionPermanently,
  deleteDraftVersion
};
