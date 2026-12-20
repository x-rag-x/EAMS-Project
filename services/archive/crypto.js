'use strict';

/**
 * Keys, key wrapping and the .mvault file (muster-features Archive §1, §6, A-S3).
 *
 * File: 'MVLT' | version (1) | header length (4) | header JSON | chunk ciphertexts
 * Each file has its own random data key, which is stored only wrapped, in the database.
 * Chunk offsets in the header are relative to the end of the header.
 */
const crypto = require('crypto');

const MAGIC = Buffer.from('MVLT');
const VERSION = 1;
const PREFIX = MAGIC.length + 1 + 4;
const KEY_WRAP_AAD = Buffer.from('mvault-key');
const REQUIRED = ['ARCHIVE_MASTER_KEY', 'ARCHIVE_INDEX_KEY', 'GDRIVE_ARCHIVE_FOLDER_ID'];

function key32(value) {
  const text = String(value || '').trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64');
  return bytes.length === 32 ? bytes : null;
}

/** Names (never values) of the settings that are missing or malformed. */
function missingSettings(env = process.env) {
  return REQUIRED.filter(name => (name === 'GDRIVE_ARCHIVE_FOLDER_ID' ? !String(env[name] || '').trim() : !key32(env[name])));
}

/** The archive keys, with no fallback to any other secret. */
function loadKeys(env = process.env) {
  const missing = missingSettings(env).filter(name => name !== 'GDRIVE_ARCHIVE_FOLDER_ID');
  if (missing.length) throw new Error(`Archive is not configured: ${missing.join(', ')}`);
  return {
    masterKey: key32(env.ARCHIVE_MASTER_KEY),
    indexKey: key32(env.ARCHIVE_INDEX_KEY),
    keyId: String(env.ARCHIVE_KEY_ID || 'k1').slice(0, 32)
  };
}

function seal(key, aad, plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), data };
}

function unseal(key, aad, iv, tag, data) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function wrapKey(dataKey, keys) {
  const { iv, tag, data } = seal(keys.masterKey, KEY_WRAP_AAD, dataKey);
  return Buffer.concat([iv, tag, data]).toString('base64');
}

function unwrapKey(wrapped, keys) {
  const raw = Buffer.from(String(wrapped), 'base64');
  return unseal(keys.masterKey, KEY_WRAP_AAD, raw.subarray(0, 12), raw.subarray(12, 28), raw.subarray(28));
}

const chunkAad = (header, name) => Buffer.from(`${header.archiveId}|${header.partNo}|${name}`);

/** The header without its hmac, in a fixed field order. */
function canonical(header) {
  return JSON.stringify([
    header.archiveId, header.partNo, header.createdAt, header.keyId,
    header.chunks.map(c => [c.name, c.offset, c.length, c.iv, c.tag, c.records])
  ]);
}

const headerMac = (header, keys) => crypto.createHmac('sha256', keys.indexKey).update(canonical(header)).digest('hex');
const sha256 = buffer => crypto.createHash('sha256').update(buffer).digest('hex');

/** chunks: [{ name, records, data: Buffer }] */
function buildVault({ archiveId, partNo, chunks, createdAt = new Date().toISOString() }, keys) {
  const dataKey = crypto.randomBytes(32);
  const header = { archiveId, partNo, createdAt, keyId: keys.keyId, chunks: [] };
  const bodies = [];
  let offset = 0;
  for (const chunk of chunks) {
    const sealed = seal(dataKey, chunkAad(header, chunk.name), chunk.data);
    header.chunks.push({
      name: chunk.name, offset, length: sealed.data.length,
      iv: sealed.iv.toString('base64'), tag: sealed.tag.toString('base64'), records: chunk.records || 0
    });
    bodies.push(sealed.data);
    offset += sealed.data.length;
  }
  header.hmac = headerMac(header, keys);
  const json = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  const buffer = Buffer.concat([MAGIC, Buffer.from([VERSION]), length, json, ...bodies]);
  return {
    buffer,
    header,
    wrappedKey: wrapKey(dataKey, keys),
    headerHmac: header.hmac,
    sha256: sha256(buffer),
    chunks: header.chunks.map(c => ({ name: c.name, offset: c.offset, length: c.length, records: c.records }))
  };
}

/** Bytes needed to read the header, given at least the first nine bytes of the file. */
function headerSize(start) {
  if (start.length < PREFIX || !start.subarray(0, 4).equals(MAGIC)) throw new Error('Not a vault file');
  if (start[4] !== VERSION) throw new Error(`Unknown vault version ${start[4]}`);
  const len = start.readUInt32BE(5);
  if (len > 10 * 1024 * 1024) throw new Error('Vault header exceeds maximum allowed size');
  return PREFIX + len;
}

function readHeader(start, keys) {
  const dataStart = headerSize(start);
  if (start.length < dataStart) throw new Error('The vault header is cut short');
  const header = JSON.parse(start.subarray(PREFIX, dataStart).toString('utf8'));
  const expected = Buffer.from(headerMac(header, keys), 'hex');
  const given = Buffer.from(String(header.hmac || ''), 'hex');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new Error('The vault header was changed');
  return { header, dataStart };
}

function decryptChunk(header, name, bytes, wrappedKey, keys) {
  const meta = header.chunks.find(c => c.name === name);
  if (!meta || bytes.length !== meta.length) throw new Error('Vault chunk missing or cut short');
  return unseal(unwrapKey(wrappedKey, keys), chunkAad(header, name), Buffer.from(meta.iv, 'base64'), Buffer.from(meta.tag, 'base64'), bytes);
}

/** Opens a whole file already in memory. `chunk(name)` decrypts one chunk. */
function openVault(buffer, wrappedKey, keys) {
  const { header, dataStart } = readHeader(buffer, keys);
  const end = header.chunks.reduce((n, c) => Math.max(n, c.offset + c.length), 0);
  if (buffer.length !== dataStart + end) throw new Error('The vault file has the wrong length');
  return {
    header,
    dataStart,
    chunk(name) {
      const meta = header.chunks.find(c => c.name === name);
      if (!meta) throw new Error('No such chunk');
      return decryptChunk(header, name, buffer.subarray(dataStart + meta.offset, dataStart + meta.offset + meta.length), wrappedKey, keys);
    }
  };
}

/** A keyed search token: the database never holds searchable names or numbers (A-S7). */
const token = (value, keys) => crypto.createHmac('sha256', keys.indexKey).update(String(value)).digest('hex');

module.exports = {
  missingSettings, loadKeys, wrapKey, unwrapKey, buildVault, headerSize, readHeader, decryptChunk, openVault, token, sha256, PREFIX
};
