'use strict';

/**
 * People list and single account view for Executive Roles & Access (v3.11 plan 6).
 * Read only. Changes live in change.js. Every caller passes req.scope, set by requirePage.
 */
const M = require('../../models');
const { resolveAccess } = require('../../utils/resolveAccess');
const { isSudoAdmin, isSuperAdmin, isSubAdmin, isPrincipalUser, isHodUser, isSuperAdminForDept, canGrant } = require('../../utils/access');
const { isAdminAccount } = require('../../utils/adminGuards');
const { scopeFilter, assertInScope } = require('../../middleware/pageAccess');
const { PAGE_REGISTRY } = require('../../config/pageRegistry');

const GROUPS = [
  { key: 'admins', label: 'Admins and leaders' },
  { key: 'granted', label: 'Page access given' },
  { key: 'roles', label: 'Role holders' },
  { key: 'teachers', label: 'Teachers', few: true },
  { key: 'students', label: 'Students', few: true }
];
const FEW = 6;
const PAGE = 50;
const ROLE_LABEL = {
  principal: 'Principal', hod: 'HOD', secondaryHod: 'Second HOD', superAdmin: 'Super Admin', ttCoordinator: 'Timetable Coordinator',
  secondaryTtCoordinator: 'Second Timetable Coordinator', placementCoordinator: 'Placement Coordinator', classAdvisor: 'Class Advisor',
  secondaryClassAdvisor: 'Second Class Advisor', warden: 'Warden', sudoAdmin: 'Sudo Admin'
};
const TEACHER_FIELDS = 'fullName displayName username email department deptId deptCode employeeNo designation gender trackId specials pageRights accessVersion createdAt updatedAt';
const STUDENT_FIELDS = 'fullName username email registerNo rollNo class classId department deptId batch gender residency isRep admissionType trackId createdAt updatedAt';
const EVERYONE = new Set(['teacher', 'selector']); // every teacher opens these, so they say nothing about a person

const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = role => ROLE_LABEL[role] || role;

function isLive(grant, now) {
  return Boolean(grant) && grant.enabled !== false &&
    !(grant.validFrom && new Date(grant.validFrom).getTime() > now) && !(grant.validTo && new Date(grant.validTo).getTime() <= now);
}
const grantsOf = t => {
  const pr = t.pageRights;
  return (pr && Array.isArray(pr.grants)) ? pr.grants : (Array.isArray(pr) ? pr : []);
};

const isProtected = t => isAdminAccount(t) || isSubAdmin(t) || isPrincipalUser(t);

function tierOf(t) {
  if (isSudoAdmin(t)) return 'Sudo Admin';
  if (isSuperAdmin(t)) return 'Super Admin';
  if (isPrincipalUser(t)) return 'Principal';
  return '';
}

/** The pages a teacher can open that others cannot, with where the right comes from. */
function pagesOf(t, access, now) {
  const given = grantsOf(t).filter(g => isLive(g, now));
  const sudo = isSudoAdmin(t);
  return Object.entries(access.pages || {}).filter(([key]) => !EVERYONE.has(key) && PAGE_REGISTRY[key]).map(([key, entry]) => {
    const grant = given.find(g => g.page === key);
    return {
      key, name: PAGE_REGISTRY[key].name, scope: entry.scope || 'department',
      from: sudo ? 'Sudo Admin' : grant ? 'Given' : 'Role', until: grant && grant.validTo ? grant.validTo : null
    };
  });
}

async function statusesOf(role, docs) {
  const rows = await M.User.find({ role, $or: [{ trackId: { $in: docs.map(d => d.trackId).filter(Boolean) } }, { username: { $in: docs.map(d => d.username).filter(Boolean) } }] })
    .select('trackId username status').lean();
  const by = new Map();
  rows.forEach(u => { if (u.username) by.set(`u:${u.username}`, u.status); if (u.trackId) by.set(`t:${u.trackId}`, u.status); });
  return d => {
    const s = by.get(`t:${d.trackId}`) || by.get(`u:${d.username}`) || '';
    if (s === 'inactive') return 'closed';
    if (!s) return 'none';
    return s === 'active' ? 'active' : s === 'locked' ? 'locked' : 'paused';
  };
}

