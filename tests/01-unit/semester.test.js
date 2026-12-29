'use strict';

// Semester change, phase 0: the one converter of semester numbers.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { toNumber, toRoman, yearOf, academicYearOf } = require('../../utils/semester');

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];

describe('utils/semester', () => {
  it('reads I to VIII in every way they are written', () => {
    ROMAN.forEach((roman, i) => {
      const n = i + 1;
      for (const value of [roman, roman.toLowerCase(), n, String(n), `Sem ${roman}`, `SEM ${n}`, `Semester ${roman}`, ` ${roman} `]) {
        assert.equal(toNumber(value), n, JSON.stringify(value));
        assert.equal(toRoman(value), roman, JSON.stringify(value));
      }
    });
  });

  it('answers null for anything that is not a semester', () => {
    for (const value of [null, undefined, '', 'all', 'IX', 'IIII', 0, 9, 3.5, '0', '12', 'Sem', 'VIVA', {}, NaN]) {
      assert.equal(toNumber(value), null, String(value));
      assert.equal(toRoman(value), null, String(value));
      assert.equal(yearOf(value), null, String(value));
    }
  });

  it('works out the year of study from the semester', () => {
    assert.deepEqual(ROMAN.map(yearOf), [1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it('works out the academic year from the batch and the semester', () => {
    assert.equal(academicYearOf('2025-2029', 'III'), '2026-2027');
    assert.equal(academicYearOf('2025-2029', 4), '2026-2027');
    assert.equal(academicYearOf('2025-2029', 'Sem V'), '2027-2028');
    assert.equal(academicYearOf('2025-29', 1), '2025-2026');
    assert.equal(academicYearOf('', 1), null);
    assert.equal(academicYearOf('2025-2029', 'IX'), null);
  });
});
