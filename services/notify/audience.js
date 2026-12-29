'use strict';

/**
 * Audience selectors (muster-features Notifications N-S1). A notice can only reach a person through
 * one of these: each resolves real people from the database. Entries carry a private mark so that a
 * hand-made recipient object (for example from a request body) is refused by notify().
 */
const mongoose = require('mongoose');
const M = require('../../models');
const { resolveAccess } = require('../../utils/resolveAccess');
const { isSudoAdmin, isHodUser, isPrincipalUser } = require('../../utils/access');
const { holdsAdminTab, holdsTab } = require('../../utils/notificationScope');

const SELECTED = Symbol('selected-by-audience');

function person(model, id, code, params) {
  return { [SELECTED]: true, id: String(id), model, reason: { code, params: params || {} } };
}
const isSelected = entry => Boolean(entry && entry[SELECTED]);
const valid = id => Boolean(id) && mongoose.Types.ObjectId.isValid(String(id));
const teachers = (docs, code, params) => docs.map(d => person('Teacher', d._id, code, params));

async function user(teacherId, code = 'chosen', params) {
  return valid(teacherId) ? [person('Teacher', teacherId, code, params)] : [];
}
async function student(studentId, code = 'own_request', params) {
  return valid(studentId) ? [person('Student', studentId, code, params)] : [];
}

async function teacherByTrackId(trackId, code = 'chosen', params) {
  const doc = trackId ? await M.Teacher.findOne({ trackId: String(trackId) }).select('_id').lean() : null;
  return doc ? [person('Teacher', doc._id, code, params)] : [];
}
async function studentByTrackId(trackId, code = 'own_request', params) {
  const doc = trackId ? await M.Student.findOne({ trackId: String(trackId) }).select('_id').lean() : null;
  return doc ? [person('Student', doc._id, code, params)] : [];
}
/** Older writers address a teacher by their shadow User id. */
async function userRef(id, code = 'chosen', params) {
  if (!valid(id)) return [];
  const direct = await M.Teacher.findById(id).select('_id').lean();
  if (direct) return [person('Teacher', direct._id, code, params)];
  const shadow = await M.User.findById(id).select('trackId').lean();
  return shadow ? teacherByTrackId(shadow.trackId, code, params) : [];
}

async function principals() {
  const docs = await adminCandidates();
  return teachers(docs.filter(isPrincipalUser), 'chosen');
}

/** Admins who handle grievances for the filer's department (stored as free text on the ticket). */
async function grievanceHandlers(deptRef) {
  const ref = String(deptRef || '').trim();
  if (!ref) return [];
  const dept = await M.Department.findOne({
    $or: [...(valid(ref) ? [{ _id: ref }] : []), { name: ref }, { code: ref }]
  }).select('_id').lean();
  return dept ? adminsWithTab('grievance', dept._id, 'grievance_handler') : [];
}

async function classAdvisor(classId) {
  if (!valid(classId)) return [];
  const cls = await M.Class.findById(classId).select('name advisorTeacherId secondaryAdvisorTeacherId').lean();
  if (!cls) return [];
  return [cls.advisorTeacherId, cls.secondaryAdvisorTeacherId].filter(valid)
    .map(id => person('Teacher', id, 'class_advisor', { className: cls.name }));
}

async function departmentName(deptId) {
  if (!valid(deptId)) return null;
  return M.Department.findById(deptId).select('name code').lean();
}

async function hodOf(deptId) {
  const dept = await departmentName(deptId);
  if (!dept) return [];
  const docs = await M.Teacher.find({ deptId, 'specials.option': 'isHod' }).lean();
  return teachers(docs.filter(isHodUser), 'hod_of', { dept: dept.name });
}

async function adminCandidates() {
  return M.Teacher.find({
    $or: [
      { 'specials.option': { $in: ['isAdmin', 'isPrincipal', 'isSudoAdmin'] } },
      { pageRights: { $exists: true, $nin: [null, []] } }
    ]
  }).lean();
}

function accessOf(doc) {
  return resolveAccess('teacher', doc);
}
function isSudoDoc(doc, access) {
  return Boolean(access.isSudoAdmin) || isSudoAdmin(Object.assign({}, doc, { role: 'teacher' }));
}

