/**
 * services/restoreSession.js
 * Restore from backup, 4 steps (PROMPT §7.8): inspect → compare → plan (dry run) → execute,
 * with a mandatory safety snapshot first and "Undo this restore" within 24 hours.
 *
 * A restore session keeps the uploaded archive (still encrypted) in a temp dir for one hour
 * (decision 6: single instance), so the .zip is never re-uploaded. The decrypted data is held
 * in memory only, never written to disk.
 */
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const JSZip = require('jszip');
const mongoose = require('mongoose');
const M = require('../models');
const registry = require('./backupRegistry');
const { encryptBackupPayload, decryptBackupPayload } = require('../utils/backupCrypto');
const { compareCollectionData, getDocumentUniqueKey, findDifferences, swapCollection } = require('./backupRestoreService');
const restoreLock = require('./restoreLock');
const { logAction } = require('../utils/logAction');
const { invalidateSettingsCache } = require('../utils/settingsCache');
const countService = require('./countService');

const TTL_MS = 60 * 60 * 1000;
const UNDO_MS = 24 * 60 * 60 * 1000;
const DIR = path.join(os.tmpdir(), 'muster-restore');
const DIFF_PAGE = 20;
const COMPARE_LIMIT = 50000; // larger collections are counted, not compared record by record
const SECRET_FIELD = /password|secret|token|hash|salt|privatekey|apikey|otp/i;

const sessions = new Map();   // sessionId -> session
const progress = new Map();   // sessionId -> { runId, status, pct, rows, result, error }
const bus = new EventEmitter();
bus.setMaxListeners(0);

function readable(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.statusCode = status;
  err.expose = true;
  return err;
}

function ensureDir() {
  try { fs.mkdirSync(DIR, { recursive: true }); } catch (_) {}
}

function sweep() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (s.expiresAt < now && !(progress.get(id) && progress.get(id).status === 'running')) {
      fs.promises.unlink(s.filePath).catch(() => {});
      sessions.delete(id);
      progress.delete(id);
    }
  }
}
setInterval(sweep, 5 * 60 * 1000).unref();

function getSession(id, user) {
  const s = sessions.get(String(id || ''));
  if (!s || s.expiresAt < Date.now()) throw readable('This restore session has ended (they last one hour). Choose the backup again.', 404);
  if (user && s.userId !== String(user._id)) throw readable('This restore session belongs to another Sudo Admin.', 403);
  return s;
}

