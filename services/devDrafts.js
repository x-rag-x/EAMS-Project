/**
 * services/devDrafts.js
 * Main Development drafts and workspace drafts of a class.
 *
 * - Every department has one default Development workspace (isDefault). It holds one main draft per
 *   class of the department and is what the Development toggle opens.
 * - Every other workspace holds its own drafts, seen only from inside that workspace.
 * - Every Development draft carries an id TR-DDTT-xxxx and starts empty.
 * - Publishing a workspace copies its drafts into the main drafts. A main draft that is not empty is
 *   either replaced, or set aside (kept under its own id) while a new main draft takes its place.
 * - The push to Production is a separate step from the main drafts (submit, HoD approval, go-live).
 *   Each class that goes live gets a Production id TR-PTT-xxxx (services/timetableDeploy.js).
 */

'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const TTBlocks = require('../utils/spanBlocks');
const { blocksIn, isEmptyDraft, isPristineDraft } = require('./pristineDraft');
const ttAccess = require('./ttAccess');
const { getNextTrackId, getNextTrackIds } = require('../utils/requestIds');
const { applyGridToDraft } = require('./draftApply');
const { targetOf, isComing, halfOf, labelOf, noteOf, COMING } = require('./terms/target');
const { normalizeYearRange } = require('../utils/yearFormat');

const WORKSPACE_PREFIX = 'TR-WKSP';
const DRAFT_PREFIX = 'TR-DDTT';
const PROD_PREFIX = 'TR-PTT';
const LOCKED_STATES = ['submitted', 'approved', 'committed'];
const SYNC_TTL_MS = 60 * 1000;
const _lastSync = new Map(); // deptId -> { at, wsId }
const _inFlightSync = new Map(); // deptId -> Promise<ws|null>

function isRealOrStubbedMethod(model, method) {
  return Boolean(
    model &&
    typeof model[method] === 'function' &&
    (Object.prototype.hasOwnProperty.call(model, method) || (mongoose.connection && mongoose.connection.readyState === 1))
  );
}

class DraftError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.publicMessage = message; // written here for the person, never an internal error text
    if (details) this.details = details;
  }
}

async function lean(q) {
  if (!q) return null;
  return typeof q.lean === 'function' ? q.lean() : q;
}

const isLockedDraft = draft => Boolean(draft && LOCKED_STATES.includes(draft.state));

async function nextWorkspaceId() {
  if (!ttAccess.isModelQueryable(M.Counter, 'findByIdAndUpdate')) return null;
  return getNextTrackId(WORKSPACE_PREFIX);
}

/** Upgrades legacy WS-YYYY-NNNNNN or missing workspace trackIds to TR-WKSP-XXXX. */
async function ensureWorkspaceTrackId(ws) {
  if (!ws || (ws.trackId && !/^WS-\d{4}-\d{6}$/i.test(ws.trackId))) return ws;
  if (!ttAccess.isModelQueryable(M.TimetableWorkspace, 'updateOne')) return ws;
  const newTrackId = await nextWorkspaceId();
  if (!newTrackId) return ws;
  const upd = await M.TimetableWorkspace.updateOne(
    { _id: ws._id, trackId: ws.trackId ?? null },
    { $set: { trackId: newTrackId } }
  );
  if (upd && upd.modifiedCount) return { ...ws, trackId: newTrackId };
  return ws;
}

async function nextDraftIds(count) {
  if (!count || !ttAccess.isModelQueryable(M.Counter, 'findByIdAndUpdate')) return new Array(count || 0).fill(null);
  return getNextTrackIds(DRAFT_PREFIX, count);
}

/**
 * Production id (TR-PTT-xxxx) of one class of a push that goes live; a repeated deploy of the same push
 * keeps the id it has. An id that cannot be issued never stops a go-live: the class then has none.
 */
async function productionIdFor(commitTrackId, classId) {
  try {
    if (ttAccess.isModelQueryable(M.TimetableCommitClass, 'findOne')) {
      const cc = await lean(M.TimetableCommitClass.findOne({ commitTrackId, classId }));
      if (cc && cc.prodTrackId) return cc.prodTrackId;
    }
    if (!ttAccess.isModelQueryable(M.Counter, 'findByIdAndUpdate')) return null;
    const [id] = await getNextTrackIds(PROD_PREFIX, 1);
    return id || null;
  } catch (err) {
    console.warn('[devDrafts] Production id not issued:', err.message);
    return null;
  }
}

