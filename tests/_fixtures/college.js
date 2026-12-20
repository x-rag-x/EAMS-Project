/**
 * tests/fixtures/college.js
 * A small, deterministic college for the timetable rule tests (plan task 0.1). Plain data, no
 * database. Shapes follow the plan's target model: ids beside names, one timing set per class,
 * slot kinds, blend parts. Rule tests build timetables on top of this and must not mutate it;
 * call `build()` for a fresh deep copy.
 *
 *   Departments : CSE, ECE (programme), MATH (supporting), each with one coordinator
 *   Classes     : CSE I A (Set 1), CSE II A (Set 2), CSE II B (Set 2), ECE I A (Set 1)
 *   Subjects    : DSA, OS, DBMS (theory), DSA Lab (lab), IOT (blend: theory + lab), Maths (supporting)
 *   Halls       : A101, A102 (classrooms), L1, L2 (labs, building B), SEM (unavailable)
 */
'use strict';

// Clock minutes since midnight, derived from the rulebook table (TIM-1, TIM-2). Task 3.1 moves
// this into public/js/shared/ttTime.shared.js; these literals then act as that module's oracle.
const hm = (h, m) => h * 60 + m;
const TIMING_SETS = {
  1: {
    years: ['I', 'IV'],
    periods: {
      1: [hm(8, 30), hm(9, 15)], 2: [hm(9, 15), hm(10, 0)], 3: [hm(10, 15), hm(11, 0)],
      4: [hm(11, 0), hm(11, 45)], 5: [hm(11, 45), hm(12, 30)], 6: [hm(13, 15), hm(14, 0)],
      7: [hm(14, 0), hm(14, 45)], 8: [hm(15, 0), hm(15, 45)], 9: [hm(15, 45), hm(16, 30)]
    },
    breaks: { morning: [hm(10, 0), hm(10, 15)], lunch: [hm(12, 30), hm(13, 15)], tea: [hm(14, 45), hm(15, 0)] }
  },
  2: {
    years: ['II', 'III'],
    periods: {
      1: [hm(8, 30), hm(9, 15)], 2: [hm(9, 15), hm(10, 0)], 3: [hm(10, 0), hm(10, 45)],
      4: [hm(11, 0), hm(11, 45)], 5: [hm(11, 45), hm(12, 30)], 6: [hm(12, 30), hm(13, 15)],
      7: [hm(14, 0), hm(14, 45)], 8: [hm(14, 45), hm(15, 30)], 9: [hm(15, 45), hm(16, 30)]
    },
    breaks: { morning: [hm(10, 45), hm(11, 0)], lunch: [hm(13, 15), hm(14, 0)], tea: [hm(15, 30), hm(15, 45)] }
  }
};

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

const departments = [
  { id: 'D-CSE', code: 'CSE', category: 'programme', coordinatorId: 'T-anu', hodId: 'T-hod-cse' },
  { id: 'D-ECE', code: 'ECE', category: 'programme', coordinatorId: 'T-ece-coord', hodId: 'T-hod-ece' },
  { id: 'D-MATH', code: 'MATH', category: 'supporting', coordinatorId: 'T-math-coord', hodId: 'T-hod-math' }
];

const classes = [
  { id: 'C-CSE-I-A', name: 'CSE I A', departmentId: 'D-CSE', year: 'I', timingSetCode: 1, roomId: 'R-A101', strength: 60 },
  { id: 'C-CSE-II-A', name: 'CSE II A', departmentId: 'D-CSE', year: 'II', timingSetCode: 2, roomId: 'R-A102', strength: 58 },
  { id: 'C-CSE-II-B', name: 'CSE II B', departmentId: 'D-CSE', year: 'II', timingSetCode: 2, roomId: 'R-A101', strength: 55 },
  { id: 'C-ECE-I-A', name: 'ECE I A', departmentId: 'D-ECE', year: 'I', timingSetCode: 1, roomId: 'R-A102', strength: 60 }
];

const halls = [
  { id: 'R-A101', name: 'A101', type: 'Classroom', capacity: 65, buildingId: 'B-A', status: 'Available' },
  { id: 'R-A102', name: 'A102', type: 'Classroom', capacity: 65, buildingId: 'B-A', status: 'Available' },
  { id: 'R-L1', name: 'L1', type: 'Lab', capacity: 70, buildingId: 'B-B', status: 'Available' },
  { id: 'R-L2', name: 'L2', type: 'Lab', capacity: 30, buildingId: 'B-B', status: 'Available' },
  { id: 'R-SEM', name: 'SEM', type: 'Classroom', capacity: 200, buildingId: 'B-A', status: 'Maintenance' }
];

