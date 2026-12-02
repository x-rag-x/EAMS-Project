const { isSudoAdmin } = require('./access');

function matchesUserDept(user, doc) {
  if (!user || !doc) return false;
  if (user.deptId && doc.deptId && String(user.deptId) === String(doc.deptId)) return true;
  const uCode = String(user.deptCode || '').trim().toUpperCase();
  const dCode = String(doc.deptCode || '').trim().toUpperCase();
  if (uCode && dCode && uCode === dCode) return true;
  const uName = String(user.department || user.deptName || '').trim().toLowerCase();
  const dName = String(doc.deptName || doc.department || '').trim().toLowerCase();
  if (uName && dName && uName === dName) return true;
  return false;
}

function isFacultyLeaveOwner(user, leaveReq) {
  if (!user || !leaveReq) return false;
  return Boolean(
    (leaveReq.teacherId && user._id && String(leaveReq.teacherId) === String(user._id)) ||
    (leaveReq.teacherTrackId && user.trackId && String(leaveReq.teacherTrackId) === String(user.trackId))
  );
}

function canHodActOnFacultyLeave(user, leaveReq) {
  if (!user || !leaveReq) return { allowed: false, error: 'Unauthorized' };
  if (isSudoAdmin(user) || user.role === 'sudo') return { allowed: true };
  if (!user.isHod && user.role !== 'hod') {
    return { allowed: false, error: 'HOD or Sudo Admin authorization required' };
  }
  if (isFacultyLeaveOwner(user, leaveReq)) {
    return { allowed: false, error: 'Access denied: HODs cannot review their own leave requests' };
  }
  if (!matchesUserDept(user, leaveReq)) {
    return { allowed: false, error: 'Access denied: You can only review leave requests in your department' };
  }
  return { allowed: true };
}

async function cancelLeaveOverridesAndActing(leaveReq, M) {
  if (!leaveReq || !M) return;
  const reqKey = leaveReq.requestId || String(leaveReq._id);
  const reqOrList = [{ requestId: reqKey }];
  if (leaveReq._id) reqOrList.push({ requestId: String(leaveReq._id) });

  if (M.Override && typeof M.Override.updateMany === 'function') {
    await M.Override.updateMany(
      { $or: reqOrList, status: { $ne: 'cancelled' } },
      { $set: { status: 'cancelled' } }
    ).catch(() => {});
  }
  if (Array.isArray(leaveReq.substitutions)) {
    for (const sub of leaveReq.substitutions) {
      if (sub && sub.status !== 'released') sub.status = 'released';
    }
  }
  if (M.ActingRole && typeof M.ActingRole.updateMany === 'function') {
    await M.ActingRole.updateMany(
      { sourceLeaveId: { $in: [reqKey, String(leaveReq._id)].filter(Boolean) } },
      { $set: { status: 'cancelled', active: false } }
    ).catch(() => {});
  }
}

module.exports = {
  matchesUserDept,
  isFacultyLeaveOwner,
  canHodActOnFacultyLeave,
  cancelLeaveOverridesAndActing
};
