'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const M = require('../../models');
const { nextTrackId } = require('../../utils/requestIds');
const { getEventsSettings, deptCodeOfUser, isOwner, isDeciderForEvent, hodDeptCodesForUser } = require('./access');
const { isPrincipalUser, isSudoAdmin } = require('../../utils/access');
const { getTodayIST } = require('../../middleware/scope');

const shortKey = (prefix = 'k') => `${prefix}_${crypto.randomBytes(4).toString('hex')}`;

function computeDateBounds(blocks = []) {
  const dates = blocks.flatMap(b => Array.isArray(b.dates) ? b.dates : []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return {
    firstDate: dates[0] || '',
    lastDate: dates[dates.length - 1] || '',
    allDates: [...new Set(dates)]
  };
}

function normalizeBlocks(blocks = []) {
  return (Array.isArray(blocks) ? blocks : []).map(b => ({
    key: b.key && /^[A-Za-z0-9_-]{1,32}$/.test(b.key) ? b.key : shortKey('b'),
    name: String(b.name || 'Block').trim().slice(0, 120),
    venue: String(b.venue || '').trim().slice(0, 160),
    afterHours: Boolean(b.afterHours),
    dates: [...new Set((Array.isArray(b.dates) ? b.dates : []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort(),
    coverage: ['full_day', 'fn', 'an', 'periods'].includes(b.coverage) ? b.coverage : 'full_day',
    periods: [...new Set((Array.isArray(b.periods) ? b.periods : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 9))].sort((a, b2) => a - b2),
    classRule: {
      mode: b.classRule?.mode === 'cancel' ? 'cancel' : 'run',
      all: Boolean(b.classRule?.all),
      deptCodes: [...new Set((Array.isArray(b.classRule?.deptCodes) ? b.classRule.deptCodes : []).map(c => String(c).trim().toUpperCase()).filter(Boolean))],
      years: [...new Set((Array.isArray(b.classRule?.years) ? b.classRule.years : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 6))],
      classIds: [...new Set((Array.isArray(b.classRule?.classIds) ? b.classRule.classIds : []).map(String).filter(Boolean))],
      periods: [...new Set((Array.isArray(b.classRule?.periods) ? b.classRule.periods : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 9))].sort((a, b2) => a - b2)
    }
  }));
}

function normalizeGroups(groups = []) {
  return (Array.isArray(groups) ? groups : []).map(g => ({
    key: g.key && /^[A-Za-z0-9_-]{1,32}$/.test(g.key) ? g.key : shortKey('g'),
    name: String(g.name || 'Group').trim().slice(0, 120),
    roleId: g.roleId && mongoose.isValidObjectId(g.roleId) ? g.roleId : null,
    fromRegistration: Boolean(g.fromRegistration)
  }));
}

function normalizeGrid(grid = [], blocks = [], groups = []) {
  const bKeys = new Set(blocks.map(b => b.key));
  const gKeys = new Set(groups.map(g => g.key));
  const seen = new Set();
  const out = [];
  for (const cell of (Array.isArray(grid) ? grid : [])) {
    if (!cell || !gKeys.has(cell.groupKey) || !bKeys.has(cell.blockKey)) continue;
    const k = `${cell.groupKey}|${cell.blockKey}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ groupKey: cell.groupKey, blockKey: cell.blockKey });
  }
  return out;
}

function httpErr(status, message) {
  const err = new Error(message);
  err.status = status;
  err.publicMessage = message;
  return err;
}

async function checkSpanAndPast(blocks) {
  const settings = await getEventsSettings();
  const { firstDate, lastDate } = computeDateBounds(blocks);
  if (!firstDate || !lastDate) return;
  const span = Math.round((Date.parse(`${lastDate}T00:00:00Z`) - Date.parse(`${firstDate}T00:00:00Z`)) / 86400000) + 1;
  if (span > settings.maxSpanDays) {
    throw httpErr(400, `Event span (${span} days) exceeds the limit of ${settings.maxSpanDays} days`);
  }
  const today = getTodayIST();
  const pastDays = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${firstDate}T00:00:00Z`)) / 86400000);
  if (pastDays > settings.maxPastDays) {
    throw httpErr(400, `Event starts ${pastDays} days ago, exceeding the past limit of ${settings.maxPastDays} days`);
  }
}

async function findEventByIdOrTrackId(id) {
  if (!id) return null;
  if (mongoose.isValidObjectId(id)) {
    const byId = await M.CampusEvent.findById(id);
    if (byId) return byId;
  }
  return M.CampusEvent.findOne({ trackId: String(id).trim() });
}

async function createEvent(payload, user) {
  const ownerDept = await deptCodeOfUser(user);
  const blocks = normalizeBlocks(payload.blocks);
  const groups = normalizeGroups(payload.groups);
  const grid = normalizeGrid(payload.grid, blocks, groups);
  await checkSpanAndPast(blocks);

  const { firstDate, lastDate } = computeDateBounds(blocks);
  const trackId = await nextTrackId('CEV');
  const hostDepts = [...new Set((Array.isArray(payload.hostDepts) && payload.hostDepts.length ? payload.hostDepts : (ownerDept ? [ownerDept] : []))
    .map(c => String(c).trim().toUpperCase()).filter(Boolean))];

  const event = await M.CampusEvent.create({
    trackId,
    name: String(payload.name || '').trim().slice(0, 160),
    description: String(payload.description || '').trim().slice(0, 4000),
    venue: String(payload.venue || '').trim().slice(0, 200),
    posterFileId: String(payload.posterFileId || '').trim().slice(0, 128),
    collegeWide: Boolean(payload.collegeWide),
    hostDepts,
    typeId: payload.typeId && mongoose.isValidObjectId(payload.typeId) ? payload.typeId : null,
    categoryId: payload.categoryId && mongoose.isValidObjectId(payload.categoryId) ? payload.categoryId : null,
    subCategoryId: payload.subCategoryId && mongoose.isValidObjectId(payload.subCategoryId) ? payload.subCategoryId : null,
    levelId: payload.levelId && mongoose.isValidObjectId(payload.levelId) ? payload.levelId : null,
    owner: {
      trackId: user.trackId,
      name: user.fullName || user.name || '',
      deptCode: ownerDept
    },
    helpers: Array.isArray(payload.helpers) ? payload.helpers.map(h => ({
      kind: h.kind === 'teacher' ? 'teacher' : 'student',
      trackId: String(h.trackId || '').trim(),
      name: String(h.name || '').trim().slice(0, 120),
      can: (Array.isArray(h.can) ? h.can : ['checkin']).filter(c => c === 'checkin' || c === 'registrations'),
      blockKeys: (Array.isArray(h.blockKeys) ? h.blockKeys : []).map(String)
    })) : [],
    blocks,
    groups,
    grid,
    status: 'draft',
    revision: 1,
    firstDate,
    lastDate,
    history: [{
      action: 'created',
      by: { trackId: user.trackId, name: user.fullName || user.name || '' },
      at: new Date(),
      rev: 1
    }]
  });

  return event.toObject();
}

async function updateEvent(id, payload, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!isOwner(user, event)) throw httpErr(404, 'Event not found');

  if (payload.revision !== undefined && Number(payload.revision) !== event.revision) {
    throw httpErr(409, 'This event was updated elsewhere. Reload and try again.');
  }

  // Phase 6: changes after approval
  if (event.status === 'approved') {
    const hasStructural = payload.blocks !== undefined || payload.groups !== undefined || payload.grid !== undefined || payload.hostDepts !== undefined || payload.collegeWide !== undefined;
    if (!hasStructural) {
      if (payload.name !== undefined) event.name = String(payload.name).trim().slice(0, 160);
      if (payload.venue !== undefined) event.venue = String(payload.venue).trim().slice(0, 200);
      if (payload.description !== undefined) event.description = String(payload.description).trim().slice(0, 4000);
      event.revision += 1;
      event.history.push({ action: 'edited_live', by: { trackId: user.trackId, name: user.fullName || user.name || '' }, at: new Date(), rev: event.revision });
      await event.save();
      return event.toObject();
    }
    // Store structural edit as pendingEdit for HOD re-approval; keep approved version in force
    const nextBlocks = payload.blocks !== undefined ? normalizeBlocks(payload.blocks) : event.blocks;
    const nextGroups = payload.groups !== undefined ? normalizeGroups(payload.groups) : event.groups;
    const nextGrid = payload.grid !== undefined ? normalizeGrid(payload.grid, nextBlocks, nextGroups) : event.grid;
    await checkSpanAndPast(nextBlocks);
    event.pendingEdit = {
      blocks: nextBlocks,
      groups: nextGroups,
      grid: nextGrid,
      hostDepts: payload.hostDepts || event.hostDepts,
      collegeWide: payload.collegeWide !== undefined ? Boolean(payload.collegeWide) : event.collegeWide,
      submittedAt: new Date(),
      by: { trackId: user.trackId, name: user.fullName || user.name || '' }
    };
    event.revision += 1;
    event.history.push({ action: 'edit_pending_approval', by: { trackId: user.trackId, name: user.fullName || user.name || '' }, at: new Date(), rev: event.revision });
    await event.save();
    return event.toObject();
  }

  if (!['draft', 'returned'].includes(event.status)) {
    throw httpErr(400, `Cannot edit event with status '${event.status}'`);
  }

  if (payload.name !== undefined) event.name = String(payload.name).trim().slice(0, 160);
  if (payload.description !== undefined) event.description = String(payload.description).trim().slice(0, 4000);
  if (payload.venue !== undefined) event.venue = String(payload.venue).trim().slice(0, 200);
  if (payload.posterFileId !== undefined) event.posterFileId = String(payload.posterFileId).trim().slice(0, 128);
  if (payload.collegeWide !== undefined) event.collegeWide = Boolean(payload.collegeWide);
  if (Array.isArray(payload.hostDepts)) {
    event.hostDepts = [...new Set(payload.hostDepts.map(c => String(c).trim().toUpperCase()).filter(Boolean))];
  }
  for (const field of ['typeId', 'categoryId', 'subCategoryId', 'levelId']) {
    if (payload[field] !== undefined) {
      event[field] = payload[field] && mongoose.isValidObjectId(payload[field]) ? payload[field] : null;
    }
  }
  if (Array.isArray(payload.helpers)) {
    event.helpers = payload.helpers.map(h => ({
      kind: h.kind === 'teacher' ? 'teacher' : 'student',
      trackId: String(h.trackId || '').trim(),
      name: String(h.name || '').trim().slice(0, 120),
      can: (Array.isArray(h.can) ? h.can : ['checkin']).filter(c => c === 'checkin' || c === 'registrations'),
      blockKeys: (Array.isArray(h.blockKeys) ? h.blockKeys : []).map(String)
    }));
  }

  let nextBlocks = event.blocks;
  let nextGroups = event.groups;
  if (payload.blocks !== undefined) {
    nextBlocks = normalizeBlocks(payload.blocks);
    await checkSpanAndPast(nextBlocks);
    event.blocks = nextBlocks;
  }
  if (payload.groups !== undefined) {
    nextGroups = normalizeGroups(payload.groups);
    event.groups = nextGroups;
  }
  if (payload.grid !== undefined || payload.blocks !== undefined || payload.groups !== undefined) {
    event.grid = normalizeGrid(payload.grid !== undefined ? payload.grid : event.grid, nextBlocks, nextGroups);
  }

  const { firstDate, lastDate } = computeDateBounds(event.blocks);
  event.firstDate = firstDate;
  event.lastDate = lastDate;
  event.revision += 1;
  event.history.push({
    action: 'updated',
    by: { trackId: user.trackId, name: user.fullName || user.name || '' },
    at: new Date(),
    rev: event.revision
  });

  await event.save();
  return event.toObject();
}

async function resolveMembersByRegNo(regNos = []) {
  const cleaned = [...new Set((Array.isArray(regNos) ? regNos : []).map(r => String(r || '').trim().toUpperCase()).filter(Boolean))];
  if (!cleaned.length) return { found: [], notFound: [] };

  const students = await M.Student.find({
    $or: [{ registerNo: { $in: cleaned } }, { regNo: { $in: cleaned } }, { trackId: { $in: cleaned } }]
  }).select('_id trackId fullName name registerNo regNo classId className deptId deptCode').lean();

  const deptIds = [...new Set(students.map(s => s.deptId).filter(Boolean))];
  const classIds = [...new Set(students.map(s => s.classId).filter(Boolean))];
  const [depts, classes] = await Promise.all([
    deptIds.length ? M.Department.find({ _id: { $in: deptIds } }).select('_id code shortCode').lean() : [],
    classIds.length ? M.Class.find({ _id: { $in: classIds } }).select('_id name deptId deptCode').lean() : []
  ]);
  const deptMap = new Map(depts.map(d => [String(d._id), String(d.code || d.shortCode || '').toUpperCase()]));
  const classMap = new Map(classes.map(c => [String(c._id), c]));

  const matchedTokens = new Set();
  const found = students.map(s => {
    const reg = String(s.registerNo || s.regNo || '').toUpperCase();
    const tid = String(s.trackId || '').toUpperCase();
    if (cleaned.includes(reg)) matchedTokens.add(reg);
    if (cleaned.includes(tid)) matchedTokens.add(tid);
    const cls = classMap.get(String(s.classId));
    return {
      kind: 'student',
      personId: s._id,
      trackId: s.trackId,
      name: s.fullName || s.name || '',
      regNo: s.registerNo || s.regNo || '',
      classId: s.classId ? String(s.classId) : '',
      className: s.className || cls?.name || '',
      deptCode: String(s.deptCode || cls?.deptCode || deptMap.get(String(s.deptId || cls?.deptId)) || '').toUpperCase()
    };
  });
  const notFound = cleaned.filter(r => !matchedTokens.has(r));
  return { found, notFound };
}

async function addMembers(id, { groupKey, members = [] }, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!isOwner(user, event) && !(await isDeciderForEvent(user, event))) throw httpErr(404, 'Event not found');
  if (!(event.groups || []).some(g => g.key === groupKey)) throw httpErr(400, 'Group not found in event');

  const settings = await getEventsSettings();
  const currentCount = await M.CampusEventMember.countDocuments({ eventTrackId: event.trackId, status: { $ne: 'removed' } });
  if (currentCount + members.length > settings.maxMembers) {
    throw httpErr(400, `Adding these members exceeds the limit of ${settings.maxMembers}`);
  }

  const studentIds = members.filter(m => m.kind !== 'teacher').map(m => String(m.trackId)).filter(Boolean);
  const teacherIds = members.filter(m => m.kind === 'teacher').map(m => String(m.trackId)).filter(Boolean);

  const [students, teachers, depts, classes] = await Promise.all([
    studentIds.length ? M.Student.find({ trackId: { $in: studentIds } }).select('_id trackId fullName name registerNo regNo classId className deptId deptCode').lean() : [],
    teacherIds.length ? M.Teacher.find({ trackId: { $in: teacherIds } }).select('_id trackId fullName name deptId deptCode').lean() : [],
    M.Department.find({}).select('_id code shortCode').lean(),
    M.Class.find({}).select('_id name deptId deptCode').lean()
  ]);

  const deptMap = new Map(depts.map(d => [String(d._id), String(d.code || d.shortCode || '').toUpperCase()]));
  const classMap = new Map(classes.map(c => [String(c._id), c]));
  const stuMap = new Map(students.map(s => [s.trackId, s]));
  const tchMap = new Map(teachers.map(t => [t.trackId, t]));

  const skipMap = new Map(members.map(m => [String(m.trackId), Array.isArray(m.skipDates) ? m.skipDates.filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)) : []]));
  const ops = [];
  const added = [];
  const notFound = [];

  for (const m of members) {
    const tid = String(m.trackId || '').trim();
    if (!tid) continue;
    const isTeacher = m.kind === 'teacher';
    const doc = isTeacher ? tchMap.get(tid) : stuMap.get(tid);
    if (!doc) { notFound.push(tid); continue; }
    const cls = !isTeacher ? classMap.get(String(doc.classId)) : null;
    const deptCode = String(doc.deptCode || cls?.deptCode || deptMap.get(String(doc.deptId || cls?.deptId)) || '').toUpperCase();
    const row = {
      eventTrackId: event.trackId,
      groupKey,
      kind: isTeacher ? 'teacher' : 'student',
      personId: doc._id,
      trackId: doc.trackId,
      name: doc.fullName || doc.name || '',
      regNo: isTeacher ? '' : (doc.registerNo || doc.regNo || ''),
      classId: !isTeacher && doc.classId ? String(doc.classId) : '',
      className: !isTeacher ? (doc.className || cls?.name || '') : '',
      deptCode,
      source: 'picked',
      status: 'active',
      skipDates: skipMap.get(tid) || [],
      addedBy: { trackId: user.trackId, name: user.fullName || user.name || '' }
    };
    ops.push({
      updateOne: {
        filter: { eventTrackId: event.trackId, groupKey, trackId: doc.trackId },
        update: { $set: row },
        upsert: true
      }
    });
    added.push(row);
  }

  if (ops.length) {
    await M.CampusEventMember.bulkWrite(ops);
  }
  return { added, notFound };
}

