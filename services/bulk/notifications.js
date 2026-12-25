/**
 * services/bulk/notifications.js
 * Asynchronous notification and email dispatchers for the Bulk Chat workflow.
 */

const mongoose = require('mongoose');
const M = require('../../models');
const { sendNotice, sendNotices } = require('../notify/legacy');
const audience = require('../notify/audience');
const { sendGenericMail } = require('../../utils/mailer');
const mailFormats = require('../mail/formats');
const { isSudoCaller } = require('./access');
const { resolveAccess } = require('../../utils/resolveAccess');
const { isSudoAdmin } = require('../../utils/access');

function idStr(u) {
  if (!u) return '';
  if (typeof u === 'string') return u;
  if (u._bsontype === 'ObjectID' || u._bsontype === 'ObjectId') return String(u);
  return String(u.userId || u.roleId || u._id || u.id || '');
}

function samePerson(a, b) {
  if (!a || !b) return false;
  const aId = idStr(a);
  const bId = idStr(b);
  if (aId && bId && aId === bId) return true;
  const aTrack = a.trackId ? String(a.trackId).trim().toLowerCase() : '';
  const bTrack = b.trackId ? String(b.trackId).trim().toLowerCase() : '';
  if (aTrack && bTrack && aTrack === bTrack) return true;
  const aEmail = a.email ? String(a.email).trim().toLowerCase() : '';
  const bEmail = b.email ? String(b.email).trim().toLowerCase() : '';
  if (aEmail && bEmail && aEmail.includes('@') && aEmail === bEmail) return true;
  return false;
}

function normalizeExclude(exclude) {
  return [].concat(exclude || []).filter(Boolean);
}

function isExcluded(person, excludeList) {
  return excludeList.some(ex => samePerson(person, ex));
}

function actorMeta(actor, fallbackRole = 'Staff') {
  if (!actor) return { from: 'Muster', fromRole: fallbackRole, actorObj: null };
  const sudo = isSudoCaller(actor);
  const from = actor.name || actor.fullName || actor.username || 'Muster';
  const fromRole = sudo ? 'Sudo' : fallbackRole;
  const id = idStr(actor);
  const actorObj = id ? { id, model: 'Teacher', name: from, roleKey: sudo ? 'sudo' : 'fac' } : null;
  return { from, fromRole, actorObj };
}

function batchSubject(batch) {
  if (!batch || !batch._id) return undefined;
  return { kind: 'bulk', id: String(batch._id), label: batch.title || batch.batchTrackId || 'Bulk import' };
}

function isDbConnected() {
  return Boolean(mongoose.connection && mongoose.connection.readyState === 1);
}

function sudoAudienceFrom(sudos) {
  return (sudos || [])
    .filter(s => s && s._id)
    .map(s => (s._fromModel === 'User'
      ? audience.userRef(s._id, 'sudo_admin')
      : audience.user(s._id, 'sudo_admin')));
}

async function getSudoRecipients({ exclude } = {}) {
  try {
    const excludeList = normalizeExclude(exclude);
    const list = [];
    if (M.Teacher && typeof M.Teacher.find === 'function' && (isDbConnected() || M.Teacher.find !== mongoose.Model.find)) {
      const teachers = await M.Teacher.find({
        $or: [
          { 'pageRights.accessRole': 'sudoAdmin' },
          { 'pageRights.grants.accessRole': 'sudoAdmin' },
          { 'specials.option': { $in: ['isAdmin', 'isSudoAdmin'] } },
          { username: 'admin' }
        ]
      }).select('email fullName username trackId specials pageRights role accessVersion active _id').lean();

      for (const t of teachers || []) {
        if (!t || t.active === false) continue;
        const access = resolveAccess('teacher', t);
        const isSudo = Boolean(access.isSudoAdmin)
          || isSudoAdmin(Object.assign({}, t, { role: 'teacher' }))
          || (t.username === 'admin' && !['subAdmin', 'superAdmin'].includes(access.tier));
        if (isSudo) list.push(t);
      }
    }

    if (M.User && typeof M.User.find === 'function' && (isDbConnected() || M.User.find !== mongoose.Model.find)) {
      const users = await M.User.find({
        $or: [
          { role: 'sudo' },
          { role: 'admin', adminFlag: { $ne: 'subadmin' } }
        ]
      }).select('email fullName username trackId status _id').lean();
      for (const u of users || []) {
        if (u && !['inactive', 'restricted', 'suspended'].includes(u.status)) {
          list.push(Object.assign({}, u, { _fromModel: 'User' }));
        }
      }

      const trackIds = list.map(u => u.trackId).filter(Boolean);
      if (trackIds.length) {
        const blocked = await M.User.find({
          trackId: { $in: trackIds },
          status: { $in: ['inactive', 'restricted', 'suspended'] }
        }).select('trackId').lean();
        if (blocked && blocked.length) {
          const off = new Set(blocked.map(b => b.trackId));
          for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].trackId && off.has(list[i].trackId)) list.splice(i, 1);
          }
        }
      }
    }

    const seen = new Set();
    const result = [];
    for (const u of list) {
      if (isExcluded(u, excludeList)) continue;
      const key = u.trackId ? `track:${String(u.trackId).toLowerCase()}` : String(u._id || u.email || u.username);
      if (!seen.has(key)) {
        seen.add(key);
        result.push(u);
      }
    }
    return result;
  } catch (err) {
    console.warn('[BulkNotifications] Failed to query sudo recipients:', err.message);
    return [];
  }
}

