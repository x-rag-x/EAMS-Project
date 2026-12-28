'use strict';

/**
 * Reading the vault (card A2). Only the header and the chunk that is needed are downloaded, by byte
 * range, and nothing decrypted is written anywhere (A-S5). Restore puts one graduate back.
 */
const bcrypt = require('@node-rs/bcrypt');
const M = require('../../models');
const cfg = require('../../config');
const C = require('./crypto');
const { unpack, words, hiddenFields } = require('./content');
const map = require('./dataMap');
const { modelByName } = require('./context');
const { mongoStore } = require('./store');
const { ArchiveError } = require('./batches');
const { generatePassword } = require('../students/account');

const MIN_DIGITS = 6;
const MAX_RESULTS = 50;
const missing = () => new ArchiveError(404, 'NOT_FOUND', 'That record is not in the vault');

async function loadArchive(archiveId) {
  const archive = await M.Archive.findOne({ archiveId, status: { $in: ['active', 'integrity_failed'] } }).lean();
  if (!archive || !archive.parts || !archive.parts.length) throw new ArchiveError(404, 'NOT_FOUND', 'No such archive');
  return archive;
}

/** One reader per request: the header is fetched once, each chunk once. */
function openArchive(drive, archive, keys = C.loadKeys()) {
  const part = archive.parts[0];
  let head = null;
  const cache = new Map();
  async function header() {
    if (head) return head;
    const start = await drive.download(part.driveFileId, { start: 0, length: C.PREFIX });
    const size = C.headerSize(start);
    const full = await drive.download(part.driveFileId, { start: 0, length: size });
    head = C.readHeader(full, keys);
    if (head.header.archiveId !== archive.archiveId || head.header.hmac !== part.headerHmac) throw new ArchiveError(409, 'TAMPERED', 'This archive file does not match its record');
    return head;
  }
  return {
    async chunk(name) {
      if (cache.has(name)) return cache.get(name);
      const { header: h, dataStart } = await header();
      const meta = h.chunks.find(c => c.name === name);
      if (!meta) throw missing();
      const bytes = await drive.download(part.driveFileId, { start: dataStart + meta.offset, length: meta.length });
      const value = unpack(C.decryptChunk(h, name, bytes, part.wrappedKey, keys));
      cache.set(name, value);
      return value;
    }
  };
}

async function roster(drive, archiveId) {
  const archive = await loadArchive(archiveId);
  const reader = openArchive(drive, archive);
  return { archive, reader, data: await reader.chunk('roster') };
}

/** Where a person's full record is: found through the index, so nothing else is decrypted. */
async function studentRecord(drive, archiveId, ref) {
  const { archive, reader, data } = await roster(drive, archiveId);
  const person = (data.students || []).find(s => s.ref === ref);
  if (!person) throw missing();
  const position = data.students.indexOf(person);
  const chunk = await reader.chunk(`students/${String(Math.floor(position / 100) + 1).padStart(4, '0')}`);
  const record = (chunk.students || []).find(s => s.ref === ref);
  if (!record) throw missing();
  return { archive, person, records: record.records || {} };
}

/** Turns a search box into keyed tokens (A-S7). */
function searchTokens(q, keys) {
  const text = String(q || '').trim();
  if (/^GRV-(?:\d+|\d{2}-\d{6,})$/i.test(text)) return [C.token(`ticket:${text.toUpperCase()}`, keys)];
  const compact = text.replace(/\s+/g, '').toUpperCase();
  if (/\d/.test(compact) && /^[A-Z0-9]+$/.test(compact) && /\d{3,}/.test(compact)) {
    if (compact.length < MIN_DIGITS) throw new ArchiveError(400, 'TOO_SHORT', `Type at least ${MIN_DIGITS} characters of the register number`);
    return [C.token(compact.length > 12 ? `reg:${compact}` : `regp:${compact}`, keys)];
  }
  const parts = words(text);
  if (!parts.length) throw new ArchiveError(400, 'TOO_SHORT', 'Type a name or a register number');
  return parts.map(w => C.token(`name:${w}`, keys));
}