function studentRow(s, status) {
  return {
    id: String(s._id), kind: 'student', name: s.fullName, username: s.username, dept: s.department || '',
    meta: [s.registerNo || s.rollNo, s.class].filter(Boolean).join(' · '), roles: s.isRep ? ['Class Rep'] : [], pages: [], status
  };
}

async function teacherIndex(req) {
  const now = Date.now();
  const filter = scopeFilter(req);
  const [teachers, assignments, acting] = await Promise.all([
    M.Teacher.find(filter).select(TEACHER_FIELDS).sort({ fullName: 1 }).lean(),
    M.RoleAssignment.find({ active: true }).select('role teacherId').lean(),
    M.ActingRole.find({ status: 'active' }).select('role key holderTrackId from to status').lean()
  ]);
  const rolesBy = new Map();
  assignments.forEach(a => {
    const k = String(a.teacherId);
    if (!rolesBy.has(k)) rolesBy.set(k, new Set());
    rolesBy.get(k).add(plain(a.role));
  });
  return teachers.map(t => {
    const mine = acting.filter(a => a.holderTrackId === t.trackId);
    const access = resolveAccess('teacher', t, { env: process.env.NODE_ENV || 'production', now: new Date(now), acting: mine });
    const roles = new Set(rolesBy.get(String(t._id)) || []);
    const tier = tierOf(t);
    if (tier) roles.add(tier);
    if (mine.some(a => a.role === 'hod')) roles.add('Acting HOD');
    else if (access.flags && access.flags.isHod && !roles.has('HOD') && !roles.has('Second HOD')) roles.add('HOD');
    const given = grantsOf(t).filter(g => isLive(g, now));
    const group = tier || isAdminAccount(t) ? 'admins' : given.length ? 'granted' : roles.size ? 'roles' : 'teachers';
    const order = tier === 'Sudo Admin' ? 0 : tier === 'Principal' ? 1 : tier === 'Super Admin' ? 2 : 3;
    return { t, group, order, roles: [...roles], pages: pagesOf(t, access, now) };
  }).sort((a, b) => a.order - b.order);
}

/** Groups with their counts and first rows; one group with pages when `group` is given. */
async function list(req, { group, q, status, page = 1 } = {}) {
  const wanted = GROUPS.filter(g => !group || g.key === group);
  const like = q ? new RegExp(escapeRegex(q), 'i') : null;
  const size = g => (group ? PAGE : g.few && !q ? FEW : PAGE);
  const skip = group ? (page - 1) * PAGE : 0;
  const out = [];

  if (wanted.some(g => g.key !== 'students')) {
    const index = await teacherIndex(req);
    const statusOf = await statusesOf('teacher', index.map(r => r.t));
    const rows = index.filter(r => {
      if (status && statusOf(r.t) !== status) return false;
      if (!like) return true;
      const t = r.t;
      return [t.fullName, t.username, t.email, t.employeeNo, t.department, t.designation, ...r.roles, ...r.pages.map(p => p.name)].some(v => v && like.test(v));
    });
    wanted.filter(g => g.key !== 'students').forEach(g => {
      const mine = rows.filter(r => r.group === g.key);
      out.push({
        key: g.key, label: g.label, total: mine.length,
        rows: mine.slice(skip, skip + size(g)).map(({ t, roles, pages }) => ({
          id: String(t._id), kind: 'teacher', name: t.fullName || t.username, username: t.username, dept: t.department || '',
          meta: [t.designation, t.employeeNo].filter(Boolean).join(' · '), roles, pages, status: statusOf(t), you: String(t._id) === String(req.user._id), can: { edit: rightsOn(req, 'teacher', t).edit }
        }))
      });
    });
  }

  const students = wanted.find(g => g.key === 'students');
  if (students) {
    const filter = { ...scopeFilter(req) };
    if (like) filter.$or = [{ fullName: like }, { username: like }, { registerNo: like }, { rollNo: like }, { class: like }];
    if (status) {
      const map = { paused: ['restricted', 'suspended'], locked: ['locked'], closed: ['inactive'] };
      const names = status === 'active' ? null : (await M.User.find({ role: 'student', status: { $in: map[status] } }).select('username').limit(2000).lean()).map(u => u.username);
      if (names) filter.username = { $in: names };
      else {
        const off = (await M.User.find({ role: 'student', status: { $ne: 'active' } }).select('username').limit(5000).lean()).map(u => u.username);
        filter.username = { $nin: off };
      }
    }
    const [total, docs] = await Promise.all([
      M.Student.countDocuments(filter),
      M.Student.find(filter).select(STUDENT_FIELDS).sort({ fullName: 1 }).skip(skip).limit(size(students)).lean()
    ]);
    const statusOf = await statusesOf('student', docs);
    out.push({ key: 'students', label: students.label, total, rows: docs.map(s => ({ ...studentRow(s, statusOf(s)), can: { edit: rightsOn(req, 'student', s).edit } })) });
  }
  return { groups: out, pageSize: PAGE, page };
}

