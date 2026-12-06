/**
 * Muster Security Block Service
 * Multi-dimensional login abuse prevention.
 * Tracks failed login attempts across four scopes and creates
 * time-limited blocks when configurable thresholds are exceeded.
 * Block scopes:
 *   account_device  →  strict (3 failures)
 *   account         →  strict/moderate (5 failures)
 *   device          →  moderate (10 failures)
 *   ip              →  lenient (50 failures)
 * Thresholds are read from EAMS Settings (key: 'security') so admins
 * can tune them without code changes.
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const cfg = require('../config');
const M = require('../models');
const { getSettings } = require('./settingsCache');

const SYSTEM_LOCK_COOKIE_NAME = 'muster_sys_lock';
const DEVTOOLS_BLOCK_MS = 2 * 60 * 60 * 1000; // 2 hours
const SYSTEM_LOCK_REASON = 'Developer tools opened in production';
const SYSTEM_LOCK_KEY = crypto
  .createHmac('sha256', String(cfg.JWT_SECRET || 'muster-fallback'))
  .update('eams:system-lock-cookie-v1')
  .digest();

// Fast in-memory cache of active system blocks to avoid repeated DB queries on every API hit
const systemBlockCache = new Map();
const MAX_SYSTEM_BLOCK_CACHE = 2000;

function cacheSystemBlock(key, info) {
  if (!key || !info) return;
  if (systemBlockCache.size >= MAX_SYSTEM_BLOCK_CACHE) {
    const oldest = systemBlockCache.keys().next().value;
    if (oldest) systemBlockCache.delete(oldest);
  }
  systemBlockCache.set(key, info);
}

function parseCookieHeader(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  const parts = cookieHeader.split(';');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim();
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (name) {
      try {
        out[name] = decodeURIComponent(val);
      } catch (_) {
        out[name] = val;
      }
    }
  }
  return out;
}

function signSystemLockCookie({ blockId, expiresAtMs }) {
  const payload = JSON.stringify({
    id: String(blockId || ''),
    exp: Number(expiresAtMs) || (Date.now() + DEVTOOLS_BLOCK_MS),
    v: 1,
  });
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SYSTEM_LOCK_KEY).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySystemLockCookie(cookieHeader) {
  try {
    const cookies = parseCookieHeader(cookieHeader);
    const token = cookies[SYSTEM_LOCK_COOKIE_NAME];
    if (!token || typeof token !== 'string') return null;
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) return null;
    const encoded = token.slice(0, dotIdx);
    const sig = token.slice(dotIdx + 1);
    const expectedSig = crypto.createHmac('sha256', SYSTEM_LOCK_KEY).update(encoded).digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.exp || Date.now() >= Number(parsed.exp)) {
      return null;
    }
    return {
      blockId: String(parsed.id || ''),
      expiresAtMs: Number(parsed.exp),
    };
  } catch (_) {
    return null;
  }
}

// ── Default thresholds (overridable via Settings → security) ──

const DEFAULTS = {
  accountDeviceThreshold: 3,
  accountDeviceLockoutMins: 15,

  accountThreshold: 5,
  accountLockoutMins: 30,

  deviceThreshold: 10,
  deviceLockoutMins: 30,

  ipThreshold: 50,
  ipLockoutMins: 60,

  // Credential-stuffing: IP attacking many distinct usernames
  ipDistinctUsernameThreshold: 20,
  ipDistinctUsernameLockoutMins: 120,
};

/**
 * Load thresholds from EAMS settings cache, falling back to defaults.
 */