async function notifySudoOnForward(batch, uploader) {
  try {
    if (!batch || batch.flow === 'direct' || isSudoCaller(uploader)) return;
    const sudos = await getSudoRecipients({ exclude: uploader });
    if (isDbConnected() && sudos.length === 0) return;

    const { from, fromRole, actorObj } = actorMeta(uploader, 'Staff');
    const title = `[Muster Bulk] Initial Approval Required for ${batch.title || batch.type}`;
    const msg = `User ${from} has staged ${batch.eligibleCount || 0} ${batch.type} records and submitted for Sudo Admin approval.`;

    // In-app notification for Sudo Admins (excluding the actor)
    if (M.Notification && typeof M.Notification.create === 'function') {
      try {
        await sendNotice('bulk.update', {
          type: 'info',
          from,
          fromRole,
          toTeacherId: null,
          toTeacherTrackId: '',
          toStudentId: null,
          toStudentTrackId: '',
          message: `${title}: ${msg}`,
          priority: 'High',
          status: 'Delivered',
          read: false,
          time: new Date()
        }, { to: sudoAudienceFrom(sudos), actor: actorObj, subject: batchSubject(batch) });
      } catch (notifErr) {
        console.warn('[BulkNotifications] Failed to create in-app notification on forward:', notifErr.message);
      }
    }

    // Email dispatch to Sudo Admins (excluding the actor)
    const emailRecipients = sudos.filter(s => s.email && s.email.includes('@'));
    for (const sudo of emailRecipients) {
      sendGenericMail({
        to: sudo.email,
        ...mailFormats.bulkUpdate({ subject: title, message: msg })
      }).catch(err => console.warn(`[BulkNotifications] Email to ${sudo.email} failed:`, err.message));
    }
  } catch (err) {
    console.warn('[BulkNotifications] Error in notifySudoOnForward:', err.message);
  }
}

async function notifySudoOnSubmitFinal(batch, uploader) {
  try {
    if (!batch || (batch.flow === 'direct' && isSudoCaller(uploader))) return;
    const sudos = await getSudoRecipients({ exclude: uploader });
    if (isDbConnected() && sudos.length === 0) return;

    const { from, fromRole, actorObj } = actorMeta(uploader, 'Staff');
    const title = `[Muster Bulk] Final Commitment Approval Needed for ${batch.title || batch.type}`;
    const msg = `Verification is complete for ${batch.eligibleCount || 0} ${batch.type} records. Ready for database commitment.`;

    // In-app notification for Sudo Admins (excluding the actor)
    if (M.Notification && typeof M.Notification.create === 'function') {
      try {
        await sendNotice('bulk.update', {
          type: 'info',
          from,
          fromRole,
          toTeacherId: null,
          toTeacherTrackId: '',
          toStudentId: null,
          toStudentTrackId: '',
          message: `${title}: ${msg}`,
          priority: 'High',
          status: 'Delivered',
          read: false,
          time: new Date()
        }, { to: sudoAudienceFrom(sudos), actor: actorObj, subject: batchSubject(batch) });
      } catch (notifErr) {
        console.warn('[BulkNotifications] Failed to create in-app notification on submit final:', notifErr.message);
      }
    }

    // Email dispatch to Sudo Admins (excluding the actor)
    const emailRecipients = sudos.filter(s => s.email && s.email.includes('@'));
    for (const sudo of emailRecipients) {
      sendGenericMail({
        to: sudo.email,
        ...mailFormats.bulkUpdate({ subject: title, message: msg })
      }).catch(err => console.warn(`[BulkNotifications] Email to ${sudo.email} failed:`, err.message));
    }
  } catch (err) {
    console.warn('[BulkNotifications] Error in notifySudoOnSubmitFinal:', err.message);
  }
}

