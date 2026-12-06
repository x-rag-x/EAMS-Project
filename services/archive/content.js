'use strict';

/**
 * What goes into an archive: the documents the data map moves, grouped into vault chunks by student
 * and class. Chunks are gzipped Extended JSON, so ids and dates survive the round trip.
 */
const { gzipSync, gunzipSync } = require('zlib');
const { EJSON } = require('bson');
const map = require('./dataMap');
const { modelByName } = require('./context');
const { token } = require('./crypto');

const SECRETS = new Set(['password', 'passwordHistory', 'hash', 'refreshHash', 'authToken']);
const BUNDLE = 100;

const pack = value => gzipSync(Buffer.from(EJSON.stringify(value)));
const unpack = buffer => EJSON.parse(gunzipSync(buffer).toString('utf8'));

/** Map entries a batch run removes or takes rows out of, children first. */
const moving = () => map.filter(e => e.action === 'delete' || e.action === 'pull').sort((a, b) => a.deleteOrder - b.deleteOrder);

/** Fields a schema hides by default, so the safety snapshot can restore documents exactly. */
function hiddenFields(model) {
  const out = [];
  model.schema.eachPath((name, type) => { if (type.options && type.options.select === false) out.push('+' + name); });
  return out.join(' ');
}

async function collect(ctx, entries = moving()) {
  const docs = {};
  for (const entry of entries) {
    const model = modelByName(entry.model);
    const query = model.find(entry.select(ctx));
    const hidden = hiddenFields(model);
    docs[entry.model] = await (hidden ? query.select(hidden) : query).lean();
  }
  return docs;
}

function withoutSecrets(value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !SECRETS.has(k)).map(([k, v]) => [k, withoutSecrets(v)]));
}

const text = v => (v === undefined || v === null ? '' : String(v));

/** Everything a vault holds, as items: { model, doc, student?, classRef? }. Pulled rows are one item each. */
function itemsOf(ctx, docs) {
  const people = [...ctx.graduates, ...ctx.arrears];
  const byKey = new Map();
  for (const s of people) {
    byKey.set(text(s._id), text(s._id));
    if (s.trackId) byKey.set(s.trackId, text(s._id));
  }
  const classOf = new Map();
  for (const c of ctx.classes) {
    classOf.set(text(c._id), text(c._id));
    if (c.trackId && ctx.classRefs.includes(c.trackId)) classOf.set(c.trackId, text(c._id));
  }
  const ownerOf = doc => [doc.studentId, doc.userId, doc.recipientId, doc.toStudentId, doc.studentTrackId, doc.trackId, doc.uploadedBy, doc._id]
    .map(v => byKey.get(text(v))).find(Boolean);
  const classRefOf = doc => [doc.classId, ...(doc.classIds || []), doc.primaryClassId].map(v => classOf.get(text(v))).find(Boolean);

  const items = [];
  for (const entry of moving()) {
    if (!entry.archive) continue;
    for (const doc of docs[entry.model] || []) {
      if (entry.action === 'pull') {
        for (const row of (doc[entry.array] || []).filter(item => entry.matches(item, ctx))) {
          const source = Object.assign({}, doc);
          delete source[entry.array];
          items.push({ model: entry.model, doc: { from: withoutSecrets(source), row: withoutSecrets(row) }, student: ownerOf(row), classRef: classRefOf(row) });
        }
        continue;
      }
      const clean = withoutSecrets(doc);
      if (entry.model === 'ClassAttendance') items.push({ model: entry.model, doc: clean, classRef: classRefOf(doc), register: true });
      else {
        const student = entry.arrear === 'class' ? undefined : ownerOf(doc);
        items.push({ model: entry.model, doc: clean, student, classRef: student ? undefined : classRefOf(doc) });
      }
    }
  }
  return items;
}

const grouped = list => list.reduce((out, item) => {
  (out[item.model] = out[item.model] || []).push(item.doc);
  return out;
}, {});

/**
 * Builds the vault chunks. Returns { chunks, refs } where refs says which chunk holds each student.
 */
