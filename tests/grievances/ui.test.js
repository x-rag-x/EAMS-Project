/**
 * tests/grievances/ui.test.js
 * Card G3: the wording both grievance screens share (due chips, ages, durations, initials).
 */
'use strict';

const assert = require('assert');
const { suite } = require('../helpers/harness');
const G = require('../../public/js/shared/grievance.shared');

const t = suite('Grievance screen wording (G3)');
// Local-time dates, the way the browser shows them.
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m);
const now = at(26, 12, 0);
const ticket = (extra, due) => Object.assign({ status: 'progress', firstReplyAt: null, due: Object.assign({ replyBy: at(26, 16, 40), resolveBy: at(29, 10, 14) }, due) }, extra);
const label = (...args) => { const c = G.dueChip(ticket(...args), now); return c && `${c.tone}:${c.text}`; };

t.test('G3 due chips say what is next', () => {
  assert.strictEqual(label(), 'soon:Reply by 16:40');
  assert.strictEqual(label({}, { replyBy: at(27, 9, 0) }), 'ok:Reply by tomorrow, 09:00');
  assert.strictEqual(label({ firstReplyAt: at(26, 11) }, { resolveBy: at(26, 17, 0) }), 'soon:Due today, 17:00');
  assert.strictEqual(label({ firstReplyAt: at(26, 11) }, { resolveBy: at(27, 17, 0) }), 'ok:Due tomorrow');
  assert.strictEqual(label({ firstReplyAt: at(26, 11) }), 'ok:Due 29 Nov');
});

t.test('G3 overdue is counted in minutes, hours then days', () => {
  assert.strictEqual(label({}, { replyBy: at(26, 11, 46) }), 'over:Overdue 14 min');
  assert.strictEqual(label({ firstReplyAt: at(20, 11) }, { resolveBy: at(25, 18, 0) }), 'over:Overdue 18 h');
  assert.strictEqual(label({ firstReplyAt: at(20, 11) }, { resolveBy: at(21, 12, 0) }), 'over:Overdue 5 d');
});

t.test('G3 waiting pauses the chip and finished tickets have none', () => {
  assert.strictEqual(label({ status: 'waiting' }), 'wait:Waiting on teacher');
  for (const status of ['resolved', 'declined', 'closed']) assert.strictEqual(label({ status }), null);
  assert.strictEqual(G.dueChip({ status: 'new', due: null }, now), null);
});

t.test('G3 ages, durations, share of time used and initials', () => {
  assert.strictEqual(G.age(at(26, 11, 30), now), '30 min');
  assert.strictEqual(G.age(at(26, 0), now), '12 h');
  assert.strictEqual(G.age(at(22, 12), now), '4 d');
  assert.strictEqual(G.duration(13200000), '3 h 40 m');
  assert.strictEqual(G.duration(172800000), '2 d');
  assert.strictEqual(G.duration(null), '—');
  assert.strictEqual(G.timeUsed({ createdAt: at(26, 0), due: { resolveBy: at(27, 0) } }, now), 50);
  assert.strictEqual(G.timeUsed({ createdAt: at(1, 0), due: { resolveBy: at(2, 0) } }, now), 100);
  assert.strictEqual(G.initials('Dr. Lakshmi N'), 'LN');
  assert.strictEqual(G.initials('Divya'), 'D');
});

t.run().then(() => process.exit(process.exitCode || 0));