/**
 * Creates the missing drafts of a workspace, empty. Existing drafts are never touched. In the workspace of a coming
 * semester a draft names its term, and the live timetable is not its base.
 * @returns {Promise<number>} how many were created
 */
async function createEmptyDrafts({ workspaceId, classes, actor = {}, target = null }) {
  if (!classes || !classes.length) return 0;
  const ids = classes.map(c => c._id);
  const [existing, heads] = await Promise.all([
    lean(M.WorkspaceClassDraft.find({ workspaceId, classId: { $in: ids } }).select('classId')),
    lean(M.SectionTimetable.find({ classId: { $in: ids } }).select('classId headTrackId headSeq'))
  ]);
  const have = new Set((existing || []).map(d => String(d.classId)));
  const headByClass = new Map((heads || []).map(h => [String(h.classId), h]));
  const missing = classes.filter(c => !have.has(String(c._id)));
  if (!missing.length) return 0;

  const trackIds = await nextDraftIds(missing.length);
  const docs = missing.map((cls, i) => {
    const head = target ? null : headByClass.get(String(cls._id));
    return {
      workspaceId,
      classId: cls._id,
      className: cls.name || '',
      ...(trackIds[i] ? { trackId: trackIds[i] } : {}),
      startedEmpty: true,
      termId: target ? target.termOf(cls).trackId : null,
      grid: [],
      baseTrackId: (head && head.headTrackId) || null,
      baseSeq: (head && head.headSeq) || 0,
      revision: 1,
      state: 'editing',
      updatedBy: actor._id || null,
      updatedByName: actor.name || ''
    };
  });

  if (isRealOrStubbedMethod(M.WorkspaceClassDraft, 'insertMany')) {
    try {
      const inserted = await M.WorkspaceClassDraft.insertMany(docs, { ordered: false });
      return Array.isArray(inserted) ? inserted.length : docs.length;
    } catch (err) {
      const isDup = err && (err.code === 11000 || (Array.isArray(err.writeErrors) && err.writeErrors.every(e => e && e.code === 11000)));
      if (!isDup) throw err;
      if (Array.isArray(err.insertedDocs)) return err.insertedDocs.length;
      if (typeof err.result?.nInserted === 'number') return err.result.nInserted;
      return 0;
    }
  }

  let created = 0;
  await Promise.all(docs.map(async (doc) => {
    try {
      await M.WorkspaceClassDraft.create(doc);
      created++;
    } catch (err) {
      if (!err || err.code !== 11000) throw err; // another request created it first
    }
  }));
  return created;
}

/** Gives a TR-DDTT id to drafts stored before ids existed. */
async function backfillDraftIds(workspaceId) {
  const without = await lean(M.WorkspaceClassDraft.find({ workspaceId, trackId: null }).select('_id'));
  if (!without || !without.length) return 0;
  const ids = await nextDraftIds(without.length);
  if (isRealOrStubbedMethod(M.WorkspaceClassDraft, 'bulkWrite')) {
    const ops = [];
    for (let i = 0; i < without.length; i++) {
      if (!ids[i]) continue;
      ops.push({
        updateOne: {
          filter: { _id: without[i]._id, trackId: null },
          update: { $set: { trackId: ids[i] } }
        }
      });
    }
    if (!ops.length) return 0;
    const res = await M.WorkspaceClassDraft.bulkWrite(ops, { ordered: false });
    return typeof res?.modifiedCount === 'number' ? res.modifiedCount : ops.length;
  }

  let done = 0;
  await Promise.all(without.map(async (row, i) => {
    if (!ids[i]) return;
    await M.WorkspaceClassDraft.updateOne({ _id: row._id, trackId: null }, { $set: { trackId: ids[i] } });
    done++;
  }));
  return done;
}

async function findDefaultWorkspace(deptId) {
  if (!deptId || !ttAccess.isModelQueryable(M.TimetableWorkspace, 'findOne')) return null;
  return lean(M.TimetableWorkspace.findOne({ deptId, isDefault: true, status: 'open' }));
}

