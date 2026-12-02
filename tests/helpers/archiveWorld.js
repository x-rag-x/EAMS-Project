/**
 * tests/helpers/archiveWorld.js
 * A small college in memory for the archive tests: a finished batch (2022-2026) with two classes,
 * one current batch, and records of every kind the data map moves. No database.
 */
'use strict';

const mongoose = require('mongoose');
const { fakeModel } = require('./fakeModel');
const M = require('../../models');
const map = require('../../services/archive/dataMap');

const oid = () => new mongoose.Types.ObjectId();
const ago = days => new Date(Date.now() - days * 86400000);

function world() {
  const ids = {
    cse: oid(), clsA: oid(), clsB: oid(), clsNew: oid(),
    karthik: oid(), meena: oid(), arun: oid(), current: oid(), session: oid(), teacher: oid()
  };
  const tables = {};
  const table = (name, rows = []) => {
    tables[name] = fakeModel(M[name], rows);
    return tables[name];
  };
  // Every collection the map can touch starts empty, so queries never reach a real database.
  for (const entry of map) {
    const model = Object.values(M).find(m => m && m.modelName === entry.model);
    const key = Object.keys(M).find(k => M[k] === model);
    tables[key] = fakeModel(model);
  }
  const key = name => Object.keys(M).find(k => M[k] && M[k].modelName === name);
  const add = (name, rows) => rows.forEach(r => tables[key(name)].add(r));

  ['ArchiveJob', 'Archive', 'ArchiveIndex', 'ArchiveAccess', 'ArchiveLock', 'VaultSession', 'StepUpCode', 'Settings', 'Year', 'Department', 'Teacher', 'Subject', 'ClassAttendance', 'Counter', 'NotificationEvent', 'GrievanceMessage', 'HostelRoom']
    .forEach(name => { tables[name] = fakeModel(M[name]); });

  tables.Department.add({ _id: ids.cse, name: 'Computer Science', code: 'CSE' });
  tables.Teacher.add({ _id: ids.teacher, trackId: 'T-1', fullName: 'Priya' });
  tables.Year.add({ academicYear: '2025-2026', semesterDates: [{ year: 'IV', semester: 'VIII', startDate: new Date('2026-01-05'), endDate: new Date('2026-05-30') }], batches: [] });

  const cls = (id, name, batch, sem) => ({ _id: id, trackId: 'CL-' + name, name, batch, sem, year: 'IV', deptId: ids.cse, deptName: 'Computer Science', deptCode: 'CSE', status: 'active' });
  add('Class', [cls(ids.clsA, 'IV CSE-A', '2022-2026', 'VIII'), cls(ids.clsB, 'IV CSE-B', '2022-2026', 'VIII'), cls(ids.clsNew, 'II CSE-A', '2024-2028', 'III')]);

  const student = (id, name, reg, classId, trackId) => ({
    _id: id, trackId, registerNo: reg, rollNo: reg.slice(-3), fullName: name, username: trackId.toLowerCase(), classId, deptId: ids.cse,
    department: 'Computer Science', batch: '2022-2026', email: trackId.toLowerCase() + '@college.edu', password: 'HASH-' + trackId, trust: { score: 80 }, createdAt: ago(900)
  });
  add('Student', [
    student(ids.karthik, 'KARTHIK RAJA M', '714022104001', ids.clsA, 'TR-KAR'),
    student(ids.meena, 'MEENA S', '714022104002', ids.clsA, 'TR-MEE'),
    student(ids.arun, 'ARUN P', '714022104003', ids.clsB, 'TR-ARU'),
    student(ids.current, 'CURRENT C', '714024104009', ids.clsNew, 'TR-CUR')
  ]);
  const all = [['karthik', 'TR-KAR', 'clsA'], ['meena', 'TR-MEE', 'clsA'], ['arun', 'TR-ARU', 'clsB'], ['current', 'TR-CUR', 'clsNew']];
  for (const [who, trackId, classKey] of all) {
    const studentId = ids[who];
    add('User', [{ trackId, username: trackId.toLowerCase(), role: 'student', status: 'active' }]);
    add('Password', [{ trackId, username: trackId.toLowerCase(), hash: 'HASH-' + trackId }]);
    add('StudentAttendance', [{ studentTrackId: trackId, overallPercentage: 82, records: [{ subjectTrackId: 'DS', classesHeld: 50, classesAttended: 41 }] }]);
    add('LeaveRequest', [{ studentId, studentTrackId: trackId, status: who === 'karthik' ? 'Pending' : 'Approved', reason: 'fever' }]);
    add('TrustEvent', [{ studentId, studentTrackId: trackId, type: 'UNINFORMED_ABSENCE', delta: -5, before: 85, after: 80 }]);
    add('LiveSessionsAtt', [{ studentId, studentTrackId: trackId, sessionTrackId: 'LS-1' }]);
    add('Notification', [{ toStudentId: studentId, message: 'hello' }]);
    add('ExamAttendance', []);
    void classKey;
  }
  add('ExamAttendance', [{ examTrackId: 'EX-1', hallNo: 'B1', records: [{ studentTrackId: 'TR-KAR', status: 'P' }, { studentTrackId: 'TR-ARU', status: 'P' }, { studentTrackId: 'TR-CUR', status: 'P' }] }]);
  tables.ClassAttendance.add({ date: '2026-03-02', classId: String(ids.clsA), periods: [{ sessionId: ids.session, subjectTrackId: 'DS', periodNumbers: [1], records: [{ studentTrackId: 'TR-KAR', status: 'P' }, { studentTrackId: 'TR-MEE', status: 'A' }] }] });
  tables.ClassAttendance.add({ date: '2026-03-02', classId: String(ids.clsNew), periods: [] });
  add('ClassSession', [
    { _id: ids.session, classId: String(ids.clsA), date: '2026-03-02', periodNumber: 1, status: 'scheduled' },
    { classId: String(ids.clsA), date: '2026-03-03', periodNumber: 1, status: 'scheduled' },
    { classId: String(ids.clsNew), date: '2026-03-03', periodNumber: 1, status: 'scheduled' }
  ]);
  add('Timetable', [{ classId: ids.clsA, className: 'IV CSE-A' }, { classId: ids.clsNew, className: 'II CSE-A' }]);
  return { ids, tables, key, add };
}

module.exports = { world, oid };
