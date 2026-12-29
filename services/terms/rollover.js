'use strict';

/**
 * The semester switch: moves one batch to its next semester inside a maintenance window.
 *
 * Every step saves its progress on the TermRollover and can run twice, so a stopped switch goes on where it was. Until
 * the step `switch` nothing of the live data has changed: a failure before it blocks the switch, and the portal opens
 * again in the old semester. A failure after it stops the switch, and the portal stays closed until a sudo admin
 * resumes or undoes it.
 */
const M = require('../../models');
const { toRoman } = require('../../utils/semester');
const { tellAdmins, tellSudo, tellHods } = require('./notices');
const lock = require('./lock');
const { contextOf, openPortal, record, isClosedClass, Blocked } = require('./switchContext');
const { FORWARD } = require('./switchSteps');
const { BACK, finishUndo } = require('./undo');

const isDone = (rollover, key) => rollover.steps.some(s => s.key === key && s.status === 'done');
/** The semester itself says whether it has begun: the step may have done its work and failed to write that down. */
const hasSwitched = async rollover => isDone(rollover, 'switch') || Boolean(await M.Term.exists({ trackId: rollover.toTermId, status: 'active' }));

async function writeStep(rollover, key, set) {
  const at = rollover.steps.findIndex(s => s.key === key);
  if (at < 0) rollover.steps.push({ key, ...set });
  else Object.assign(rollover.steps[at], set);
  rollover.markModified('steps');
  await rollover.save();
}

async function block(rollover, ctx, reason) {
  Object.assign(rollover, { status: 'blocked', error: String(reason).slice(0, 2000), forced: { by: '', reason: '', at: null } });
  await rollover.save();
  await M.Term.updateOne({ trackId: rollover.toTermId }, { $push: { history: { at: new Date(), by: 'System', change: 'switch blocked', to: rollover.effectiveDate, reason: String(reason).slice(0, 500) } } });
  await record(rollover, 'Semester Switch Blocked', reason, 'warning');
  await openPortal(rollover);
  const text = `Batch ${rollover.batch} did not move to Sem ${toRoman(rollover.semester)}. Nothing has changed, and attendance from ${rollover.effectiveDate} on is refused until it moves. ${reason}`;
  await tellAdmins(text, `term-blocked:${rollover.trackId}:${rollover.windowTrackId}`);
  const late = (rollover.readiness?.classes || []).filter(c => c.problems.length).map(c => c.deptId);
  await tellHods([...new Set(late.length ? late : (ctx ? ctx.classes.map(c => String(c.deptId)) : []))], text, `term-blocked-hod:${rollover.trackId}:${rollover.windowTrackId}`);
}

async function stop(rollover, key, err) {
  Object.assign(rollover, { status: 'stopped', error: `${key}: ${err.message}`.slice(0, 2000) });
  await rollover.save();
  await record(rollover, 'Semester Switch Stopped', `${key}: ${err.message}`, 'critical');
  await tellSudo(`The change of batch ${rollover.batch} to Sem ${toRoman(rollover.semester)} stopped at “${key}”. The portal stays closed. Open Manage, Years to continue or undo it. ${err.message}`, `term-stopped:${rollover.trackId}:${Date.now()}`);
}

async function finish(rollover, ctx) {
  Object.assign(rollover, { status: 'done', open: false });
  await rollover.save();
  await record(rollover, 'Semester Switched', `now in Sem ${toRoman(rollover.semester)}`);
  await openPortal(rollover);
  const closed = ctx.classes.filter(c => isClosedClass(ctx, c._id));
  const text = `Batch ${rollover.batch} is now in Sem ${toRoman(rollover.semester)}.${closed.length ? ` Closed for attendance until their timetable is published: ${closed.map(c => c.name).join(', ')}.` : ''}`;
  await tellAdmins(text, `term-done:${rollover.trackId}`);
  await tellHods([...new Set(ctx.classes.map(c => String(c.deptId)))], text, `term-done-hod:${rollover.trackId}`);
}

/**
 * Runs the steps that are left. One switch at a time on every server together.
 * @param {string} trackId
 * @param {{ onStep?: Function }} [options] `onStep(key)` runs after a step was done and before that is saved: tests stop here
 * @returns {Promise<{busy: true}|object>} the switch as it is now
 */
async function run(trackId, { onStep = null } = {}) {
  const held = await lock.acquire();
  if (!held) return { busy: true };
  try {
    const rollover = await M.TermRollover.findOne({ trackId });
    if (!rollover || !['scheduled', 'running'].includes(rollover.status)) return rollover;
    const back = rollover.direction === 'back';
    Object.assign(rollover, { status: 'running', error: '' });
    await rollover.save();
    const steps = back ? BACK : FORWARD;
    let ctx = null;
    for (const [key, step] of steps) {
      if (isDone(rollover, key)) continue;
      if (!await held.held()) return { busy: true }; // another server took over
      try {
        ctx = await contextOf(rollover);
        await writeStep(rollover, key, { status: 'running', error: '', startedAt: new Date(), finishedAt: null });
        const counts = await step(ctx);
        if (onStep) await onStep(key);
        await writeStep(rollover, key, { status: 'done', counts: counts || {}, finishedAt: new Date() });
      } catch (err) {
        if (err.crash) throw err; // a test that plays a server that dies
        await writeStep(rollover, key, { status: 'failed', error: err.message.slice(0, 2000), finishedAt: new Date() });
        if (!(err instanceof Blocked)) console.warn('[semester switch] failed at', key, err.name);
        if (back || await hasSwitched(rollover)) await stop(rollover, key, err);
        else await block(rollover, ctx, err.message);
        return rollover;
      }
    }
    if (back) await finishUndo(rollover, ctx || await contextOf(rollover));
    else await finish(rollover, ctx || await contextOf(rollover));
    return rollover;
  } finally {
    await held.release();
  }
}

/** A blocked switch has changed nothing: it begins again with its first step. */
function startOver(rollover) {
  rollover.steps = [];
  rollover.notReady = [];
  rollover.error = '';
}

module.exports = { run, block, startOver };