async function notifyUploaderOnDecision(batch, decision, reason, sudoUser) {
  try {
    if (!batch || !batch.uploadedBy) return;
    // Never notify the actor about their own action (e.g. a Sudo Admin finalizing their own import).
    if (samePerson(sudoUser, batch.uploadedBy)) return;

    // F-29 Fix: batch.uploadedBy is an object { userId, trackId, name, role... }, not an ObjectId!
    const uploaderId = batch.uploadedBy.userId || (typeof batch.uploadedBy === 'string' || batch.uploadedBy._bsontype === 'ObjectID' ? batch.uploadedBy : null);
    let uploader = null;

    if (uploaderId) {
      try {
        if (M.Teacher && typeof M.Teacher.findById === 'function') {
          uploader = await M.Teacher.findById(uploaderId).select('email fullName username trackId').lean();
        }
        if (!uploader && M.User && typeof M.User.findById === 'function') {
          uploader = await M.User.findById(uploaderId).select('email fullName username trackId').lean();
        }
      } catch {}
    }

    if (!uploader && batch.uploadedBy.trackId) {
      try {
        if (M.Teacher && typeof M.Teacher.findOne === 'function') {
          uploader = await M.Teacher.findOne({ trackId: batch.uploadedBy.trackId }).select('email fullName username trackId').lean();
        }
        if (!uploader && M.User && typeof M.User.findOne === 'function') {
          uploader = await M.User.findOne({ trackId: batch.uploadedBy.trackId }).select('email fullName username trackId').lean();
        }
      } catch {}
    }

    if (uploader && samePerson(sudoUser, uploader)) return;

    const uploaderName = uploader?.fullName || batch.uploadedBy.name || uploader?.username || 'Uploader';
    const uploaderTrackId = uploader?.trackId || batch.uploadedBy.trackId || '';
    const uploaderEmail = uploader?.email || (batch.uploadedBy.email && batch.uploadedBy.email.includes('@') ? batch.uploadedBy.email : null);
    const uploaderTargetId = uploader?._id || (batch.uploadedBy.userId ? batch.uploadedBy.userId : null);

    const isDirect = batch.flow === 'direct';
    const label = batch.title || batch.type;
    const title = isDirect
      ? `[Muster Bulk] Your import ${label} was ${decision}`
      : `[Muster Bulk] Your Import Request for ${label} was ${decision}`;
    const actorName = sudoUser?.name || 'Sudo Admin';
    const msg = `Sudo Administrator ${actorName} has marked your batch as ${decision}. ${reason ? `Reason: ${reason}` : ''}`.trim();
    const { actorObj } = actorMeta(sudoUser, 'Sudo');

    // In-app notification for the uploader
    if (M.Notification && typeof M.Notification.create === 'function') {
      try {
        await sendNotice('bulk.update', {
          type: 'info',
          from: actorName,
          fromRole: 'Sudo',
          toTeacherId: uploaderTargetId || null,
          toTeacherTrackId: uploaderTrackId,
          toTeacherName: uploaderName,
          toStudentId: null,
          toStudentTrackId: '',
          message: `${title}: ${msg}`,
          priority: 'High',
          status: 'Delivered',
          read: false,
          time: new Date()
        }, {
          reason: isDirect ? 'chosen' : 'own_request',
          actor: actorObj,
          subject: batchSubject(batch)
        });
      } catch (notifErr) {
        console.warn('[BulkNotifications] Failed to create in-app notification for uploader:', notifErr.message);
      }
    }

    // Email dispatch to the uploader
    if (uploaderEmail && uploaderEmail.includes('@')) {
      sendGenericMail({
        to: uploaderEmail,
        ...mailFormats.bulkUpdate({ subject: title, message: msg })
      }).catch(err => console.warn(`[BulkNotifications] Email to uploader (${uploaderEmail}) failed:`, err.message));
    }
  } catch (err) {
    console.warn('[BulkNotifications] Error in notifyUploaderOnDecision:', err.message);
  }
}