// ── open and verify an archive ──
async function openArchive(buffer, password) {
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (_) {
    throw readable('This file is not a Muster backup (.zip).');
  }
  const manifestFile = zip.file('manifest.muster') || zip.file('manifest.eams');
  const dataFile = zip.file('data.muster') || zip.file('data.eams');
  if (!manifestFile || !dataFile) throw readable('This is not a genuine Muster backup: the manifest or data file is missing.');
  let manifest;
  try {
    manifest = JSON.parse(await manifestFile.async('string'));
  } catch (_) {
    throw readable('This backup’s manifest is unreadable.');
  }
  const ciphertext = await dataFile.async('nodebuffer');
  let payload;
  try {
    payload = decryptBackupPayload({ salt: manifest.salt, iv: manifest.iv, authTag: manifest.authTag, ciphertext }, password || '');
  } catch (_) {
    throw readable(password
      ? 'This backup didn’t open with that key. Use the key from the backup email.'
      : 'This backup didn’t open with the saved key. Type the key from the backup email.');
  }
  const data = payload.data || {};
  const meta = payload.meta || {};
  const integrity = [];
  const legacyNames = Boolean(zip.file('manifest.eams'));
  integrity.push({ key: 'genuine', status: 'ok', label: 'Genuine Muster backup', detail: legacyNames ? 'Older .eams file names · ' + (manifest.backupId || '') : (manifest.backupId || 'manifest and data found') });
  integrity.push({ key: 'key', status: 'ok', label: 'Opens with the saved key', detail: password ? 'Opened with the key from the email' : 'Opened with the server key' });

  // Not changed since it was made: the GCM seal (checked by decrypt) plus each collection's SHA-256
  const metaByKey = manifest.collectionMeta || null;
  let badHash = [];
  if (metaByKey) {
    for (const key of Object.keys(metaByKey)) {
      const docs = data[key];
      if (!Array.isArray(docs)) { badHash.push(key); continue; }
      const sum = crypto.createHash('sha256').update(JSON.stringify(docs)).digest('hex');
      if (sum !== metaByKey[key].sha256) badHash.push(key);
    }
  }
  if (badHash.length) {
    integrity.push({ key: 'unchanged', status: 'fail', label: 'Not changed since it was made', detail: 'These collections don’t match their hashes: ' + badHash.slice(0, 6).join(', ') });
  } else {
    integrity.push({ key: 'unchanged', status: 'ok', label: 'Not changed since it was made', detail: metaByKey ? 'Seal and ' + Object.keys(metaByKey).length + ' collection hashes match' : 'Seal verified · older backups have no per-collection hashes' });
  }

  const version = Number(manifest.schemaVersion || 0);
  integrity.push(version === registry.SCHEMA_VERSION
    ? { key: 'version', status: 'ok', label: 'Same data version as today', detail: 'Format ' + version + (manifest.appVersion ? ' · Muster ' + manifest.appVersion : '') }
    : { key: 'version', status: 'warn', label: 'Older version, converted', detail: 'Made with backup format ' + (version || manifest.version || 'older') + '; read with today’s collection names' });

  const keys = Object.keys(data).filter(k => Array.isArray(data[k]));
  const backed = registry.backedUp();
  const covered = new Set(keys.map(k => (registry.resolve(k) || {}).model).filter(Boolean));
  const missing = backed.filter(e => !covered.has(e.model));
  integrity.push(missing.length === 0
    ? { key: 'all', status: 'ok', label: 'Holds every collection', detail: keys.length + ' collections' }
    : { key: 'all', status: 'warn', label: keys.length + ' collections', detail: 'The other ' + missing.length + ' are left as they are' });

  // Unknown keys must not reach a restore
  const unknown = keys.filter(k => !registry.resolve(k) || registry.resolve(k).volatile);
  if (unknown.length) {
    integrity.push({ key: 'unknown', status: 'warn', label: 'Skipped unknown collections', detail: unknown.join(', ') });
  }

  return { manifest, meta, data, integrity, legacy: version !== registry.SCHEMA_VERSION, keys: keys.filter(k => !unknown.includes(k)) };
}

// ── compare one collection ──
async function compareOne(session, entry) {
  if (session.compare[entry.model]) return session.compare[entry.model];
  const model = registry.modelOf(entry);
  const backupList = session.dataByModel[entry.model] || [];
  const todayCount = await model.estimatedDocumentCount().catch(() => 0);
  let result;
  if (!session.dataByModel[entry.model]) {
    result = { inBackup: null, today: todayCount, differ: 0, onlyBackup: 0, onlyToday: 0, conflicts: [], newDocs: [], onlyTodayDocs: [], compared: false };
  } else if (backupList.length > COMPARE_LIMIT || todayCount > COMPARE_LIMIT) {
    result = { inBackup: backupList.length, today: todayCount, differ: null, onlyBackup: null, onlyToday: null, conflicts: [], newDocs: [], onlyTodayDocs: [], compared: false };
  } else {
    const hidden = registry.selectAllPaths(model);
    let q = model.find();
    if (hidden) q = q.select(hidden);
    const todayDocs = JSON.parse(JSON.stringify(await q.lean()));
    const { conflicts, newDocs } = compareCollectionData(entry.dataKey, backupList, todayDocs);
    const backupKeys = new Set();
    backupList.forEach(d => {
      const k = getDocumentUniqueKey(entry.dataKey, d);
      if (k) backupKeys.add(k);
      if (d._id) backupKeys.add(String(d._id));
    });
    const onlyTodayDocs = todayDocs.filter(d => {
      const k = getDocumentUniqueKey(entry.dataKey, d);
      return !(k && backupKeys.has(k)) && !(d._id && backupKeys.has(String(d._id)));
    });
    result = {
      inBackup: backupList.length, today: todayDocs.length, differ: conflicts.length, onlyBackup: newDocs.length,
      onlyToday: onlyTodayDocs.length, conflicts, newDocs, onlyTodayDocs, compared: true
    };
  }
  session.compare[entry.model] = result;
  return result;
}

