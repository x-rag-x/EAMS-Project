'use strict';

/**
 * Dual write (N2). Each module still describes its notice the old way; this keeps the old
 * `Notification` row for the screens that read it (until card N4.4) and raises the new notice.
 * Recipients are resolved by the audience selectors from the ids the module took from the database.
 */
const mongoose = require('mongoose');
const M = require('../../models');
const notifyService = require('./index');
const audience = require('./audience');

// Tests set `always` so notices are raised without a live connection.
const options = { always: false };
const ROLE_KEYS = { sudo: 'sudo', sudoadmin: 'sudo', admin: 'adm', hod: 'hod', teacher: 'fac', staff: 'fac', student: 'stu', coordinator: 'tt', principal: 'prin', system: 'sys' };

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
 * opts: { reason, to, subject, params, detail }
 * `to` overrides the recipients; `detail: false` keeps the old message out of the new notice.
 */
async function raise(type, doc, opts = {}) {
  if (!connected()) return null;
  const to = opts.to || recipientsOf(doc, opts.reason || 'chosen');
  const params = Object.assign({ name: doc.from }, opts.detail === false ? {} : { detail: doc.message }, opts.params);
  return notifyService.notify(type, {
    actor: actorOf(doc, opts),
    subject: opts.subject,
    params,
    to,
    priority: ['High', 'Urgent'].includes(doc.priority) ? doc.priority : undefined,
    log: false // the action that raised it is already logged by its module
  });
}

const safely = (type, promise) => promise.catch(err => console.warn('[notify] failed', type, err.name));

async function sendNotice(type, doc, opts) {
  const raised = safely(type, raise(type, doc, opts));
  try {
    return await M.Notification.create(doc);
  } finally {
    await raised;
  }
}

/** One announcement to many people: many old rows, one new notice. */
async function sendNotices(type, docs, opts = {}) {
  if (docs.length && connected()) {
    const to = docs.flatMap(doc => recipientsOf(doc, opts.reason || 'broadcast'));
    await safely(type, raise(type, docs[0], Object.assign({ to, params: { message: docs[0].message }, detail: false }, opts)));
  }
  return M.Notification.insertMany(docs);
}

module.exports = { sendNotice, sendNotices, options };