/**
 * In-app notification (and email when mail is on) to staff by Teacher id.
 * Used for chat messages, shares, window changes, and Sudo alerts. Never throws.
 * @param {Array<string|ObjectId>} teacherIds
 * @param {{message:string, from?:string, fromRole?:string, actor?:object, subject?:string, batch?:object, reason?:string, priority?:string, email?:boolean, excludeUserIds?:Array}} opts
 */
async function notifyTeachers(teacherIds, {
  message,
  from = 'Muster',
  fromRole = 'Staff',
  actor = null,
  subject = '',
  batch = null,
  reason = 'chosen',
  priority = 'Normal',
  email = true,
  excludeUserIds = []
} = {}) {
  try {
    const excludeList = normalizeExclude([actor, ...(excludeUserIds || [])]);
    const excludeIds = new Set(excludeList.map(idStr).filter(Boolean));
    const ids = Array.from(new Set((teacherIds || []).filter(Boolean).map(String)))
      .filter(id => !excludeIds.has(id));
    if (!ids.length || !message) return;

    const teachers = await M.Teacher.find({ _id: { $in: ids } }).select('email fullName name trackId').lean();
    const targets = (teachers || []).filter(t => t && !isExcluded(t, excludeList));
    if (!targets.length) return;

    const { from: actorFrom, fromRole: resolvedRole, actorObj } = actor
      ? actorMeta(actor, fromRole)
      : { from, fromRole, actorObj: null };
    const finalFrom = from && from !== 'Muster' ? from : actorFrom;
    const text = String(message).slice(0, 900);
    const subj = batchSubject(batch);
    const now = new Date();

    const docs = targets.map(t => ({
      type: 'info',
      from: finalFrom,
      fromRole: resolvedRole,
      toTeacherId: t._id,
      toTeacherTrackId: t.trackId || '',
      toTeacherName: t.fullName || t.name || '',
      toStudentId: null,
      toStudentTrackId: '',
      message: text,
      priority,
      status: 'Delivered',
      read: false,
      time: now
    }));

    if (M.Notification && typeof M.Notification.create === 'function') {
      const noticeOpts = { reason, actor: actorObj, subject: subj };
      if (docs.length === 1) {
        await sendNotice('bulk.update', docs[0], noticeOpts)
          .catch(e => console.warn('[BulkNotifications] in-app notice failed:', e.message));
      } else if (typeof M.Notification.insertMany === 'function') {
        await sendNotices('bulk.update', docs, Object.assign({ detail: true }, noticeOpts))
          .catch(e => console.warn('[BulkNotifications] in-app batch notice failed:', e.message));
      } else {
        await Promise.all(docs.map(d =>
          sendNotice('bulk.update', d, noticeOpts)
            .catch(e => console.warn('[BulkNotifications] in-app notice failed:', e.message))
        ));
      }
    }

    let mailOn = false;
    if (email) {
      try { mailOn = await require('./mail').isMailEnabled(); } catch { mailOn = false; }
    }
    if (mailOn) {
      const mailSubject = subject || `[Muster] ${String(message).slice(0, 80)}`;
      for (const t of targets) {
        if (t.email && t.email.includes('@')) {
          sendGenericMail({ to: t.email, ...mailFormats.bulkUpdate({ subject: mailSubject, message }) })
            .catch(e => console.warn('[BulkNotifications] email failed:', e.message));
        }
      }
    }
  } catch (err) {
    console.warn('[BulkNotifications] notifyTeachers error:', err.message);
  }
}

/** In-app notice to every true Sudo Admin (excluding the actor). */
async function notifySudos(message, from = 'Muster', opts = {}) {
  try {
    const exclude = normalizeExclude([opts.actor, ...(opts.excludeUserIds || [])]);
    const sudos = await getSudoRecipients({ exclude });
    const ids = sudos.map(s => s._id).filter(Boolean);
    if (!ids.length) return;
    await notifyTeachers(ids, {
      message,
      from,
      fromRole: opts.actor && isSudoCaller(opts.actor) ? 'Sudo' : (opts.fromRole || 'Staff'),
      actor: opts.actor || null,
      batch: opts.batch || null,
      reason: 'sudo_admin',
      priority: opts.priority || 'Normal',
      email: false,
      excludeUserIds: opts.excludeUserIds
    });
  } catch (err) {
    console.warn('[BulkNotifications] notifySudos error:', err.message);
  }
}

module.exports = {
  getSudoRecipients,
  notifyTeachers,
  notifySudos,
  notifySudoOnForward,
  notifySudoOnSubmitFinal,
  notifyUploaderOnDecision,
  samePerson
};