async function removeMember(id, memberId, user) {
  const event = await findEventByIdOrTrackId(id);
  if (!event) throw httpErr(404, 'Event not found');
  if (!isOwner(user, event) && !(await isDeciderForEvent(user, event))) throw httpErr(404, 'Event not found');

  const query = mongoose.isValidObjectId(memberId)
    ? { _id: memberId, eventTrackId: event.trackId }
    : { trackId: String(memberId), eventTrackId: event.trackId };
  const member = await M.CampusEventMember.findOne(query);
  if (!member) throw httpErr(404, 'Member not found');

  member.status = 'removed';
  await member.save();

  // Phase 2 rule: removing a student ends future OD from today; past credit stays
  if (event.status === 'approved' && member.kind === 'student') {
    const today = getTodayIST();
    await M.AttendanceEntitlement.updateMany(
      { sourceType: 'EVENT', sourceId: event.trackId, studentTrackId: member.trackId, date: { $gte: today }, status: 'active' },
      { $set: { status: 'cancelled' } }
    );
  }

  return member.toObject();
}

async function listEvents(user, { scope = 'mine', status = '' } = {}) {
  const filter = {};
  if (status) filter.status = status;

  if (scope === 'mine') {
    filter['owner.trackId'] = user.trackId;
  } else if (scope === 'dept') {
    const hodDepts = await hodDeptCodesForUser(user);
    const own = await deptCodeOfUser(user);
    const depts = [...new Set([...hodDepts, ...(own ? [own] : [])])];
    if (!depts.length && !isPrincipalUser(user) && !isSudoAdmin(user)) {
      return [];
    }
    if (!isPrincipalUser(user) && !isSudoAdmin(user)) {
      filter.$or = [{ hostDepts: { $in: depts } }, { 'approvals.deptCode': { $in: depts } }];
    }
  } else if (scope === 'upcoming') {
    const today = getTodayIST();
    filter.status = { $in: ['approved', 'pending'] };
    filter.lastDate = { $gte: today };
  }

  return M.CampusEvent.find(filter)
    .select('-checkinSecret -checkinCode.value')
    .sort({ firstDate: -1, createdAt: -1 })
    .limit(200)
    .lean();
}

