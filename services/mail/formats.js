'use strict';

/**
 * Every email Muster sends, one function each, returning { subject, text, html }.
 * `SAMPLES` at the bottom lists them with made-up values for scripts/render-mail-formats.js and the tests.
 */
const { compose } = require('./layout');
const { siteUrl } = require('../../utils/siteUrl');

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const noPrefix = s => String(s || '').replace(/^\s*(\[[^\]]*\]\s*)+/, '');
const isTimetable = s => /timetable|workload|hall-allocation|autogen/i.test(String(s || ''));

/** Full address for a path inside the app; an address that is already full is kept. */
function link(path = '/') {
  if (/^https?:\/\//i.test(path)) return path;
  return siteUrl() + (path.startsWith('/') ? path : `/${path}`);
}

// ── Accounts and security ──
const welcome = ({ fullName, username, password, email, role, institution, url }) => compose({
  subject: `Welcome to Muster: your ${role === 'teacher' ? 'faculty' : 'student'} account`, title: 'Your account is ready', institution, greeting: fullName,
  lead: `You are registered on Muster as a ${role === 'teacher' ? 'faculty member' : 'student'}. Sign in with these details to see your timetable and attendance.`,
  rows: [['Username', username], ['Temporary password', password], ['Email', email]],
  button: { label: 'Sign in to Muster', url: link(url || '/signin') },
  note: { tone: 'warn', text: 'You choose your own password at the first sign-in. Never share it with anyone.' }
});

const signInDetails = ({ fullName, username, password }) => compose({
  subject: 'Your Muster sign-in', title: 'Your new sign-in details', greeting: fullName, lead: 'Your password was reset by the office. Use this one-time password to sign in.',
  rows: [['Username', username], ['One-time password', password]], button: { label: 'Sign in to Muster', url: link('/signin') },
  note: { tone: 'warn', text: 'You will be asked to choose your own password when you sign in.' }
});

const passwordCode = ({ name, code, minutes = 10, institution }) => compose({
  subject: 'Your Muster password code', title: 'Your password code', institution, greeting: name, lead: 'Enter this code on the sign-in page to choose a new password.', code,
  note: { tone: 'warn', text: `The code works once and only for ${minutes} minutes. If you did not ask for it, ignore this email. Your password stays the same. Never share the code with anyone.` }
});

const passwordChanged = ({ name, username, when, ip, institution }) => compose({
  subject: `${institution || 'Muster'}: your password was changed`, title: 'Your password was changed', institution, greeting: name,
  lead: 'The password of your Muster account was changed. Sign in with the new one from now on.', rows: [['Username', username], ['When', when], ['IP address', ip]],
  note: { tone: 'bad', text: 'Not you? Use “Forgot password?” on the sign-in page now, and tell your administrator.' }
});

const confirmCode = ({ code, minutes = 5 }) => compose({
  subject: 'Your Muster confirmation code', title: 'Your confirmation code', lead: 'Enter this code in Muster to go on.', code,
  note: { tone: 'warn', text: `It works for ${minutes} minutes, once. If you did not ask for it, change your password.` }
});

const sudoSignIn = ({ name, username, when, place, device, ip }) => compose({
  subject: `Sudo Admin sign-in: @${oneName(username)}`, title: 'A Sudo Admin signed in', lead: 'This is sent each time a Sudo Admin account is used.',
  rows: [['Name', name], ['Username', username], ['When', when], ['Location', place], ['Device', device], ['IP address', ip]],
  button: { label: 'Open sign-in security', url: link('/logs/security') }, note: { tone: 'bad', text: 'Not you? Sign in, change the password and log out on all devices.' }
});
const oneName = v => String(v || '').replace(/[\r\n]+/g, ' ');

// ── Attendance, grievances, notices ──
const attendanceWarning = ({ name, percent, attended, held, needed, classes, note, from }) => compose({
  subject: `Muster attendance shortage warning (${percent}%)`, title: `Your attendance is ${percent}%`, greeting: name || 'Student',
  lead: [`You need at least ${needed}% to stay eligible.`, classes > 0 ? `Attend the next ${plural(classes, 'class', 'classes')} without a miss to get there.` : ''],
  rows: [['Classes attended', `${attended} of ${held}`], ['Needed', `${needed}%`], ['Note', note], ['From', from]],
  button: { label: 'See my attendance', url: link('/student/attendance') }
});

const grievanceResolved = ({ name, ticketNo }) => compose({
  subject: `Your grievance ${oneName(ticketNo)} was resolved`, title: 'Your grievance was resolved', greeting: name,
  lead: `${ticketNo || 'Your grievance'} was marked resolved. Open it to read what was done, then confirm it or reopen it.`, button: { label: 'Open my grievances', url: link('/teacher/grievance') }
});

/** Notices never carry their text by email, only the title. */
const notice = ({ title, category }) => compose({
  brand: category === 'tt' ? 'weft' : 'muster', subject: `Muster: ${title}`, title, lead: 'Open Muster to read it.', button: { label: 'Open notifications', url: link('/home') },
  footer: 'You get this because email is on for this kind of notice. Change it in Muster under Notifications. Please do not reply to this email.'
});

const digest = ({ titles, unread, needsYou }) => {
  const more = unread - titles.length;
  return compose({
    subject: `Muster: ${unread} new notice${unread === 1 ? '' : 's'} today`, title: `${plural(unread, 'new notice')} today`,
    items: [...titles.map(title => ({ title })), ...(more > 0 ? [{ title: `and ${more} more` }] : [])],
    note: needsYou ? { tone: 'warn', text: `${needsYou} ${needsYou === 1 ? 'is' : 'are'} waiting for your answer.` } : null, button: { label: 'Read them in Muster', url: link('/home') },
    footer: 'You get this once a day because the daily summary is on. Change it in Muster under Notifications. Please do not reply to this email.'
  });
};

// ── Office work ──
const bulkUpdate = ({ subject, message }) => compose({
  subject, title: noPrefix(subject), lead: String(message || '').split(/\n+/), button: { label: 'Open bulk imports', url: link('/bulk') }
});

const restoreReport = ({ runId, by, status, backupId, snapshotId, totals = {}, collections = [] }) => compose({
  subject: `Muster restore ${status === 'done' ? 'finished' : 'failed'}: ${runId}`, title: status === 'done' ? 'The restore is finished' : 'The restore failed', lead: `Restore ${runId} was started by ${by}.`,
  rows: [['Result', status], ['Backup', backupId || 'Uploaded file'], ['Safety snapshot', snapshotId], ['Records back', totals.back || 0], ['Changed', totals.changed || 0], ['Removed', totals.removed || 0], ['Skipped', totals.skipped || 0]].map(([k, v]) => [k, String(v ?? '')]),
  items: collections.map(c => ({ title: `${c.label} (${c.strategy})`, body: `${c.back} back, ${c.changed} changed, ${c.removed} removed, ${c.skipped} skipped${c.error ? `. ${c.error}` : ''}` })),
  note: status === 'done' ? { tone: 'good', text: 'You can undo it for 24 hours from Bulk imports, Restore from backup.' } : { tone: 'bad', text: 'Open the restore page to see what stopped it.' }
});

const vaultWeekly = ({ people, counts }) => compose({
  subject: 'Muster vault: weekly activity', title: 'Vault activity, last 7 days', lead: `${plural(people, 'person', 'people')} used the vault.`,
  rows: Object.entries(counts).map(([k, v]) => [k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' '), String(v)]), note: { tone: 'good', text: 'Details are in the vault’s access log.' }
});

