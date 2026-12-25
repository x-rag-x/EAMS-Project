'use strict';

/**
 * The front door most modules use. Each module describes its notice as a flat document (type, from,
 * toTeacherId, message, ...); this turns it into one notice in the inbox. Recipients are resolved by the
 * audience selectors from the ids the module took from the database.
 *
 * A notice that cannot be sent never fails the action that raised it. The result says how many people were
 * reached, so a sender that reports a count reports the real one.
 */
const mongoose = require('mongoose');
const notifyService = require('./index');
const audience = require('./audience');

// Tests set `always` so notices are raised without a live connection.
const options = { always: false };
const ROLE_KEYS = { sudo: 'sudo', sudoadmin: 'sudo', admin: 'adm', administrator: 'adm', hod: 'hod', teacher: 'fac', staff: 'fac', student: 'stu', coordinator: 'tt', ttc: 'tt', principal: 'prin', system: 'sys' };
const NOBODY = () => ({ _id: null, recipients: 0 });

const connected = () => options.always || mongoose.connection.readyState === 1;

function recipientsOf(doc, reason) {
  if (doc.toStudentId) return [audience.student(doc.toStudentId, reason)];
  if (doc.toTeacherId) return [audience.user(doc.toTeacherId, reason)];
  if (doc.toUserId) return [audience.userRef(doc.toUserId, reason)];
  if (doc.toTeacherTrackId) return [audience.teacherByTrackId(doc.toTeacherTrackId, reason)];
  if (doc.toStudentTrackId) return [audience.studentByTrackId(doc.toStudentTrackId, reason)];
  return [];
}

function actorOf(doc, opts = {}) {
  if (opts.actor && typeof opts.actor === 'object') {
    const role = String(opts.actor.roleKey || doc.fromRole || 'system').toLowerCase();
    const id = opts.actor.id || opts.actor._id || opts.actor.roleId || null;
    const model = opts.actor.model || (id ? (opts.actor.role === 'student' ? 'Student' : 'Teacher') : 'System');
    return {
      id: id ? String(id) : null,
      model,
      name: opts.actor.name || doc.from || 'Muster',
      roleKey: ROLE_KEYS[role] || opts.actor.roleKey || 'sys'
    };
  }
  const role = String(doc.fromRole || 'system').toLowerCase();
  return { id: null, model: 'System', name: doc.from || 'Muster', roleKey: ROLE_KEYS[role] || 'sys' };
}

/**
 * opts: { reason, to, subject, params, detail, actor, once, email }
 * `to` overrides the recipients; `detail: false` keeps the module's own sentence out of the notice;
 * `once` makes doc.dedupeKey a key that is never sent twice; `email: false` skips the email copy.
 */
async function raise(type, doc, opts = {}) {
  if (!connected()) return NOBODY();
  try {
    const once = Boolean(opts.once && doc.dedupeKey);
    if (once && await notifyService.alreadySent(doc.dedupeKey)) return NOBODY();
    const out = await notifyService.notify(type, {
      actor: actorOf(doc, opts),
      subject: opts.subject,
      params: Object.assign({ name: doc.from }, opts.detail === false ? {} : { detail: doc.message }, opts.params),
      to: opts.to || recipientsOf(doc, opts.reason || 'chosen'),
      dedupeKey: once ? doc.dedupeKey : undefined,
      priority: ['High', 'Urgent'].includes(doc.priority) ? doc.priority : undefined,
      email: opts.email,
      log: false // the action that raised it is already logged by its module
    });
    return { _id: out.eventId, recipients: out.recipients };
  } catch (err) {
    console.warn('[notify] failed', type, err.name, err.name === 'Error' ? err.message : '');
    return NOBODY();
  }
}

const sendNotice = (type, doc, opts) => raise(type, doc, opts);

/** One announcement to many people: one notice, one inbox row each. */
async function sendNotices(type, docs, opts = {}) {
  if (!docs.length) return NOBODY();
  const to = docs.flatMap(doc => recipientsOf(doc, opts.reason || 'broadcast'));
  return raise(type, docs[0], Object.assign({ to, params: { message: docs[0].message }, detail: false }, opts));
}

module.exports = { sendNotice, sendNotices, options, alreadySent: notifyService.alreadySent, settle: notifyService.settle };
