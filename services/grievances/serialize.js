'use strict';

/**
 * The two ways a ticket leaves the server (G-S4). The filer view is built field by field, so a new
 * field on the model is never shown to a filer by accident.
 */
const { normStatus, normCategory, CATEGORY_LABELS, DECLINE_REASONS, OPEN_STATUSES } = require('./constants');
const { checkMove } = require('./transitions');

const str = v => (v ? String(v) : null);

function isOverdue(ticket, now = new Date()) {
  const status = normStatus(ticket.status);
  const due = ticket.due;
  if (!OPEN_STATUSES.includes(status) || status === 'waiting' || !due || !due.resolveBy) return false;
  return new Date(due.resolveBy) < now || Boolean(!ticket.firstReplyAt && due.replyBy && new Date(due.replyBy) < now);
}

function dueView(due) {
  if (!due || !due.resolveBy) return null;
  return { replyBy: due.replyBy, resolveBy: due.resolveBy, paused: Boolean(due.pausedAt) };
}

const attachmentView = a => ({ id: a.fileId, name: a.name, size: a.size });

function messageView(m) {
  return {
    id: str(m._id),
    kind: m.kind,
    author: { id: str(m.authorId), name: m.authorName, roleKey: m.authorRoleKey },
    body: m.body || '',
    event: m.kind === 'event' && m.event ? { type: m.event.type, from: m.event.from, to: m.event.to } : null,
    attachments: (m.attachments || []).map(attachmentView),
    createdAt: m.createdAt
  };
}

function common(ticket) {
  const category = normCategory(ticket.category);
  return {
    id: String(ticket._id),
    ticketNo: ticket.ticketNo || null,
    subject: ticket.subject,
    detail: ticket.detail,
    category,
    categoryLabel: CATEGORY_LABELS[category],
    priority: ticket.priority || 'Normal',
    status: normStatus(ticket.status),
    link: ticket.link && ticket.link.kind ? { kind: ticket.link.kind, id: ticket.link.id, label: ticket.link.label } : null,
    due: dueView(ticket.due),
    firstReplyAt: ticket.firstReplyAt || null,
    resolvedAt: ticket.resolvedAt || null,
    closedAt: ticket.closedAt || null,
    reopenCount: ticket.reopenCount || 0,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt || ticket.createdAt
  };
}

const person = p => (p ? { id: str(p._id || p.id), name: p.name, roleKey: p.roleKey || 'adm' } : null);

function toStaffView(ticket, { messages, assignee, watchers, filer, now = new Date() } = {}) {
  const decline = ticket.decline && ticket.decline.reason ? ticket.decline : null;
  const confirm = ticket.confirm && (ticket.confirm.askedAt || ticket.confirm.autoCloseAt) ? ticket.confirm : null;
  const view = Object.assign(common(ticket), {
    filer: Object.assign({ id: str(ticket.teacherId), name: ticket.teacherName || ticket.studentName || '', dept: ticket.teacherDept || '', roleKey: 'fac' }, filer || {}),
    deptId: str(ticket.deptId),
    assigneeId: str(ticket.assigneeId),
    assignee: person(assignee),
    watchers: watchers ? watchers.map(person) : (ticket.watchers || []).map(String),
    overdue: isOverdue(ticket, now),
    resolutionNote: ticket.resolutionNote || '',
    resolvedBy: ticket.resolvedBy || '',
    decline: decline ? { reason: decline.reason, label: DECLINE_REASONS[decline.reason], at: decline.at, by: decline.by } : null,
    confirm: confirm ? { askedAt: confirm.askedAt, confirmedAt: confirm.confirmedAt, autoCloseAt: confirm.autoCloseAt } : null
  });
  if (messages) view.messages = messages.map(messageView);
  return view;
}

function toFilerView(ticket, { messages, now = new Date(), cfg } = {}) {
  const view = common(ticket);
  const reason = ticket.decline && ticket.decline.reason;
  view.overdue = isOverdue(ticket, now);
  view.outcome = null;
  if (view.status === 'declined') {
    view.outcome = { type: 'declined', reason: DECLINE_REASONS[reason] || DECLINE_REASONS.other, message: ticket.resolutionNote || '' };
  } else if (view.status === 'resolved' || view.status === 'closed') {
    view.outcome = { type: 'resolved', message: ticket.resolutionNote || '', by: ticket.resolvedBy || '' };
  }
  view.confirmAsked = view.status === 'resolved' && Boolean(ticket.confirm && ticket.confirm.askedAt);
  view.canConfirm = !checkMove(ticket, 'closed', { by: 'filer', now, cfg });
  view.canReopen = view.status !== 'waiting' && !checkMove(ticket, 'progress', { by: 'filer', now, cfg });
  if (messages) {
    view.messages = messages
      .filter(m => m.kind === 'reply' || (m.kind === 'event' && m.event && m.event.type === 'status'))
      .map(m => {
        const out = messageView(m);
        delete out.author.id;
        return out;
      });
  }
  return view;
}

module.exports = { toStaffView, toFilerView, messageView, isOverdue };