const exportReady = ({ trackId, report, format, date }) => compose({
  brand: isTimetable(report) ? 'weft' : 'muster', subject: `Muster export ready (${trackId}): ${report}`, title: 'Your export is attached', lead: 'The file you asked for is attached to this email.',
  rows: [['Report', report], ['Format', String(format || '').toUpperCase()], ['Track ID', trackId], ['Date', date]], note: { tone: 'warn', text: 'The file can hold personal details. Do not forward it.' }
});

const exportPassword = ({ type, rows, by, trackId, password }) => compose({
  subject: `Muster protected export password (${trackId})`, title: 'Password for a protected export', lead: `${by} was allowed to export protected system data. The file opens only with this password.`,
  rows: [['Data', type], ['Rows', String(rows || 0)], ['Track ID', trackId], ['Password', password]], note: { tone: 'bad', text: 'Keep this password away from the file itself. If you did not expect this export, check the logs now.' }
});

// ── Timetable (Weft) ──
const workspaceShared = ({ name, by, workspace, level, until, url }) => compose({
  brand: 'weft', subject: `Timetable shared with you: ${workspace}`, title: `${by} shared a timetable with you`, greeting: name,
  rows: [['Workspace', workspace], ['You can', level], ['Until', until]], button: { label: 'Open the timetable', url: link(url || '/timetable/hub') }
});

