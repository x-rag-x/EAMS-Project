'use strict';

/**
 * Errors people meet: the server stopping on its own, and pages failing in the browser.
 * Counted per kind of error, without names, numbers, addresses or anything typed. server.js switches it on for the live
 * server only, so development and the college database it uses stay as they are.
 */
const crypto = require('crypto');
const M = require('../models');
const opsAlert = require('./opsAlert');
const { nowParts } = require('../utils/institutionTime');

const TELL_AT = 3;        // the same page error this many times in a day is worth a notice
const MAX_KINDS = 500;    // a broken or hostile page must not fill the database
const CRASH_MS = 3000;    // how long a stopping server may wait for the database
let on = false;

/** Takes out what could point at a person: emails, addresses with their codes, quoted text, long numbers and long codes. */
function clean(message) {
  return String(message || '')
    .replace(/https?:\/\/\S+/g, '(address)')
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '(email)')
    .replace(/"[^"]*"|'[^']{25,}'|`[^`]*`/g, '(text)')
    .replace(/\b(?=\w*\d)[A-Za-z0-9_-]{16,}\b/g, '(code)')
    .replace(/\d{4,}/g, '(number)')
    .replace(/\s+/g, ' ').trim().slice(0, 200);
}
/** /admin/department/q7m4x2k -> /admin/department */
const cleanPage = page => (/^\/[\w./-]*$/.test(String(page || '')) ? '/' + String(page).split('/').filter(Boolean).slice(0, 2).join('/') : '').slice(0, 60);
const cleanFile = where => (/^[\w./-]{1,140}:\d{1,6}$/.test(String(where || '')) ? String(where) : '');

async function save({ kind, message, where, page }) {
  const row = { kind, message: clean(message) || 'Unknown error', where: cleanFile(where) };
  const key = crypto.createHash('sha256').update([kind, row.message, row.where].join('|')).digest('hex').slice(0, 40);
  if (!await M.ErrorReport.exists({ key }) && await M.ErrorReport.estimatedDocumentCount() >= MAX_KINDS) return null;
  const { dateStr } = await nowParts();
  const now = new Date();
  // Counts today's hits: goes on from the same day, starts again on a new one
  return M.ErrorReport.findOneAndUpdate({ key }, [{ $set: {
    ...Object.fromEntries(Object.entries({ kind, message: row.message, where: row.where }).map(([k, v]) => [k, { $literal: v }])),
    page: { $ifNull: ['$page', { $literal: cleanPage(page) }] },
    count: { $add: [{ $ifNull: ['$count', 0] }, 1] },
    today: { day: dateStr, count: { $cond: [{ $eq: ['$today.day', dateStr] }, { $add: ['$today.count', 1] }, 1] } },
    firstAt: { $ifNull: ['$firstAt', now] },
    lastAt: now,
    told: false
  } }], { upsert: true, returnDocument: 'after', updatePipeline: true }).lean();
}

async function pageError(report) {
  if (!on) return null;
  const row = await save({ ...report, kind: 'page' });
  if (row && row.today.count === TELL_AT) {
    await opsAlert.raise('page-error', `A page keeps failing for people${row.page ? ` (${row.page})` : ''}: ${row.message} See Data health in Control.`);
  }
  return row;
}

/** First line of our own code in the stack: "services/x.js:12". */
function ownLine(err) {
  const line = String((err && err.stack) || '').split('\n').find(l => /:\d+:\d+\)?$/.test(l) && !/node_modules|node:/.test(l));
  const at = line && line.match(/([^\s(]+):(\d+):\d+\)?$/);
  if (!at) return '';
  const root = process.cwd().replace(/\\/g, '/') + '/';
  const file = at[1].replace(/^file:\/+/, '').replace(/\\/g, '/');
  return `${file.startsWith(root) ? file.slice(root.length) : file.split('/').slice(-2).join('/')}:${at[2]}`;
}

/** Writes the crash down before the server stops. Never throws and never holds the stop for long. */
async function crash(err) {
  if (!on) return;
  const name = (err && err.name) || 'Error';
  const saved = save({ kind: 'crash', message: `${name}: ${(err && err.message) || err}`, where: ownLine(err) }).catch(() => {});
  await Promise.race([saved, new Promise(resolve => { setTimeout(resolve, CRASH_MS); })]);
}

/** After the restart: tells the Sudo Admins about a crash nobody was told about. */
async function tellCrashes() {
  const rows = await M.ErrorReport.find({ kind: 'crash', told: false }).sort({ lastAt: -1 }).limit(20).lean();
  if (!rows.length) return 0;
  await opsAlert.raise('crash', `Muster stopped because of an error and started again. ${rows[0].message}${rows[0].where ? ` (${rows[0].where})` : ''}`);
  await M.ErrorReport.updateMany({ _id: { $in: rows.map(r => r._id) } }, { $set: { told: true } });
  return rows.length;
}

const recent = (limit = 50) => M.ErrorReport.find({}).sort({ lastAt: -1 }).limit(limit).select('-key -__v').lean();

function switchOn(value = true) { on = value; }

module.exports = { pageError, crash, tellCrashes, recent, switchOn };