function nameOf(doc) {
  return String(doc.fullName || doc.name || doc.title || doc.username || doc.registerNo || doc.code || doc.key || doc.trackId || doc._id || '').slice(0, 120);
}

function shown(field, value) {
  if (SECRET_FIELD.test(field)) return '(hidden)';
  if (value === null || value === undefined) return '—';
  const s = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return s.length > 200 ? s.slice(0, 200) + '…' : s;
}

function docKeyOf(entry, doc) {
  return String(getDocumentUniqueKey(entry.dataKey, doc) || doc._id || '');
}

// ── inspect ──
async function inspect({ buffer, password, user, backupId }) {
  ensureDir();
  sweep();
  const opened = await openArchive(buffer, password);
  const id = crypto.randomBytes(12).toString('hex');
  const filePath = path.join(DIR, id + '.zip');
  await fs.promises.writeFile(filePath, buffer, { mode: 0o600 });

  const dataByModel = {};
  for (const k of opened.keys) {
    const e = registry.resolve(k);
    if (!e) continue;
    dataByModel[e.model] = (dataByModel[e.model] || []).concat(opened.data[k]);
  }
  let sizeMB = 0;
  if (backupId) {
    const rec = await M.BackupRecord.findOne({ backupId: String(backupId) }).lean().catch(() => null);
    if (rec && typeof rec.sizeMB === 'number') sizeMB = rec.sizeMB;
  }
  if (!sizeMB && buffer && buffer.length) {
    sizeMB = Number((buffer.length / (1024 * 1024)).toFixed(2));
  }
  const session = {
    id, userId: String(user._id), createdAt: Date.now(), expiresAt: Date.now() + TTL_MS, filePath,
    backupId: opened.manifest.backupId || backupId || '', backupMadeAt: opened.manifest.createdAt || opened.meta.createdAt || null,
    manifest: opened.manifest, integrity: opened.integrity, legacy: opened.legacy,
    dataByModel, compare: {}, plan: null, dryRun: null, sizeMB
  };
  sessions.set(id, session);

  if (opened.integrity.some(x => x.status === 'fail')) {
    return { sessionId: id, meta: metaOf(session), integrity: opened.integrity, collections: [], blocked: true };
  }
  const collections = [];
  for (const entry of registry.backedUp()) {
    const c = await compareOne(session, entry);
    collections.push({
      key: entry.key, label: entry.label, group: entry.group, model: entry.model,
      inBackup: c.inBackup, today: c.today, differ: c.differ, onlyBackup: c.onlyBackup, onlyToday: c.onlyToday, compared: c.compared
    });
  }
  return { sessionId: id, meta: metaOf(session), integrity: opened.integrity, collections, groups: registry.groups(), expiresAt: new Date(session.expiresAt) };
}

function metaOf(s) {
  const m = s.manifest || {};
  return {
    backupId: s.backupId,
    createdAt: s.backupMadeAt,
    createdBy: m.createdBy || '',
    totalDocs: m.totalDocs || 0,
    collections: Object.keys(m.collections || {}).length,
    schemaVersion: m.schemaVersion || 0,
    format: s.legacy ? 'legacy' : 'all',
    sizeMB: s.sizeMB !== undefined ? s.sizeMB : 0
  };
}

