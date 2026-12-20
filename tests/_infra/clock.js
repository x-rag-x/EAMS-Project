'use strict';

/**
 * tests/_infra/clock.js
 * Deterministic frozen IST clock helper using Node's native mock.timers
 * (with safe Date override fallback for Node 18 compatibility).
 */

const { mock } = require('node:test');

const DEFAULT_IST_ISO = '2026-08-17T09:15:00+05:30'; // Monday 09:15 IST (working college day)

function freezeIST(isoString = DEFAULT_IST_ISO) {
  const epochMs = Date.parse(isoString);
  if (!Number.isFinite(epochMs)) {
    throw new Error(`[clock] Invalid ISO timestamp: ${isoString}`);
  }

  if (mock && mock.timers && typeof mock.timers.enable === 'function') {
    mock.timers.enable({ apis: ['Date'], now: epochMs });
    return {
      now: () => Date.now(),
      advance(ms) {
        mock.timers.tick(ms);
      },
      setTime(nextIso) {
        const nextMs = typeof nextIso === 'number' ? nextIso : Date.parse(nextIso);
        mock.timers.setTime(nextMs);
      },
      restore() {
        mock.timers.reset();
      },
    };
  }

  // Fallback for older Node runtimes without mock.timers
  const RealDate = globalThis.Date;
  let currentMs = epochMs;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(currentMs);
      else super(...args);
    }
    static now() { return currentMs; }
  }
  globalThis.Date = FakeDate;
  return {
    now: () => currentMs,
    advance(ms) { currentMs += ms; },
    setTime(nextIso) { currentMs = typeof nextIso === 'number' ? nextIso : Date.parse(nextIso); },
    restore() { globalThis.Date = RealDate; },
  };
}

module.exports = {
  DEFAULT_IST_ISO,
  freezeIST,
};
