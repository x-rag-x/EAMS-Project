'use strict';

/**
 * Ring 7 · Security Suite 07 · Deterministic Write-Route Security Fuzzing (Zero 500s)
 * Ports legacy tests/_legacy/security/fuzz-schemas.test.js using real JWT + LoginSession (no x-test-user).
 */

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { startMongo, stopMongo } = require('../_infra/mongo');
const { getApp } = require('../_infra/app');
const { mintAuthSession } = require('../_infra/auth');

function makePrng(seed = 20261220) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

const WRITE_TARGETS = [
  { method: 'post', path: '/api/assignments/bulk' },
  { method: 'post', path: '/api/attendance' },
  { method: 'post', path: '/api/attendance/save-bulk' },
  { method: 'post', path: '/api/auth/login' },
  { method: 'post', path: '/api/auth/refresh' },
  { method: 'post', path: '/api/devices/register/keys' },
  { method: 'post', path: '/api/devices/register/verify' },
  { method: 'post', path: '/api/devices/replacement-request' },
  { method: 'post', path: '/api/exam-attendance' },
  { method: 'post', path: '/api/export/schedule' },
  { method: 'post', path: '/api/files/from-drive-link' },
  { method: 'post', path: '/api/grievances' },
  { method: 'post', path: '/api/hostel/checkin' },
  { method: 'post', path: '/api/hostel/device/bind' },
  { method: 'post', path: '/api/hostel/leave' },
  { method: 'post', path: '/api/leave/student' },
  { method: 'post', path: '/api/leave/faculty' },
  { method: 'post', path: '/api/links' },
  { method: 'post', path: '/api/live-session/start' },
  { method: 'post', path: '/api/od' },
  { method: 'post', path: '/api/participation' },
  { method: 'post', path: '/api/qr-attendance/scan' },
  { method: 'post', path: '/api/quick-pass/mark' },
  { method: 'post', path: '/api/rep-share/submit' },
  { method: 'put',  path: '/api/settings/security' },
  { method: 'post', path: '/api/students' },
  { method: 'post', path: '/api/subjects' },
  { method: 'post', path: '/api/substitution/assign' },
  { method: 'post', path: '/api/teachers' },
  { method: 'post', path: '/api/trust/disputes' },
];

function randomBadValue(rng, depth = 0) {
  const kind = Math.floor(rng() * 8);
  if (kind === 0) return null;
  if (kind === 1) return Math.floor(rng() * 1e9) - 5e8;
  if (kind === 2) return rng() > 0.5;
  if (kind === 3) return ['a', 'b', 'c'].map((x) => x.repeat(Math.floor(rng() * 5) + 1));
  if (kind === 4) return 'x'.repeat(Math.floor(rng() * 4000));
  if (kind === 5) return '2026-02-30';
  if (kind === 6) return '\x00\x07bad\x1f';
  if (kind === 7 && depth < 2) return { nested: randomBadValue(rng, depth + 1), bogusKey: 123 };
  return { $gt: '' };
}

function randomFuzzBody(rng) {
  const keys = ['id', 'studentId', 'teacherId', 'classId', 'subjectId', 'date', 'status', 'name', 'email', 'code', 'reason', 'password', 'bogusUnknownKey'];
  const count = 1 + Math.floor(rng() * 5);
  const body = {};
  for (let i = 0; i < count; i++) {
    body[keys[Math.floor(rng() * keys.length)]] = randomBadValue(rng, 0);
  }
  return body;
}

describe('Ring 7 · SEC-07 · Deterministic Write-Route Security Fuzzing (30 Endpoints × 8 Payloads)', () => {
  let app;
  let sudo;

  before(async () => {
    await startMongo({ replicaSet: true });
    app = getApp();
    sudo = await mintAuthSession('sudo');
  });

  after(async () => {
    await stopMongo({ drop: true });
  });

  it('240 deterministic adversarial fuzz payloads across 30 write endpoints never trigger HTTP 500', async () => {
    const rng = makePrng(20261220);
    const crashes = [];

    for (const target of WRITE_TARGETS) {
      for (let i = 0; i < 8; i++) {
        const body = randomFuzzBody(rng);
        const res = await request(app)[target.method](target.path).set(sudo.authHeader).send(body);
        if (res.status >= 500) {
          crashes.push(`${target.method.toUpperCase()} ${target.path} -> HTTP ${res.status}`);
        }
      }
    }
    assert.deepStrictEqual(crashes, [], `Write endpoints crashed with 5xx on fuzz input:\n${crashes.join('\n')}`);
  });
});
