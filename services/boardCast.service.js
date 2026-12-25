'use strict';

/**
 * services/boardCast.service.js
 * Manages live Smart Board material casting state, short-lived signed stream tokens,
 * safe external URL embed resolution, and optional background PPT->PDF / MKV->MP4 normalization.
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const { Readable } = require('stream');
const cfg = require('../config');

const MATERIALS_BUCKET = 'sessionMaterials';
let _materialsBucket = null;

function getMaterialsBucket() {
  if (!mongoose.connection || !mongoose.connection.db) {
    throw new Error('Database connection not established');
  }
  if (!_materialsBucket || _materialsBucket.s?.db !== mongoose.connection.db) {
    _materialsBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
      bucketName: MATERIALS_BUCKET
    });
  }
  return _materialsBucket;
}

/**
 * Stores a session material buffer directly in MongoDB GridFS (no local disk files).
 */
async function putMaterialBuffer(buffer, filename, metadata = {}) {
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const bucket = getMaterialsBucket();

  return new Promise((resolve, reject) => {
    const uploadStream = bucket.openUploadStream(filename, {
      metadata: {
        ...metadata,
        sha256: hash,
        uploadedAt: new Date()
      }
    });

    Readable.from(buffer)
      .pipe(uploadStream)
      .on('error', reject)
      .on('finish', () => {
        resolve({
          gridFsId: uploadStream.id,
          size: buffer.length,
          sha256: hash
        });
      });
  });
}

/**
 * Opens a readable GridFS stream (supports inclusive HTTP Range converted to exclusive GridFS end).
 */
function openMaterialStream(gridFsId, opts = {}) {
  const bucket = getMaterialsBucket();
  const id = typeof gridFsId === 'string' ? new mongoose.Types.ObjectId(gridFsId) : gridFsId;
  const streamOpts = {};
  if (Number.isFinite(opts.start) && opts.start >= 0) streamOpts.start = opts.start;
  if (Number.isFinite(opts.end) && opts.end >= 0) streamOpts.end = opts.end;
  return bucket.openDownloadStream(id, streamOpts);
}

/**
 * Gets GridFS file metadata (length, contentType, filename) by ObjectId.
 */
async function getMaterialFileInfo(gridFsId) {
  const bucket = getMaterialsBucket();
  const id = typeof gridFsId === 'string' ? new mongoose.Types.ObjectId(gridFsId) : gridFsId;
  const docs = await bucket.find({ _id: id }).limit(1).toArray();
  return docs && docs[0] ? docs[0] : null;
}

/**
 * Deletes a file from the sessionMaterials GridFS bucket.
 */
async function removeMaterialFile(gridFsId) {
  if (!gridFsId) return false;
  try {
    const bucket = getMaterialsBucket();
    const id = typeof gridFsId === 'string' ? new mongoose.Types.ObjectId(gridFsId) : gridFsId;
    await bucket.delete(id);
    return true;
  } catch (err) {
    console.warn('[GridFS sessionMaterials delete warning]:', err.message);
    return false;
  }
}

// Ephemeral live cast state keyed by normalized room name (uppercase)
const roomCastStates = new Map();

function normalizeRoomKey(room) {
  return String(room || '').trim().toUpperCase();
}

function getStreamSecret() {
  const secret = String(cfg.JWT_SECRET || '').trim();
  if (!secret) throw new Error('Stream token secret is not configured');
  return secret;
}

function signStreamToken({ materialId, roomKey, ttlSec = 7200 }) {
  const payload = {
    mid: String(materialId),
    rk: normalizeRoomKey(roomKey),
    exp: Math.floor(Date.now() / 1000) + ttlSec
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getStreamSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyStreamToken(token, expectedMaterialId) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getStreamSecret()).update(body).digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!data || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    if (expectedMaterialId && String(data.mid) !== String(expectedMaterialId)) return null;
    return data;
  } catch (_) {
    return null;
  }
}

/** When a class ends, in ms. Without an end time it is the end of that day. */
function classEndMs(date, endTime) {
  return Date.parse(`${date}T${String(endTime || '23:59').padStart(5, '0')}:00+05:30`) || null;
}

/** What the board of a room is showing now. A cast is over when its class ends, also when nobody stopped it. */
function getRoomCastState(room) {
  const key = normalizeRoomKey(room);
  const state = key ? roomCastStates.get(key) : null;
  if (!state) return null;
  if (state.endsAt && Date.now() >= state.endsAt) {
    roomCastStates.delete(key);
    return null;
  }
  return state;
}

/** Seconds into the video at this moment, so a board or live view that joins late starts at the right place. */
function videoTimeOf(state) {
  const base = Number(state.videoTime) || 0;
  return state.isPlaying ? base + Math.max(0, Date.now() - (Number(state.videoTimeAt) || Date.now())) / 1000 : base;
}

/** The state as it is sent out, with the video time of now. */
function withVideoTime(state) {
  return state && state.kind === 'video' ? { ...state, videoTime: videoTimeOf(state), videoTimeAt: Date.now() } : state;
}