/** What this caller may do to this account. The routes check the same object, so the page and the server agree. */
function rightsOn(req, kind, doc) {
  const caller = req.user;
  const sudo = isSudoAdmin(caller) || Boolean(req.access && req.access.flags && req.access.flags.isSudo);
  const self = String(caller._id) === String(doc._id) || Boolean(caller.trackId && caller.trackId === doc.trackId);
  const grant = req.access && req.access.pages && req.access.pages.admin;
  const actions = !grant ? [] : (grant.tabActions && Array.isArray(grant.tabActions.roles)) ? grant.tabActions.roles : (grant.actions || []);
  const may = a => sudo || actions.includes('*') || actions.includes(a);
  const inScope = assertInScope(req, doc.deptId || doc.department);
  const guarded = kind === 'teacher' && isProtected(doc);
  const allowed = inScope && !self && (!guarded || canGrant(caller, doc.trackId || doc._id));
  const edit = allowed && may('edit');
  const hodBlocked = kind === 'teacher' && isHodUser(doc) && !sudo && !isSuperAdminForDept(caller, doc.deptId);
  return {
    self, admin: guarded, view: inScope,
    edit, username: edit && !(kind === 'teacher' && isAdminAccount(doc)),
    pause: edit, password: edit && !hodBlocked, sessions: edit,
    grants: kind === 'teacher' && allowed && may('assign'), roles: kind === 'teacher' && allowed && may('assign'),
    signIns: sudo
  };
}

async function find(kind, id) {
  const Model = kind === 'student' ? M.Student : M.Teacher;
  return Model.findById(id).select(kind === 'student' ? STUDENT_FIELDS : TEACHER_FIELDS);
}

async function classChoices(deptId) {
  if (!deptId) return [];
  return (await M.Class.find({ deptId, status: { $ne: 'archived' } }).select('name batch').sort({ name: 1 }).limit(200).lean())
    .map(c => ({ id: String(c._id), name: c.name, batch: c.batch }));
}

/** The department, class or hostel block a role is held for. */
async function placesOf(assigned) {
  const names = new Map();
  await Promise.all([['department', M.Department], ['class', M.Class], ['block', M.Block]].map(async ([type, Model]) => {
    const ids = assigned.filter(a => a.scopeType === type && a.scopeId).map(a => a.scopeId);
    if (ids.length) (await Model.find({ _id: { $in: ids } }).select('name').lean()).forEach(x => names.set(String(x._id), x.name));
  }));
  return a => (a.scopeType === 'institution' ? 'Whole college' : names.get(String(a.scopeId || a.deptId)) || '');
}