async function freeSlug(deptId, base) {
  let slug = base;
  for (let n = 2; await lean(M.TimetableWorkspace.findOne({ deptId, slug }).select('_id')); n++) slug = `${base}-${n}`;
  return slug;
}

/**
 * The department's default Development workspace, created the first time its coordinator needs it,
 * with one draft per class of the department. A workspace made by scripts/migrateLegacyDrafts.js
 * ("Legacy drafts – <dept>") already is the department's old Development store, so it becomes the
 * default one and its drafts stay the main drafts.
 */
async function ensureDefaultWorkspace({ deptId, deptName = '', ownerId = null, ownerName = '', actor = {}, force = false }) {
  if (!deptId) return null;
  if (!ttAccess.isModelQueryable(M.TimetableWorkspace, 'create') || !ttAccess.isModelQueryable(M.WorkspaceClassDraft, 'create')) {
    return findDefaultWorkspace(deptId);
  }
  const key = String(deptId);
  const seen = _lastSync.get(key);
  if (!force && seen && Date.now() - seen.at < SYNC_TTL_MS) {
    const cached = await lean(M.TimetableWorkspace.findById(seen.wsId));
    if (cached && cached.isDefault && cached.status === 'open') return cached;
  }

  if (!force && _inFlightSync.has(key)) {
    return _inFlightSync.get(key);
  }

  const runSync = async () => {
    let ws = await findDefaultWorkspace(deptId);
    if (!ws) {
      const legacy = await lean(M.TimetableWorkspace.findOne({
        deptId, status: 'open', isAutogenOnly: { $ne: true }, name: /^Legacy drafts\b/i
      }).sort({ lastActivityAt: -1 }));
      try {
        if (legacy) {
          await M.TimetableWorkspace.updateOne({ _id: legacy._id }, { $set: { isDefault: true } });
          ws = { ...legacy, isDefault: true };
        } else {
          const created = await M.TimetableWorkspace.create({
            trackId: (await nextWorkspaceId()) || `${WORKSPACE_PREFIX}-0001`,
            name: 'Development',
            slug: await freeSlug(deptId, 'development'),
            deptId,
            deptName,
            ownerId: ownerId || deptId,
            ownerName,
            status: 'open',
            isDefault: true,
            classIds: [],
            forkedFrom: { kind: 'production' },
            lastActivityAt: new Date(),
            createdBy: actor._id || undefined
          });
          ws = typeof created.toObject === 'function' ? created.toObject() : created;
        }
      } catch (err) {
        if (!err || err.code !== 11000) throw err;
        ws = await findDefaultWorkspace(deptId);
      }
    }
    if (!ws) return null;

    ws = await ensureWorkspaceTrackId(ws);

    const classes = (await lean(M.Class.find({ deptId }).select('_id name'))) || [];
    await createEmptyDrafts({ workspaceId: ws._id, classes, actor });
    await backfillDraftIds(ws._id);
    const known = new Set((ws.classIds || []).map(String));
    const add = classes.map(c => c._id).filter(id => !known.has(String(id)));
    if (add.length) {
      await M.TimetableWorkspace.updateOne({ _id: ws._id }, { $addToSet: { classIds: { $each: add } } });
      ws.classIds = [...(ws.classIds || []), ...add];
    }
    _lastSync.set(key, { at: Date.now(), wsId: ws._id });
    return ws;
  };

  if (force) return runSync();
  const promise = runSync().finally(() => {
    if (_inFlightSync.get(key) === promise) _inFlightSync.delete(key);
  });
  _inFlightSync.set(key, promise);
  return promise;
}

/** The classes of a department that will be in each coming semester, by academic year and half. */
async function comingSemesters(deptId) {
  const [classes, terms, open] = await Promise.all([
    lean(M.Class.find({ deptId, status: { $ne: 'archived' } }).select('name batch')),
    lean(M.Term.find({ status: { $in: COMING } })),
    lean(M.TimetableWorkspace.find({ deptId, status: 'open', isAutogenOnly: { $ne: true }, 'targetTerm.half': { $in: ['Odd', 'Even'] } }).select('name trackId targetTerm'))
  ]);
  const found = new Map();
  for (const term of terms.sort((a, b) => a.startDate.localeCompare(b.startDate))) {
    const mine = classes.filter(c => normalizeYearRange(c.batch) === term.batch);
    if (!mine.length) continue;
    const targetTerm = { academicYear: term.academicYear, half: halfOf(term.semester) };
    const label = labelOf(targetTerm);
    if (!found.has(label)) {
      const ws = open.find(w => labelOf(w.targetTerm) === label);
      found.set(label, { ...targetTerm, label, workspaceId: ws ? String(ws._id) : null, classes: [] });
    }
    found.get(label).classes.push(...mine.map(c => ({ _id: String(c._id), name: c.name, batch: term.batch, semester: term.semester, termId: term.trackId, startDate: term.startDate, note: noteOf(term) })));
  }
  return [...found.values()];
}