const teachers = [
  { id: 'T-anu', name: 'Anu', departmentId: 'D-CSE', designation: 'Associate Professor', joined: '2012-06-01', isAdvisorOf: 'C-CSE-I-A' },
  { id: 'T-ravi', name: 'Ravi', departmentId: 'D-CSE', designation: 'Assistant Professor', joined: '2018-07-15', isAdvisorOf: null },
  { id: 'T-meena', name: 'Meena', departmentId: 'D-CSE', designation: 'Assistant Professor', joined: '2020-01-10', isAdvisorOf: 'C-CSE-II-A' },
  { id: 'T-hod-cse', name: 'Dr Kumar', departmentId: 'D-CSE', designation: 'Professor', joined: '2005-06-01', isAdvisorOf: null },
  { id: 'T-ece-coord', name: 'Latha', departmentId: 'D-ECE', designation: 'Associate Professor', joined: '2010-06-01', isAdvisorOf: null },
  { id: 'T-hod-ece', name: 'Dr Rao', departmentId: 'D-ECE', designation: 'Professor', joined: '2004-06-01', isAdvisorOf: null },
  { id: 'T-math-coord', name: 'Sita', departmentId: 'D-MATH', designation: 'Associate Professor', joined: '2011-06-01', isAdvisorOf: null },
  { id: 'T-hod-math', name: 'Dr Iyer', departmentId: 'D-MATH', designation: 'Professor', joined: '2003-06-01', isAdvisorOf: null }
];

// slotsMin <= slotsTarget <= slotsMax (TIM-3). Lab periods are a multiple of 3 (PER-3).
const subjects = [
  { id: 'S-DSA', code: 'DSA', departmentId: 'D-CSE', type: 'Theory', slotsMin: 3, slotsTarget: 5, slotsMax: 6 },
  { id: 'S-OS', code: 'OS', departmentId: 'D-CSE', type: 'Theory', slotsMin: 3, slotsTarget: 4, slotsMax: 5 },
  { id: 'S-DBMS', code: 'DBMS', departmentId: 'D-CSE', type: 'Theory', slotsMin: 3, slotsTarget: 4, slotsMax: 5 },
  { id: 'S-DSA-LAB', code: 'DSA Lab', departmentId: 'D-CSE', type: 'Lab', slotsMin: 3, slotsTarget: 3, slotsMax: 3 },
  // Blend: theory periods plus one 3-period lab, a teacher per part (PER-11, STF-1).
  { id: 'S-IOT', code: 'IOT', departmentId: 'D-CSE', type: 'Theory', isBlend: true, blendTheorySlots: 3, blendLabSlots: 3, slotsMin: 6, slotsTarget: 6, slotsMax: 6 },
  { id: 'S-MATHS', code: 'Maths', departmentId: 'D-MATH', type: 'Theory', slotsMin: 3, slotsTarget: 4, slotsMax: 5 }
];

// One teacher per subject (or blend part) in a class (STF-1).
const staffLinks = [
  { classId: 'C-CSE-II-A', subjectId: 'S-DSA', part: 'theory', teacherId: 'T-ravi' },
  { classId: 'C-CSE-II-A', subjectId: 'S-OS', part: 'theory', teacherId: 'T-meena' },
  { classId: 'C-CSE-II-A', subjectId: 'S-DBMS', part: 'theory', teacherId: 'T-anu' },
  { classId: 'C-CSE-II-A', subjectId: 'S-DSA-LAB', part: 'lab', teacherId: 'T-ravi' },
  { classId: 'C-CSE-II-A', subjectId: 'S-IOT', part: 'theory', teacherId: 'T-meena' },
  { classId: 'C-CSE-II-A', subjectId: 'S-IOT', part: 'lab', teacherId: 'T-anu' },
  { classId: 'C-CSE-II-A', subjectId: 'S-MATHS', part: 'theory', teacherId: 'T-math-coord' }
];

// Placeholder limits; the real ones come from WorkloadPolicy per designation (task 2.6).
const workloadPolicy = {
  'Professor': { weeklyMin: 8, weeklyMax: 16, perDay: 5, inARow: 3, floor: 8 },
  'Associate Professor': { weeklyMin: 12, weeklyMax: 20, perDay: 6, inARow: 3, floor: 10 },
  'Assistant Professor': { weeklyMin: 16, weeklyMax: 24, perDay: 6, inARow: 3, floor: 12 }
};

/** Slot builder. kind is single | double | lab | combined | activity (task 2.4). */
function slot(classId, day, period, subjectId, teacherId, hallId, extra = {}) {
  const kind = extra.kind || 'single';
  const span = extra.span || { single: 1, double: 2, lab: 3, combined: 1, activity: 1 }[kind];
  return { classId, day, period, span, kind, subjectId, teacherId, hallId, pinned: false, ...extra };
}

function build() {
  return JSON.parse(JSON.stringify({ TIMING_SETS, DAYS, departments, classes, halls, teachers, subjects, staffLinks, workloadPolicy }));
}

module.exports = { build, slot, TIMING_SETS, DAYS, departments, classes, halls, teachers, subjects, staffLinks, workloadPolicy };
