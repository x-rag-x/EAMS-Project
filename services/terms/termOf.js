'use strict';

/**
 * Which semester a class day belongs to, and whether its registers may still change. A register belongs to the term of
 * its CLASS DATE, not of the day it was typed in, so nobody sends the semester: it is worked out here.
 *
 * A batch without terms (the migration has not run for it) works as before, with the semester of the class.
 * A planned term is only a date somebody entered: it does not count here.
 */
const M = require('../../models');
const { normalizeYearRange } = require('../../utils/yearFormat');
const { toNumber, toRoman, yearOf } = require('../../utils/semester');
const { todayIST } = require('../../utils/institutionTime');
const modelHooks = require('../../utils/modelHooks');

/** A refusal the screens can show. */
function refusal(code, message) {
  return Object.assign(new Error(message), { status: 409, statusCode: 409, code });
}

const batchOf = cls => normalizeYearRange(cls && cls.batch);

/** The terms of a batch that have started or are booked, oldest first. */
const termsOfBatch = batch => M.Term.find({ batch: normalizeYearRange(batch), status: { $ne: 'planned' } }).sort({ startDate: 1 }).lean();

/** The term whose days contain this one. The days after the last teaching day still belong to it. */
const pick = (terms, day) => terms.filter(t => t.startDate <= day).at(-1) || null;

/** A class by any id a register may hold, or the class itself. */
async function classByRef(ref) {
  if (ref && ref.batch !== undefined && ref._id) return ref;
  const id = String(ref || '');
  if (!id) return null;
  const or = [{ trackId: id }, { classTrackId: id }];
  if (/^[0-9a-f]{24}$/i.test(id)) or.unshift({ _id: id });
  return M.Class.findOne({ $or: or }).select('batch year sem trackId').lean();
}

async function activeTerm(classRef) {
  const cls = await classByRef(classRef);
  return cls ? M.Term.findOne({ batch: batchOf(cls), status: 'active' }).lean() : null;
}

/** @param {string|object} classRef @param {Date|string} date */
async function termOf(classRef, date) {
  const cls = await classByRef(classRef);
  return cls ? pick(await termsOfBatch(cls.batch), todayIST(date)) : null;
}

/** What a register of a batch without terms is saved with. */
function termless(cls) {
  const sem = toNumber(cls.sem) || 1;
  return { sem, year: toNumber(String(cls.year || '').replace(/\s*year$/i, '')) || yearOf(sem), termId: null };
}
const asSaved = term => ({ sem: term.semester, year: term.yearOfStudy, termId: term.trackId });

function missing(cls, day, first) {
  return refusal('TERM_MISSING', `No semester of batch ${batchOf(cls)} covers ${day}. Its first semester here starts on ${first.startDate}. Ask the office to check Manage, Years.`);
}

/**
 * What a register of this class and day is saved with, whether or not it may still change.
 * @returns {Promise<{sem: number, year: number, termId: string|null}>}
 */
async function registerTerm(cls, date) {
  const terms = await termsOfBatch(cls.batch);
  if (!terms.length) return termless(cls);
  const day = todayIST(date);
  const term = pick(terms, day);
  if (!term) throw missing(cls, day, terms[0]);
  return asSaved(term);
}

/** A term that is over: its percentages are final. The night job closes it; the date alone is enough. */
const isClosed = (term, today = todayIST()) => term.status === 'closed' || (term.status === 'correcting' && !!term.correctionClosesOn && term.correctionClosesOn < today);

/**
 * Allows a change to the register of this class and day, or refuses it with the reason. Every place that writes a
 * register asks here first.
 * @param {string|object} classRef
 * @param {Date|string} date the class date
 * @returns {Promise<{sem: number, year: number, termId: string|null}>} what the register is saved with
 */
async function assertWritable(classRef, date) {
  const cls = await classByRef(classRef);
  if (!cls) return { sem: undefined, year: undefined, termId: null }; // the caller answers for a class that is not there
  const terms = await termsOfBatch(cls.batch);
  if (!terms.length) return termless(cls);
  const day = todayIST(date);
  const term = pick(terms, day);
  if (!term) throw missing(cls, day, terms[0]);
  const name = `Sem ${toRoman(term.semester)}`;
  if (isClosed(term)) throw refusal('TERM_CLOSED', `${name} is closed. Its attendance is final and cannot be changed.`);
  if (term.status === 'scheduled') throw refusal('TERM_SWITCH_PENDING', `${name} has not opened yet. Ask your HOD.`);
  if (term.status === 'active') {
    const own = await M.ClassTerm.findOne({ classId: cls._id, termId: term.trackId, attendanceOpen: false }).select('_id').lean();
    if (own) throw refusal('CLASS_NOT_READY', `The ${name} timetable of this class is not published yet, so attendance is closed. Ask your HOD.`);
  }
  return asSaved(term);
}