/** Refuses classes whose coming semester has no dates: their draft would point at no term. */
function assertPlanned(target, classes) {
  const without = classes.filter(c => !target.termOf(c));
  if (without.length) {
    throw new DraftError(409, 'TERM_NOT_PLANNED', `Enter the dates of the new semester of ${without.map(c => c.name).join(', ')} on Manage, Years first.`, { classIds: without.map(c => String(c._id)) });
  }
}

/**
 * Opens the department's workspace for a coming semester. The first call makes it, later ones add the classes whose
 * semester was planned since.
 */
async function openComing({ deptId, deptName = '', ownerId = null, ownerName = '', actor = {}, academicYear, half }) {
  const label = labelOf({ academicYear, half });
  const coming = (await comingSemesters(deptId)).find(c => c.label === label);
  if (!coming) throw new DraftError(409, 'TERM_NOT_PLANNED', `No class of the department has dates for ${label} yet. Enter them on Manage, Years first.`);
  const where = { deptId, status: 'open', isAutogenOnly: { $ne: true }, 'targetTerm.academicYear': academicYear, 'targetTerm.half': half };
  let ws = await M.TimetableWorkspace.findOne(where);
  let created = false;
  if (!ws) {
    try {
      ws = await M.TimetableWorkspace.create({
        trackId: await getNextTrackId(WORKSPACE_PREFIX), name: label, slug: await freeSlug(deptId, label.toLowerCase().replace(' ', '-')),
        deptId, deptName, ownerId: ownerId || deptId, ownerName, academicYear, semester: half, targetTerm: { academicYear, half },
        status: 'open', classIds: [], lastActivityAt: new Date(), createdBy: actor._id || undefined
      });
      created = true;
    } catch (err) {
      if (!err || err.code !== 11000) throw err;
      ws = await M.TimetableWorkspace.findOne(where); // someone else opened it at the same moment
      if (!ws) throw err;
    }
  }
  const target = await targetOf(ws);
  const classes = await lean(M.Class.find({ _id: { $in: coming.classes.map(c => c._id) } }).select('_id name batch'));
  await createEmptyDrafts({ workspaceId: ws._id, classes, actor, target });
  ws = await M.TimetableWorkspace.findOneAndUpdate({ _id: ws._id }, { $addToSet: { classIds: { $each: classes.map(c => c._id) } } }, { returnDocument: 'after' });
  return { ws, created, classes };
}

/** Class ids of the main drafts that were edited and can go to Production. */
async function editedClassIds(workspaceId) {
  const drafts = (await lean(M.WorkspaceClassDraft.find({ workspaceId }))) || [];
  const candidates = drafts.filter(d => !isLockedDraft(d) && !isPristineDraft(d) && !isEmptyDraft(d));
  if (!candidates.length) return [];
  const prod = (await lean(M.SectionTimetable.find({ classId: { $in: candidates.map(d => d.classId) } }).select('classId slots'))) || [];
  const prodByClass = new Map(prod.map(p => [String(p.classId), JSON.stringify(TTBlocks.toCells(TTBlocks.blocksOf(p.slots || {})))]));
  return candidates
    .filter(d => JSON.stringify(TTBlocks.toCells(blocksIn(d))) !== prodByClass.get(String(d.classId)))
    .map(d => String(d.classId));
}

