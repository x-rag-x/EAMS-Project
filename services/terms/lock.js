'use strict';

/**
 * One semester switch at a time, whichever server runs it. The lock is a record that the running server keeps renewing:
 * if that server stops, it runs out and another one carries on.
 */
const crypto = require('crypto');
const M = require('../../models');

const ID = 'term-switch';
const LASTS_MS = 90 * 1000;
const RENEW_MS = 20 * 1000;

/** Takes the lock, or answers null when another switch has it. */
async function acquire() {
  const token = crypto.randomUUID();
  const until = () => new Date(Date.now() + LASTS_MS);
  const taken = await M.ArchiveLock.updateOne({ _id: ID, expiresAt: { $lte: new Date() } }, { $set: { jobId: token, expiresAt: until() } });
  if (!taken.matchedCount) {
    try {
      await M.ArchiveLock.create({ _id: ID, jobId: token, expiresAt: until() });
    } catch (err) {
      if (err.code === 11000) return null;
      throw err;
    }
  }
  let mine = true;
  const renew = async () => {
    const res = await M.ArchiveLock.updateOne({ _id: ID, jobId: token }, { $set: { expiresAt: until() } });
    if (!res.matchedCount) mine = false;
  };
  const timer = setInterval(() => renew().catch(err => console.warn('[semester switch] lock not renewed', err.name)), RENEW_MS);
  if (timer.unref) timer.unref();
  return {
    /** Asked before every step: a server that was away too long must not go on beside the one that took over. */
    async held() {
      if (mine) await renew();
      return mine;
    },
    async release() {
      clearInterval(timer);
      await M.ArchiveLock.deleteOne({ _id: ID, jobId: token });
    }
  };
}

const isHeld = async () => Boolean(await M.ArchiveLock.exists({ _id: ID, expiresAt: { $gt: new Date() } }));

module.exports = { acquire, isHeld };
