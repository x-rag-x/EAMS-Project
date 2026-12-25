'use strict';

/**
 * utils/uploadGate.js
 * Limits how many large uploads run at the same moment, for one person and for the whole server.
 * Counts live in memory, like the rate limiters.
 */
function uploadGate({ perUser = 2, total = 8 } = {}) {
  const active = new Map();
  let running = 0;

  return function uploadGateMiddleware(req, res, next) {
    const key = String(req.user?.trackId || req.user?._id || req.ip || '');
    const mine = active.get(key) || 0;
    if (mine >= perUser) {
      return res.status(429).json({ error: `You already have ${perUser} uploads running. Please wait for one to finish.` });
    }
    if (running >= total) {
      return res.status(429).json({ error: 'Many files are being uploaded right now. Please try again in a minute.' });
    }
    active.set(key, mine + 1);
    running += 1;

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      running -= 1;
      const left = (active.get(key) || 1) - 1;
      if (left > 0) active.set(key, left);
      else active.delete(key);
    };
    res.on('finish', release);
    res.on('close', release);
    return next();
  };
}

module.exports = { uploadGate };
