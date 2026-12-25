'use strict';

const mongoose = require('mongoose');

const isValidObjId = (id) => {
  const s = id == null ? '' : String(id);
  return mongoose.Types.ObjectId.isValid(s) && s.length === 24;
};

const toIdStr = (v) => {
  if (!v) return '';
  if (typeof v === 'object' && v._id) return String(v._id);
  return String(v);
};

async function resolveClassDoc(M, ref) {
  if (!ref) return null;
  const s = String(ref).trim();
  if (!s) return null;
  const queries = [{ trackId: s }, { classTrackId: s }, { name: s }];
  if (isValidObjId(s)) queries.unshift({ _id: s });
  return M.Class.findOne({ $or: queries }).lean();
}

async function resolveSubjectDoc(M, ref) {
  if (!ref) return null;
  const s = String(ref).trim();
  if (!s) return null;
  const queries = [{ trackId: s }, { subjectTrackId: s }, { subjectCode: s }, { code: s }, { name: s }];
  if (isValidObjId(s)) queries.unshift({ _id: s });
  return M.Subject.findOne({ $or: queries }).lean();
}

/**
 * Resolve primary class and optional combined class references into a deduplicated list of Class docs.
 * Primary class is always first. Maximum 10 classes per combined session.
 */
async function resolveCombinedClassDocs(M, primaryRef, extraRefs = []) {
  const rawList = [primaryRef].concat(Array.isArray(extraRefs) ? extraRefs : []).filter(Boolean);
  const seen = new Set();
  const docs = [];
  for (const ref of rawList) {
    if (docs.length >= 10) break;
    const doc = await resolveClassDoc(M, ref);
    if (!doc || !doc._id) continue;
    const key = String(doc._id);
    if (seen.has(key)) continue;
    seen.add(key);
    docs.push(doc);
  }
  return docs;
}

/** Deduplicated string IDs for all classes covered by a session (primary + combinedClassIds). */
function sessionClassIdStrings(session) {
  if (!session) return [];
  const raw = [session.classId].concat(Array.isArray(session.combinedClassIds) ? session.combinedClassIds : []);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const s = toIdStr(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** Mongo filter matching active sessions that cover the given student classId (primary or combined). */
function buildSessionClassFilter(classId) {
  const s = toIdStr(classId);
  const match = isValidObjId(s) ? new mongoose.Types.ObjectId(s) : s;
  return {
    $or: [
      { classId: match },
      { combinedClassIds: match }
    ]
  };
}

/** Check whether a session covers a student's classId (primary or combined). */
function sessionCoversClass(session, studentClassId) {
  if (!session || !studentClassId) return false;
  const target = toIdStr(studentClassId);
  if (!target) return false;
  return sessionClassIdStrings(session).includes(target);
}

/** Check whether a session covers a student by classId or fallback class name. */
async function sessionCoversStudentClass(M, session, student) {
  if (!session || !student) return false;
  const classIds = sessionClassIdStrings(session);
  if (!classIds.length) return true;
  if (student.classId && classIds.includes(toIdStr(student.classId))) {
    return true;
  }
  if (student.class) {
    const raw = String(student.class).trim();
    if (classIds.includes(raw)) return true;
    const needle = raw.toLowerCase();
    if (session.className && needle === String(session.className).trim().toLowerCase()) return true;
    const oidList = classIds.filter(isValidObjId);
    if (oidList.length && M.Class && typeof M.Class.find === 'function') {
      try {
        const docs = await M.Class.find({ _id: { $in: oidList } }).select('name trackId classTrackId').lean();
        return (docs || []).some(c =>
          (c.name && c.name.trim().toLowerCase() === needle) ||
          (c.trackId && c.trackId.trim().toLowerCase() === needle) ||
          (c.classTrackId && c.classTrackId.trim().toLowerCase() === needle)
        );
      } catch (_) {
        return false;
      }
    }
  }
  return false;
}

/** Count non-inactive students across all classes covered by a session. */
async function countSessionStudents(M, session) {
  const ids = sessionClassIdStrings(session);
  if (!ids.length || !M.Student || typeof M.Student.countDocuments !== 'function') return 0;
  const matchIds = ids.reduce((acc, id) => {
    acc.push(id);
    if (isValidObjId(id)) acc.push(new mongoose.Types.ObjectId(id));
    return acc;
  }, []);
  const filter = {
    $or: [
      { classId: { $in: matchIds } },
      { class: { $in: matchIds } }
    ],
    status: { $ne: 'inactive' },
    active: { $ne: false }
  };
  try {
    return await M.Student.countDocuments(filter);
  } catch (_) {
    try {
      return await M.Student.countDocuments({
        $or: [
          { classId: { $in: matchIds } },
          { class: { $in: matchIds } }
        ]
      });
    } catch (__) {
      return 0;
    }
  }
}

/** Load display names for all classes covered by a session. */
async function getSessionClassesInfo(M, session) {
  const ids = sessionClassIdStrings(session);
  if (!ids.length) return { classIds: [], classes: [], combinedLabel: '' };
  const oidList = ids.filter(isValidObjId);
  let docs = [];
  if (oidList.length && M.Class && typeof M.Class.find === 'function') {
    try {
      docs = await M.Class.find({ _id: { $in: oidList } }).select('_id name trackId').lean();
    } catch (_) {
      docs = [];
    }
  }
  const byId = new Map((docs || []).map(d => [String(d._id), d]));
  const classes = ids.map(id => {
    const doc = byId.get(id);
    return {
      classId: id,
      classTrackId: doc?.trackId || '',
      name: doc?.name || ''
    };
  });
  const combinedLabel = classes.map(c => c.name).filter(Boolean).join(' + ');
  return { classIds: ids, classes, combinedLabel };
}

/** Determine whether all classes covered by a QuickPass/ScanLive session have been finalized. */
function areAllSessionClassesSaved(session, savedClassIds = null) {
  const required = sessionClassIdStrings(session);
  if (!required.length) return true;
  const saved = new Set((savedClassIds || session.savedClassIds || []).map(toIdStr).filter(Boolean));
  return required.every(id => saved.has(id));
}

module.exports = {
  isValidObjId,
  toIdStr,
  resolveClassDoc,
  resolveSubjectDoc,
  resolveCombinedClassDocs,
  sessionClassIdStrings,
  buildSessionClassFilter,
  sessionCoversClass,
  sessionCoversStudentClass,
  countSessionStudents,
  getSessionClassesInfo,
  areAllSessionClassesSaved
};