async function search(drive, q) {
  const keys = C.loadKeys();
  const tokens = searchTokens(q, keys);
  const hits = await M.ArchiveIndex.find({ kind: { $in: ['student', 'grievance'] }, tokens: { $all: tokens } }).limit(MAX_RESULTS).lean();
  const readers = new Map();
  const out = [];
  for (const hit of hits) {
    if (!readers.has(hit.archiveId)) {
      readers.set(hit.archiveId, await roster(drive, hit.archiveId).catch(() => null));
    }
    const found = readers.get(hit.archiveId);
    if (!found) continue;
    const list = hit.kind === 'grievance' ? found.data.grievances : found.data.students;
    const row = (list || []).find(x => x.ref === hit.ref);
    if (row) out.push(Object.assign({ archiveId: hit.archiveId, kind: hit.kind }, row));
  }
  return out;
}

/** A class: its archived timetable and registers, with the subjects and staff still in Muster. */
async function classRecord(drive, archiveId, ref) {
  const { reader, data } = await roster(drive, archiveId);
  const entry = (data.classes || []).find(c => c.ref === ref);
  if (!entry) throw missing();
  const [own, registers, assignments] = await Promise.all([
    reader.chunk(`classes/${ref}`),
    reader.chunk(`attendance/${ref}`),
    M.Assignment.find({ classId: ref }).limit(100).lean()
  ]);
  return {
    class: entry,
    records: own.records || {},
    registers: (registers.records && registers.records.ClassAttendance) || [],
    assignments: assignments.map(a => ({ subjectId: String(a.subjectId || ''), subjectName: a.subjectName || '', teacherName: a.teacherName || '' })),
    stillInMuster: (data.students || []).filter(s => s.classRef === ref && s.outcome === 'arrear').map(s => ({ name: s.name, regNo: s.regNo }))
  };
}

async function grievanceRecord(drive, archiveId, ref) {
  const { reader, data } = await roster(drive, archiveId);
  const position = (data.grievances || []).findIndex(g => g.ref === ref);
  if (position < 0) throw missing();
  return reader.chunk(`grievances/${String(position + 1).padStart(4, '0')}`);
}

/**
 * Puts one graduate back into Muster from the vault. Their old password is not in the vault, so a
 * random one is set and they sign in only after an admin resets it.
 */
async function restoreStudent(drive, archiveId, ref, { store = mongoStore } = {}) {
  const { archive, person, records } = await studentRecord(drive, archiveId, ref);
  if (person.outcome !== 'graduated') throw new ArchiveError(409, 'STILL_HERE', 'This student never left Muster');
  const student = records.Student && records.Student[0];
  if (!student) throw missing();
  const clash = await M.Student.countDocuments({ $or: [{ _id: student._id }, { registerNo: student.registerNo }] });
  if (clash) throw new ArchiveError(409, 'ALREADY_BACK', 'This student is already in Muster');
  if (await M.User.countDocuments({ username: student.username })) throw new ArchiveError(409, 'USERNAME_TAKEN', 'Their username is now used by someone else');

  const password = await bcrypt.hash(generatePassword(24), cfg.BCRYPT_ROUNDS);
  await store.insert(M.Student, [Object.assign({}, student, { password, mustChangePassword: true })]);
  await store.insert(M.User, [{ _id: new (require('mongoose').Types.ObjectId)(), username: student.username, role: 'student', trackId: student.trackId, status: 'active', online: false, failedLogins: 0 }]);

  for (const entry of map.filter(e => e.archive && (e.action === 'delete' || e.action === 'pull') && e.model !== 'Student')) {
    const list = records[entry.model] || [];
    if (!list.length) continue;
    const model = modelByName(entry.model);
    if (entry.action === 'delete') {
      // The class registers stay in the vault, so the restored totals are kept as they are.
      const docs = entry.model === 'StudentAttendance' ? list.map(d => Object.assign({}, d, { frozenAt: new Date() })) : list;
      await store.insert(model, docs);
      continue;
    }
    // A row taken out of a shared document goes back into it.
    for (const { from, row } of list) {
      const doc = await model.findById(from._id).select(hiddenFields(model)).lean();
      const base = doc || from;
      await store.replace(model, Object.assign({}, base, { [entry.array]: [...(base[entry.array] || []), row] }));
    }
  }
  return { archive, trackId: student.trackId, id: String(student._id) };
}

module.exports = { loadArchive, openArchive, roster, studentRecord, classRecord, grievanceRecord, search, searchTokens, restoreStudent };