const workspaceSharedDept = ({ workspace, department, level, until }) => compose({
  brand: 'weft', subject: `Timetable shared with ${department}: ${workspace}`, title: 'A timetable was shared with your department',
  rows: [['Workspace', workspace], ['Department', department], ['You can', level], ['Until', until]], button: { label: 'Open the timetable', url: link('/timetable/hub') }
});

const accessApproved = ({ name, workspace, level, until }) => compose({
  brand: 'weft', subject: `Timetable access approved: ${workspace}`, title: 'Your access was approved', greeting: name,
  rows: [['Workspace', workspace], ['You can', level], ['Until', until]], button: { label: 'Open the timetable', url: link('/timetable/hub') }
});

const serviceShare = ({ name, department, workspace }) => compose({
  brand: 'weft', subject: `Timetable shared with you: ${workspace}`, title: 'Your department’s subjects are in a timetable', greeting: name,
  lead: `Subjects of ${department} were placed in “${workspace}”. You can now edit the periods of your department’s subjects there.`, button: { label: 'Open the timetable', url: link('/timetable/hub') }
});

const autogenFinished = ({ name, trackId, status, headline, classes, url }) => compose({
  brand: 'weft', subject: `Weft AutoGen ${status}: ${String(trackId).slice(0, 32)}`, title: status === 'failed' ? 'AutoGen could not finish' : 'AutoGen is done', greeting: name, lead: headline,
  rows: [['Run', trackId], ['Result', status]], items: classes.map(c => ({ title: c, body: '2 options to choose from' })), button: { label: 'Review the options', url: link(url) },
  note: status === 'failed' ? { tone: 'bad', text: 'Nothing was changed in your timetable.' } : null
});

const goLiveFinished = ({ message, windowId, finished, closes, tz, classes }) => compose({
  brand: 'weft', subject: `[URGENT] Check the new timetable: ${windowId}`, title: 'The new timetable is live. Please check it.', lead: message,
  rows: [['Maintenance window', windowId], ['Finished', `${finished} (${tz})`], ['Window closes', `${closes} (${tz})`], ['Classes', classes]], button: { label: 'Check the timetable', url: link('/timetable/hub') },
  note: { tone: 'bad', text: 'Sign in now and look at it before the window closes.' }
});

const goLiveFailed = ({ commitId, windowId, error, until }) => compose({
  brand: 'weft', subject: `[URGENT] Timetable go-live failed (${commitId})`, title: 'The timetable could not go live', lead: 'The checks failed, so the app is still in maintenance.',
  rows: [['Commit', commitId], ['Maintenance window', windowId], ['Error', error], ['Direct editing is open until', until]], button: { label: 'Open the timetable', url: link('/timetable/hub') }
});

/** Anything sent as plain text without a format of its own. */
const plain = ({ subject, text }) => compose({ subject, title: noPrefix(subject) || 'Message from Muster', lead: String(text || '').split(/\n+/) });

