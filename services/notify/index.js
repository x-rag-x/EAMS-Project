'use strict';

/**
 * The only writer of the notification collections (muster-features Notifications §4, N-S6).
 * Every read and state change takes `mine`, built from the signed-in user alone (N-S3).
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { logAction } = require('../../utils/logAction');
const { TYPES, CATEGORIES } = require('./types');
const { render, plain } = require('./render');
const audience = require('./audience');
const { deliver } = require('./deliver');
const socket = require('./socket');
const { TARGETS, pathFor } = require('./actions');

const STUDENT_MAY_SEND = ['leave.requested', 'od.requested'];
const SYSTEM_ONLY = /^(sec|sys)\./;

function assertActorMaySend(type, actor) {
  const model = (actor && actor.model) || 'System';
  if (SYSTEM_ONLY.test(type) && model !== 'System') throw new Error(`Only Muster itself sends ${type}`);
  if (model === 'Student' && !STUDENT_MAY_SEND.includes(type)) throw new Error(`A student cannot send ${type}`);
}

async function unreadCount(recipientId, recipientModel) {
  return M.Inbox.countDocuments({ recipientId, recipientModel, state: 'unread' });
}

async function push(rows) {
  for (const row of rows) {
    if (!socket.hasListener(row.recipientModel, row.recipientId)) continue;
    const count = await unreadCount(row.recipientId, row.recipientModel);
    socket.emit(row.recipientModel, row.recipientId, { kind: 'inbox', count, latestId: String(row._id) });
  }
}

/**
 * notify(type, { actor, subject, params, to, dedupeKey, priority, email })
 * `to` is a list of results from the audience selectors (arrays or promises of arrays).
 * `email: false` skips the email copy, for a module that already writes its own.
 */
async function notify(type, { actor, subject, params, to, dedupeKey, priority, email, log = true } = {}) {
  const def = Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type] : null;
  if (!def) throw new Error(`Unknown notification type: ${plain(type, 64)}`);
  assertActorMaySend(type, actor);

  const picked = (await Promise.all([].concat(to || []))).flat();
  if (picked.some(entry => !audience.isSelected(entry))) {
    throw new Error('Recipients must come from an audience selector');
  }
  let recipients = await audience.finalize(picked);
  // The person who did it isn't told about it, except for security, system and finished import results.
  if (actor && actor.id && !/^(sec\.|sys\.|bulk\.import_)/.test(type)) {
    recipients = recipients.filter(r => !(r.id === String(actor.id) && r.model === actor.model));
  }
  if (!recipients.length) return { eventId: null, recipients: 0 };

  if (dedupeKey) {
    const existing = await M.NotificationEvent.findOne({ dedupeKey }).lean();
    if (existing) return { eventId: existing._id, recipients: 0 };
  }

  const { title, body } = render(type, params);
  // Buttons appear only when there is a module route that can carry them out.
  const offered = subject && TARGETS[subject.kind] ? def.actions.filter(a => TARGETS[subject.kind][a]) : [];
  let event;
  try {
    event = await M.NotificationEvent.create({
      type,
      category: def.category,
      priority: priority || def.priority,
      actor: actor ? { id: actor.id || null, model: actor.model || 'System', name: plain(actor.name, 120), roleKey: actor.roleKey || '' } : { model: 'System', name: 'Muster', roleKey: 'sys' },
      subject: subject ? { kind: subject.kind || '', id: String(subject.id || ''), label: plain(subject.label, 200) } : {},
      title,
      body,
      actions: offered,
      ...(dedupeKey ? { dedupeKey } : {})
    });
  } catch (err) {
    if (err && err.code === 11000) return { eventId: null, recipients: 0 };
    throw err;
  }

  const rows = recipients.map(r => ({
    eventId: event._id,
    recipientId: r.id,
    recipientModel: r.model,
    category: def.category,
    title,
    body,
    reason: r.reason,
    needsAction: offered.length > 0 && !def.optional
  }));
  const inserted = await M.Inbox.insertMany(rows, { ordered: false });

  // Delivery outside the request: a slow mail server must not slow the action that raised the notice.
  setImmediate(() => {
    if (email !== false) deliver(def, title, recipients).catch(err => console.warn('[notify] delivery failed', type, err.name));
    push(inserted).catch(err => console.warn('[notify] socket push failed', type, err.name));
  });

  if (log) {
    await logAction(
      (actor && actor.id) || 'system', (actor && actor.name) || 'Muster', (actor && actor.roleKey) || 'system',
      'Notice Sent', `${type} ${event._id} recipients=${rows.length}`, 'data', 'info', '', '',
      { module: 'system', subType: 'action' }
    );
  }
  return { eventId: event._id, recipients: rows.length };
}

