'use strict';

/** v3.11 plan 7: the QR drawn on the device must be the same QR the server library draws. */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const QRCode = require('qrcode');
const Tiny = require('../../public/js/shared/qrTiny.shared');

describe('v3.11 QR drawn on the device', () => {
  it('matches the server library square by square, for every size it supports', () => {
    const sizes = new Set();
    for (const level of ['L', 'M']) {
      for (let len = 5; len <= 960; len += 23) {
        const text = 'https://muster.example/attendance#r=' + 'aZ9_-'.repeat(200).slice(0, len);
        const ours = Tiny.make(text, level);
        const theirs = QRCode.create([{ data: Buffer.from(text), mode: 'byte' }], { errorCorrectionLevel: level, maskPattern: ours.mask, version: ours.version });
        assert.equal(theirs.modules.size, ours.size);
        assert.equal(ours.rows.flat().join(''), Array.from(theirs.modules.data).join(''), `${level} version ${ours.version}`);
        sizes.add(level + ours.version);
      }
    }
    assert.ok(sizes.size > 35, `${sizes.size} sizes compared`);
  });

  it('refuses text that does not fit instead of drawing a broken code', () => {
    assert.throws(() => Tiny.make('x'.repeat(1300), 'L'), /Too long/);
    assert.match(Tiny.svg('hello', { size: 200 }), /^<svg .*width="200"/);
  });
});