const SAMPLES = [
  ['muster-welcome', welcome, { fullName: 'Kavitha Raman', username: 'kavitha.r', password: 'Temp#4821', email: 'kavitha@college.test', role: 'teacher', institution: 'Sample Institute of Technology' }],
  ['muster-sign-in-details', signInDetails, { fullName: 'Arun Prakash', username: '25cse014', password: 'Mint-4821-Lake' }],
  ['muster-password-code', passwordCode, { name: 'Kavitha Raman', code: '482163' }],
  ['muster-password-changed', passwordChanged, { name: 'Kavitha Raman', username: 'kavitha.r', when: '24 Dec 2026, 10:42 am', ip: '10.0.4.18', institution: 'Sample Institute of Technology' }],
  ['muster-confirmation-code', confirmCode, { code: '730914' }],
  ['muster-sudo-sign-in', sudoSignIn, { name: 'Office Sudo', username: 'sudo.office', when: '24 Dec 2026, 9:05 am', place: 'Main campus', device: 'Chrome on Windows', ip: '10.0.4.18' }],
  ['muster-attendance-warning', attendanceWarning, { name: 'Arun Prakash', percent: 68.4, attended: 78, held: 114, needed: 75, classes: 30, note: 'Meet me on Monday.', from: 'Dr. Meena Selvan' }],
  ['muster-grievance-resolved', grievanceResolved, { name: 'Kavitha Raman', ticketNo: 'GRV-26-000042' }],
  ['muster-notice', notice, { title: 'Leave request approved', category: 'leave' }],
  ['muster-daily-summary', digest, { titles: ['Leave request approved', 'Substitution asked for period 3', 'OD list is ready'], unread: 5, needsYou: 1 }],
  ['muster-bulk-import', bulkUpdate, { subject: '[Muster Bulk] Approval needed: II CSE students', message: 'Dr. Meena Selvan sent 62 student records for your approval.' }],
  ['muster-restore-report', restoreReport, { runId: 'RST-202612201030-0007', by: 'Office Sudo', status: 'done', backupId: 'EAMS_BK_2026-12-20T00-00-00-000Z', snapshotId: 'SNAP-20261220103000-0031', totals: { back: 120, changed: 14, removed: 0, skipped: 3 }, collections: [{ label: 'Students', strategy: 'merge', back: 120, changed: 14, removed: 0, skipped: 3 }] }],
  ['muster-vault-weekly', vaultWeekly, { people: 3, counts: { view: 14, download: 2, restore_request: 1 } }],
  ['muster-export-ready', exportReady, { trackId: 'EXP-26-000314', report: 'Attendance register', format: 'xlsx', date: '2026-12-24' }],
  ['muster-export-password', exportPassword, { type: 'logs', rows: 4210, by: 'Office Sudo', trackId: 'EXP-26-000315', password: 'sample-password-only' }],
  ['muster-plain-message', plain, { subject: '[Muster] A short message', text: 'This is how a message without its own format looks.' }],
  ['weft-shared-with-you', workspaceShared, { name: 'Ravi Kumar', by: 'Dr. Meena Selvan', workspace: 'CSE Even Semester 2027', level: 'edit', until: '2027-01-15' }],
  ['weft-shared-with-department', workspaceSharedDept, { workspace: 'CSE Even Semester 2027', department: 'Mathematics', level: 'comment', until: '2027-01-15' }],
  ['weft-access-approved', accessApproved, { name: 'Ravi Kumar', workspace: 'CSE Even Semester 2027', level: 'edit', until: '2027-01-15' }],
  ['weft-department-subjects', serviceShare, { name: 'Ravi Kumar', department: 'Mathematics', workspace: 'CSE Even Semester 2027' }],
  ['weft-autogen-done', autogenFinished, { name: 'Dr. Meena Selvan', trackId: 'AGR-26-000121', status: 'completed', headline: '2 options are ready for 2 classes.', classes: ['II CSE A', 'II CSE B'], url: '/timetable/autogen' }],
  ['weft-go-live-check', goLiveFinished, { message: 'The timetable of 12 classes was changed. Please check it.', windowId: 'MWT-26-000009', finished: '10:20 pm', closes: '11:00 pm', tz: 'Asia/Kolkata', classes: 'II CSE A, II CSE B' }],
  ['weft-go-live-failed', goLiveFailed, { commitId: 'TTC-26-000044', windowId: 'MWT-26-000009', error: 'II CSE A has two teachers in Monday period 3', until: '11:00 pm' }],
  ['weft-notice', notice, { title: 'Timetable of II CSE A was published', category: 'tt' }]
];

module.exports = {
  welcome, signInDetails, passwordCode, passwordChanged, confirmCode, sudoSignIn, attendanceWarning, grievanceResolved, notice, digest, bulkUpdate, restoreReport,
  vaultWeekly, exportReady, exportPassword, workspaceShared, workspaceSharedDept, accessApproved, serviceShare, autogenFinished, goLiveFinished, goLiveFailed, plain, link, SAMPLES
};
