'use strict';

/**
 * Background tick for Campus Events (every 5 minutes):
 * - Retries events stuck in 'applying' or 'releasing'
 * - Phase 4.5: after checkinFixDays, removes OD for non-checked-in students ONLY if
 *   at least one check-in was recorded for the block (otherwise reminds in-charge/HOD)
 * - Phase 6.1: marks past approved events as 'completed'
 */
const M = require('../models');
const { getTodayIST } = require('../middleware/scope');
const { getEventsSettings } = require('../services/events/access');
const { applyDepartments, releaseEvent } = require('../services/events/apply');
const { revokeEventCredit } = require('../services/events/credit');
const { completePastEvents } = require('../services/events/lifecycle');
const { sendNotice } = require('../services/notify/legacy');
const { notifyHodOfDept } = require('../services/events/notify');

let timer = null;
let running = false;

async function tickOnce() {
  if (running) return { skipped: true };
  running = true;
  try {
    const settings = await getEventsSettings();
    if (!settings.enabled) return { disabled: true };

    // 1. Finish interrupted applying / releasing events
    const stuckApplying = await M.CampusEvent.find({ 'apply.state': 'applying' }).limit(20);
    for (const ev of stuckApplying) {
      await applyDepartments(ev, ev.apply?.deptCodes || [], null).catch(() => null);
    }
    const stuckReleasing = await M.CampusEvent.find({ 'apply.state': 'releasing' }).limit(20);
    for (const ev of stuckReleasing) {
      await releaseEvent(ev, null).catch(() => null);
    }

    // 2. Check-in follow-up after checkinFixDays (R4 + Phase 4.5)
    const today = getTodayIST();
    const activeEvents = await M.CampusEvent.find({ status: { $in: ['approved', 'completed'] } }).limit(100);
    let revoked = 0;
    let reminded = 0;

    for (const ev of activeEvents) {
      for (const blk of (ev.blocks || [])) {
        if (blk.afterHours || (blk.classRule?.mode === 'cancel' && blk.classRule?.all)) continue;
        for (const date of (blk.dates || [])) {
          const daysPast = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000);
          if (daysPast <= settings.checkinFixDays) continue;

          const reminderKey = `${blk.key}|${date}`;
          const checkins = await M.CampusEventCheckin.find({
            eventTrackId: ev.trackId,
            blockKey: blk.key,
            date
          }).lean();

          if (checkins.length === 0) {
            // Do NOT remove OD when nobody checked in; remind owner + host HOD once (Phase 4.5)
            if (!(ev.checkinReminded || []).includes(reminderKey)) {
              ev.checkinReminded.push(reminderKey);
              await ev.save();
              if (ev.owner?.trackId) {
                await sendNotice('event.checkin', {
                  toTeacherTrackId: ev.owner.trackId,
                  from: 'Muster',
                  message: `No check-in recorded for ${ev.name} (${blk.name}, ${date}).`
                }, { reason: 'own_request', params: { label: `${ev.name} (${blk.name})`, dates: date }, subject: { kind: 'event', id: ev.trackId } }).catch(() => null);
              }
              for (const d of (ev.hostDepts || [])) {
                await notifyHodOfDept(d, 'event.checkin', ev, 'Muster', { dates: date, label: `${ev.name} (${blk.name}) missing check-in` });
              }
              reminded++;
            }
          } else {
            // At least one check-in recorded: everyone not checked in loses OD for this block/date (R4)
            const inSet = new Set(checkins.filter(c => c.state === 'in').map(c => c.studentTrackId));
            const groupKeys = (ev.grid || []).filter(g => g.blockKey === blk.key).map(g => g.groupKey);
            const activeMembers = await M.CampusEventMember.find({
              eventTrackId: ev.trackId,
              groupKey: { $in: groupKeys },
              kind: 'student',
              status: 'active'
            }).select('trackId').lean();
            const missing = activeMembers.map(m => m.trackId).filter(tid => !inSet.has(tid));
            if (missing.length) {
              const r = await revokeEventCredit(ev, { studentTrackIds: missing, dates: [date], blockKey: blk.key, restorePast: true });
              revoked += r.cancelled || 0;
            }
          }
        }
      }
    }

    // 3. Complete past events
    const comp = await completePastEvents();
    return { ok: true, revoked, reminded, completed: comp.completed };
  } finally {
    running = false;
  }
}

function startEventTick() {
  if (timer) return;
  timer = setInterval(() => { tickOnce().catch(err => console.warn('[eventTick] warn:', err.message)); }, 5 * 60 * 1000);
  if (timer.unref) timer.unref();
}

function stopEventTick() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { tickOnce, startEventTick, stopEventTick, startJob: startEventTick, stopJob: stopEventTick };