/**
 * Has a once-only notice already gone out? A key may carry a suffix after `#`, so a notice that repeats on
 * purpose (a clash, once a day) is found by its base key. Old rows count too: they were sent.
 */
async function alreadySent(dedupeKey, { since } = {}) {
  if (!dedupeKey || mongoose.connection.readyState !== 1) return false;
  // '$' is the character after '#', so this range is "key#anything" and stays on the index.
  const filter = { $or: [{ dedupeKey }, { dedupeKey: { $gte: `${dedupeKey}#`, $lt: `${dedupeKey}$` } }] };
  if (since) filter.createdAt = { $gte: since };
  if (await M.NotificationEvent.exists(filter)) return true;
  const old = { dedupeKey };
  if (since) old.createdAt = { $gte: since };
  return Boolean(await M.Notification.exists(old));
}

async function closeRows(filter, set) {
  const rows = await M.Inbox.find(filter).select('_id recipientId recipientModel').lean();
  if (!rows.length) return 0;
  const res = await M.Inbox.updateMany({ _id: { $in: rows.map(r => r._id) }, 'actionDone.at': null }, { $set: set });
  setImmediate(() => push(rows).catch(err => console.warn('[notify] socket push failed', err.name)));
  return res.modifiedCount || 0;
}

/**
 * The request behind a notice was decided somewhere else: stop asking for an answer.
 * `kind` and `id` take one value or several, `recipientId` limits it to one person, `archive` takes the
 * notice out of the list (a withdrawn request). Never throws: the decision itself already went through.
 */
async function settle({ kind, id, recipientId, archive = false } = {}) {
  const ids = [].concat(id || []).map(String);
  if (!kind || !ids.length || mongoose.connection.readyState !== 1) return 0;
  try {
    const events = await M.NotificationEvent.find({ 'subject.id': { $in: ids }, 'subject.kind': { $in: [].concat(kind) } }).select('_id').lean();
    if (!events.length) return 0;
    const now = new Date();
    const filter = { eventId: { $in: events.map(e => e._id) }, needsAction: true, 'actionDone.at': null, state: { $ne: 'archived' } };
    if (recipientId) filter.recipientId = recipientId;
    return await closeRows(filter, Object.assign(
      { needsAction: false, actionDone: { action: '', at: now, result: 'settled' } },
      archive ? { state: 'archived', archivedAt: now } : { state: 'read', readAt: now }
    ));
  } catch (err) {
    console.warn('[notify] settle failed', err.name);
    return 0;
  }
}

/** Marks notices of a type resolved when their key starts with `keyPrefix` and is no longer in `keep`. */
async function retire({ type, keyPrefix, keep = new Set() } = {}) {
  if (!type || !keyPrefix || mongoose.connection.readyState !== 1) return 0;
  const events = await M.NotificationEvent.find({ type, dedupeKey: new RegExp(`^${escapeRegex(keyPrefix)}`) }).select('_id dedupeKey').lean();
  const gone = events.filter(e => !keep.has(e.dedupeKey.split('#')[0])).map(e => e._id);
  if (!gone.length) return 0;
  const now = new Date();
  return closeRows({ eventId: { $in: gone }, 'actionDone.at': null, state: { $ne: 'archived' } },
    { state: 'read', readAt: now, actionDone: { action: '', at: now, result: 'resolved' } });
}

const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function filterFor(mine, { tab = 'all', cat, q } = {}) {
  const filter = Object.assign({}, mine);
  if (tab === 'unread') filter.state = 'unread';
  else filter.state = { $ne: 'archived' };
  if (tab === 'action') {
    filter.needsAction = true;
    filter['actionDone.at'] = null;
  }
  if (cat && CATEGORIES.includes(cat)) filter.category = cat;
  if (q) {
    const rx = new RegExp(escapeRegex(String(q).slice(0, 80)), 'i');
    filter.$or = [{ title: rx }, { body: rx }];
  }
  return filter;
}