async function copyEvent(id, { newFirstDate }, user) {
  const src = await findEventByIdOrTrackId(id);
  if (!src) throw httpErr(404, 'Event not found');
  if (!isOwner(user, src) && !(await isDeciderForEvent(user, src))) throw httpErr(404, 'Event not found');

  const shiftDays = (newFirstDate && src.firstDate)
    ? Math.round((Date.parse(`${newFirstDate}T00:00:00Z`) - Date.parse(`${src.firstDate}T00:00:00Z`)) / 86400000)
    : 0;
  const shift = ymd => {
    if (!shiftDays || !ymd) return ymd;
    return new Date(Date.parse(`${ymd}T00:00:00Z`) + shiftDays * 86400000).toISOString().slice(0, 10);
  };

  const blockKeyMap = new Map();
  const groupKeyMap = new Map();
  const blocks = (src.blocks || []).map(b => {
    const nk = shortKey('b');
    blockKeyMap.set(b.key, nk);
    return {
      key: nk,
      name: b.name,
      venue: b.venue,
      afterHours: b.afterHours,
      dates: (b.dates || []).map(shift),
      coverage: b.coverage,
      periods: b.periods || [],
      classRule: b.classRule || { mode: 'run' }
    };
  });
  const groups = (src.groups || []).map(g => {
    const nk = shortKey('g');
    groupKeyMap.set(g.key, nk);
    return { key: nk, name: g.name, roleId: g.roleId || null, fromRegistration: g.fromRegistration };
  });
  const grid = (src.grid || [])
    .filter(c => blockKeyMap.has(c.blockKey) && groupKeyMap.has(c.groupKey))
    .map(c => ({ groupKey: groupKeyMap.get(c.groupKey), blockKey: blockKeyMap.get(c.blockKey) }));

  const ownerDept = await deptCodeOfUser(user);
  const trackId = await nextTrackId('CEV');
  const { firstDate, lastDate } = computeDateBounds(blocks);

  const created = await M.CampusEvent.create({
    trackId,
    name: `${src.name} (Copy)`.slice(0, 160),
    description: src.description,
    venue: src.venue,
    collegeWide: src.collegeWide,
    hostDepts: src.hostDepts,
    typeId: src.typeId,
    categoryId: src.categoryId,
    subCategoryId: src.subCategoryId,
    levelId: src.levelId,
    owner: { trackId: user.trackId, name: user.fullName || user.name || '', deptCode: ownerDept },
    blocks,
    groups,
    grid,
    form: src.form ? {
      open: false,
      groupKey: groupKeyMap.get(src.form.groupKey) || '',
      seats: src.form.seats || 0,
      takenSeats: 0,
      teamMin: src.form.teamMin || 1,
      teamMax: src.form.teamMax || 1,
      deptCodes: src.form.deptCodes || [],
      years: src.form.years || [],
      classIds: src.form.classIds || [],
      questions: src.form.questions || []
    } : undefined,
    status: 'draft',
    revision: 1,
    firstDate,
    lastDate,
    copiedFrom: src.trackId,
    history: [{ action: 'copied', by: { trackId: user.trackId, name: user.fullName || user.name || '' }, at: new Date(), note: `Copied from ${src.trackId}`, rev: 1 }]
  });

  return created.toObject();
}

module.exports = {
  shortKey,
  computeDateBounds,
  normalizeBlocks,
  normalizeGroups,
  normalizeGrid,
  httpErr,
  findEventByIdOrTrackId,
  createEvent,
  updateEvent,
  resolveMembersByRegNo,
  addMembers,
  removeMember,
  listEvents,
  copyEvent
};