async function sudoAdmins() {
  const docs = await adminCandidates();
  return teachers(docs.filter(d => isSudoDoc(d, accessOf(d))), 'sudo_admin');
}

/** Admins holding an admin-page tab. With a department, only those whose grant is for that department. */
async function adminsWithTab(tab, deptId, code = 'chosen') {
  const dept = deptId ? await departmentName(deptId) : null;
  const keys = deptId ? [String(deptId), dept && dept.name, dept && dept.code].filter(Boolean) : null;
  const docs = await adminCandidates();
  const matching = docs.filter(doc => {
    const access = accessOf(doc);
    if (isSudoDoc(doc, access) || !holdsAdminTab({ access }, tab)) return false;
    if (!keys) return true;
    const grant = access.pages.admin;
    return [grant.deptId, grant.dept].filter(Boolean).some(v => keys.includes(String(v)));
  });
  return teachers(matching, code, { dept: dept ? dept.name : '' });
}

async function teachersOfClass(classId) {
  if (!valid(classId)) return [];
  const cls = await M.Class.findById(classId).select('name classTrackId').lean();
  if (!cls) return [];
  const rows = await M.Assignment.find({ classId: { $in: [String(classId), cls.classTrackId].filter(Boolean) }, endedAt: null }).lean();
  const refs = [...new Set(rows.map(r => String(r.teacherId || '')).filter(Boolean))];
  if (!refs.length) return [];
  const docs = await M.Teacher.find({
    $or: [{ _id: { $in: refs.filter(valid) } }, { trackId: { $in: refs.filter(r => !valid(r)) } }]
  }).select('_id').lean();
  return teachers(docs, 'teaches_class', { className: cls.name });
}

async function studentsOfClass(classId, code = 'broadcast', params) {
  if (!valid(classId)) return [];
  const docs = await M.Student.find({ classId }).select('_id').lean();
  return docs.map(d => person('Student', d._id, code, params));
}

async function staffOfDept(deptId, code = 'broadcast', params) {
  if (!valid(deptId)) return [];
  const docs = await M.Teacher.find({ deptId }).select('_id').lean();
  return teachers(docs, code, params);
}

async function workspaceMembers(workspaceId) {
  if (!valid(workspaceId)) return [];
  const ws = await M.TimetableWorkspace.findById(workspaceId).select('ownerId collaborators').lean();
  if (!ws) return [];
  return [ws.ownerId, ...(ws.collaborators || []).map(c => c.teacherId)].filter(valid)
    .map(id => person('Teacher', id, 'chosen'));
}

/** Dedupes and drops people who don't exist or whose sign-in isn't active. */
async function finalize(entries) {
  const unique = new Map();
  for (const entry of entries) {
    if (!isSelected(entry)) continue;
    const key = `${entry.model}:${entry.id}`;
    if (!unique.has(key)) unique.set(key, entry);
  }
  const list = [...unique.values()];
  const keep = new Set();
  for (const model of ['Teacher', 'Student']) {
    const ids = list.filter(e => e.model === model).map(e => e.id);
    if (!ids.length) continue;
    const docs = await M[model].find({ _id: { $in: ids } }).select('_id trackId').lean();
    const trackIds = docs.map(d => d.trackId).filter(Boolean);
    const blocked = trackIds.length
      ? await M.User.find({ trackId: { $in: trackIds }, status: { $in: ['inactive', 'restricted', 'suspended'] } }).select('trackId').lean()
      : [];
    const off = new Set(blocked.map(b => b.trackId));
    docs.filter(d => !off.has(d.trackId)).forEach(d => keep.add(`${model}:${d._id}`));
  }
  return list.filter(e => keep.has(`${e.model}:${e.id}`));
}

/** Everyone who may change one tab of a page, the sudo admins aside. */
async function pageEditors(page, tab) {
  const docs = await adminCandidates();
  return teachers(docs.filter(doc => {
    const access = accessOf(doc);
    return !isSudoDoc(doc, access) && holdsTab(access, page, tab, 'edit');
  }), 'chosen');
}

module.exports = {
  pageEditors, user, student, classAdvisor, hodOf, adminsWithTab, sudoAdmins,
  teachersOfClass, studentsOfClass, staffOfDept, workspaceMembers,
  teacherByTrackId, studentByTrackId, userRef, principals, grievanceHandlers,
  finalize, isSelected
};
