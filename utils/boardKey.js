'use strict';

const crypto = require('crypto');
const cfg = require('../config');

function getBoardKeyHmacSecret() {
  const key = cfg.BOARD_JWT_SECRET || cfg.JWT_SECRET;
  if (!key) {
    throw new Error('BOARD_JWT_SECRET is required');
  }
  return key;
}

/**
 * Deterministic HMAC-SHA256 digest of a smart board API key so plaintext keys
 * never need to be stored in MongoDB while remaining O(1) verifiable.
 */
function hashBoardApiKey(rawKey) {
  if (!rawKey || typeof rawKey !== 'string') return '';
  const clean = rawKey.trim();
  if (!clean) return '';
  return 'hk1_' + crypto.createHmac('sha256', getBoardKeyHmacSecret()).update(clean).digest('hex');
}

function timingSafeStrEqual(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Timing-safe verification against boardApiKeyHash (preferred) or legacy plaintext fixture key.
 */
function verifyBoardApiKey(boardDoc, rawKey) {
  if (!boardDoc || !rawKey || typeof rawKey !== 'string') return false;
  const clean = rawKey.trim();
  if (!clean) return false;
  const candidateHash = hashBoardApiKey(clean);
  if (boardDoc.boardApiKeyHash && timingSafeStrEqual(boardDoc.boardApiKeyHash, candidateHash)) {
    return true;
  }
  if (boardDoc.boardApiKey) {
    const stored = String(boardDoc.boardApiKey).trim();
    if (stored.startsWith('hk1_') && timingSafeStrEqual(stored, candidateHash)) return true;
    const legacyHash = hashBoardApiKey(stored);
    if (timingSafeStrEqual(legacyHash, candidateHash)) return true;
  }
  return false;
}

function stripBoardSecrets(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  delete obj.boardApiKey;
  delete obj.boardApiKeyHash;
  return obj;
}

module.exports = {
  hashBoardApiKey,
  verifyBoardApiKey,
  stripBoardSecrets
};
