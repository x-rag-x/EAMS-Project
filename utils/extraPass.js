'use strict';
/**
 * utils/extraPass.js
 * Rules for the single "extra pass" a teacher may add to a Quick Pass or Scan Live session for latecomers.
 * Pure functions: the caller supplies the facts (the session's own timestamps and flags) and an injected clock,
 * so the same rules are used by both routes and are unit-tested without a database.
 *
 * The rules are the server-side security boundary; the page only reflects them:
 *   - length is one of 20, 30 or 45 seconds
 *   - the session's last rotation has finished (never while a rotation is still running)
 *   - it has not been used before for this session (once per session)
 *   - the attendance from the session has not been saved already
 */

const EXTRA_SECONDS = Object.freeze([20, 30, 45]);

/**
 * @param {object} f
 * @param {*}      f.seconds            requested length
 * @param {boolean} f.extraPassUsed     the session already had its extra pass
 * @param {boolean} f.isFinalSaved      attendance from this session is already saved
 * @param {number} f.currentRotation    rotation the session is on (1-based)
 * @param {number} f.rotationCount      rotations configured for the session
 * @param {Date|number|null} f.rotationsFinishedAt  when the last rotation ends (null when unknown)
 * @param {Date|number} [f.now]         injected clock
 * @returns {{ok:true, seconds:number} | {ok:false, status:number, error:string, code:string}}
 */
function checkExtraPass(f) {
  const seconds = Number(f.seconds);
  if (!Number.isInteger(seconds) || !EXTRA_SECONDS.includes(seconds)) {
    return fail(400, 'bad_seconds', 'The extra pass must be 20, 30 or 45 seconds.');
  }
  if (f.extraPassUsed) {
    return fail(409, 'already_used', 'The extra pass for this session has already been used.');
  }
  if (f.isFinalSaved) {
    return fail(409, 'already_saved', 'Attendance from this session is already saved, so no extra pass can be added.');
  }
  const now = toMs(f.now == null ? Date.now() : f.now);
  const finished = f.rotationsFinishedAt == null ? NaN : toMs(f.rotationsFinishedAt);
  const onLast = Number(f.currentRotation) >= Number(f.rotationCount);
  if (!onLast || !Number.isFinite(finished) || now < finished) {
    return fail(409, 'rotations_running', 'The extra pass can be added only after the last rotation has finished.');
  }
  return { ok: true, seconds };
}

function toMs(v) { return v instanceof Date ? v.getTime() : Number(v); }
function fail(status, code, error) { return { ok: false, status, code, error }; }

module.exports = { EXTRA_SECONDS, checkExtraPass };
