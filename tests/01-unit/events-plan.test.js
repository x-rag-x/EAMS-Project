'use strict';

require('../_infra/bootstrap');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan, chunkDates, classRuleCancels } = require('../../services/events/plan');
const { buildApprovals } = require('../../services/events/approval');
const { csvSafe } = require('../../services/events/registration');

describe('Unit · Events pure planner, approvals & helpers', () => {
  it('chunkDates splits ranges into <= 14-day windows', () => {
    const dates = ['2027-01-01', '2027-01-05', '2027-01-14', '2027-01-15', '2027-01-20', '2027-02-10'];
    const chunks = chunkDates(dates, 14);
    assert.deepEqual(chunks, [
      ['2027-01-01', '2027-01-14'],
      ['2027-01-15', '2027-01-20'],
      ['2027-02-10', '2027-02-10']
    ]);
  });

  it('classRuleCancels handles college-wide, dept, year, class and period filters', () => {
    const cls = { _id: 'c1', deptCode: 'CSE', year: 'II' };
    assert.equal(classRuleCancels({ mode: 'run', all: true }, cls, 1, []), false);
    assert.equal(classRuleCancels({ mode: 'cancel', all: true }, cls, 3, []), true);
    assert.equal(classRuleCancels({ mode: 'cancel', deptCodes: ['ECE'] }, cls, 3, []), false);
    assert.equal(classRuleCancels({ mode: 'cancel', deptCodes: ['CSE'], years: [2], periods: [6, 7] }, cls, 6, []), true);
    assert.equal(classRuleCancels({ mode: 'cancel', deptCodes: ['CSE'], years: [2], periods: [6, 7] }, cls, 5, []), false);
  });

  it('Pongal plan: practice gives P6-P7 OD, full cancelled main day gives zero OD, afterHours gives zero OD', () => {
    const event = {
      trackId: 'CEV-27-000001',
      name: 'Pongal Fest',
      hostDepts: ['CSE'],
      blocks: [
        { key: 'b_prac', name: 'Practice', dates: ['2027-01-10'], coverage: 'periods', periods: [6, 7], classRule: { mode: 'run' } },
        { key: 'b_eve', name: 'Evening Practice', dates: ['2027-01-11'], coverage: 'periods', periods: [8], afterHours: true, classRule: { mode: 'run' } },
        { key: 'b_main', name: 'Pongal Day', dates: ['2027-01-14'], coverage: 'full_day', periods: [], classRule: { mode: 'cancel', all: true } }
      ],
      groups: [
        { key: 'g_dance', name: 'Dance 1' },
        { key: 'g_fac', name: 'In Charge' }
      ],
      grid: [
        { groupKey: 'g_dance', blockKey: 'b_prac' },
        { groupKey: 'g_dance', blockKey: 'b_eve' },
        { groupKey: 'g_dance', blockKey: 'b_main' },
        { groupKey: 'g_fac', blockKey: 'b_prac' },
        { groupKey: 'g_fac', blockKey: 'b_main' }
      ]
    };

    const members = [
      { kind: 'student', groupKey: 'g_dance', trackId: 'S1', name: 'Asha', regNo: '24CS01', classId: 'c1', className: 'II CSE A', deptCode: 'CSE', status: 'active' },
      { kind: 'teacher', groupKey: 'g_fac', trackId: 'T1', name: 'Anu', deptCode: 'CSE', status: 'active' }
    ];
    const classes = [{ _id: 'c1', name: 'II CSE A', deptCode: 'CSE', year: 2 }];
    const teacherSchedules = new Map([
      ['T1', new Map([
        ['2027-01-10', [
          { periodNumber: 3, start: '10:45', classId: 'c1', className: 'II CSE A', subjectName: 'DS', status: 'scheduled' },
          { periodNumber: 6, start: '13:45', classId: 'c1', className: 'II CSE A', subjectName: 'DS', status: 'scheduled' },
          { periodNumber: 6, start: '13:45', classId: 'c2', className: 'II CSE B', subjectName: 'DS', status: 'scheduled' } // combined class (T7)
        ]],
        ['2027-01-14', [
          { periodNumber: 2, start: '09:45', classId: 'c1', className: 'II CSE A', subjectName: 'DS', status: 'scheduled' }
        ]]
      ])]
    ]);

    const plan = buildPlan({ event, members, classes, teacherSchedules, today: '2027-01-01', allPeriods: [1, 2, 3, 4, 5, 6, 7] });

    // Student gets ONLY practice P6-P7; evening afterHours & cancelled Pongal Day produce zero OD
    assert.equal(plan.students.length, 1);
    assert.equal(plan.students[0].blocks.length, 1);
    assert.deepEqual(plan.students[0].blocks[0].periods, [6, 7]);
    assert.equal(plan.students[0].blocks[0].date, '2027-01-10');

    // Teacher combined class on 2027-01-10 P6 is ONE substitute slot; P3 untouched; Pongal Day cancelled so no sub slot
    assert.equal(plan.substituteSlots.length, 1);
    assert.deepEqual(plan.substituteSlots[0].classIds.sort(), ['c1', 'c2']);
    assert.equal(plan.cancelledSlots.length, 7);
  });

  it('buildApprovals adds host, non-duplicate people, principal for collegeWide, and auto-approves owner HOD', () => {
    const event = { hostDepts: ['CSE'], collegeWide: true, form: { deptCodes: ['IT'] } };
    const plan = { depts: { host: ['CSE'], people: ['CSE', 'ECE'] } };
    const rows = buildApprovals(event, plan, ['CSE'], false, { trackId: 'T1', name: 'HOD' });
    assert.equal(rows.filter(r => r.deptCode === 'CSE').length, 1);
    assert.equal(rows.find(r => r.deptCode === 'CSE').status, 'approved');
    assert.equal(rows.find(r => r.deptCode === 'ECE').stage, 'people');
    assert.equal(rows.find(r => r.deptCode === 'IT').stage, 'people');
    assert.equal(rows.find(r => r.stage === 'principal').status, 'pending');
  });

  it('csvSafe neutralizes spreadsheet formula prefixes', () => {
    assert.equal(csvSafe('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.equal(csvSafe('+cmd'), "'+cmd");
    assert.equal(csvSafe('-1+1'), "'-1+1");
    assert.equal(csvSafe('@evil'), "'@evil");
    assert.equal(csvSafe('Normal Name'), 'Normal Name');
  });
});
