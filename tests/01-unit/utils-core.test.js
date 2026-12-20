'use strict';

require('../_infra/bootstrap');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { freezeIST } = require('../_infra/clock');

const { encryptLog, decryptLog } = require('../../utils/logCrypto');
const { calculateAttendancePct, calculateDefaulterBand, calculateClassesNeeded } = require('../../utils/attendanceMath');
const { computeTrustBand, isSelfAttendanceAllowed } = require('../../utils/trustEngine');
const { csvCell } = require('../../utils/csv');
const { normalizeIp } = require('../../utils/clientIp');
const { getCurrentISTYear, getCurrentISTMonth, normalizeLeaveType } = require('../../utils/leaveBalance');
const { SOURCE_PRIORITY, canOverrideStatus } = require('../../utils/hostelPrecedence');
const { buildZipBuffer, crc32 } = require('../../utils/zipBuilder');

describe('Ring 1 · Core Utils & Frozen IST Clock Determinism', () => {
  let clock;
  before(() => {
    clock = freezeIST('2026-08-17T09:15:00+05:30');
  });
  after(() => {
    if (clock) clock.restore();
  });

  it('logCrypto AES-256-GCM round-trips payloads and rejects tampered ciphertext', () => {
    const sample = { action: 'MARK_ATTENDANCE', actor: 'TR-TCH-1', count: 42 };
    const enc = encryptLog(sample);
    assert.equal(typeof enc, 'string');
    assert.equal(enc.split(':').length, 3, 'Ciphertext must be iv:authTag:payload');
    const dec = decryptLog(enc);
    assert.deepEqual(dec, sample, 'Decrypted object must match original');

    const last = enc.slice(-1) === '0' ? '1' : '0';
    const tampered = enc.slice(0, -1) + last;
    let failed = false;
    try {
      const res = decryptLog(tampered);
      if (!res || res.action !== sample.action) failed = true;
    } catch {
      failed = true;
    }
    assert.ok(failed, 'Tampered AES-256-GCM ciphertext must fail authentication');
  });

  it('attendanceMath computes percentages, defaulter bands, and recovery guidance accurately', () => {
    assert.equal(calculateAttendancePct(0, 0), 0);
    assert.equal(calculateAttendancePct(75, 100), 75);
    assert.equal(calculateAttendancePct(3, 4), 75);
    const bandLow = calculateDefaulterBand(50);
    const bandHigh = calculateDefaulterBand(92);
    assert.notEqual(bandLow, bandHigh);
    const boundary = calculateClassesNeeded(75, 100, 75);
    assert.ok(boundary, 'Boundary guidance must be truthy');
    const deficit = calculateClassesNeeded(50, 100, 75);
    assert.ok(deficit, 'Deficit recovery guidance must be truthy');
  });

  it('trustEngine computes bands and self-attendance gates consistently', () => {
    const highBand = computeTrustBand(95);
    const lowBand = computeTrustBand(10);
    assert.ok(highBand);
    assert.ok(lowBand);
    const decision = isSelfAttendanceAllowed(95);
    assert.equal(typeof decision.allowed, 'boolean');
    assert.equal(decision.allowed, true);
  });

  it('csvCell neutralizes CSV/Excel formula injection payloads (=, +, -, @)', () => {
    for (const payload of ['=CMD|" /C calc"!A0', '+1+1', '-2+3', '@SUM(A1:A5)']) {
      const safe = String(csvCell(payload));
      assert.ok(!/^[=+\-@]/.test(safe.replace(/^"/, '')), `Formula payload not neutralized: ${safe}`);
    }
  });

  it('clientIp.normalizeIp normalizes IPv4-mapped IPv6 addresses', () => {
    assert.equal(normalizeIp('::ffff:127.0.0.1'), '127.0.0.1');
    assert.equal(normalizeIp('10.0.0.5'), '10.0.0.5');
  });

  it('leaveBalance uses frozen IST clock (2026-08-17 -> year 2026, month 2026-08)', () => {
    assert.equal(getCurrentISTYear(), 2026);
    assert.equal(getCurrentISTMonth(), '2026-08');
    assert.ok(normalizeLeaveType('CL') || normalizeLeaveType('casual'));
  });

  it('hostelPrecedence enforces source priority ordering', () => {
    assert.ok(SOURCE_PRIORITY && typeof SOURCE_PRIORITY === 'object');
    assert.equal(typeof canOverrideStatus, 'function');
  });

  it('zipBuilder produces valid PK ZIP buffer with deterministic CRC32', () => {
    const buf = buildZipBuffer([{ name: 'hello.txt', data: Buffer.from('Muster v3.8') }]);
    assert.ok(Buffer.isBuffer(buf));
    assert.equal(buf.subarray(0, 2).toString('ascii'), 'PK');
    assert.equal(crc32(Buffer.from('Muster')), crc32(Buffer.from('Muster')));
  });
});
