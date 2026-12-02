/**
 * scripts/backfillShareExpiry.js
 *
 * Scans active manual WorkspaceShare documents that lack an expiry date
 * and reports them (dry-run by default). With --apply, sets expiresAt/endsAt
 * to min(sharedAt + 90 days, createdAt + 90 days). Auto-supporting shares
 * are intentionally exempt (SHR-4).
 *
 * Usage:
 *   node scripts/backfillShareExpiry.js
 *   node scripts/backfillShareExpiry.js --apply
 */

'use strict';

require('dotenv').config();
const dns = require('dns');
try { dns.setServers(['8.8.8.8', '1.1.1.1']); } catch (_) {}

const mongoose = require('mongoose');
const cfg = require('../config');
const M = require('../models');

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

async function main() {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(cfg.MONGO_URI, {
    dbName: cfg.DB_NAME,
    serverSelectionTimeoutMS: 15000
  });

  try {
    const query = {
      status: 'active',
      kind: { $ne: 'auto-supporting' },
      expiresAt: null,
      endsAt: null
    };

    const shares = await M.WorkspaceShare.find(query).lean();
    console.log(`[backfillShareExpiry] Connected db="${mongoose.connection.name}", mode=${apply ? 'APPLY' : 'DRY-RUN'}`);
    console.log(`[backfillShareExpiry] Found ${shares.length} active manual share(s) without expiresAt/endsAt.`);

    let updated = 0;
    for (const s of shares) {
      const baseMs = new Date(s.sharedAt || s.createdAt || Date.now()).getTime();
      const targetExpiry = new Date(baseMs + NINETY_DAYS_MS);
      console.log(`  - Share ${s._id} | workspace=${s.workspaceId} | user=${s.userName || s.userId || s.toDeptName || 'dept'} | target=${targetExpiry.toISOString()}`);

      if (apply) {
        const now = new Date();
        const status = targetExpiry <= now ? 'expired' : 'active';
        await M.WorkspaceShare.updateOne(
          { _id: s._id },
          { $set: { expiresAt: targetExpiry, endsAt: targetExpiry, status } }
        );
        updated++;
      }
    }

    console.log(`[backfillShareExpiry] Complete. ${apply ? `Updated ${updated}` : 'No database writes executed (dry-run)'}.`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[backfillShareExpiry] Fatal:', err);
    process.exit(1);
  });
}

module.exports = { main };
