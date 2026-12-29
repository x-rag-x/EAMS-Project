'use strict';

/**
 * tests/_infra/mongo.js
 * Ephemeral single-node MongoDB replica set via mongodb-memory-server,
 * with optional TEST_MONGO_URI override for CI/Docker MongoDB.
 * Each worker/test gets an isolated DB name: muster_test_w<worker>_<id>.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { assertSafeMongoUri } = require('./bootstrap');

// In the project folder, not the system temp folder: each database takes about 200 MB and an interrupted run leaves it behind.
// tmp/ is ignored by git and by the dev server's file watcher.
const DB_ROOT = path.join(__dirname, '../../tmp/test-db');

let replSet = null;
let sharedUri = null;
let activeDbName = null;

function makeWorkerDbName(prefix = 'muster_test') {
  const workerId = process.env.MUSTER_TEST_WORKER_ID || String(process.pid);
  const rand = crypto.randomBytes(3).toString('hex');
  return `${prefix}_w${workerId}_${rand}`.slice(0, 60);
}

function makeDbDir() {
  fs.mkdirSync(DB_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(DB_ROOT, 'mongo-mem-'));
}

async function startMongo({ dbName, replicaSet = true } = {}) {
  const targetDb = dbName || makeWorkerDbName();
  activeDbName = targetDb;

  let baseUri = process.env.TEST_MONGO_URI;
  if (baseUri) {
    assertSafeMongoUri(baseUri);
    sharedUri = baseUri;
  } else if (!sharedUri) {
    const { MongoMemoryReplSet, MongoMemoryServer } = require('mongodb-memory-server');
    if (replicaSet) {
      replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, storageEngine: 'wiredTiger' },
        // Its clean-up of expired rows reads the real clock: with a frozen one it deletes sessions that are still valid
        instanceOpts: [{ dbPath: makeDbDir(), args: ['--setParameter', 'ttlMonitorEnabled=false'] }],
      });
      sharedUri = replSet.getUri();
    } else {
      replSet = await MongoMemoryServer.create({ instance: { dbPath: makeDbDir() } });
      sharedUri = replSet.getUri();
    }
  }

  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }

  process.env.MONGO_URI = sharedUri;
  process.env.DB_NAME = targetDb;

  await mongoose.connect(sharedUri, {
    dbName: targetDb,
    serverSelectionTimeoutMS: 15000,
    socketTimeoutMS: 45000,
  });

  return {
    uri: sharedUri,
    dbName: targetDb,
    connection: mongoose.connection,
  };
}

async function clearDatabase() {
  if (mongoose.connection.readyState !== 1) return;
  const collections = await mongoose.connection.db.collections();
  for (const col of collections) {
    await col.deleteMany({});
  }
}

async function dropDatabase() {
  if (mongoose.connection.readyState !== 1) return;
  try {
    await mongoose.connection.db.dropDatabase();
  } catch (_) {}
}

async function stopMongo({ drop = true } = {}) {
  if (drop) await dropDatabase();
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (replSet) {
    const instance = replSet;
    replSet = null;
    sharedUri = null;
    await instance.stop({ doCleanup: true, force: true }); // force: a folder we chose ourselves is kept otherwise
  }
  activeDbName = null;
}

function getActiveDbName() {
  return activeDbName;
}

module.exports = {
  startMongo,
  clearDatabase,
  dropDatabase,
  stopMongo,
  makeWorkerDbName,
  getActiveDbName,
};
