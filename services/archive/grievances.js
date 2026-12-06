'use strict';

/**
 * The daily grievance move (Archive §5a, card A1.7): every grievance three months after it was
 * solved or declined, with its conversation. No step-up (nobody is there), but nothing is removed
 * until the uploaded copy has been read back and checked.
 */
const M = require('../../models');
const map = require('./dataMap');
const notices = require('../notify');
const audience = require('../notify/audience');
const { logAction } = require('../../utils/logAction');
const C = require('./crypto');
const { pack, unpack, words } = require('./content');
const { mongoStore } = require('./store');
const { acquireLock, releaseLock, nextArchiveId, retry } = require('./runner');

const MONTHS = 3;
const MAX = 500;
const entryOf = model => map.find(e => e.model === model);

/** The end of the day three calendar months before `now`. */
function cutoff(now) {
  const d = new Date(now);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() - MONTHS);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  d.setHours(23, 59, 59, 999);
  return d;
}

function createGrievanceArchive({ drive, store = mongoStore, now = () => new Date(), backoffMs = 2000 }) {
  async function move(keys) {
    const rows = await M.Grievance.find(entryOf('Grievance').select({ solvedBefore: cutoff(now()) })).limit(MAX).lean();
    if (!rows.length) return 0;
    const ids = rows.map(g => g._id);
    const messages = await M.GrievanceMessage.find(entryOf('GrievanceMessage').select({ grievanceIds: ids })).lean();

    const archiveId = await nextArchiveId('MSTR-GRV');
    const byTicket = new Map();
    for (const m of messages) byTicket.set(String(m.grievanceId), [...(byTicket.get(String(m.grievanceId)) || []), m]);
    const roster = rows.map(g => ({
      ref: String(g._id), ticketNo: g.ticketNo || '', name: g.teacherName || g.studentName || '', category: g.category || '',
      subject: g.subject, solvedAt: g.resolvedAt || (g.decline && g.decline.at) || g.cancelledAt || null
    }));
    const chunks = [
      { name: 'roster', records: 0, data: pack({ grievances: roster }) },
      ...rows.map((g, i) => ({
        name: `grievances/${String(i + 1).padStart(4, '0')}`,
        records: 1,
        data: pack({ ref: String(g._id), grievance: g, messages: byTicket.get(String(g._id)) || [] })
      }))
    ];
    const vault = C.buildVault({ archiveId, partNo: 1, chunks }, keys);
    const fileName = `${archiveId}.p1.mvault`;

    let fileId = null;
    try {
      ({ fileId } = await retry(3, backoffMs, () => drive.upload(vault.buffer, fileName, { musterArchive: archiveId, part: '1' })));
      await drive.assertPrivate(fileId);
      const meta = await drive.metadata(fileId);
      const back = await drive.download(fileId);
      if (meta.size !== vault.buffer.length || C.sha256(back) !== vault.sha256) throw new Error('The uploaded copy does not match');
      const opened = C.openVault(back, vault.wrappedKey, keys);
      const found = opened.header.chunks.filter(c => c.name !== 'roster').map(c => unpack(opened.chunk(c.name)));
      if (found.length !== rows.length || found.reduce((n, f) => n + f.messages.length, 0) !== messages.length) throw new Error('The archive does not hold every record');

      await M.Archive.create({
        archiveId, kind: 'grievance', status: 'active', createdBy: 'Muster (daily job)', records: rows.length + messages.length,
        parts: [{ partNo: 1, driveFileId: fileId, fileName, bytes: vault.buffer.length, sha256: vault.sha256, md5: meta.md5Checksum, keyId: keys.keyId, wrappedKey: vault.wrappedKey, headerHmac: vault.headerHmac, chunks: vault.chunks, uploadedAt: now(), verifiedAt: now() }]
      });
      await M.ArchiveIndex.insertMany(roster.map((g, i) => ({
        archiveId, partNo: 1, kind: 'grievance', ref: g.ref, chunk: `grievances/${String(i + 1).padStart(4, '0')}`,
        tokens: [...words(g.name).map(w => `name:${w}`), `ticket:${g.ticketNo.toUpperCase()}`].map(v => C.token(v, keys))
      })));
    } catch (err) {
      if (fileId) await drive.trash(fileId).catch(() => {});
      throw err;
    }

    // Verified: remove by id, the conversation first.
    await store.remove(M.GrievanceMessage, messages.map(m => m._id));
    await store.remove(M.Grievance, ids);
    await logAction('system', 'Muster', 'system', 'Grievances Archived', `${archiveId}: ${rows.length} grievances`, 'security', 'info', '', '', { module: 'system', subType: 'action' });
    return rows.length;
  }

  /** One daily pass. Does nothing while the archive is not configured. */
  async function run() {
    if (C.missingSettings().length) return { moved: 0, skipped: 'not_configured' };
    const keys = C.loadKeys();
    const lock = 'grievance-job';
    await acquireLock(lock, now());
    try {
      return { moved: await move(keys) };
    } catch (err) {
      await logAction('system', 'Muster', 'system', 'Grievance Archive Failed', String(err.code || err.name), 'security', 'error', '', '', { module: 'system', subType: 'action' });
      await Promise.resolve(notices.notify('sys.alert', {
        actor: { model: 'System', name: 'Muster', roleKey: 'sys' },
        to: [audience.sudoAdmins()],
        params: { label: 'The daily grievance archive stopped. Nothing was removed.' }
      })).catch(() => {});
      throw err;
    } finally {
      await releaseLock(lock);
    }
  }

  return { run };
}

module.exports = { createGrievanceArchive, cutoff };
