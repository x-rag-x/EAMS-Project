'use strict';

const M = require('../models');
const { hasInstitutionReach, isAdminUser, isSuperAdminForDept } = require('./access');
const { hasDeptAuthority } = require('./deptAuthority');

/**
 * Helper to verify whether user is authorized to view/export records for a class.
 * Allowed if:
 * Admin with institution reach or isAdminUser
 * Principal (all departments) or HoD / Acting HoD (own department)
 * Teacher assigned as primary or secondary advisor on class
 * Teacher with specials containing isClassAdvisor for this class
 * Active acting role as classAdvisor for this class
 */
async function checkAdvisorAccess(user, cls, req) {
  if (!user || !cls) return false;

  const isTeacherPortal = (req && req.headers && (req.headers['x-portal'] === 'teacher' || req.headers['x-portal'] === 'teacher.html')) ||
    (req && req.query && req.query.scope === 'advisor') ||
    user.role === 'teacher';

  // Institution-reach admins (e.g. Sudo Admin, Principal) can access all classes across portals
  if (hasInstitutionReach(user)) return true;

  // Non-teacher-portal admins retain broad access outside advisor-scoped views
  if (!isTeacherPortal && isAdminUser(user) && user.role !== 'teacher') return true;

  // Department-scoped Super Admins can access classes in their assigned department
  if (typeof isSuperAdminForDept === 'function' && isSuperAdminForDept(user, cls.deptId)) return true;

  // Principal (all departments) and HoD / Acting HoD (their own department) can view class records
  try {
    if (await hasDeptAuthority(user, cls)) return true;
  } catch (e) {
    // Graceful fallback if acting-role lookup fails
  }

  const uId = String(user._id || '');
  const uTrack = user.trackId || '';

  // Direct advisor assignments on Class doc
  if (cls.advisorTeacherId && String(cls.advisorTeacherId) === uId) return true;
  if (cls.advisorTeacherTrackId && cls.advisorTeacherTrackId === uTrack) return true;
  if (cls.secondaryAdvisorTeacherId && String(cls.secondaryAdvisorTeacherId) === uId) return true;
  if (cls.secondaryAdvisorTeacherTrackId && cls.secondaryAdvisorTeacherTrackId === uTrack) return true;

  const clsTrack = cls.trackId || cls.classTrackId || '';
  const clsId = String(cls._id || '');
  const clsName = cls.name || '';

  // Specials option: isClassAdvisor / ClassAdvisorTrackId / secondary variants
  const specials = Array.isArray(user.specials) ? user.specials : [];
  const advisorSpecialOpts = new Set(['isClassAdvisor', 'ClassAdvisorTrackId', 'isSecondaryClassAdvisor', 'SecondaryClassAdvisorTrackId']);
  const matchesSpecial = specials.some(s => s && advisorSpecialOpts.has(s.option) && (
    (s.key && s.key !== 'true' && s.key !== 'false' && (s.key === clsTrack || s.key === clsId || s.key === clsName)) ||
    (s.value && s.value !== true && s.value !== 'true' && s.value !== 'false' && (s.value === clsTrack || s.value === clsId || s.value === clsName))
  ));
  if (matchesSpecial) return true;

  // Active acting role check
  try {
    const today = new Date().toISOString().split('T')[0];
    const actingDoc = await M.ActingRole.findOne({
      holderTrackId: uTrack,
      role: 'classAdvisor',
      key: { $in: [clsTrack, clsId, clsName] },
      status: { $in: ['active', 'pending'] },
      from: { $lte: today },
      to: { $gte: today }
    }).lean();
    if (actingDoc) return true;
  } catch (e) {
    // Graceful fallback
  }

  return false;
}

module.exports = { checkAdvisorAccess };