function setRoomCastState(room, state) {
  const key = normalizeRoomKey(room);
  if (!key) return null;
  const next = Object.assign({}, state, { updatedAt: Date.now(), roomKey: key, endsAt: classEndMs(state.date, state.endTime) });
  roomCastStates.set(key, next);
  return next;
}

function clearRoomCastState(room) {
  const key = normalizeRoomKey(room);
  if (!key) return;
  roomCastStates.delete(key);
}

/** Every cast that is on a board now. */
function runningCasts() {
  return [...roomCastStates.keys()].map(getRoomCastState).filter(Boolean);
}

/** The cast of a class, in whichever room it is. */
function castOfClass({ date, classId, periodNumbers }) {
  return runningCasts().find(c => c.date === date && c.classId === String(classId) &&
    (c.periodNumbers || []).some(p => periodNumbers.includes(p))) || null;
}

function isPrivateOrLocalHost(rawHostname) {
  const host = String(rawHostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    /^0\./.test(host) ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe[89ab][0-9a-f]:/.test(host)
  ) {
    return true;
  }
  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (host.startsWith('::ffff:')) {
    const tail = host.slice(7);
    if (tail.includes('.')) return isPrivateOrLocalHost(tail);
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateOrLocalHost(ipv4);
      }
    }
    return true;
  }
  return false;
}

/**
 * Validates external URL (blocks javascript:, file:, data:, and private/loopback SSRF hosts)
 * and resolves YouTube / Vimeo / Google Drive embed URLs.
 */
function parseSafeExternalLink(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch (_) {
    return { ok: false, error: 'Please enter a valid https:// URL' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// and https:// links are allowed' };
  }
  const host = u.hostname.toLowerCase();
  if (isPrivateOrLocalHost(host)) {
    return { ok: false, error: 'Private or local network URLs are not allowed' };
  }

  let embedUrl = u.toString();

  // YouTube
  const ytMatch =
    (host.includes('youtube.com') && u.searchParams.get('v')) ||
    (host === 'youtu.be' && u.pathname.replace(/^\//, '').split('/')[0]) ||
    (host.includes('youtube.com') && u.pathname.startsWith('/embed/') && u.pathname.split('/')[2]);
  if (ytMatch && /^[A-Za-z0-9_-]{6,20}$/.test(ytMatch)) {
    embedUrl = `https://www.youtube-nocookie.com/embed/${ytMatch}?rel=0&modestbranding=1&enablejsapi=1`;
    return { ok: true, externalUrl: u.toString(), embedUrl, embeddable: true, provider: 'youtube' };
  }

  // Vimeo
  if (host.includes('vimeo.com')) {
    const vm = u.pathname.match(/\/(\d+)/);
    if (vm && vm[1]) {
      embedUrl = `https://player.vimeo.com/video/${vm[1]}`;
      return { ok: true, externalUrl: u.toString(), embedUrl, embeddable: true, provider: 'vimeo' };
    }
  }

  // Google Drive / Docs / Slides
  if (host === 'drive.google.com') {
    const gd = u.pathname.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
    if (gd && gd[1]) {
      embedUrl = `https://drive.google.com/file/d/${gd[1]}/preview`;
      return { ok: true, externalUrl: u.toString(), embedUrl, embeddable: true, provider: 'gdrive' };
    }
  }
  if (host === 'docs.google.com') {
    embedUrl = u.toString().replace(/\/(edit|view).*$/, '/preview');
    return { ok: true, externalUrl: u.toString(), embedUrl, embeddable: true, provider: 'gdocs' };
  }

  // The page rules (frame-src in app.js) only let the sites above open inside the board. Any other site gets a QR code.
  return { ok: true, externalUrl: u.toString(), embedUrl, embeddable: false, provider: 'web' };
}

/**
 * Materials are stored in MongoDB GridFS (no local filesystem writes).
 * Marks items ready immediately with an informative note for non-native formats.
 */
function scheduleMediaNormalization(materialDoc, Model) {
  if (!materialDoc || !materialDoc._id || !Model) return;
  const note = materialDoc.kind === 'ppt'
    ? 'Boards cannot show PowerPoint. Save it as PDF and upload that to cast it.'
    : 'If this video does not play on the board, upload it as MP4.';
  Promise.resolve(
    Model.updateOne(
      { _id: materialDoc._id },
      { $set: { processingStatus: 'ready', processingNote: note } }
    )
  ).catch(() => {});
}

module.exports = {
  MATERIALS_BUCKET,
  getMaterialsBucket,
  putMaterialBuffer,
  openMaterialStream,
  getMaterialFileInfo,
  removeMaterialFile,
  normalizeRoomKey,
  signStreamToken,
  verifyStreamToken,
  getRoomCastState,
  setRoomCastState,
  withVideoTime,
  classEndMs,
  clearRoomCastState,
  runningCasts,
  castOfClass,
  parseSafeExternalLink,
  scheduleMediaNormalization
};