// ── diff of one collection ──
async function diff(sessionId, user, key, page = 1) {
  const s = getSession(sessionId, user);
  const entry = registry.resolve(key);
  if (!entry || entry.volatile) throw readable('Unknown collection');
  const c = await compareOne(s, entry);
  const start = (Math.max(1, page) - 1) * DIFF_PAGE;
  const records = c.conflicts.slice(start, start + DIFF_PAGE).map(x => ({
    docKey: docKeyOf(entry, x.incoming),
    name: nameOf(x.incoming),
    by: x.existing.updatedBy || x.existing.modifiedBy || '',
    updatedAt: x.existing.updatedAt || null,
    fields: findDifferences(x.existing, x.incoming).map(f => ({ field: f.field, today: shown(f.field, f.dbVal), backup: shown(f.field, f.backupVal) }))
  }));
  const newest = c.onlyTodayDocs.map(d => d.createdAt).filter(Boolean).sort().pop() || null;
  return {
    key: entry.key, label: entry.label,
    inBackup: c.inBackup, today: c.today, differ: c.differ, onlyBackup: c.onlyBackup, onlyToday: c.onlyToday,
    addedSince: c.onlyToday ? { count: c.onlyToday, newest, sample: c.onlyTodayDocs.slice(0, 3).map(nameOf) } : null,
    page: Math.max(1, page), pages: Math.max(1, Math.ceil((c.differ || 0) / DIFF_PAGE)), records
  };
}

// ── plan and dry run ──
function normalizePlan(body) {
  const out = {};
  for (const [key, v] of Object.entries((body && body.collections) || {})) {
    const entry = registry.resolve(key);
    if (!entry || entry.volatile) throw readable('Unknown collection: ' + key);
    const strategy = ['overwrite', 'skip', 'clean'].includes(v && v.strategy) ? v.strategy : 'overwrite';
    const recordChoices = {};
    for (const [k, choice] of Object.entries((v && v.recordChoices) || {})) {
      if (choice === 'today' || choice === 'backup') recordChoices[String(k)] = choice;
    }
    out[entry.model] = { entry, strategy, recordChoices };
  }
  if (!Object.keys(out).length) throw readable('Pick at least one collection to restore.');
  return out;
}

async function plan(sessionId, user, body) {
  const s = getSession(sessionId, user);
  if (s.integrity.some(x => x.status === 'fail')) throw readable('This backup failed its checks and can’t be restored.');
  const p = normalizePlan(body);
  const rows = [];
  const totals = { back: 0, changed: 0, removed: 0, skipped: 0 };
  for (const model of Object.keys(p)) {
    const { entry, strategy, recordChoices } = p[model];
    if (!s.dataByModel[model]) throw readable(entry.label + ' isn’t in this backup.');
    const c = await compareOne(s, entry);
    let changed = 0;
    let skipped = 0;
    for (const x of c.conflicts) {
      const choice = recordChoices[docKeyOf(entry, x.incoming)] || (strategy === 'skip' ? 'today' : 'backup');
      if (choice === 'backup') changed++; else skipped++;
    }
    const row = { key: entry.key, label: entry.label, strategy, back: c.onlyBackup || 0, changed, removed: strategy === 'clean' ? (c.onlyToday || 0) : 0, skipped };
    rows.push(row);
    totals.back += row.back; totals.changed += row.changed; totals.removed += row.removed; totals.skipped += row.skipped;
  }

  // Dependency checks
  const checks = [];
  checks.push(s.legacy
    ? { key: 'version', status: 'warn', label: 'Older data version', detail: 'Read with today’s collection names; fields added since are left empty' }
    : { key: 'version', status: 'ok', label: 'Same data version', detail: 'Format ' + registry.SCHEMA_VERSION });
  const picked = new Set(Object.keys(p));
  if (picked.has('Student')) {
    const classIds = new Set(((s.dataByModel.Class && picked.has('Class')) ? s.dataByModel.Class : []).map(c => String(c._id)));
    const today = await M.Class.find({}).select('_id').lean();
    today.forEach(c => classIds.add(String(c._id)));
    const orphans = (s.dataByModel.Student || []).filter(st => st.classId && !classIds.has(String(st.classId))).length;
    checks.push(orphans
      ? { key: 'students-classes', status: 'warn', label: 'Students without their class', detail: orphans + ' restored students point to a class that doesn’t exist', fix: 'classes', fixLabel: 'Add Classes' }
      : { key: 'students-classes', status: 'ok', label: 'Every student’s class exists', detail: 'Checked against today and the backup' });
  }
  for (const dep of registry.dependencies()) {
    const a = registry.resolve(dep.if);
    const b = registry.resolve(dep.needs);
    if (!a || !b || a.model === 'Student') continue;
    if (picked.has(a.model) && !picked.has(b.model) && s.dataByModel[b.model]) {
      checks.push({ key: 'dep-' + a.key, status: 'warn', label: a.label + ' without their ' + b.label, detail: dep.why, fix: b.key, fixLabel: 'Add ' + b.label });
    }
  }
  if (totals.removed) {
    checks.push({ key: 'wipe', status: 'bad', label: 'Wipe deletes newer records', detail: totals.removed + ' records added since the backup will be deleted' });
  }
  if (!checks.some(x => x.status !== 'ok')) {
    checks.push({ key: 'deps', status: 'ok', label: 'Nothing else depends on what you picked', detail: 'No other collection points to these records' });
  }

  const totalDocs = rows.reduce((n, r) => n + r.back + r.changed + r.removed, 0);
  s.plan = p;
  s.dryRun = {
    at: new Date(),
    totals,
    rows,
    collections: rows.length,
    estimateSec: Math.max(2, Math.ceil(totalDocs / 1500) + rows.length),
    needsTyped: rows.some(r => r.strategy === 'clean'),
    snapshot: 'SNAP-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
  };
  return { checks, dryRun: s.dryRun };
}

