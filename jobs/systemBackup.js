'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { getSetting } = require('../utils/settingsCache');
const { createFullBackup } = require('../services/backupRestoreService');

let _timer = null;
let _running = false;
let _lastRunYmd = '';

function currentIstHm() {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = {};
  for (const p of fmt.formatToParts(new Date())) parts[p.type] = p.value;
  const hr = parts.hour === '24' ? '00' : parts.hour;
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, hm: `${hr}:${parts.minute}` };
}

async function tick() {
  if (_running) return;
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return;
  _running = true;
  try {
    const cfg = await getSetting('backup').catch(() => null);
    if (!cfg || cfg.scheduleEnabled === false) return;
    const targetHm = String(cfg.time || '02:00').trim();
    const { ymd, hm } = currentIstHm();
    if (hm !== targetHm || _lastRunYmd === ymd) return;

    const todayStart = new Date(ymd + 'T00:00:00+05:30');
    const existing = await M.BackupRecord.findOne({
      type: 'scheduled',
      status: 'completed',
      createdAt: { $gte: todayStart }
    }).lean();
    if (existing) {
      _lastRunYmd = ymd;
      return;
    }

    _lastRunYmd = ymd;
    await createFullBackup({
      user: { name: 'System', username: 'system', role: 'sudo', trackId: 'SYS-SCHED' },
      ip: '127.0.0.1',
      userAgent: 'Muster Scheduler',
      kind: 'Scheduled',
      type: 'scheduled'
    });
  } catch (err) {
    console.warn('[SystemBackupJob] Scheduled backup error:', err.message);
  } finally {
    _running = false;
  }
}

function startJob(intervalMs = 60 * 1000) {
  if (_timer) return;
  _timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
  if (_timer.unref) _timer.unref();
}

function stopJob() {
  if (_timer) {
    clearInterval(_timer);
    _timer = null;
  }
}

module.exports = { startJob, stopJob, tick };
