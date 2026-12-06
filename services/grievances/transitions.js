'use strict';

/**
 * Which status moves exist and who may make them (G-S5). `admin` handles the ticket, `filer` raised
 * it, `system` is the auto-close job. Everything not listed answers 409 BAD_TRANSITION.
 */
const { STATUSES, normStatus } = require('./constants');
const { computeDue, pauseDue, resumeDue, DEFAULTS } = require('./due');

const MOVES = {
  admin: {
    new: ['progress', 'waiting', 'resolved', 'declined'],
    progress: ['waiting', 'resolved', 'declined'],
    waiting: ['resolved', 'declined']
  },
  // A ticket auto-closed after 3 days can still be reopened inside the reopen window.
  filer: { waiting: ['progress'], resolved: ['progress', 'closed'], closed: ['progress'] },
  system: { resolved: ['closed'] }
};
const DAY = 86400000;
const isReopen = (from, to) => to === 'progress' && (from === 'resolved' || from === 'closed');

function checkMove(ticket, to, { by, now = new Date(), cfg } = {}) {
  const from = normStatus(ticket.status);
  const allowed = (MOVES[by] && MOVES[by][from]) || [];
  if (!allowed.includes(to)) return 'BAD_TRANSITION';
  if (isReopen(from, to)) {
    const days = (cfg && cfg.reopenDays) || DEFAULTS.reopenDays;
    if (!ticket.resolvedAt || now.getTime() - new Date(ticket.resolvedAt).getTime() > days * DAY) return 'BAD_TRANSITION';
  }
  return null;
}

class TransitionError extends Error {
  constructor() {
    super('That status change is not allowed from here');
    this.status = 409;
    this.code = 'BAD_TRANSITION';
    this.publicMessage = this.message;
  }
}

/** Changes the ticket in place: status, timestamps, the confirm request and the due clock. */
function applyMove(ticket, to, { by, now = new Date(), cfg, tz = 'Asia/Kolkata' } = {}) {
  if (checkMove(ticket, to, { by, now, cfg })) throw new TransitionError();
  const from = normStatus(ticket.status);
  ticket.status = to;
  const due = ticket.due && ticket.due.resolveBy ? ticket.due : null;

  if (isReopen(from, to)) {
    ticket.reopenCount = (ticket.reopenCount || 0) + 1;
    ticket.resolvedAt = null;
    ticket.closedAt = null;
    ticket.confirm = { askedAt: null, confirmedAt: null, autoCloseAt: null };
    ticket.due = computeDue(ticket.priority, now, cfg, tz);
    return ticket;
  }
  if (due && from === 'waiting') ticket.due = resumeDue(due, now, cfg, tz);
  if (due && to === 'waiting') ticket.due = pauseDue(due, now);
  if (to === 'resolved') {
    const days = (cfg && cfg.autoCloseDays) || DEFAULTS.autoCloseDays;
    ticket.resolvedAt = now;
    ticket.confirm = { askedAt: null, confirmedAt: null, autoCloseAt: new Date(now.getTime() + days * DAY) };
  }
  if (to === 'closed') {
    const asked = (ticket.confirm && ticket.confirm.askedAt) || null;
    ticket.closedAt = now;
    ticket.confirm = { askedAt: asked, confirmedAt: by === 'filer' ? now : null, autoCloseAt: null };
  }
  return ticket;
}

module.exports = { checkMove, applyMove, isReopen, TransitionError, STATUSES };