// ── snapshot and apply ──
const SNAP_BUCKET = 'restoreSnapshots';
function snapBucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: SNAP_BUCKET });
}

async function takeSnapshot(models, runId) {
  const data = {};
  for (const model of models) {
    const entry = registry.list().find(e => e.model === model);
    const m = registry.modelOf(entry);
    const hidden = registry.selectAllPaths(m);
    let q = m.find();
    if (hidden) q = q.select(hidden);
    data[entry.dataKey] = await q.lean();
  }
  const enc = encryptBackupPayload({ meta: { runId, at: new Date().toISOString() }, data }, '');
  const body = Buffer.from(JSON.stringify({ salt: enc.salt, iv: enc.iv, authTag: enc.authTag, ciphertext: enc.ciphertext.toString('base64') }));
  const snapshotId = 'SNAP-' + new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
  const fileId = await new Promise((resolve, reject) => {
    const up = snapBucket().openUploadStream(snapshotId + '.json', { metadata: { runId } });
    up.on('error', reject);
    up.on('finish', () => resolve(up.id));
    up.end(body);
  });
  return { snapshotId, fileId };
}

async function readSnapshot(fileId) {
  const chunks = [];
  await new Promise((resolve, reject) => {
    snapBucket().openDownloadStream(fileId).on('data', c => chunks.push(c)).on('error', reject).on('end', resolve);
  });
  const env = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return decryptBackupPayload({ salt: env.salt, iv: env.iv, authTag: env.authTag, ciphertext: Buffer.from(env.ciphertext, 'base64') }, '');
}