/** What publishing a workspace would do to each main draft. Reads only. */
async function publishPlan(ws, defaultWs) {
  const [drafts, mains] = await Promise.all([
    lean(M.WorkspaceClassDraft.find({ workspaceId: ws._id })),
    defaultWs ? lean(M.WorkspaceClassDraft.find({ workspaceId: defaultWs._id })) : []
  ]);
  const mainByClass = new Map((mains || []).map(d => [String(d.classId), d]));
  return (drafts || []).map(d => {
    const main = mainByClass.get(String(d.classId)) || null;
    const mainEmpty = !main || isEmptyDraft(main);
    const same = Boolean(main) && JSON.stringify(TTBlocks.toCells(blocksIn(main))) === JSON.stringify(TTBlocks.toCells(blocksIn(d)));
    return {
      classId: String(d.classId),
      className: d.className || '',
      trackId: d.trackId || null,
      slotCount: blocksIn(d).length,
      ready: !isEmptyDraft(d),
      mainTrackId: (main && main.trackId) || null,
      mainSlotCount: main ? blocksIn(main).length : 0,
      mainEmpty,
      mainSame: same,
      mainLocked: isLockedDraft(main),
      mainUpdatedByName: (main && main.updatedByName) || '',
      mainUpdatedAt: (main && main.updatedAt) || null,
      needsChoice: !mainEmpty && !same
    };
  }).sort((a, b) => a.className.localeCompare(b.className, 'en', { numeric: true }));
}

/** Keeps a main draft's content and id aside, so a new main draft can take its place. */
async function setAside(main, defaultWs, actor, reason) {
  await M.WorkspaceDraftCopy.create({
    trackId: main.trackId,
    workspaceId: defaultWs._id,
    classId: main.classId,
    className: main.className || '',
    grid: main.grid || [],
    baseTrackId: main.baseTrackId || null,
    baseSeq: main.baseSeq || 0,
    draftAllocations: allocationsOf(defaultWs, main.classId),
    reason: String(reason || '').slice(0, 200),
    savedBy: actor._id || null,
    savedByName: actor.name || ''
  });
}

const allocationsOf = (ws, classId) => (Array.isArray(ws && ws.draftAllocations) ? ws.draftAllocations : [])
  .filter(a => a && String(a.classId) === String(classId));

async function writeAllocations(workspaceId, classId, rows) {
  const cid = String(classId);
  const fresh = await lean(M.TimetableWorkspace.findById(workspaceId).select('draftAllocations'));
  const keep = (Array.isArray(fresh && fresh.draftAllocations) ? fresh.draftAllocations : []).filter(a => a && String(a.classId) !== cid);
  await M.TimetableWorkspace.updateOne({ _id: workspaceId }, { $set: { draftAllocations: [...keep, ...rows] } });
}

/**
 * Puts content into a class's main draft as logged actions, so it can be undone and shows in history.
 * Writes the grid before the base version: a failure part-way never pairs new content's base with old content.
 */
async function writeMain({ defaultWs, main, grid, baseTrackId, baseSeq, trackId, allocations, actor, label }) {
  const res = await applyGridToDraft({ workspaceId: defaultWs._id, classId: main.classId, grid, actor, label });
  await M.WorkspaceClassDraft.updateOne(
    { _id: main._id },
    { $set: {
      baseTrackId: baseTrackId || null,
      baseSeq: baseSeq || 0,
      state: 'editing',
      submittedTrackId: null,
      updatedBy: actor._id || null,
      updatedByName: actor.name || '',
      ...(trackId ? { trackId } : {})
    } }
  );
  await writeAllocations(defaultWs._id, main.classId, allocations || []);
  return res;
}

/**
 * Copies workspace drafts into the department's main drafts.
 * @param {Object} o
 * @param {Object} o.ws           the workspace being published
 * @param {Object} o.defaultWs    the department's default Development workspace
 * @param {Array<{classId: string, mode?: 'replace'|'new'}>} o.classes
 * @param {Object} o.actor        { _id, name }
 */
