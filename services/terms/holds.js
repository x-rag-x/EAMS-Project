'use strict';

/** Whether a semester switch keeps the portal closed after the planned end of its maintenance window. */
const M = require('../../models');
const { isDbConnected } = require('../../utils/dbQuery');

const LATE_START_MS = 30 * 60 * 1000; // a switch that has not begun by then never will: the portal opens again

async function holdsWindow(win, now = new Date()) {
  if (!M.TermRollover || !isDbConnected() || !win.trackId) return false;
  const waiting = now.getTime() < new Date(win.endTime).getTime() + LATE_START_MS;
  return Boolean(await M.TermRollover.exists({ windowTrackId: win.trackId, status: { $in: ['running', 'stopped', ...(waiting ? ['scheduled'] : [])] } }));
}

/** A switch is at work in this window, or has stopped half way: nobody may open the portal by hand. */
const isSwitching = async windowTrackId => Boolean(windowTrackId && M.TermRollover && isDbConnected()
  && await M.TermRollover.exists({ windowTrackId, status: { $in: ['running', 'stopped'] } }));

module.exports = { holdsWindow, isSwitching, LATE_START_MS };