function toView(row, event, access) {
  const done = row.actionDone && row.actionDone.at ? row.actionDone : null;
  return {
    id: String(row._id),
    category: row.category,
    type: event ? event.type : '',
    priority: event ? event.priority : 'Normal',
    actor: event && event.actor ? { name: event.actor.name, roleKey: event.actor.roleKey } : { name: 'Muster', roleKey: 'sys' },
    subject: event && event.subject ? { kind: event.subject.kind, label: event.subject.label } : null,
    canOpen: Boolean(event && pathFor({
      type: event.type, kind: event.subject && event.subject.kind, model: row.recipientModel, reason: row.reason && row.reason.code, access
    })),
    title: row.title,
    body: row.body,
    reason: row.reason ? { code: row.reason.code, params: row.reason.params || {} } : null,
    state: row.state,
    actions: !done && event && (row.needsAction || (TYPES[event.type] || {}).optional) ? event.actions : [],
    asks: Boolean(row.needsAction && !done), // false for a button that is only offered
    actionDone: done ? { action: done.action, at: done.at, result: done.result } : null,
    createdAt: row.createdAt
  };
}

/** `access` is the reader's page access; it decides whether a notice offers "Open". */
async function list(mine, query, { access } = {}) {
  const page = query.page || 1;
  const limit = query.limit || 50;
  const filter = filterFor(mine, query);
  if (query.noticeType) {
    const matchingEvents = await M.NotificationEvent.find({ type: String(query.noticeType) }).select('_id').lean();
    const ids = matchingEvents.map(e => e._id);
    if (!ids.length) {
      return { data: [], meta: { page, limit, total: 0, pages: 0 } };
    }
    filter.eventId = { $in: ids };
  }
  const [rows, total] = await Promise.all([
    M.Inbox.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    M.Inbox.countDocuments(filter)
  ]);
  const events = rows.length
    ? await M.NotificationEvent.find({ _id: { $in: rows.map(r => r.eventId) } }).lean()
    : [];
  const byId = new Map(events.map(e => [String(e._id), e]));
  return {
    data: rows.map(r => toView(r, byId.get(String(r.eventId)), access)),
    meta: { page, limit, total, pages: Math.ceil(total / limit) }
  };
}

async function summary(mine) {
  const live = Object.assign({}, mine, { state: { $ne: 'archived' } });
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [unread, needsYou, week, ...perCategory] = await Promise.all([
    M.Inbox.countDocuments(Object.assign({}, mine, { state: 'unread' })),
    M.Inbox.countDocuments(filterFor(mine, { tab: 'action' })),
    M.Inbox.countDocuments(Object.assign({}, live, { createdAt: { $gte: weekAgo } })),
    ...CATEGORIES.map(c => M.Inbox.countDocuments(Object.assign({}, live, { category: c })))
  ]);
  const byCategory = {};
  CATEGORIES.forEach((c, i) => { if (perCategory[i]) byCategory[c] = perCategory[i]; });
  return { unread, needsYou, week, byCategory };
}

async function markRead(mine, { ids, cat } = {}) {
  const filter = Object.assign({}, mine, { state: 'unread' });
  if (ids && ids.length) filter._id = { $in: ids };
  if (cat && CATEGORIES.includes(cat)) filter.category = cat;
  const res = await M.Inbox.updateMany(filter, { $set: { state: 'read', readAt: new Date() } });
  return res.modifiedCount || 0;
}

const MOVES = {
  unread:  () => ({ state: 'unread', readAt: null }),
  archive: () => ({ state: 'archived', archivedAt: new Date() }),
  restore: () => ({ state: 'read', archivedAt: null, readAt: new Date() })
};

/** Changes one of my rows; null when the id isn't mine. */
async function setState(mine, id, move) {
  return (await setStates(mine, [id], move)) ? { id: String(id) } : null;
}

/** Changes several of my rows and returns how many were mine. */
async function setStates(mine, ids, move) {
  const res = await M.Inbox.updateMany(Object.assign({ _id: { $in: ids } }, mine), { $set: MOVES[move]() });
  return res.matchedCount || 0;
}

module.exports = { notify, list, summary, markRead, setState, setStates, unreadCount, alreadySent, settle, retire, audience, assertActorMaySend };
