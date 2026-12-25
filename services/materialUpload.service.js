'use strict';

/**
 * services/materialUpload.service.js
 * Class material files: streamed straight into MongoDB GridFS while they arrive, so a 250 MB video never sits in memory.
 * The file signature is checked on the first bytes and the SHA-256 is taken on the way.
 * A deleted material keeps its file while the recycle bin can still restore it; sweepDeletedFiles() removes it later.
 */

const crypto = require('crypto');
const { Transform, pipeline } = require('stream');
const mongoose = require('mongoose');
const M = require('../models');
const boardCast = require('./boardCast.service');

const MAX_FILE_BYTES = 250 * 1024 * 1024;
const QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // per teacher
const HEAD_BYTES = 16;
const RESTORE_DAYS = 10; // same as the recycle bin (UndoLog)

const filesCollection = () => mongoose.connection.db.collection(`${boardCast.MATERIALS_BUCKET}.files`);
const chunksCollection = () => mongoose.connection.db.collection(`${boardCast.MATERIALS_BUCKET}.chunks`);

/** Bytes this teacher has stored now. */
async function usedBytes(ownerTrackId) {
  const [row] = await M.SessionMaterial.aggregate([
    { $match: { ownerTeacherTrackId: String(ownerTrackId || '') } },
    { $group: { _id: null, bytes: { $sum: '$sizeBytes' } } }
  ]);
  return row ? row.bytes : 0;
}

/** Hashes the file as it passes and stops it when its first bytes are not what its extension says. */
function inspect(isAllowedHead) {
  const hash = crypto.createHash('sha256');
  let head = Buffer.alloc(0);
  let checked = false;
  let size = 0;
  const check = () => {
    checked = true;
    if (isAllowedHead(head)) return null;
    return Object.assign(new Error('File content does not match an allowed PDF, PPT, Video, or Image format'), { expose: true, status: 400 });
  };
  const stream = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      hash.update(chunk);
      if (!checked) {
        head = Buffer.concat([head, chunk]).subarray(0, HEAD_BYTES);
        if (head.length >= HEAD_BYTES) {
          const err = check();
          if (err) return cb(err);
        }
      }
      return cb(null, chunk);
    },
    flush(cb) { cb(checked ? null : check()); }
  });
  return { stream, result: () => ({ size, sha256: hash.digest('hex') }) };
}

/**
 * multer storage engine. `describe(file)` returns { storedFilename, metadata, isAllowedHead }.
 * The stored file is on req.file as gridFsId, sha256, size and storedFilename.
 */
function gridFsStorage(describe) {
  return {
    _handleFile(req, file, cb) {
      let info;
      let target;
      try {
        info = describe(req, file);
        target = boardCast.getMaterialsBucket().openUploadStream(info.storedFilename, {
          metadata: { ...info.metadata, uploadedAt: new Date() }
        });
      } catch (err) {
        file.stream.resume();
        return cb(err);
      }
      const { stream, result } = inspect(info.isAllowedHead);
      return pipeline(file.stream, stream, target, (err) => {
        if (err) {
          return chunksCollection().deleteMany({ files_id: target.id }).catch(() => {}).then(() => cb(err));
        }
        return cb(null, { gridFsId: target.id, storedFilename: info.storedFilename, ...result() });
      });
    },
    _removeFile(_req, file, cb) {
      if (!file.gridFsId) return cb(null);
      return boardCast.removeMaterialFile(file.gridFsId).then(() => cb(null), cb);
    }
  };
}

const fileIdsOf = (material) => [material.gridFsId, material.previewGridFsId]
  .filter(Boolean)
  .map(id => new mongoose.Types.ObjectId(String(id)));

const markFilesDeleted = (material) => filesCollection()
  .updateMany({ _id: { $in: fileIdsOf(material) } }, { $set: { 'metadata.deletedAt': new Date() } });

/** For a restore from the recycle bin. False when the file is already gone. */
async function reviveFiles(material) {
  const ids = fileIdsOf(material);
  if (!ids.length) return true;
  const res = await filesCollection().updateMany({ _id: { $in: ids } }, { $unset: { 'metadata.deletedAt': '' } });
  return res.matchedCount === ids.length;
}

/** Remove the files of materials deleted longer ago than the recycle bin keeps them. */
async function sweepDeletedFiles(now = new Date()) {
  const before = new Date(now.getTime() - RESTORE_DAYS * 24 * 60 * 60 * 1000);
  const old = await filesCollection().find({ 'metadata.deletedAt': { $lt: before } }).project({ _id: 1 }).limit(200).toArray();
  let removed = 0;
  for (const f of old) {
    const used = await M.SessionMaterial.exists({ $or: [{ gridFsId: f._id }, { previewGridFsId: f._id }] });
    if (!used && await boardCast.removeMaterialFile(f._id)) removed += 1;
  }
  return removed;
}

module.exports = {
  MAX_FILE_BYTES,
  QUOTA_BYTES,
  usedBytes,
  gridFsStorage,
  markFilesDeleted,
  reviveFiles,
  sweepDeletedFiles
};