async function getThresholds() {
  try {
    const settingsMap = await getSettings(['security']);
    const sec = settingsMap.security || {};
    return {
      accountDeviceThreshold:         sec.accountDeviceThreshold         ?? DEFAULTS.accountDeviceThreshold,
      accountDeviceLockoutMins:       sec.accountDeviceLockoutMins       ?? DEFAULTS.accountDeviceLockoutMins,
      accountThreshold:               sec.accountThreshold               ?? DEFAULTS.accountThreshold,
      accountLockoutMins:             sec.accountLockoutMins             ?? DEFAULTS.accountLockoutMins,
      deviceThreshold:                sec.deviceThreshold                ?? DEFAULTS.deviceThreshold,
      deviceLockoutMins:              sec.deviceLockoutMins              ?? DEFAULTS.deviceLockoutMins,
      ipThreshold:                    sec.ipThreshold                    ?? DEFAULTS.ipThreshold,
      ipLockoutMins:                  sec.ipLockoutMins                  ?? DEFAULTS.ipLockoutMins,
      ipDistinctUsernameThreshold:    sec.ipDistinctUsernameThreshold    ?? DEFAULTS.ipDistinctUsernameThreshold,
      ipDistinctUsernameLockoutMins:  sec.ipDistinctUsernameLockoutMins  ?? DEFAULTS.ipDistinctUsernameLockoutMins,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

/**
 * Build the composite identifier for a given block scope.
 */
function buildIdentifier(blockType, { username, deviceId, ip }) {
  switch (blockType) {
    case 'account_device': return `${username}::${deviceId}`;
    case 'account':        return username;
    case 'device':         return deviceId;
    case 'ip':             return ip;
    default:               return '';
  }
}

/**
 * Check if any active security block applies to the given login attempt.
 * @param {string} username
 * @param {string} deviceId
 * @param {string} ip
 * @returns {Promise<{ blocked: boolean, block?: object, message?: string }>}
 */
async function checkBlock(username, deviceId, ip) {
  const now = new Date();
  const identifiers = [];

  if (username && deviceId) {
    identifiers.push({ blockType: 'account_device', identifier: `${username}::${deviceId}` });
  }
  if (username) {
    identifiers.push({ blockType: 'account', identifier: username });
  }
  if (deviceId) {
    identifiers.push({ blockType: 'device', identifier: deviceId });
  }
  if (ip) {
    identifiers.push({ blockType: 'ip', identifier: ip });
  }

  if (!identifiers.length) return { blocked: false };

  const orClauses = identifiers.map(({ blockType, identifier }) => ({
    blockType,
    identifier,
    active: true,
    expiresAt: { $gt: now },
  }));

  const block = await M.SecurityBlock.findOne({ $or: orClauses }).lean();
  if (block) {
    const remaining = Math.ceil((new Date(block.expiresAt) - now) / 60000);
    return {
      blocked: true,
      block,
      message: `Too many failed login attempts. Try again in ${remaining} minute(s).`,
    };
  }

  return { blocked: false };
}

/**
 * Record a failed login attempt and create security blocks if thresholds are exceeded.
 * @param {string} username
 * @param {string} deviceId
 * @param {string} ip
 * @returns {Promise<{ newBlocks: string[] }>}  List of new block types created
 */
async function recordFailedAttempt(username, deviceId, ip) {
  const thresholds = await getThresholds();
  const now = new Date();
  const newBlocks = [];

  // Helper: increment or create a SecurityBlock tracking doc
  async function incrementScope(blockType, extraFields = {}) {
    const identifier = buildIdentifier(blockType, { username, deviceId, ip });
    if (!identifier) return;

    // Check if there's already an active block
    const existingBlock = await M.SecurityBlock.findOne({
      blockType, identifier, active: true, expiresAt: { $gt: now },
    });
    if (existingBlock) return; // Already blocked

    // Increment the failure counter using a "tracking" doc (active: false until threshold)
    const tracker = await M.SecurityBlock.findOneAndUpdate(
      { blockType, identifier, active: false },
      {
        $inc: { failedCount: 1 },
        $set: { ...extraFields },
        $setOnInsert: {
          blockType,
          identifier,
          blockedAt: now,
          expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000), // tracker expires in 24h
          createdBy: 'system',
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    // Check thresholds
    let threshold, lockoutMins;
    switch (blockType) {
      case 'account_device':
        threshold = thresholds.accountDeviceThreshold;
        lockoutMins = thresholds.accountDeviceLockoutMins;
        break;
      case 'account':
        threshold = thresholds.accountThreshold;
        lockoutMins = thresholds.accountLockoutMins;
        break;
      case 'device':
        threshold = thresholds.deviceThreshold;
        lockoutMins = thresholds.deviceLockoutMins;
        break;
      case 'ip':
        threshold = thresholds.ipThreshold;
        lockoutMins = thresholds.ipLockoutMins;
        break;
    }

    if (tracker.failedCount >= threshold) {
      // Activate the block
      await M.SecurityBlock.updateOne(
        { _id: tracker._id },
        {
          $set: {
            active: true,
            blockedAt: now,
            expiresAt: new Date(now.getTime() + lockoutMins * 60 * 1000),
            reason: `Exceeded ${threshold} failed attempts (${blockType})`,
          },
        }
      );
      newBlocks.push(blockType);
    }
  }

  // Increment all applicable scopes in parallel
  const tasks = [];
  if (username && deviceId) {
    tasks.push(incrementScope('account_device', { username, deviceId, ip }));
  }
  if (username) {
    tasks.push(incrementScope('account', { username, ip }));
  }
  if (deviceId) {
    tasks.push(incrementScope('device', { deviceId, ip }));
  }
  if (ip) {
    tasks.push(incrementScope('ip', { ip, username }));
  }

  await Promise.allSettled(tasks);

  return { newBlocks };
}

/**
 * Clear security blocks (admin-initiated unblock).
 * @param {string} blockType - 'account' | 'device' | 'ip' | 'account_device' | 'all'
 * @param {string} identifier - The identifier to unblock
 */
async function clearBlock(blockType, identifier) {
  if (blockType === 'all') {
    await M.SecurityBlock.updateMany(
      { $or: [{ username: identifier }, { ip: identifier }, { deviceId: identifier }], active: true },
      { $set: { active: false } }
    );
  } else {
    await M.SecurityBlock.updateMany(
      { blockType, identifier, active: true },
      { $set: { active: false } }
    );
  }
}

/**
 * Clear all blocks for a specific username (e.g. after successful login or admin unlock).
 * @param {string} username
 */
async function clearBlocksForUser(username) {
  if (!username) return;
  await M.SecurityBlock.updateMany(
    { username, active: true },
    { $set: { active: false } }
  );
}

/**
 * Create a 2-hour system-wide API block when developer tools are opened in production.
 */
async function createDevtoolsSystemBlock({
  deviceId = '',
  fingerprintHash = '',
  ip = '',
  userAgent = '',
  trackId = '',
  username = '',
  pagePath = '',
  durationMs = DEVTOOLS_BLOCK_MS,
} = {}) {
  const now = new Date();
  const safeDurationMs = Math.max(60 * 1000, Number(durationMs) || DEVTOOLS_BLOCK_MS);
  const expiresAtMs = now.getTime() + safeDurationMs;
  const expiresAt = new Date(expiresAtMs);

  const cleanDeviceId = String(deviceId || '').trim().slice(0, 64);
  const cleanFp = String(fingerprintHash || '').trim().slice(0, 128);
  const cleanIp = String(ip || '').trim().slice(0, 64);
  const cleanUa = String(userAgent || '').trim().slice(0, 400);
  const cleanUser = String(username || trackId || '').trim().toLowerCase().slice(0, 120);
  const cleanPage = String(pagePath || '').trim().slice(0, 200);

  const primaryIdentifier = cleanDeviceId
    ? `dev:${cleanDeviceId}`
    : (cleanFp ? `fp:${cleanFp.slice(0, 96)}` : `sys:${crypto.randomBytes(12).toString('hex')}`);

  let blockDocId = primaryIdentifier;
  const baseFields = {
    username: cleanUser,
    deviceId: cleanDeviceId,
    fingerprintHash: cleanFp,
    ip: cleanIp,
    userAgent: cleanUa,
    pagePath: cleanPage,
    reason: SYSTEM_LOCK_REASON,
    blockedAt: now,
    expiresAt,
    active: true,
    createdBy: 'prodGuard',
  };

  if (mongoose.connection && mongoose.connection.readyState === 1) {
    const writes = [];
    writes.push(
      M.SecurityBlock.findOneAndUpdate(
        { blockType: 'devtools_system', identifier: primaryIdentifier },
        { $set: baseFields, $inc: { failedCount: 1 } },
        { upsert: true, returnDocument: 'after' }
      )
    );
    if (cleanDeviceId) {
      writes.push(
        M.SecurityBlock.findOneAndUpdate(
          { blockType: 'devtools_device', identifier: cleanDeviceId },
          { $set: baseFields, $inc: { failedCount: 1 } },
          { upsert: true, returnDocument: 'after' }
        )
      );
    }
    if (cleanFp) {
      writes.push(
        M.SecurityBlock.findOneAndUpdate(
          { blockType: 'devtools_fingerprint', identifier: cleanFp.slice(0, 120) },
          { $set: baseFields, $inc: { failedCount: 1 } },
          { upsert: true, returnDocument: 'after' }
        )
      );
    }
    const results = await Promise.allSettled(writes);
    if (results[0] && results[0].status === 'fulfilled' && results[0].value?._id) {
      blockDocId = String(results[0].value._id);
    }
  }

  const cachePayload = { expiresAtMs, reason: SYSTEM_LOCK_REASON, blockId: blockDocId };
  cacheSystemBlock(`id:${blockDocId}`, cachePayload);
  cacheSystemBlock(`sys:${primaryIdentifier}`, cachePayload);
  if (cleanDeviceId) cacheSystemBlock(`dev:${cleanDeviceId}`, cachePayload);
  if (cleanFp) cacheSystemBlock(`fp:${cleanFp.slice(0, 120)}`, cachePayload);

  const cookieValue = signSystemLockCookie({ blockId: blockDocId, expiresAtMs });
  return {
    blocked: true,
    blockId: blockDocId,
    blockedUntil: expiresAt.toISOString(),
    expiresAtMs,
    remainingSeconds: Math.ceil(safeDurationMs / 1000),
    reason: SYSTEM_LOCK_REASON,
    cookieName: SYSTEM_LOCK_COOKIE_NAME,
    cookieValue,
    durationMs: safeDurationMs,
  };
}

/**
 * Check whether the requesting browser/system is under an active 2-hour DevTools block.
 */
async function checkSystemBlock({ cookieHeader = '', deviceId = '', fingerprintHash = '' } = {}) {
  const nowMs = Date.now();
  const cleanDeviceId = String(deviceId || '').trim().slice(0, 64);
  const cleanFp = String(fingerprintHash || '').trim().slice(0, 120);

  // 1. Check signed HttpOnly cookie first
  const cookiePayload = verifySystemLockCookie(cookieHeader);
  if (cookiePayload && cookiePayload.expiresAtMs > nowMs) {
    const cachedCleared = systemBlockCache.get(`cleared:${cookiePayload.blockId}`);
    if (!cachedCleared || cachedCleared.clearedAt < cookiePayload.expiresAtMs - DEVTOOLS_BLOCK_MS) {
      return {
        blocked: true,
        source: 'cookie',
        blockId: cookiePayload.blockId,
        blockedUntil: new Date(cookiePayload.expiresAtMs).toISOString(),
        expiresAtMs: cookiePayload.expiresAtMs,
        remainingSeconds: Math.max(1, Math.ceil((cookiePayload.expiresAtMs - nowMs) / 1000)),
        reason: SYSTEM_LOCK_REASON,
      };
    }
  }

  // 2. Check fast in-memory cache for device / fingerprint
  const cacheKeys = [];
  if (cleanDeviceId) cacheKeys.push(`dev:${cleanDeviceId}`);
  if (cleanFp) cacheKeys.push(`fp:${cleanFp}`);
  for (const key of cacheKeys) {
    const hit = systemBlockCache.get(key);
    if (hit && hit.expiresAtMs > nowMs) {
      return {
        blocked: true,
        source: 'cache',
        blockId: hit.blockId,
        blockedUntil: new Date(hit.expiresAtMs).toISOString(),
        expiresAtMs: hit.expiresAtMs,
        remainingSeconds: Math.max(1, Math.ceil((hit.expiresAtMs - nowMs) / 1000)),
        reason: hit.reason || SYSTEM_LOCK_REASON,
      };
    }
    if (hit && hit.expiresAtMs <= nowMs) {
      systemBlockCache.delete(key);
    }
  }

  // 3. Fallback to MongoDB lookup if deviceId or fingerprintHash was supplied
  if ((cleanDeviceId || cleanFp) && mongoose.connection && mongoose.connection.readyState === 1) {
    const orClauses = [];
    if (cleanDeviceId) {
      orClauses.push({ blockType: 'devtools_device', identifier: cleanDeviceId, active: true, expiresAt: { $gt: new Date(nowMs) } });
    }
    if (cleanFp) {
      orClauses.push({ blockType: 'devtools_fingerprint', identifier: cleanFp, active: true, expiresAt: { $gt: new Date(nowMs) } });
    }
    if (orClauses.length) {
      const doc = await M.SecurityBlock.findOne({ $or: orClauses }).select('_id expiresAt reason blockType identifier').lean();
      if (doc && doc.expiresAt) {
        const expMs = new Date(doc.expiresAt).getTime();
        if (expMs > nowMs) {
          const payload = { expiresAtMs: expMs, reason: doc.reason || SYSTEM_LOCK_REASON, blockId: String(doc._id) };
          if (cleanDeviceId) cacheSystemBlock(`dev:${cleanDeviceId}`, payload);
          if (cleanFp) cacheSystemBlock(`fp:${cleanFp}`, payload);
          return {
            blocked: true,
            source: 'db',
            blockId: String(doc._id),
            blockedUntil: new Date(expMs).toISOString(),
            expiresAtMs: expMs,
            remainingSeconds: Math.max(1, Math.ceil((expMs - nowMs) / 1000)),
            reason: doc.reason || SYSTEM_LOCK_REASON,
          };
        }
      }
    }
  }

  return { blocked: false };
}

/**
 * Lift any active DevTools system blocks matching an identifier or device/fingerprint.
 */
async function clearSystemBlock(identifier) {
  if (!identifier) return;
  const cleanId = String(identifier).trim();
  systemBlockCache.delete(`dev:${cleanId}`);
  systemBlockCache.delete(`fp:${cleanId}`);
  systemBlockCache.delete(`sys:${cleanId}`);
  systemBlockCache.delete(`id:${cleanId}`);
  systemBlockCache.set(`cleared:${cleanId}`, { clearedAt: Date.now() });

  if (mongoose.connection && mongoose.connection.readyState === 1) {
    const docs = await M.SecurityBlock.find({
      blockType: { $in: ['devtools_system', 'devtools_device', 'devtools_fingerprint'] },
      active: true,
      $or: [
        { identifier: cleanId },
        { deviceId: cleanId },
        { fingerprintHash: cleanId },
        { username: cleanId.toLowerCase() },
        ...(mongoose.isValidObjectId(cleanId) ? [{ _id: cleanId }] : []),
      ],
    }).select('_id deviceId fingerprintHash identifier').lean();

    for (const d of docs) {
      systemBlockCache.set(`cleared:${String(d._id)}`, { clearedAt: Date.now() });
      if (d.deviceId) systemBlockCache.delete(`dev:${d.deviceId}`);
      if (d.fingerprintHash) systemBlockCache.delete(`fp:${d.fingerprintHash}`);
      if (d.identifier) systemBlockCache.delete(`sys:${d.identifier}`);
    }

    await M.SecurityBlock.updateMany(
      { _id: { $in: docs.map((d) => d._id) } },
      { $set: { active: false } }
    );
  }
}

function checkSystemBlockSync({ cookieHeader = '', deviceId = '', fingerprintHash = '' } = {}) {
  const nowMs = Date.now();
  const cookiePayload = verifySystemLockCookie(cookieHeader);
  if (cookiePayload && cookiePayload.expiresAtMs > nowMs) {
    const cachedCleared = systemBlockCache.get(`cleared:${cookiePayload.blockId}`);
    if (!cachedCleared || cachedCleared.clearedAt < cookiePayload.expiresAtMs - DEVTOOLS_BLOCK_MS) {
      return {
        blocked: true,
        source: 'cookie',
        blockId: cookiePayload.blockId,
        expiresAtMs: cookiePayload.expiresAtMs,
        remainingSeconds: Math.max(1, Math.ceil((cookiePayload.expiresAtMs - nowMs) / 1000)),
      };
    }
  }
  const cleanDeviceId = String(deviceId || '').trim().slice(0, 64);
  const cleanFp = String(fingerprintHash || '').trim().slice(0, 120);
  if (cleanDeviceId) {
    const hit = systemBlockCache.get(`dev:${cleanDeviceId}`);
    if (hit && hit.expiresAtMs > nowMs) {
      return { blocked: true, source: 'cache', blockId: hit.blockId, expiresAtMs: hit.expiresAtMs };
    }
  }
  if (cleanFp) {
    const hit = systemBlockCache.get(`fp:${cleanFp}`);
    if (hit && hit.expiresAtMs > nowMs) {
      return { blocked: true, source: 'cache', blockId: hit.blockId, expiresAtMs: hit.expiresAtMs };
    }
  }
  return { blocked: false };
}

module.exports = {
  SYSTEM_LOCK_COOKIE_NAME,
  DEVTOOLS_BLOCK_MS,
  checkBlock,
  recordFailedAttempt,
  clearBlock,
  clearBlocksForUser,
  getThresholds,
  createDevtoolsSystemBlock,
  checkSystemBlock,
  checkSystemBlockSync,
  clearSystemBlock,
  verifySystemLockCookie,
};
