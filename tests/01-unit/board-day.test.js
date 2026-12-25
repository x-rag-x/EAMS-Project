'use strict';

// public/js/shared/boardDay.shared.js: what a classroom board shows at a given minute.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../../public/js/shared/boardDay.shared.js');

const slot = (subjectName, start, end, extra) => ({ classId: 'a', className: 'II CSE A', subjectName, teacherName: 'Anu', start, end, status: 'scheduled', ...extra });
const ctx = {
  state: 'free',
  timingSet: { periods: [
    { number: 1, start: '09:00', end: '09:45' }, { number: 2, start: '09:45', end: '10:30' },
    { number: 3, start: '10:45', end: '11:30' }, { number: 4, start: '11:30', end: '12:15' },
    { number: 90, start: '12:15', end: '13:00', isBreak: true, label: 'Lunch' },
    { number: 5, start: '13:00', end: '13:45' }, { number: 6, start: '13:45', end: '14:30' },
  ] },
  schedule: [
    { period: 2, slot: slot('Maths', '09:45', '10:30', { status: 'cancelled' }) },
    { period: 3, slot: slot('Data Structures', '10:45', '11:30') }, { period: 4, slot: slot('Data Structures', '11:30', '12:15') },
    { period: 5, slot: slot('Physics', '13:00', '13:45') },
  ],
  occupantUpcoming: [{ start: '10:45', subjectName: 'Data Structures' }, { start: '13:00', subjectName: 'Physics', room: 'LAB-1' }],
};
const m = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

describe('Board day', () => {
  const blocks = D.blocksOf(ctx);
  const at = (hhmm, c = ctx) => { const r = D.at(c, D.blocksOf(c), m(hhmm)); return [r.state, r.block && r.block.label, r.next && r.next.slot.subjectName]; };

  it('joins back-to-back periods of one class and keeps breaks and free periods', () => {
    assert.deepEqual(blocks.map(b => b.label), ['Period 1', 'Period 2', 'Periods 3–4', 'Lunch', 'Period 5', 'Period 6']);
    assert.equal(blocks[2].end, m('12:15'));
    assert.equal(blocks[1].slot, null);
    assert.equal(blocks[1].cancelled.subjectName, 'Maths');
  });

  it('knows what is on at each moment, and changes on the minute', () => {
    assert.deepEqual(at('08:59'), ['pre', null, 'Data Structures']);
    assert.deepEqual(at('09:00'), ['free', 'Period 1', 'Data Structures']);
    assert.deepEqual(at('10:00'), ['free', 'Period 2', 'Data Structures'], 'a cancelled class leaves the room free');
    assert.deepEqual(at('10:35'), ['break', null, 'Data Structures'], 'a gap has no current period');
    assert.deepEqual(at('11:30'), ['class', 'Periods 3–4', 'Physics']);
    assert.deepEqual(at('12:15'), ['break', 'Lunch', 'Physics']);
    assert.deepEqual(at('14:00'), ['free', 'Period 6', null]);
    assert.deepEqual(at('14:30'), ['ended', null, null]);
    assert.deepEqual(at('11:00', { ...ctx, state: 'holiday' })[0], 'holiday');
  });

  it('says where the class goes next', () => {
    assert.equal(D.nextOfClass(ctx, blocks[2]).room, 'LAB-1');
    assert.equal(D.nextOfClass(ctx, blocks[4]), null);
  });

  it('survives a board without a schedule', () => {
    assert.deepEqual(D.at({}, D.blocksOf(null), 600), { state: 'free', block: null, next: null });
  });
});
