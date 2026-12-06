/**
 * tests/archive/a01.test.js
 * Card A0.1: the archive data map names every collection that holds something about a student or a
 * class, and its queries only use fields that exist. No database.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { suite } = require('../helpers/harness');
const M = require('../../models');

const t = suite('Archive data map (A0.1)');
const load = () => require('../../services/archive/dataMap');

const FIELD = /(student(Id|Ids|TrackId|RegNo)\b|(^|\.)students$|markedStudents$|notifiedStudents$|registerNo$|regNo$|RegNo$|classIds?$|substituteRep|repStudent|recipientId$)/;

function pointsAtStudents(schema, seen = new Set()) {
  let found = false;
  schema.eachPath((name, type) => {
    const ref = (type.options && type.options.ref) || (type.caster && type.caster.options && type.caster.options.ref);
    if (FIELD.test(name) || ref === 'Student' || ref === 'Class') found = true;
    const sub = type.schema || (type.caster && type.caster.schema);
    if (sub && !seen.has(sub)) { seen.add(sub); if (pointsAtStudents(sub, seen)) found = true; }
  });
  return found;
}

const models = () => {
  const byName = new Map();
  for (const m of Object.values(M)) if (m && m.schema && m.modelName) byName.set(m.modelName, m);
  return byName;
};

const ctx = {
  batch: '2022-2026',
  graduateIds: [new mongoose.Types.ObjectId()],
  graduateTrackIds: ['TR-1'],
  graduateRegNos: ['7140'],
  arrearIds: [new mongoose.Types.ObjectId()],
  arrearTrackIds: ['TR-ARREAR'],
  grievanceIds: [new mongoose.Types.ObjectId()],
  solvedBefore: new Date('2026-09-01'),
  classIds: [new mongoose.Types.ObjectId()],
  classRefs: ['C1']
};

// True when `path` (possibly nested, e.g. "records.studentTrackId") exists in the schema.
function hasPath(schema, dotted) {
  if (dotted === '_id' || schema.path(dotted)) return true;
  const parts = dotted.split('.');
  for (let i = parts.length - 1; i > 0; i--) {
    const type = schema.path(parts.slice(0, i).join('.'));
    const sub = type && (type.schema || (type.caster && type.caster.schema));
    if (sub) return hasPath(sub, parts.slice(i).join('.'));
    if (type && type.instance === 'Mixed') return true;
  }
  return schema.pathType(dotted) === 'nested';
}

function queryKeys(query) {
  return Object.entries(query).flatMap(([k, v]) => (k === '$or' || k === '$and' ? v.flatMap(queryKeys) : [k]));
}

t.test('A0.1 every collection that points at a student or a class is in the map', () => {
  const listed = new Set(load().map(e => e.model));
  const missing = [...models()].filter(([, m]) => pointsAtStudents(m.schema)).map(([name]) => name).filter(name => !listed.has(name));
  assert.deepStrictEqual(missing, []);
});

t.test('A0.1 entries name real models once, say what happens and why', () => {
  const all = models();
  const seen = new Set();
  for (const e of load()) {
    assert.ok(all.has(e.model), `${e.model} is not a model`);
    assert.ok(!seen.has(e.model), `${e.model} is listed twice`);
    seen.add(e.model);
    assert.ok(['delete', 'pull', 'flag', 'timed', 'keep'].includes(e.action), `${e.model}: action`);
    assert.ok(['keep', 'remove', 'clear', 'class'].includes(e.arrear), `${e.model}: arrear`);
    assert.ok(e.reason && e.reason.length > 10, `${e.model}: reason`);
    assert.strictEqual(typeof e.archive, 'boolean', `${e.model}: archive`);
    if (e.action !== 'keep') assert.strictEqual(typeof e.select, 'function', `${e.model}: needs a query`);
  }
});

t.test('A0.1 queries use only fields that exist, and never match everything', () => {
  const all = models();
  for (const e of load().filter(x => x.select)) {
    const query = e.select(ctx);
    const keys = queryKeys(query);
    assert.ok(keys.length, `${e.model}: an empty query would match the whole collection`);
    for (const key of keys) assert.ok(hasPath(all.get(e.model).schema, key), `${e.model}: no field ${key}`);
  }
});

t.test('A0.1 children go first, then the student, then the sign-in', () => {
  const map = load();
  const order = name => map.find(e => e.model === name).deleteOrder;
  const children = map.filter(e => e.action === 'delete' && !['Student', 'User'].includes(e.model));
  for (const e of children) assert.ok(e.deleteOrder < order('Student'), `${e.model} must be removed before Student`);
  assert.ok(order('Student') < order('User'));
});

const entry = name => load().find(e => e.model === name);
const reaches = (name, trackId) => JSON.stringify(entry(name).select(ctx)).includes(trackId);

t.test('A0.1 owner decision 1: classes are flagged, registers go to the vault, arrears keep exams and totals', () => {
  assert.strictEqual(entry('Class').action, 'flag');
  assert.strictEqual(entry('Class').archive, false, 'no class or subject goes to the vault');
  for (const e of load().filter(x => /Subject|Assignment|^Class$/.test(x.model) && x.model !== 'ClassAttendance')) assert.strictEqual(e.archive, false, e.model);
  assert.strictEqual(entry('ClassAttendance').action, 'delete');
  assert.strictEqual(entry('ClassAttendance').archive, true);
  for (const name of ['StudentAttendance', 'AttendanceAdjustment', 'ExamAttendance']) {
    assert.strictEqual(entry(name).arrear, 'keep', name);
    assert.ok(!reaches(name, 'TR-ARREAR'), `${name} must not select arrear students`);
  }
  for (const name of ['Assignment', 'ClassSubjectSet', 'CurriculumAssignment', 'SemesterSubjectSet', 'Exam']) {
    assert.strictEqual(entry(name).action, 'keep', `${name}: the Classes and Subjects tabs and arrear exams still need it`);
  }
});

t.test('A0.1 owner decision 2: solved grievances move by their own daily job, all of them', () => {
  const g = entry('Grievance');
  assert.strictEqual(g.action, 'timed');
  assert.strictEqual(g.archive, true);
  const [solved, declined] = g.select(ctx).$or;
  assert.deepStrictEqual(solved.resolvedAt, { $lte: ctx.solvedBefore });
  assert.ok(solved.status.$in.includes('resolved') && solved.status.$in.includes('closed'));
  assert.ok(!solved.status.$in.includes('new'));
  // Declined ones move 3 months after they were declined.
  assert.ok(declined.status.$in.includes('declined') && declined.status.$in.includes('Cancelled'));
  assert.ok(JSON.stringify(declined).includes('decline.at') && JSON.stringify(declined).includes('cancelledAt'));
  assert.ok(!JSON.stringify(g.select(ctx)).includes('student'), 'teachers’ grievances too');
  assert.strictEqual(entry('GrievanceMessage').action, 'timed');
});

t.test('A0.1 owner decision 3: trust ledger and disputes of graduates and arrears go to the vault', () => {
  for (const name of ['TrustEvent', 'TrustDispute']) {
    assert.strictEqual(entry(name).action, 'delete');
    assert.strictEqual(entry(name).archive, true);
    assert.strictEqual(entry(name).arrear, 'remove');
    assert.ok(reaches(name, 'TR-ARREAR') && reaches(name, 'TR-1'), name);
  }
  assert.strictEqual(entry('Student').arrear, 'clear', 'an arrear student keeps the record, not the score');
  for (const name of ['LiveSessionsAtt', 'AttendanceEntitlement']) {
    assert.ok(reaches(name, 'TR-ARREAR'), `${name} is daily attendance`);
  }
});

t.test('A0.1 owner decision 4: import history is untouched', () => {
  assert.strictEqual(entry('BulkImportBatch').action, 'keep');
  assert.ok(!load().toMarkdown().includes('Import history.** Bulk import batches still'));
});

t.test('A0.1 the document for approval matches the map', () => {
  const { toMarkdown } = load();
  const file = path.join(__dirname, '../../docs/archive-data-map.md');
  if (!fs.existsSync(file)) return; // docs/ is not kept in git
  assert.strictEqual(fs.readFileSync(file, 'utf8').split(String.fromCharCode(13)).join(''), toMarkdown());
});

t.run().then(() => process.exit(process.exitCode || 0));