async function publishToDefault({ ws, defaultWs, classes, actor = {} }) {
  if (isComing(ws)) throw new DraftError(409, 'SUBMIT_DIRECTLY', 'These drafts are for a new semester. Submit them from this workspace; they never go through the main drafts.');
  const plan = new Map((await publishPlan(ws, defaultWs)).map(p => [p.classId, p]));
  const wanted = new Map();
  for (const c of classes || []) wanted.set(String(c.classId), c.mode || null);
  if (!wanted.size) throw new DraftError(400, 'NO_CLASSES', 'Choose at least one class to publish.');

  // Everything is checked before anything is written.
  const unknown = [...wanted.keys()].filter(id => !plan.has(id));
  if (unknown.length) throw new DraftError(400, 'CLASS_NOT_IN_WORKSPACE', 'A chosen class is not in this workspace.', { classIds: unknown });
  const rows = [...wanted.keys()].map(id => plan.get(id));
  const empty = rows.filter(p => !p.ready);
  if (empty.length) {
    throw new DraftError(400, 'DRAFT_EMPTY', `Nothing to publish yet: ${empty.map(p => p.className).join(', ')}.`, { classIds: empty.map(p => p.classId) });
  }
  const locked = rows.filter(p => p.mainLocked);
  if (locked.length) {
    throw new DraftError(409, 'SCR-6', `The main draft is waiting for approval or go-live: ${locked.map(p => p.className).join(', ')}. Withdraw that push first (Rule SCR-6).`, { classIds: locked.map(p => p.classId) });
  }
  const undecided = rows.filter(p => p.needsChoice && !wanted.get(p.classId));
  if (undecided.length) {
    throw new DraftError(409, 'DEFAULT_DRAFT_NOT_EMPTY', 'The main draft is not empty. Choose to replace it or to create a new draft.', { classes: undecided });
  }

  const drafts = (await lean(M.WorkspaceClassDraft.find({ workspaceId: ws._id, classId: { $in: rows.map(p => p.classId) } }))) || [];
  const draftByClass = new Map(drafts.map(d => [String(d.classId), d]));
  await createEmptyDrafts({
    workspaceId: defaultWs._id,
    classes: drafts.map(d => ({ _id: d.classId, name: d.className })),
    actor
  });
  await M.TimetableWorkspace.updateOne({ _id: defaultWs._id }, { $addToSet: { classIds: { $each: drafts.map(d => d.classId) } } });
  await backfillDraftIds(defaultWs._id);

  const published = [];
  for (const row of rows) {
    const src = draftByClass.get(row.classId);
    const main = await lean(M.WorkspaceClassDraft.findOne({ workspaceId: defaultWs._id, classId: row.classId }));
    // Read again: the main draft may have been submitted or filled since the check above.
    if (isLockedDraft(main)) throw new DraftError(409, 'SCR-6', `The main draft of ${row.className} was submitted while publishing.`, { published });
    const mode = !isEmptyDraft(main) && row.needsChoice ? wanted.get(row.classId) : 'fill';
    if (mode === 'fill' && !isEmptyDraft(main) && !row.mainSame) {
      throw new DraftError(409, 'DEFAULT_DRAFT_NOT_EMPTY', `The main draft of ${row.className} was edited while publishing. Try again.`, { published });
    }
    let trackId = null;
    if (mode === 'new') {
      [trackId] = await nextDraftIds(1);
      if (!trackId) throw new DraftError(503, 'ID_UNAVAILABLE', 'A draft id could not be issued. Try again.', { published });
      await setAside(main, defaultWs, actor, `Set aside when ${ws.name} was published`);
    }
    await writeMain({
      defaultWs, main,
      grid: src.grid || [],
      baseTrackId: src.baseTrackId, baseSeq: src.baseSeq,
      trackId,
      allocations: allocationsOf(ws, row.classId),
      actor, label: 'publish'
    });
    published.push({ classId: row.classId, className: row.className, mode, fromTrackId: row.trackId, trackId: trackId || main.trackId || null });
  }
  return { published };
}

/** Every logged change of a draft names a user. A job has none, so its changes stand under the owner's id with its own name. */
const asPerson = (actor, ws) => ({ ...actor, _id: actor._id || ws.ownerId });

/**
 * A new semester began: the main draft of a class starts from its new live timetable, or empty. The draft of the
 * semester before is set aside and can be made the main draft again.
 */