function buildChunks(ctx, docs) {
  const items = itemsOf(ctx, docs);
  const deptOf = new Map(ctx.classes.map(c => [text(c._id), c.deptCode || c.deptName || '']));
  const classNameOf = new Map(ctx.classes.map(c => [text(c._id), c.name]));
  const people = [...ctx.graduates.map(s => [s, 'graduated']), ...ctx.arrears.map(s => [s, 'arrear'])];
  // Arrear students keep their totals in Muster, so only graduates have one in the export.
  const overall = new Map((docs.StudentAttendance || []).map(a => [a.studentTrackId, a.overallPercentage]));

  const roster = {
    students: people.map(([s, outcome]) => ({
      ref: text(s._id), name: s.fullName, regNo: s.registerNo, trackId: s.trackId, outcome,
      classRef: text(s.classId), className: classNameOf.get(text(s.classId)) || '', deptCode: deptOf.get(text(s.classId)) || '', batch: ctx.batch,
      attendance: overall.has(s.trackId) ? overall.get(s.trackId) : null
    })),
    classes: ctx.classes.map(c => ({ ref: text(c._id), name: c.name, deptCode: c.deptCode || c.deptName || '', sem: c.sem }))
  };

  const chunks = [{ name: 'roster', records: 0, data: pack(roster) }];
  const refs = new Map();
  for (let i = 0; i < people.length; i += BUNDLE) {
    const name = `students/${String(i / BUNDLE + 1).padStart(4, '0')}`;
    let records = 0;
    const bundle = people.slice(i, i + BUNDLE).map(([s, outcome]) => {
      const mine = items.filter(x => x.student === text(s._id));
      records += mine.length;
      refs.set(text(s._id), name);
      return { ref: text(s._id), outcome, records: grouped(mine) };
    });
    chunks.push({ name, records, data: pack({ students: bundle }) });
  }
  for (const c of ctx.classes) {
    const ref = text(c._id);
    const rest = items.filter(x => !x.student && x.classRef === ref && !x.register);
    const registers = items.filter(x => x.register && x.classRef === ref);
    chunks.push({ name: `classes/${ref}`, records: rest.length, data: pack({ ref, records: grouped(rest) }) });
    chunks.push({ name: `attendance/${ref}`, records: registers.length, data: pack({ ref, records: grouped(registers) }) });
  }
  const other = items.filter(x => !x.student && !x.classRef);
  if (other.length) chunks.push({ name: 'other/0001', records: other.length, data: pack({ records: grouped(other) }) });

  return { chunks, refs, expected: countItems(items) };
}

function countItems(items) {
  return items.reduce((out, x) => { out[x.model] = (out[x.model] || 0) + 1; return out; }, {});
}

/** Items per model found in the decrypted chunks of an opened vault. */
function countVault(vault) {
  const out = {};
  const add = records => Object.entries(records || {}).forEach(([model, list]) => { out[model] = (out[model] || 0) + list.length; });
  for (const chunk of vault.header.chunks) {
    const data = unpack(vault.chunk(chunk.name));
    if (chunk.name === 'roster') continue;
    if (chunk.name.startsWith('students/')) data.students.forEach(s => add(s.records));
    else add(data.records);
  }
  return out;
}

const words = name => String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2);

/** Keyed search tokens for one graduate (A-S7). */
function studentTokens(student, keys) {
  const reg = String(student.registerNo || '').toUpperCase();
  const prefixes = [];
  for (let n = 6; n <= Math.min(12, reg.length); n++) prefixes.push(`regp:${reg.slice(0, n)}`);
  return [...new Set([...words(student.fullName).map(w => `name:${w}`), `reg:${reg}`, ...prefixes])].map(v => token(v, keys));
}

function indexEntries(ctx, refs, keys) {
  return [
    ...ctx.graduates.map(s => ({ kind: 'student', ref: text(s._id), chunk: refs.get(text(s._id)), tokens: studentTokens(s, keys) })),
    ...ctx.classes.map(c => ({ kind: 'class', ref: text(c._id), chunk: `classes/${text(c._id)}`, tokens: [token(`class:${String(c.name).toLowerCase()}`, keys)] }))
  ];
}

module.exports = { moving, collect, buildChunks, countVault, indexEntries, studentTokens, words, pack, unpack, hiddenFields };
