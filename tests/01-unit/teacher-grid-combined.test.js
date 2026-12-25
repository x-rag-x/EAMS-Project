'use strict';

// Staff and room weekly grids: a combined class is one session (PER-6), so it is drawn once and is never a clash.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
require('../../public/js/pages/teacherTimetable.module');

const Grid = globalThis.TeacherTimetable;
const C = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const D = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const E = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const NAMES = { [C]: 'CSE-C', [D]: 'CSE-D', [E]: 'CSE-E' };
const DAYS = [['Monday', 'Monday'], ['Tuesday', 'Tuesday']];

const slot = (classId, over) => ({
  day: 'Tuesday', period: 'P9', span: 1, duration: 1, subject: 'DSA2', teacher: 'Staff One', room: 'LH-38',
  classId, className: NAMES[classId], section: NAMES[classId], timingSetCode: 'SET_2', kind: 'single', type: 'Theory',
  combinedWith: [], combinedGroupId: null, ...over
});
// What the timetable stores today: every member class has a copy, peers are class ids, and there is no group id
const combined = (over) => [C, D, E].map((id) => slot(id, {
  type: 'Combined', combinedWith: [C, D, E].filter((x) => x !== id), ...over
}));

const cards = (html) => html.match(/<div class="ttx-card-wrap[^"]*"/g) || [];
const clashes = (html) => cards(html).filter((c) => /\bclash\b/.test(c));
const staffGrid = (slots, more) => Grid.renderHtml({ slots, days: DAYS, ...more });
const roomGrid = (slots) => Grid.renderRoomMatrixHtml({ slots, days: DAYS, roomName: 'LH-38', roMode: true });
const hallMap = (slots) => Grid.renderRoomMatrixHtml({
  slots, rooms: [{ name: 'LH-38', hallNo: 'LH-38' }], day: 'Tuesday', roMode: true
});

describe('Combined class in the weekly grids', () => {
  for (const [name, draw] of [['staff', staffGrid], ['room', roomGrid], ['hall map', hallMap]]) {
    it(`PER-6 ${name}: three classes together are one card with no clash`, () => {
      const html = draw(combined());
      assert.equal(cards(html).length, 1);
      assert.equal(clashes(html).length, 0);
    });

    it(`TCH-1 ${name}: every class is named and no database id is shown`, () => {
      const html = draw(combined());
      assert.match(html, /Comb: CSE-D \+ CSE-E/);
      assert.match(html, /data-ttx-section="CSE-C, CSE-D, CSE-E"/);
      assert.doesNotMatch(html, /[0-9a-f]{24}/);
    });

    it(`${name}: two different classes at one time still clash`, () => {
      const html = draw([slot(C), slot(D, { subject: 'KVD' })]);
      assert.equal(cards(html).length, 2);
      assert.equal(clashes(html).length, 2);
    });

    it(`${name}: a class on top of a combined class still clashes`, () => {
      const html = draw([...combined(), slot('aaaaaaaaaaaaaaaaaaaaaaa9', { className: 'CSE-A', section: 'CSE-A', subject: 'KVD' })]);
      assert.equal(cards(html).length, 2);
      assert.equal(clashes(html).length, 2);
    });
  }

  it('two combined groups at one time stay apart and clash', () => {
    const html = staffGrid([
      slot(C, { type: 'Combined', combinedGroupId: 'G1' }), slot(D, { type: 'Combined', combinedGroupId: 'G2' })
    ]);
    assert.equal(cards(html).length, 2);
    assert.equal(clashes(html).length, 2);
  });

  it('the same combined class on another day keeps its own card', () => {
    assert.equal(cards(staffGrid([...combined(), ...combined({ day: 'Monday' })])).length, 2);
  });

  it('a class that is not in the grid is named from the class list, and an unknown id is left out', () => {
    const one = [slot(C, { type: 'Combined', combinedWith: [D] })];
    assert.match(staffGrid(one, { classes: [{ _id: D, name: 'CSE-D' }] }), /Comb: CSE-D</);
    const unknown = staffGrid(one);
    assert.match(unknown, />Combined</);
    assert.doesNotMatch(unknown, /[0-9a-f]{24}/);
  });

  it('the teacher page keeps one card for each class, with no clash', () => {
    const model = Grid.computeModel(null, combined(), DAYS);
    assert.equal(model.rows[1].slots.length, 3);
    assert.equal(model.clashes, 0);
  });

  it('the slots passed in are not changed', () => {
    const slots = combined();
    const before = JSON.stringify(slots);
    staffGrid(slots); roomGrid(slots);
    assert.equal(JSON.stringify(slots), before);
  });
});