async function startMainAgain({ cls, section, reason, actor = {} }) {
  const defaultWs = await findDefaultWorkspace(cls.deptId);
  const main = defaultWs && await lean(M.WorkspaceClassDraft.findOne({ workspaceId: defaultWs._id, classId: cls._id }));
  if (!main || (main.baseTrackId || null) === (section.headTrackId || null)) return false; // none, or done before
  const { headTrackId: baseTrackId = null, headSeq: baseSeq = 0 } = section;
  const by = asPerson(actor, defaultWs);
  if (isEmptyDraft(main)) {
    await M.WorkspaceClassDraft.updateOne({ _id: main._id }, { $set: { baseTrackId, baseSeq } });
    return true;
  }
  try {
    await setAside(main, defaultWs, actor, reason);
  } catch (err) {
    if (err.code !== 11000) throw err; // set aside by a run that stopped right after it
  }
  const [trackId] = await nextDraftIds(1);
  await writeMain({ defaultWs, main, grid: TTBlocks.blocksOf(section.slots || {}), baseTrackId, baseSeq, trackId, allocations: [], actor: by, label: 'new-semester' });
  return true;
}

/** Takes that back: the draft that was set aside for `reason` is the main draft again. */
async function undoStartAgain({ cls, section, reason, actor = {} }) {
  const defaultWs = await findDefaultWorkspace(cls.deptId);
  if (!defaultWs) return false;
  const copy = await lean(M.WorkspaceDraftCopy.findOne({ workspaceId: defaultWs._id, classId: cls._id, reason }));
  if (copy) {
    await activateCopy({ defaultWs, classId: cls._id, trackId: copy.trackId, actor: asPerson(actor, defaultWs) });
    return true;
  }
  await M.WorkspaceClassDraft.updateOne({ workspaceId: defaultWs._id, classId: cls._id, state: 'editing', trackId: { $nin: [null, ''] }, grid: { $size: 0 } }, { $set: { baseTrackId: section.headTrackId || null, baseSeq: section.headSeq || 0 } });
  return false;
}

/** Earlier main drafts of a class that were set aside. */
async function listCopies(defaultWs, classId = null) {
  const rows = (await lean(M.WorkspaceDraftCopy.find({ workspaceId: defaultWs._id, ...(classId ? { classId } : {}) }).sort({ createdAt: -1 }).limit(200))) || [];
  return rows.map(r => ({
    trackId: r.trackId, classId: String(r.classId), className: r.className || '',
    slotCount: blocksIn(r).length, reason: r.reason || '', savedByName: r.savedByName || '', savedAt: r.createdAt
  }));
}

/** Makes a set-aside draft the main draft again; the present main draft is set aside in its place. */
async function activateCopy({ defaultWs, classId, trackId, actor = {} }) {
  const copy = await lean(M.WorkspaceDraftCopy.findOne({ workspaceId: defaultWs._id, classId, trackId }));
  if (!copy) throw new DraftError(404, 'COPY_NOT_FOUND', 'That draft was not found.');
  const main = await lean(M.WorkspaceClassDraft.findOne({ workspaceId: defaultWs._id, classId }));
  if (!main) throw new DraftError(404, 'DRAFT_NOT_FOUND', 'This class has no main draft.');
  if (isLockedDraft(main)) throw new DraftError(409, 'SCR-6', 'The main draft is waiting for approval or go-live (Rule SCR-6).');
  if (!isEmptyDraft(main)) await setAside(main, defaultWs, actor, `Set aside when ${trackId} was made the main draft`);
  await writeMain({
    defaultWs, main,
    grid: copy.grid || [],
    baseTrackId: copy.baseTrackId, baseSeq: copy.baseSeq,
    trackId: copy.trackId,
    allocations: copy.draftAllocations || [],
    actor, label: 'switch-draft'
  });
  await M.WorkspaceDraftCopy.deleteOne({ _id: copy._id });
  return { classId: String(classId), trackId: copy.trackId, previousTrackId: main.trackId || null };
}

module.exports = {
  DRAFT_PREFIX,
  PROD_PREFIX,
  DraftError,
  isEmptyDraft,
  isPristineDraft,
  isLockedDraft,
  nextDraftIds,
  productionIdFor,
  createEmptyDrafts,
  comingSemesters,
  assertPlanned,
  openComing,
  backfillDraftIds,
  findDefaultWorkspace,
  ensureDefaultWorkspace,
  ensureWorkspaceTrackId,
  editedClassIds,
  publishPlan,
  publishToDefault,
  listCopies,
  activateCopy,
  startMainAgain,
  undoStartAgain,
  _resetForTest: () => { _lastSync.clear(); _inFlightSync.clear(); }
};
