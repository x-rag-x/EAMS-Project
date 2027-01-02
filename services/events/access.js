'use strict';

const M = require('../../models');
const { getSetting } = require('../../utils/settingsCache');
const { isSudoAdmin, isPrincipalUser } = require('../../utils/access');
const { findActingHodRole } = require('../../utils/actingHod');

const isStudent = user => String(user?.role || '').toLowerCase() === 'student';
const isStaff = user => !!user && !isStudent(user);

const DEFAULT_EVENTS_SETTINGS = {
  enabled: true,
  maxSpanDays: 120,
  maxPastDays: 60,
  maxMembers: 2000,
  checkinFixDays: 1
};

async function getEventsSettings() {
  const s = await getSetting('events');
  return Object.assign({}, DEFAULT_EVENTS_SETTINGS, s && typeof s === 'object' ? s : {});
}

async function deptCodeOfUser(user) {
  if (!user) return '';
  if (user.deptCode) return String(user.deptCode).trim().toUpperCase();
  if (user.departmentCode) return String(user.departmentCode).trim().toUpperCase();
  if (user.deptId) {
    const d = await M.Department.findById(user.deptId).select('code shortCode').lean();
    if (d) return String(d.code || d.shortCode || '').trim().toUpperCase();
  }
  return '';
}

async function hodDeptCodesForUser(user) {
  if (!user || isStudent(user)) return [];
  // Sudo Admin has no HOD decision (plan §6 Access)
  if (isSudoAdmin(user)) return [];
  const codes = new Set();
  if (user.isHod || String(user.role || '').toLowerCase() === 'hod') {
    const own = await deptCodeOfUser(user);
    if (own) codes.add(own);
  }
  if (user.trackId) {
    try {
      const acting = await findActingHodRole(user.trackId);
      if (acting) {
        if (acting.deptCode) codes.add(String(acting.deptCode).toUpperCase());
        else if (acting.deptId) {
          const d = await M.Department.findById(acting.deptId).select('code shortCode').lean();
          if (d && (d.code || d.shortCode)) codes.add(String(d.code || d.shortCode).toUpperCase());
        }
      }
    } catch (_) {}
  }
  return [...codes];
}

function isOwner(user, event) {
  return !!user && !!event && !!user.trackId && event.owner?.trackId === user.trackId;
}

function helperEntryFor(user, event) {
  if (!user || !event || !user.trackId) return null;
  return (event.helpers || []).find(h => h.trackId === user.trackId) || null;
}

function canCheckinBlock(user, event, blockKey) {
  if (!user || !event) return false;
  if (isOwner(user, event)) return true;
  const helper = helperEntryFor(user, event);
  if (!helper || !(helper.can || []).includes('checkin')) return false;
  return !helper.blockKeys?.length || helper.blockKeys.includes(blockKey);
}

async function canDecideDept(user, deptCode, scope = null) {
  if (!user || isStudent(user) || isSudoAdmin(user)) return false;
  const code = String(deptCode || '').trim().toUpperCase();
  if (!code) return false;
  if (scope && Array.isArray(scope.deptCodes) && scope.deptCodes.map(c => c.toUpperCase()).includes(code)) {
    return true;
  }
  const hodDepts = await hodDeptCodesForUser(user);
  return hodDepts.includes(code);
}

async function isDeciderForEvent(user, event, scope = null) {
  if (!user || !event || isStudent(user) || isSudoAdmin(user)) return false;
  if (isPrincipalUser(user) && event.collegeWide) return true;
  const hodDepts = scope && Array.isArray(scope.deptCodes)
    ? scope.deptCodes.map(c => String(c).toUpperCase())
    : await hodDeptCodesForUser(user);
  if (!hodDepts.length) return false;
  const approvalDepts = (event.approvals || []).filter(a => a.stage !== 'principal').map(a => String(a.deptCode || '').toUpperCase());
  const hostDepts = (event.hostDepts || []).map(c => String(c).toUpperCase());
  return hodDepts.some(c => approvalDepts.includes(c) || hostDepts.includes(c));
}

async function canSeeEvent(user, event, scope = null) {
  if (!user || !event) return { visible: false, short: false };
  if (isOwner(user, event)) return { visible: true, short: false };
  if (helperEntryFor(user, event)) return { visible: true, short: false };
  if (isPrincipalUser(user) && event.collegeWide) return { visible: true, short: false };
  if (await isDeciderForEvent(user, event, scope)) return { visible: true, short: false };
  if (isSudoAdmin(user)) return { visible: true, short: false }; // view only, cannot decide
  // Check member
  const member = await M.CampusEventMember.findOne({
    eventTrackId: event.trackId,
    trackId: user.trackId,
    status: { $in: ['active', 'waiting'] }
  }).select('_id').lean();
  if (member) return { visible: true, short: true };
  // Registered / eligible student on open registration form
  if (isStudent(user) && event.status === 'approved' && event.form?.open) {
    return { visible: true, short: true };
  }
  return { visible: false, short: false };
}

async function canCancelAfterApproval(user, event, scope = null) {
  if (!user || !event) return false;
  if (isOwner(user, event)) return true;
  if (isSudoAdmin(user) || isStudent(user)) return false;
  if (isPrincipalUser(user) && event.collegeWide) return true;
  const hodDepts = scope && Array.isArray(scope.deptCodes)
    ? scope.deptCodes.map(c => String(c).toUpperCase())
    : await hodDeptCodesForUser(user);
  const hostDepts = (event.hostDepts || []).map(c => String(c).toUpperCase());
  return hodDepts.some(c => hostDepts.includes(c));
}

function canManageEventLists(user) {
  if (!user || isStudent(user)) return false;
  if (isSudoAdmin(user) || user.isAdmin) return true;
  const pages = user.pages || {};
  return Boolean(pages['*'] || pages.manage);
}

/** HOD/Principal excluded from substitute suggestions (T9). */
function isExcludedLeadershipRole(teacher) {
  if (!teacher) return false;
  const role = String(teacher.role || '').toLowerCase();
  if (['hod', 'principal', 'sudo', 'sudoadmin'].includes(role)) return true;
  if (teacher.isHod || teacher.isPrincipal || teacher.isSudo) return true;
  if (Array.isArray(teacher.roles) && teacher.roles.some(r => ['hod', 'principal', 'sudo', 'sudoadmin'].includes(String(r).toLowerCase()))) return true;
  return false;
}

module.exports = {
  DEFAULT_EVENTS_SETTINGS,
  getEventsSettings,
  isStudent,
  isStaff,
  deptCodeOfUser,
  hodDeptCodesForUser,
  isOwner,
  helperEntryFor,
  canCheckinBlock,
  canDecideDept,
  isDeciderForEvent,
  canSeeEvent,
  canCancelAfterApproval,
  canManageEventLists,
  isExcludedLeadershipRole
};
