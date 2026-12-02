'use strict';

/**
 * The nightly check (card A2.5): every archive file's size, checksum and privacy, plus one full
 * download-and-decrypt per night in turn. Problems alert the Sudo Admins. On Mondays it also mails
 * a count of who opened the vault.
 */
const M = require('../models');
const notices = require('../services/notify');
const audience = require('../services/notify/audience');
const C = require('../services/archive/crypto');
const { createDrive } = require('../services/archive/drive');
const { getSettings } = require('../utils/settingsCache');
const { logAction } = require('../utils/logAction');
const mailer = require('../utils/mailer');

let timer = null;
let lastRunDay = '';

async function alert(label) {
  await Promise.resolve(notices.notify('sys.alert', {
    actor: { model: 'System', name: 'Muster', roleKey: 'sys' },
    to: [audience.sudoAdmins()],
    params: { label }
  })).catch(err => console.warn('[archive] alert failed', err.name));
}

async function inspect(drive, archive, deep, keys) {
  const issues = [];
  let broken = false;
  for (const part of archive.parts || []) {
    try {
      const meta = await drive.metadata(part.driveFileId);
      if (meta.size !== part.bytes || (part.md5 && meta.md5Checksum !== part.md5)) {
        issues.push('The file on Drive has changed');
        broken = true;
      }
      const sharing = await drive.assertPrivate(part.driveFileId);
      if (sharing.removed.length) issues.push(`Sharing removed: ${sharing.removed.join(', ')}`);
      if (sharing.left.length) issues.push(`Sharing that must be fixed on the folder: ${sharing.left.join(', ')}`);
      if (deep && !broken) {
        const data = await drive.download(part.driveFileId);
        const opened = C.openVault(data, part.wrappedKey, keys);
        opened.header.chunks.forEach(c => opened.chunk(c.name));
        if (C.sha256(data) !== part.sha256) throw new Error('checksum');
      }
    } catch (err) {
      issues.push('The file could not be read back');
      broken = true;
    }
  }
  return { issues, broken };
}

/** Checks every live archive. Returns how many had problems. */
async function check({ drive = createDrive(), now = new Date() } = {}) {
  if (C.missingSettings().length) return { checked: 0, problems: 0, skipped: true };
  const keys = C.loadKeys();
  const rows = await M.Archive.find({ status: { $in: ['active', 'integrity_failed'] } }).lean();
  const byOldest = [...rows].sort((a, b) => new Date((a.integrity && a.integrity.deepAt) || 0) - new Date((b.integrity && b.integrity.deepAt) || 0));
  const deepOne = byOldest.length ? byOldest[0].archiveId : null;
  let problems = 0;
  for (const archive of rows) {
    // One that failed is read in full every night, so it is only cleared when it reads back.
    const deep = archive.status === 'integrity_failed' || archive.archiveId === deepOne;
    const { issues, broken } = await inspect(drive, archive, deep, keys);
    await M.Archive.updateOne({ archiveId: archive.archiveId }, { $set: {
      status: broken ? 'integrity_failed' : 'active',
      integrity: {
        lastAt: now, ok: !broken, issues: issues.slice(0, 5),
        deepAt: deep ? now : (archive.integrity && archive.integrity.deepAt) || null
      }
    } });
    if (issues.length) {
      problems++;
      await logAction('system', 'Muster', 'system', 'Archive Integrity Problem', `${archive.archiveId}: ${issues.join('; ')}`.slice(0, 500), 'security', 'error', '', '', { module: 'system', subType: 'action' });
      await alert(`${archive.archiveId}: ${issues[0]}`);
    }
  }
  return { checked: rows.length, problems };
}

async function weeklyDigest(now = new Date()) {
  const since = new Date(now.getTime() - 7 * 86400000);
  const rows = await M.ArchiveAccess.find({ at: { $gte: since } }).lean();
  if (!rows.length) return false;
  const counts = rows.reduce((out, r) => { out[r.action] = (out[r.action] || 0) + 1; return out; }, {});
  const people = new Set(rows.map(r => r.userName));
  const ids = (await audience.sudoAdmins()).map(p => p.id);
  const admins = ids.length ? await M.Teacher.find({ _id: { $in: ids } }).lean() : [];
  const text = `Vault activity in the last 7 days, by ${people.size} person(s):\n` + Object.entries(counts).map(([k, v]) => `${k.replace('_', ' ')}: ${v}`).join('\n') + '\n\nDetails are in the vault’s access log.';
  for (const admin of admins) {
    if (admin.email) await mailer.sendGenericMail({ to: admin.email, subject: 'Muster vault: weekly activity', text }).catch(() => {});
  }
  return true;
}

/** Wakes every 15 minutes and does the night's work once, at 02:00. */
async function tick(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (now.getHours() !== 2 || lastRunDay === day) return;
  lastRunDay = day;
  const settings = await getSettings(['models']);
  if (!settings.models || settings.models.modelArchive !== true) return;
  try {
    await check({ now });
    if (now.getDay() === 1) await weeklyDigest(now);
  } catch (err) {
    console.warn('[archive] nightly check failed', err.name);
  }
}

function startJob(intervalMs = 15 * 60 * 1000) {
  if (timer) return;
  timer = setInterval(() => tick(), intervalMs);
  timer.unref();
}

function stopJob() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { check, weeklyDigest, tick, startJob, stopJob };
