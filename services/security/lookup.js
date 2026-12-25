'use strict';

/**
 * The sign-in security tab (v3.11 plan 4). list() sends only what a row shows; detail() opens one event and
 * answers "who was that": who else uses this device, this address and the name that was typed.
 */
const M = require('../../models');

const PAGE = 50;
const DAY = 24 * 60 * 60 * 1000;
const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const deviceLabel = d => (d && (d.name || [d.browser, d.os].filter(Boolean).join(' on '))) || 'Unknown device';
const placeLabel = l => (l && (l.address || (Number.isFinite(l.latitude) ? `${l.latitude.toFixed(4)}, ${l.longitude.toFixed(4)}` : ''))) || '';

const row = e => ({
  id: String(e._id), kind: e.kind, at: e.at, trackId: e.trackId, username: e.username, name: e.name, role: e.role, reason: e.reason, ip: e.ip,
  device: deviceLabel(e.device), location: placeLabel(e.location), newDevice: Boolean(e.newDevice), reported: Boolean(e.reportedAt),
  ticketNo: (e.report && e.report.ticketNo) || ''
});

function filterOf({ kind, role, from, to, q, only, trackId }) {
  const filter = {};
  if (kind) filter.kind = kind;
  if (role) filter.role = role;
  if (trackId) filter.trackId = trackId;
  if (only === 'reported') filter.reportedAt = { $ne: null };
  if (only === 'new_device') filter.newDevice = true;
  const at = {};
  if (from) at.$gte = new Date(`${from}T00:00:00+05:30`);
  if (to) at.$lte = new Date(`${to}T23:59:59.999+05:30`);
  if (Object.keys(at).length) filter.at = at;
  if (q) {
    const like = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ username: like }, { name: like }, { trackId: q.toUpperCase() }, { ip: q }, { 'device.name': like }, { 'device.installId': q }, { 'location.address': like }];
  }
  return filter;
}

async function list(query) {
  const filter = filterOf(query);
  if (query.before) filter.at = { ...(filter.at || {}), $lt: new Date(query.before) };
  const rows = await M.SecurityEvent.find(filter).sort({ at: -1 }).limit(PAGE + 1)
    .select('kind at trackId username name role reason ip device.name device.browser device.os location newDevice reportedAt report.ticketNo')
    .maxTimeMS(8000).lean();
  const more = rows.length > PAGE;
  const shown = rows.slice(0, PAGE);
  return { rows: shown.map(row), next: more ? shown[shown.length - 1].at : null };
}

async function counts() {
  const since = new Date(Date.now() - DAY);
  const one = f => M.SecurityEvent.countDocuments({ at: { $gte: since }, ...f });
  const [signIns, failed, blocked, reported] = await Promise.all([
    one({ kind: 'login' }), one({ kind: 'login_failed' }), one({ kind: 'login_blocked' }), one({ kind: 'unknown_reported' })
  ]);
  return { signIns, failed, blocked, reported };
}

/** Accounts seen with the same device or address, with how often and when last. */
async function othersWith(field, value, since) {
  if (!value) return [];
  const rows = await M.SecurityEvent.aggregate([
    { $match: { [field]: value, trackId: { $nin: ['', null] }, kind: { $in: ['login', 'login_failed', 'login_blocked'] }, ...(since ? { at: { $gte: since } } : {}) } },
    { $sort: { at: -1 } }, { $limit: 5000 },
    { $group: { _id: '$trackId', username: { $first: '$username' }, name: { $first: '$name' }, role: { $first: '$role' }, last: { $first: '$at' }, first: { $last: '$at' }, times: { $sum: 1 } } },
    { $sort: { last: -1 } }, { $limit: 25 }
  ]);
  return rows.map(r => ({ trackId: r._id, username: r.username, name: r.name, role: r.role, first: r.first, last: r.last, times: r.times }));
}

