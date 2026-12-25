'use strict';

/** v3.11 plan 8: every email uses the shared look. Nothing is sent here. */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const formats = require('../../services/mail/formats');

const EVIL = '<img src=x onerror=alert(1)>"\'';
const poison = v => (typeof v === 'string' ? `${v}${EVIL}` : Array.isArray(v) ? v.map(poison) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, poison(x)])) : v);

describe('v3.11 mail formats', () => {
  for (const [name, format, sample] of formats.SAMPLES) {
    it(`${name}: complete, safe and in its own colours`, () => {
      const mail = format(sample);
      assert.ok(mail.subject && mail.text && mail.html);
      assert.doesNotMatch(mail.subject, /[\r\n]/);
      assert.doesNotMatch(mail.html + mail.text, /undefined|\[object Object\]|NaN/);
      assert.ok(mail.html.split('\n').every(l => l.length < 998), 'a line is too long for mail servers');
      assert.match(mail.html, name.startsWith('weft') ? /#2a2752/ : /#1b5e20/);
      const bad = format(poison(sample));
      assert.doesNotMatch(bad.html, /<img/i, 'values must be escaped');
      assert.doesNotMatch(format({ ...sample, subject: 'a\r\nBcc: x@y.z', title: 'a\r\nBcc: x@y.z' }).subject, /[\r\n]/);
    });
  }

  it('links are full addresses, and only web addresses become buttons', () => {
    assert.match(formats.link('/timetable/hub'), /^https?:\/\/[^/]+\/timetable\/hub$/);
    assert.doesNotMatch(formats.workspaceShared({ ...formats.SAMPLES.find(s => s[0] === 'weft-shared-with-you')[2], url: 'javascript:alert(1)' }).html, /href="javascript:/i);
  });

  it('no sender builds its own email', () => {
    const root = path.resolve(__dirname, '../..');
    const files = ['routes', 'services', 'jobs'].flatMap(d => fs.readdirSync(path.join(root, d), { recursive: true }).filter(f => f.endsWith('.js')).map(f => path.join(root, d, f)));
    const own = files.filter(f => /sendGenericMail\(\{(?:(?!\.\.\.|\}\))[\s\S]){0,300}?\b(subject|text|html): /.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(own.map(f => path.relative(root, f)), []);
  });
});