/**
 * Whether this day was refused before the switch, or while the class had no timetable, and can still be marked although
 * the normal limit has passed.
 */
async function inCatchUp(classRef, date) {
  const cls = await classByRef(classRef);
  const term = cls && await M.Term.findOne({ batch: batchOf(cls), status: 'active' }).select('trackId catchUp').lean();
  if (!term) return false;
  const own = await M.ClassTerm.findOne({ classId: cls._id, termId: term.trackId }).select('catchUp').lean();
  const [day, today] = [todayIST(date), todayIST()];
  return [term.catchUp, own && own.catchUp].some(c => Boolean(c && c.from) && c.from <= day && day <= c.to && today <= c.until);
}

const REFUSALS = ['TERM_CLOSED', 'TERM_SWITCH_PENDING', 'CLASS_NOT_READY', 'TERM_MISSING'];
const isRefusal = err => !!err && REFUSALS.includes(err.code);

/** The refusal for this class and day, or null when the register may change. */
async function whyFrozen(classRef, date) {
  try {
    await assertWritable(classRef, date);
    return null;
  } catch (err) {
    if (isRefusal(err)) return err;
    throw err;
  }
}

/** Stops a bulk delete that would reach into a semester whose attendance is final. `filter` selects registers. */
async function assertNoClosedRegisters(filter) {
  const closed = (await M.Term.find({ status: { $in: ['closed', 'correcting'] } }).lean()).filter(t => isClosed(t));
  if (!closed.length) return;
  const found = await M.ClassAttendance.findOne({ $and: [filter, { termId: { $in: closed.map(t => t.trackId) } }] }).select('termId').lean();
  if (!found) return;
  const term = closed.find(t => t.trackId === found.termId);
  throw refusal('TERM_CLOSED', `This would delete registers of Sem ${toRoman(term.semester)} of batch ${term.batch}, which is closed. Choose later dates.`);
}

/** The running term of each student, by the batch of their class: Map of student _id to term. No terms, no entry. */
async function runningTerms(students) {
  const classIds = [...new Set(students.map(s => String(s.classId || '')).filter(id => /^[0-9a-f]{24}$/i.test(id)))];
  const classes = classIds.length ? await M.Class.find({ _id: { $in: classIds } }).select('batch').lean() : [];
  const batches = new Map(classes.map(c => [String(c._id), batchOf(c)]));
  // A lateral-entry student can have a different batch on their own record: the class decides
  const of = s => batches.get(String(s.classId || '')) || normalizeYearRange(s.batch);
  const terms = await M.Term.find({ batch: { $in: [...new Set(students.map(of).filter(Boolean))] }, status: 'active' }).lean();
  const byBatch = new Map(terms.map(t => [t.batch, t]));
  return new Map(students.filter(s => byBatch.has(of(s))).map(s => [String(s._id), byBatch.get(of(s))]));
}

/**
 * The semester a correction of this student is saved in: the one asked for, the one of a day, or the running one.
 * @param {{classId: any, batch?: string}} student
 * @param {{termId?: string, date?: string}} [choice] a closed semester asked for by id is refused; a day in one falls back to the running one
 */
async function correctionTerm(student, { termId, date } = {}) {
  const cls = student.classId ? await M.Class.findById(student.classId).select('batch year sem trackId').lean() : null;
  if (!cls) return { semester: 1, termId: null };
  const terms = await termsOfBatch(cls.batch);
  if (!terms.length) return { semester: termless(cls).sem, termId: null };
  const open = terms.filter(t => ['active', 'correcting'].includes(t.status) && !isClosed(t));
  const saved = term => ({ semester: term.semester, termId: term.trackId });
  if (termId) {
    const asked = open.find(t => t.trackId === termId);
    if (!asked) throw refusal('TERM_CLOSED', 'This semester is closed. Its percentages are final.');
    return saved(asked);
  }
  const ofDay = date && open.find(t => t.trackId === pick(terms, todayIST(date))?.trackId);
  const term = ofDay || terms.find(t => t.status === 'active');
  if (!term) throw refusal('TERM_MISSING', `Batch ${batchOf(cls)} has no running semester.`);
  return saved(term);
}

modelHooks.assertWritable = assertWritable; // the save hook of ClassAttendance asks too

module.exports = {
  activeTerm, termOf, registerTerm, assertWritable, whyFrozen, isRefusal, isClosed, assertNoClosedRegisters,
  inCatchUp, runningTerms, correctionTerm, termsOfBatch, classByRef, pick
};