async function registeredTo(event) {
  const ids = [event.device && event.device.installId, event.device && event.device.id].filter(Boolean);
  if (!ids.length) return [];
  const [boards, bindings, phones] = await Promise.all([
    M.SmartBoard.find({ deviceId: { $in: ids } }).select('boardName deviceId').limit(5).lean(),
    M.DeviceBinding.find({ deviceId: { $in: ids } }).select('studentTrackId active').limit(10).lean(),
    M.StudentDevice.find({ installId: { $in: ids } }).select('studentTrackId status').limit(10).lean()
  ]);
  const owners = [...bindings, ...phones].map(b => b.studentTrackId);
  const students = owners.length
    ? await M.Student.find({ trackId: { $in: owners } }).select('trackId fullName registerNo').lean() : [];
  const nameOf = new Map(students.map(s => [s.trackId, s.registerNo ? `${s.fullName} (${s.registerNo})` : s.fullName]));
  const nameFor = trackId => nameOf.get(trackId) || trackId;
  return [
    ...boards.map(b => ({ type: 'Smart board', name: b.boardName || b.deviceId })),
    ...phones.map(p => ({ type: p.status === 'TRUSTED' ? 'Registered attendance device of' : `Attendance device (${String(p.status).toLowerCase()}) of`, name: nameFor(p.studentTrackId) })),
    ...bindings.map(b => ({ type: b.active ? 'Hostel device of' : 'Old hostel device of', name: nameFor(b.studentTrackId) }))
  ];
}

async function accountOf(event) {
  const user = await M.User.findOne(event.trackId ? { trackId: event.trackId } : { username: event.username })
    .select('trackId username role status lockedUntil').lean();
  if (!user) return null;
  const student = user.role === 'student';
  const person = await (student ? M.Student : M.Teacher).findOne({ trackId: user.trackId })
    .select(student ? 'fullName registerNo className department mustChangePassword' : 'fullName employeeNo department designation mustChangePassword').lean();
  return {
    trackId: user.trackId, username: user.username, role: user.role, status: user.status, lockedUntil: user.lockedUntil || null,
    name: (person && person.fullName) || '', number: person ? person.registerNo || person.employeeNo || '' : '',
    group: person ? person.className || person.department || '' : '', mustChangePassword: Boolean(person && person.mustChangePassword)
  };
}

/** One plain sentence on how likely it is that this was the owner. */
function verdictOf(event, { knownDevice, knownIp, deviceOthers }) {
  if (!event.trackId) return { tone: 'warn', text: 'Nobody has this username. Someone typed a name that does not exist.' };
  const others = deviceOthers.filter(o => o.trackId !== event.trackId);
  if (knownDevice && !others.length) return { tone: 'good', text: 'The account owner has used this device before, and nobody else has.' };
  if (others.length) return { tone: 'bad', text: `This device is also used by ${others.slice(0, 3).map(o => o.name || o.username).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}.` };
  if (knownIp) return { tone: 'warn', text: 'New device, but the owner has signed in from this address before.' };
  return { tone: 'warn', text: 'The owner had not used this device or this address before.' };
}

async function detail(id) {
  const picked = await M.SecurityEvent.findById(id).lean();
  if (!picked) return null;
  // A report points at the sign-in it is about; that sign-in is what has to be explained.
  const subject = picked.report && picked.report.of ? await M.SecurityEvent.findById(picked.report.of).lean() : null;
  const event = subject || picked;
  const install = event.device && event.device.installId;
  const before = { trackId: event.trackId, kind: 'login', at: { $lt: event.at } };
  const at = new Date(event.at).getTime();

  const [account, deviceOthers, ipOthers, registered, knownDevice, knownIp, around, report] = await Promise.all([
    accountOf(event),
    othersWith('device.installId', install),
    othersWith('ip', event.ip, new Date(at - 30 * DAY)),
    registeredTo(event),
    event.trackId && install ? M.SecurityEvent.exists({ ...before, 'device.installId': install }) : null,
    event.trackId && event.ip ? M.SecurityEvent.exists({ ...before, ip: event.ip }) : null,
    event.trackId || event.username
      ? M.SecurityEvent.find({ ...(event.trackId ? { trackId: event.trackId } : { username: event.username }), at: { $gte: new Date(at - DAY), $lte: new Date(at + DAY) } })
        .sort({ at: -1 }).limit(40).select('kind at reason ip device.name device.browser device.os reportedAt').lean()
      : [],
    M.SecurityEvent.findOne({ kind: 'unknown_reported', 'report.of': event._id }).select('at report').lean()
  ]);

  return {
    event: {
      ...row(event), sessionId: event.sessionId, userAgent: event.userAgent, reportedAt: event.reportedAt,
      deviceInfo: event.device || {}, accuracy: event.location && event.location.accuracy
    },
    account,
    verdict: verdictOf(event, { knownDevice, knownIp, deviceOthers }),
    sameDevice: deviceOthers.filter(o => o.trackId !== event.trackId),
    sameIp: ipOthers.filter(o => o.trackId !== event.trackId),
    registered,
    around: around.map(row),
    report: report ? { at: report.at, ticketNo: report.report.ticketNo } : null
  };
}

module.exports = { list, counts, detail };
