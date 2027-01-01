'use strict';

/** The quick actions on /home: every one opens a page that exists, the right eight are picked, and the numbers stay in scope. */
require('../_infra/bootstrap');
const { describe, it, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const MusterRoute = require('../../public/js/shared/route.shared');
const { homeWork } = require('../../services/homeWork');
const { resolveAccess } = require('../../utils/resolveAccess');

const ROOT = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

function loadHome() {
  const page = { MusterLoader: { shapes: { rr: () => '', cc: () => '', cells: () => '', block: () => [], tick: () => '' } } };
  vm.runInNewContext(read('public/js/pages/selector.data.js'), { window: page });
  return page.MusterHome;
}
const HOME = loadHome();
const roleActs = Object.entries(HOME.ROLES).flatMap(([role, r]) => r.acts.map(a => ({ role, name: a[0], icon: a[1], space: a[2], to: a[3], rule: a[4] || {} })));

describe('Quick actions: the lists', () => {
  it('every action opens a known page of a known workspace, with a known icon', () => {
    for (const a of roleActs) {
      const [pathname, query] = a.to.split('?');
      const at = MusterRoute.parse(pathname, query ? `?${query}` : '');
      assert.ok(at && !at.unknown, `${a.role}: ${a.name} -> ${a.to}`);
      assert.ok(HOME.ICONS[a.icon], `${a.role}: ${a.name} has no icon "${a.icon}"`);
      assert.ok(HOME.SPACES[a.space], `${a.role}: ${a.name} names no workspace`);
    }
  });

  it('a popup in an address needs no record and has an opener on its page', () => {
    const wired = { admin: 'admin', teacher: 'teacher', controller: 'controller' };
    for (const a of roleActs.filter(x => x.to.includes('pop='))) {
      const [pathname, query] = a.to.split('?'), at = MusterRoute.parse(pathname, `?${query}`);
      assert.equal(at.popKind, null, `${a.name}: ${at.pop} needs a record`);
      const openers = read(`public/js/pages/${wired[at.portal] || 'pages'}.routes.js`);
      assert.match(openers, new RegExp(`(?:'${at.popId}': (?:function|plain|'|\\{)|popups\\.${at.popId} =)`), `${a.name}: nothing opens ${at.popId}`);
    }
  });

  it('every role has more than fits, so that there is something to choose from', () => {
    for (const [role, r] of Object.entries(HOME.ROLES)) assert.ok(r.acts.length > 8, `${role} has ${r.acts.length}`);
  });

  it('the page and the server use the same names for what they count', () => {
    const counted = new Set([...read('services/homeWork.js').matchAll(/put\('(\w+)'/g)].map(m => m[1]));
    const used = new Set(roleActs.flatMap(a => a.rule.kinds || []));
    assert.deepEqual([...used].filter(k => !counted.has(k)), [], 'an action waits for a number the server never sends');
    assert.deepEqual([...counted].filter(k => !used.has(k)), [], 'a number has no action');
    assert.deepEqual(Object.keys(HOME.KINDS).filter(k => !counted.has(k)), []);
  });
});

describe('Quick actions: picking the eight', () => {
  const act = (name, kinds, more) => ({ name, to: `/${name}`, kinds, ...more });
  const ten = 'abcdefghij'.split('').map(n => act(n, [n]));
  const names = (acts, work) => Array.from(HOME.rank(acts, work), a => a.name).join('');

  it('shows the first eight in their own order when nothing waits', () => {
    assert.equal(names(ten), 'abcdefgh');
    assert.equal(names(ten, { counts: {}, now: [], due: [] }), 'abcdefgh');
  });
  it('puts what cannot wait first, then requests', () => {
    assert.equal(names(ten, { counts: { c: 9, j: 1 }, now: ['j'], due: [] }), 'jcabdefg');
  });
  it('gives a due action a place without letting it jump ahead', () => {
    assert.equal(names(ten, { counts: { i: 3 }, now: [], due: ['i', 'b'] }), 'abcdefgi');
  });
  it('shows one of two actions for the same page, and some only while something waits', () => {
    const list = [act('matrix', []), act('settle', [], { to: '/x' }), act('fix', ['back'], { to: '/x', wait: true })];
    assert.equal(names(list), 'matrixsettle');
    assert.equal(names(list, { counts: { back: 1 } }), 'fixmatrix');
  });
});

describe('Quick actions: the numbers', () => {
  const oid = n => new mongoose.Types.ObjectId(String(n).padStart(24, '0'));
  const DEPT = { _id: oid(1), code: 'CSE', name: 'CSE' };
  afterEach(() => mock.restoreAll());

  /** Answers every query from `lists` and `counts` by model name, and keeps what was asked. */
  function database({ lists = {}, counts = {}, fail = [] } = {}) {
    const asked = [];
    mock.method(mongoose.Query.prototype, 'exec', async function () {
      const model = this.model.modelName;
      asked.push({ model, op: this.op, filter: this.getFilter() });
      if (fail.includes(model)) throw new Error('down');
      if (this.op === 'countDocuments') return counts[model] || 0;
      const rows = lists[model] || [];
      return this.op === 'findOne' ? rows[0] || null : rows;
    });
    mock.method(mongoose.Aggregate.prototype, 'exec', async () => []);
    return asked;
  }
  function signedIn(specials, more = {}) {
    const doc = { _id: oid(9), role: 'teacher', trackId: 'TCH-26-000009', deptId: DEPT._id, specials: specials.map(option => ({ option, value: true })), ...more };
    const access = resolveAccess('teacher', doc, { env: 'production' });
    return { user: { ...doc, isPrincipal: access.isPrincipal, isHod: access.isHod, isAdmin: access.isAdmin, isSudoAdmin: access.isSudoAdmin, isSuperAdmin: access.isSuperAdmin }, access, query: {}, headers: {} };
  }
  const READS = ['find', 'findOne', 'countDocuments', 'distinct', 'estimatedDocumentCount'];
  const session = (over) => ({ classId: String(oid(5)), className: 'III CSE A', periodNumber: 2, start: '00:00', end: '23:59', slotType: 'theory', status: 'scheduled', flags: [], scheduledTeacher: { trackId: 'TCH-26-000009' }, attendance: {}, ...over });

  it('a teacher gets the blank register with a link to it, but not a class someone else covers', async () => {
    database({ lists: { ClassSession: [session(), session({ periodNumber: 4, actualTeacher: { trackId: 'TCH-26-000077' } }), session({ periodNumber: 1, attendance: { savedAt: new Date() } })] } });
    const work = await homeWork(signedIn([]));
    assert.equal(work.counts.myRegister, 1);
    assert.deepEqual(work.now, ['myRegister']);
    assert.match(work.links.myRegister, new RegExp(`^/teacher/attendance\\?classId=${oid(5)}&period=2&date=\\d{4}-\\d\\d-\\d\\d$`));
    assert.equal(work.day.length, 2);
    assert.equal(work.board, null);
  });

  it('a HOD only counts the own department, and everything is read only', async () => {
    const asked = database({ lists: { Department: [DEPT] }, counts: { TeacherLeaveRequest: 2, AccessRequest: 1 } });
    const work = await homeWork(signedIn(['isHod']));
    assert.equal(work.counts.staffLeave, 2);
    assert.ok(work.now.includes('staffLeave'), 'an emergency leave cannot wait');
    for (const model of ['TeacherLeaveRequest', 'LeaveRequest', 'AccessRequest', 'SemesterSubjectSet', 'Class']) {
      const mine = asked.filter(q => q.model === model && q.op === 'countDocuments' && !/advisorTrackId/.test(JSON.stringify(q.filter)));
      assert.ok(mine.length, model);
      mine.forEach(q => assert.equal(String(q.filter.deptId), String(DEPT._id), `${model} is not limited to the department`));
    }
    asked.filter(q => ['ClassSession', 'OdRetroClaim'].includes(q.model) && q.op === 'countDocuments').forEach(q => assert.deepEqual(q.filter.deptCode, { $in: ['CSE'] }));
    assert.deepEqual(asked.filter(q => !READS.includes(q.op)), []);
  });

  it('a teacher without other roles is not told about admin, controller or hostel work', async () => {
    const asked = database({ counts: { AccessRequest: 5, DeviceShareCase: 5, HostelLeave: 5, TermRollover: 5, HallShift: 5, ErrorReport: 5 } });
    const work = await homeWork(signedIn([]));
    assert.deepEqual(work.counts, {});
    assert.deepEqual(asked.filter(q => ['AccessRequest', 'DeviceShareCase', 'HostelLeave', 'TermRollover', 'HallShift', 'ErrorReport', 'BackupRecord'].includes(q.model)), []);
  });

  it('a Sudo Admin hears about a blocked semester switch first, and about an old backup', async () => {
    database({ lists: { TermRollover: [{ batch: '2024-2028', status: 'blocked' }], BackupRecord: [{ createdAt: new Date(Date.now() - 49 * 3600000) }] }, counts: { AccessRequest: 3 } });
    const work = await homeWork(signedIn(['isAdmin'], { pageRights: { accessRole: 'sudoAdmin', grants: [{ page: '*', accessRole: 'sudoAdmin', scope: 'institution', actions: ['view'], enabled: true }] } }));
    assert.deepEqual(work.now, ['semesterSwitch']);
    assert.match(work.notes.semesterSwitch, /2024-2028 is blocked/);
    assert.equal(work.notes.backup, 'The last backup is 2 days old');
    assert.equal(work.counts.backup, undefined, 'a reminder has no number');
    assert.equal(work.counts.accessRequest, 3);
  });

  it('a warden without a block gets no hostel numbers', async () => {
    const asked = database({ counts: { HostelLeave: 4, HostelAllocation: 4 } });
    assert.deepEqual((await homeWork(signedIn(['isWarden']))).counts, {});
    assert.deepEqual(asked.filter(q => /^Hostel(Leave|Allocation)$/.test(q.model)), []);
  });

  it('one part that fails does not hide the others', async () => {
    mock.method(console, 'warn', () => {});
    database({ fail: ['ClassSwap', 'ClassSession'], counts: { Grievance: 1 } });
    assert.equal((await homeWork(signedIn([]))).counts.grievance, 1);
  });
});