/** Replaces a whole collection with docs, safely: stage in a temp collection, then swap. */
async function replaceCollection(entry, docs) {
  const model = registry.modelOf(entry);
  const target = model.collection.name;
  const temp = `_restore_tmp_${target}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  await mongoose.connection.db.createCollection(temp);
  const Temp = mongoose.model(temp, model.schema, temp);
  try {
    if (docs.length) await Temp.insertMany(docs, { ordered: false });
    await swapCollection(temp, target, model);
  } catch (err) {
    await mongoose.connection.db.collection(temp).drop().catch(() => {});
    throw err;
  } finally {
    try { mongoose.deleteModel(temp); } catch (_) {}
  }
}

async function applyOne(session, item, onTick) {
  const { entry, strategy, recordChoices } = item;
  const model = registry.modelOf(entry);
  const c = await compareOne(session, entry);
  const backupList = session.dataByModel[entry.model] || [];
  const stats = { back: 0, changed: 0, removed: 0, skipped: 0 };
  if (strategy === 'clean') {
    // Wipe & restore: the backup's records, except records where "Today's" was chosen
    const keepToday = new Map();
    for (const x of c.conflicts) {
      if (recordChoices[docKeyOf(entry, x.incoming)] === 'today') keepToday.set(docKeyOf(entry, x.incoming), x.existing);
    }
    const docs = backupList.map(d => keepToday.get(docKeyOf(entry, d)) || d);
    await replaceCollection(entry, docs);
    stats.back = c.onlyBackup || 0;
    stats.changed = (c.differ || 0) - keepToday.size;
    stats.skipped = keepToday.size;
    stats.removed = c.onlyToday || 0;
    onTick(100);
    return stats;
  }
  const total = (c.newDocs.length + c.conflicts.length) || 1;
  let done = 0;
  for (const doc of c.newDocs) {
    try { await model.insertMany([doc], { ordered: false }); stats.back++; } catch (_) { stats.skipped++; }
    if (++done % 50 === 0) onTick(Math.round(100 * done / total));
  }
  for (const x of c.conflicts) {
    const choice = recordChoices[docKeyOf(entry, x.incoming)] || (strategy === 'skip' ? 'today' : 'backup');
    if (choice === 'backup') {
      const set = { ...x.incoming };
      delete set._id;
      try { await model.updateOne({ _id: x.existing._id }, { $set: set }, { strict: false }); stats.changed++; } catch (_) { stats.skipped++; }
    } else {
      stats.skipped++;
    }
    if (++done % 50 === 0) onTick(Math.round(100 * done / total));
  }
  onTick(100);
  return stats;
}

function emitProgress(sessionId) {
  bus.emit('restore:' + sessionId, progress.get(sessionId));
}

async function notifyReport(run, user) {
  try {
    const { getSudoRecipients } = require('./bulk/notifications');
    const { sendGenericMail } = require('../utils/mailer');
    const sudos = await getSudoRecipients();
    const t = run.totals || {};
    const text = [
      `Restore ${run.runId} by ${run.by} finished: ${run.status}.`,
      `Backup: ${run.backupId || 'uploaded file'}. Safety snapshot: ${run.snapshotId}.`,
      `Records back: ${t.back || 0} · changed: ${t.changed || 0} · removed: ${t.removed || 0} · skipped: ${t.skipped || 0}.`,
      ...run.collections.map(c => `- ${c.label} (${c.strategy}): ${c.back} back, ${c.changed} changed, ${c.removed} removed, ${c.skipped} skipped${c.error ? ' · ' + c.error : ''}`),
      run.status === 'done' ? 'You can undo it for 24 hours from Bulk imports › Restore from backup.' : ''
    ].join('\n');
    for (const sdo of sudos) {
      if (sdo.email && sdo.email.includes('@')) {
        sendGenericMail({ to: sdo.email, subject: `[Muster] Restore ${run.status === 'done' ? 'finished' : 'failed'}: ${run.runId}`, text }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[Restore] report email failed:', err.message);
  }
}

async function execute(sessionId, user, { maintenance = true, notify = true, typed = '' } = {}, reqMeta = {}) {
  const s = getSession(sessionId, user);
  if (!s.plan || !s.dryRun) throw readable('Run the dry run first.');
  if (s.dryRun.needsTyped && String(typed).trim() !== 'RESTORE') throw readable('Wipe and restore deletes data first. Type RESTORE to go ahead.');
  const running = progress.get(sessionId);
  if (running && running.status === 'running') throw readable('This restore is already running.', 409);
  if (restoreLock.isActive()) throw readable('Another restore is running. Wait for it to finish.', 409);

  const runId = 'RST-' + new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 12) + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
  const items = Object.values(s.plan);
  const run = await M.RestoreRun.create({
    runId, backupId: s.backupId, backupMadeAt: s.backupMadeAt, by: user.name || 'Sudo Admin', byId: user._id || null,
    status: 'running', maintenance: Boolean(maintenance),
    collections: items.map(it => ({ key: it.entry.key, label: it.entry.label, strategy: it.strategy }))
  });
  progress.set(sessionId, {
    runId, status: 'running', pct: 0, phase: 'snapshot',
    rows: items.map(it => ({ key: it.entry.key, label: it.entry.label, pct: 0, txt: 'Waiting', status: 'waiting' })),
    result: null, error: ''
  });
  emitProgress(sessionId);

  setImmediate(async () => {
    const pr = progress.get(sessionId);
    let locked = false;
    try {
      if (maintenance) {
        locked = restoreLock.acquire({ by: user.name || '', runId });
        if (!locked) throw new Error('Another restore is running.');
      }
      // 1 Safety snapshot first; if it fails nothing is changed
      let snap;
      try {
        snap = await takeSnapshot(items.map(it => it.entry.model), runId);
      } catch (snapErr) {
        throw new Error('The safety snapshot failed (' + snapErr.message + '). Nothing was changed.');
      }
      run.snapshotId = snap.snapshotId;
      run.snapshotFileId = snap.fileId;
      await run.save();
      pr.phase = 'restore';
      emitProgress(sessionId);

      // 2 Each collection with its plan
      const totals = { back: 0, changed: 0, removed: 0, skipped: 0 };
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const row = pr.rows[i];
        row.status = 'running';
        row.txt = 'Restoring…';
        emitProgress(sessionId);
        try {
          const st = await applyOne(s, it, pct => { row.pct = pct; pr.pct = Math.round(100 * (i + pct / 100) / items.length); emitProgress(sessionId); });
          Object.assign(run.collections[i], st);
          Object.keys(totals).forEach(k => { totals[k] += st[k]; });
          row.pct = 100;
          row.status = 'done';
          row.txt = `${st.back} back · ${st.changed} changed${st.removed ? ' · ' + st.removed + ' removed' : ''}`;
        } catch (colErr) {
          run.collections[i].error = colErr.message.slice(0, 480);
          row.status = 'error';
          row.txt = colErr.message.slice(0, 160);
          throw new Error(it.entry.label + ' could not be restored: ' + colErr.message + '. Collections before it were restored; use Undo to put everything back.');
        }
        emitProgress(sessionId);
      }
      if (items.some(it => it.entry.model === 'Settings')) invalidateSettingsCache();
      if (countService.recountAll) {
        await Promise.resolve(countService.recountAll(user?.trackId || user?.name || 'restore')).catch(() => {});
      }
      if (countService.invalidateCountCache) countService.invalidateCountCache();
      run.totals = totals;
      run.status = 'done';
      run.finishedAt = new Date();
      run.undoUntil = new Date(Date.now() + UNDO_MS);
      await run.save();
      pr.status = 'done';
      pr.pct = 100;
      pr.result = { runId, snapshotId: run.snapshotId, totals, undoUntil: run.undoUntil };
    } catch (err) {
      run.status = 'failed';
      run.error = err.message.slice(0, 990);
      run.finishedAt = new Date();
      if (run.snapshotId) run.undoUntil = new Date(Date.now() + UNDO_MS);
      await run.save().catch(() => {});
      pr.status = 'failed';
      pr.error = err.message;
    } finally {
      if (locked) restoreLock.release();
      // Compare results are stale after a restore
      s.compare = {};
      s.plan = null;
      s.dryRun = null;
      emitProgress(sessionId);
      logAction({
        userId: user.trackId || user._id,
        userName: user.name || 'Sudo Admin',
        role: user.role || 'sudo',
        action: 'System Restored From Backup',
        details: `${run.runId} ${run.status}: ${(run.totals && run.totals.back) || 0} back, ${(run.totals && run.totals.changed) || 0} changed, ${(run.totals && run.totals.removed) || 0} removed across ${items.length} collections. Snapshot ${run.snapshotId || 'none'}. Backup ${run.backupId || 'uploaded file'}.`,
        category: 'system',
        severity: 'critical',
        ip: reqMeta.ip || '',
        sessionId: user.sessionId || '',
        module: 'bulk',
        subType: 'restore'
      }).catch(() => {});
      if (notify) notifyReport(run, user);
    }
  });
  return { runId };
}

async function undo(runId, user, reqMeta = {}) {
  const run = await M.RestoreRun.findOne({ runId: String(runId) });
  if (!run) throw readable('Restore not found', 404);
  if (run.undoneAt) throw readable('This restore was already undone.', 409);
  if (!run.snapshotFileId) throw readable('This restore has no safety snapshot to put back.', 409);
  if (!run.undoUntil || run.undoUntil < new Date()) throw readable('Undo is only possible for 24 hours after a restore.', 409);
  if (restoreLock.isActive()) throw readable('Another restore is running. Wait for it to finish.', 409);
  const locked = restoreLock.acquire({ by: user.name || '', runId: run.runId + '-undo' });
  try {
    const snap = await readSnapshot(run.snapshotFileId);
    for (const [dataKey, docs] of Object.entries(snap.data || {})) {
      const entry = registry.resolve(dataKey);
      if (!entry || entry.volatile) continue;
      await replaceCollection(entry, docs);
    }
    if (Object.keys(snap.data || {}).some(k => (registry.resolve(k) || {}).model === 'Settings')) invalidateSettingsCache();
    if (countService.recountAll) {
      await Promise.resolve(countService.recountAll(user?.trackId || user?.name || 'restore_undo')).catch(() => {});
    }
    if (countService.invalidateCountCache) countService.invalidateCountCache();
    run.status = 'undone';
    run.undoneAt = new Date();
    run.undoneBy = user.name || 'Sudo Admin';
    await run.save();
    logAction({
      userId: user.trackId || user._id,
      userName: user.name || 'Sudo Admin',
      role: user.role || 'sudo',
      action: 'System Restore Undone',
      details: `${run.runId} undone: snapshot ${run.snapshotId} put back (${Object.keys(snap.data || {}).length} collections).`,
      category: 'system',
      severity: 'critical',
      ip: reqMeta.ip || '',
      module: 'bulk',
      subType: 'restore'
    }).catch(() => {});
    return { ok: true, runId: run.runId, snapshotId: run.snapshotId };
  } finally {
    if (locked) restoreLock.release();
  }
}

async function history() {
  const runs = await M.RestoreRun.find({}).sort({ startedAt: -1 }).limit(20).lean();
  return runs.map(r => ({
    runId: r.runId, when: r.startedAt, by: r.by, backupId: r.backupId, status: r.status,
    what: (r.collections || []).map(c => c.label).join(', '),
    totals: r.totals || {}, snapshotId: r.snapshotId,
    canUndo: Boolean(r.snapshotFileId && !r.undoneAt && r.undoUntil && new Date(r.undoUntil) > new Date()),
    undoUntil: r.undoUntil, undoneAt: r.undoneAt, undoneBy: r.undoneBy, error: r.error
  }));
}

async function backups() {
  const total = registry.backedUp().length;
  const records = await M.BackupRecord.find({}).sort({ createdAt: -1 }).limit(30).lean();
  return records.map(b => ({
    id: b.backupId, when: b.createdAt, kind: b.kind, by: b.by, sizeMB: b.sizeMB, note: b.note,
    collections: b.collectionsCount, format: b.collectionsCount >= total || b.schemaVersion >= registry.SCHEMA_VERSION ? 'all' : 'legacy',
    fromDrive: Boolean(b.driveFileId)
  }));
}

async function bufferForBackup(backupId) {
  const rec = await M.BackupRecord.findOne({ backupId: String(backupId) }).lean();
  if (!rec) throw readable('That backup isn’t listed any more.', 404);
  if (!rec.driveFileId) throw readable('This backup isn’t in Drive. Upload its .zip instead.', 409);
  const { downloadDriveFile } = require('../utils/googleDrive');
  const buf = await downloadDriveFile(rec.driveFileId);
  if (!buf) throw readable('The backup couldn’t be fetched from Drive. Upload its .zip instead.', 502);
  return buf;
}

function progressOf(sessionId, user) {
  getSession(sessionId, user);
  return progress.get(sessionId) || { status: 'idle' };
}

module.exports = { inspect, diff, plan, execute, undo, history, backups, bufferForBackup, progressOf, bus, getSession, _sessions: sessions, _openArchive: openArchive };