/** One account, ready for the popup. */
async function read(req, kind, doc) {
  const d = doc.toObject ? doc.toObject() : doc;
  const now = Date.now();
  const statusOf = await statusesOf(kind, [d]);
  const [sessions, last, departments] = await Promise.all([
    M.LoginSession.countDocuments({ trackId: d.trackId, active: true }),
    M.SecurityEvent.findOne({ trackId: d.trackId, kind: 'login' }).sort({ at: -1 }).select('at').lean(),
    M.Department.find(scopeFilter(req, '_id')).select('name code').sort({ name: 1 }).lean()
  ]);
  const base = {
    id: String(d._id), kind, name: d.fullName, username: d.username, status: statusOf(d), sessions, lastSignIn: (last && last.at) || null,
    trackId: d.trackId, createdAt: d.createdAt || null, updatedAt: d.updatedAt || null, can: rightsOn(req, kind, d),
    departments: departments.map(x => ({ id: String(x._id), name: x.name, code: x.code || '' }))
  };
  if (kind === 'student') {
    return {
      ...base, roles: d.isRep ? [{ label: 'Class Rep' }] : [], pages: [], grants: [], classes: await classChoices(d.deptId),
      details: {
        fullName: d.fullName, username: d.username, email: d.email || '', registerNo: d.registerNo || '', rollNo: d.rollNo || '', deptId: d.deptId ? String(d.deptId) : '',
        classId: d.classId ? String(d.classId) : '', className: d.class || '', gender: d.gender || '', residency: d.residency || '', admissionType: d.admissionType || 'Regular', isRep: Boolean(d.isRep)
      }
    };
  }
  const [assigned, acting] = await Promise.all([
    M.RoleAssignment.find({ teacherId: d._id, active: true }).select('role scopeType scopeId deptId from').lean(),
    M.ActingRole.find({ status: 'active', holderTrackId: d.trackId }).select('role key holderTrackId from to status').lean()
  ]);
  const access = resolveAccess('teacher', d, { env: process.env.NODE_ENV || 'production', now: new Date(now), acting });
  const tier = tierOf(d);
  const placeOf = await placesOf(assigned);
  const roles = assigned.map(a => ({
    key: a.role, label: plain(a.role), where: placeOf(a), since: a.from || null,
    deptId: a.scopeType === 'department' ? String(a.scopeId || a.deptId || '') : ''
  }));
  if (tier && !roles.some(r => r.label === tier)) roles.unshift({ key: '', label: tier, where: '', since: null, deptId: '' });
  acting.forEach(a => roles.push({ key: '', label: `Acting ${plain(a.role)}`, where: '', since: a.from || null, until: a.to || null, deptId: '' }));
  return {
    ...base, tier, roles, pages: pagesOf(d, access, now),
    grants: grantsOf(d).filter(g => g && g.page && g.page !== '*').map(g => ({
      id: String(g._id || ''), page: g.page, name: (PAGE_REGISTRY[g.page] && PAGE_REGISTRY[g.page].name) || g.page, scope: g.scope || 'department',
      tabs: Array.isArray(g.allowedTabs) ? g.allowedTabs : [], allTabs: (PAGE_REGISTRY[g.page] && PAGE_REGISTRY[g.page].tabs) || [],
      actions: Array.isArray(g.actions) ? g.actions : ['view'], allActions: (PAGE_REGISTRY[g.page] && PAGE_REGISTRY[g.page].actions) || ['view'],
      from: g.validFrom || null, until: g.validTo || null, live: isLive(g, now), paused: g.enabled === false,
      by: (g.grantedBy && g.grantedBy.name) || '', at: g.grantedAt || null
    })),
    details: {
      fullName: d.fullName, displayName: d.displayName || '', username: d.username, email: d.email || '', employeeNo: d.employeeNo || '', deptId: d.deptId ? String(d.deptId) : '',
      designation: d.designation || '', gender: d.gender ? d.gender.toLowerCase() : ''
    }
  };
}

/** Log entries made by this person, and entries about them. */
function logFilter(person) {
  const about = [person.username, person.registerNo, person.trackId].filter(v => v && String(v).length >= 4)
    .map(v => ({ details: new RegExp(`(^|[^A-Za-z0-9._-])${escapeRegex(v)}([^A-Za-z0-9._-]|$)`, 'i') }));
  if (person.fullName) about.push({ details: person.fullName });
  return { $or: [{ trackId: person.trackId }, ...about] };
}

async function personByTrackId(trackId) {
  const pick = 'trackId username fullName';
  return (await M.Teacher.findOne({ trackId }).select(pick).lean()) || (await M.Student.findOne({ trackId }).select(`${pick} registerNo`).lean());
}

async function recentLogs(doc) {
  const rows = await M.Log.find(logFilter(doc)).sort({ createdAt: -1 }).limit(12)
    .select('logTrackId action details userName trackId category severity createdAt').maxTimeMS(8000).lean();
  return rows.map(l => ({ id: l.logTrackId, action: l.action, details: l.details, by: l.trackId === doc.trackId ? '' : l.userName, severity: l.severity, at: l.createdAt }));
}

module.exports = { GROUPS, list, read, find, rightsOn, grantsOf, isAdminAccount, logFilter, personByTrackId, recentLogs, classChoices };
