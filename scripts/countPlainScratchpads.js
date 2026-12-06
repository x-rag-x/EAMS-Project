#!/usr/bin/env node
/**
 * scripts/countPlainScratchpads.js
 * Read-only dry-run script for Rule SCR-8: counts existing UserTimetableScratchpad
 * documents that contain unencrypted (plaintext) fields.
 * Never writes, modifies, or prints note/slot contents or secrets.
 */
'use strict';

require('dotenv').config();
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
if (process.env.FORCE_DNS === 'true') {
  const servers = process.env.DNS_SERVERS
    ? process.env.DNS_SERVERS.split(',').map(s => s.trim()).filter(Boolean)
    : ['8.8.8.8', '8.8.4.4'];
  try { dns.setServers(servers); } catch (_) {}
}
const mongoose = require('mongoose');
const cfg = require('../config');
const M = require('../models');
const { hasPlaintextContent, isEncryptedValue } = require('../utils/scratchpadCrypto');

async function main() {
  await mongoose.connect(cfg.MONGO_URI, {
    dbName: cfg.DB_NAME || undefined,
    serverSelectionTimeoutMS: 10000
  });

  try {
    const docs = await M.UserTimetableScratchpad.find({}).lean();
    let totalDocs = docs.length;
    let plainDocs = 0;
    let encryptedOnlyDocs = 0;
    let emptyDocs = 0;
    let plainNotesCount = 0;
    let plainSavedSlotsCount = 0;
    let plainClipboardCount = 0;

    for (const d of docs) {
      const notes = Array.isArray(d.notes) ? d.notes : [];
      const saved = Array.isArray(d.savedSlots) ? d.savedSlots : [];
      const clip = Array.isArray(d.clipboardHistory) ? d.clipboardHistory : [];

      if (notes.length === 0 && saved.length === 0 && clip.length === 0) {
        emptyDocs++;
        continue;
      }

      if (hasPlaintextContent(d)) {
        plainDocs++;
        for (const n of notes) {
          if (n && (!isEncryptedValue(n.title) || !isEncryptedValue(n.content))) plainNotesCount++;
        }
        for (const s of saved) {
          if (s && (!isEncryptedValue(s.subject) || typeof s.duration === 'number' || typeof s.isLab === 'boolean')) {
            plainSavedSlotsCount++;
          }
        }
        for (const s of clip) {
          if (s && (!isEncryptedValue(s.subject) || typeof s.duration === 'number' || typeof s.isLab === 'boolean')) {
            plainClipboardCount++;
          }
        }
      } else {
        encryptedOnlyDocs++;
      }
    }

    console.log('--- Workspace Scratchpad Encryption Dry-Run Report (Read-Only) ---');
    console.log(`Total documents:            ${totalDocs}`);
    console.log(`Documents with plain text:  ${plainDocs}`);
    console.log(`Fully encrypted documents:  ${encryptedOnlyDocs}`);
    console.log(`Empty documents:            ${emptyDocs}`);
    console.log(`Unencrypted notes:          ${plainNotesCount}`);
    console.log(`Unencrypted saved slots:    ${plainSavedSlotsCount}`);
    console.log(`Unencrypted clipboard slots:${plainClipboardCount}`);
    console.log('No documents were modified.');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(err => {
  console.error('[countPlainScratchpads] Error:', err.message);
  process.exit(1);
});
