'use strict';

/**
 * services/boardMaterials.service.js
 * Class files on the smart board of a room: showing one (when the teacher casts it, or by itself when the class starts),
 * taking it off when attendance starts, and the list of today's files that a board stores before the class.
 * What a board shows now is kept by boardCast.service.js. The frames go out through board.socket.js.
 */

const QRCode = require('qrcode');
const M = require('../models');
const BoardDay = require('../public/js/shared/boardDay.shared');
const TaLogic = require('../public/js/shared/taLogic.shared');
const boardCast = require('./boardCast.service');
const boardSocket = require('./board.socket');
const { resolveRoomCurrentContext } = require('../utils/timetableResolver');
const { findRoomByName, resolveSessionRoom, cleanRoomStr } = require('../utils/sessionRoomResolver');
const { nowParts } = require('../utils/institutionTime');
const { logAction } = require('../utils/logAction');

const isSameId = (a, b) => Boolean(a) && String(a).trim().toUpperCase() === String(b || '').trim().toUpperCase();
const hhmm = (min) => [Math.floor(min / 60), min % 60].map(n => String(n).padStart(2, '0')).join(':');
const keyOf = (room) => boardCast.normalizeRoomKey(room && (room.hallNo || room.name));

// ── Rooms ──

/** The room of a class: by its name in any spelling, by its id, or the home room of the class when it names none. */
async function roomOf(session) {
  const named = await findRoomByName(session.room);
  if (named) return named;
  const byId = session.roomId && await M.Room.findById(session.roomId).select('hallNo name').lean();
  if (byId || session.room) return byId || null;
  return (await resolveSessionRoom(session)).room;
}

/** The name that reaches the board of a class, or '' when the class has no room. */
async function roomKeyOf(session) {
  return keyOf(await roomOf(session)) || boardCast.normalizeRoomKey(session.room);
}

// ── Showing a file ──

const hasPdfPreview = (material) => Boolean(material.previewFilename && material.previewFilename.endsWith('.pdf'));

/** Why a board cannot show this material, or '' when it can. */
function castProblem(material) {
  return material.kind === 'ppt' && !hasPdfPreview(material) ? 'Boards cannot show PowerPoint. Save it as PDF and upload that.' : '';
}

/** What a board needs to show a material until the class is over. */
async function castStateOf({ material, session, roomKey, periodNumbers, endTime, page = 1, teacherName = '', castByTrackId = '' }) {
  const endsAt = boardCast.classEndMs(session.date, endTime);
  // The file stays readable for the whole class: a long lab can run for hours
  const streamToken = boardCast.signStreamToken({ materialId: material._id, roomKey, ttlSec: Math.ceil((endsAt - Date.now()) / 1000) + 600 });
  // Older links were stored before the board knew which sites it may open, so this is worked out again
  const link = material.kind === 'link' ? boardCast.parseSafeExternalLink(material.externalUrl) : null;
  const embeddable = Boolean(link && link.ok && link.embeddable);
  return {
    sessionId: String(session._id),
    date: session.date,
    classId: String(session.classId),
    deptCode: session.deptCode || '',
    materialId: String(material._id),
    trackId: material.trackId,
    fileId: link ? '' : String(material.previewGridFsId || material.gridFsId || ''), // a board finds its own copy by this
    sizeBytes: material.sizeBytes || 0,
    title: material.title,
    kind: material.kind,
    hasPdfPreview: hasPdfPreview(material),
    streamUrl: link
      ? (embeddable ? link.embedUrl : '')
      : `/api/board-materials/stream/${material._id}?st=${encodeURIComponent(streamToken)}`,
    externalUrl: material.externalUrl || '',
    embeddable,
    qrDataUrl: link && link.ok && !embeddable ? await QRCode.toDataURL(link.externalUrl, { errorCorrectionLevel: 'M', width: 640, margin: 2 }) : '',
    subjectName: session.subjectName || session.subjectCode || '',
    className: session.className || '',
    periodNumber: session.periodNumber,
    periodNumbers,
    endTime,
    endsAt,
    roomKey,
    teacherName,
    castByTrackId,
    page,
    zoom: 1,
    panY: material.kind === 'image' ? 0.5 : 0, // how far down a zoomed screen is: 0 top, 1 bottom
    rotate: 0,
    isPlaying: material.kind === 'video',
    videoTime: 0,
    videoTimeAt: Date.now(),
    isMuted: false,
    isBlanked: false
  };
}

const roomStopGen = new Map();

function bumpRoomStop(roomKey) {
  if (roomKey) roomStopGen.set(roomKey, (roomStopGen.get(roomKey) || 0) + 1);
}

function putOnBoard(roomKey, cast) {
  const state = boardCast.setRoomCastState(roomKey, cast);
  return { state, delivered: boardSocket.broadcastBoardMaterial(roomKey, 'material_cast', state) };
}

/** The board goes back to its main page. */
function takeOffBoard(roomKey, sessionId) {
  bumpRoomStop(roomKey);
  boardCast.clearRoomCastState(roomKey);
  return boardSocket.broadcastBoardMaterial(roomKey, 'material_stop', { roomKey, sessionId: String(sessionId || '') });
}

// ── Files of the classes in a room ──

const SESSION_FIELDS = 'date classId className deptCode periodNumber room roomId subjectName scheduledTeacher actualTeacher';

async function linksOf(filter) {
  const links = await M.SlotMaterialLink.find(filter).sort({ order: 1, attachedAt: 1 })
    .populate('materialId').populate({ path: 'sessionId', select: SESSION_FIELDS }).lean();
  return links.filter(l => l.materialId && l.sessionId).map(l => ({ ...l, material: l.materialId, session: l.sessionId }));
}

const takerOf = (session) => [session.actualTeacher, session.scheduledTeacher].find(t => t && t.trackId) || {};

/** The file belongs to the class that this room has in this block. */
function isInBlock(link, block, room) {
  const period = Number(link.periodNumber);
  if (period < block.first || period > block.last) return false;
  if (String(link.classId) === String(block.slot.classId)) return true;
  // Two classes taught together: the board shows one of them, the file can belong to the other
  const { session } = link;
  return isSameId(takerOf(session).trackId, block.slot.teacherTrackId) &&
    [room.hallNo, room.name].some(name => name && cleanRoomStr(name) === cleanRoomStr(session.room));
}

/** The teacher who chose the file is away and somebody else takes the class. */
function isReplaced(link, block) {
  const own = (link.session.scheduledTeacher || {}).trackId;
  const taker = block.slot.teacherTrackId || takerOf(link.session).trackId;
  return isSameId(own, link.attachedByTrackId) && Boolean(taker) && !isSameId(taker, own);
}

const castInBlock = (link, block, roomKey) => castStateOf({
  material: link.material,
  session: link.session,
  roomKey,
  periodNumbers: Array.from({ length: block.last - block.first + 1 }, (_, i) => block.first + i),
  endTime: hhmm(block.end),
  teacherName: takerOf(link.session).name || link.material.ownerTeacherName || '',
  castByTrackId: link.attachedByTrackId
});

/**
 * Today's files for a room, each with what the board needs to show it: `context` is the timetable of the room.
 * The links work without a sign-in until the class is over, so the list only goes to the boards of the room.
 */
async function filesOf(context) {
  const room = context && context.room;
  if (!room || !keyOf(room)) return null;
  const { dateStr } = await nowParts();
  const blocks = BoardDay.blocksOf(context).filter(b => b.slot);
  const links = blocks.length
    ? await linksOf({ date: dateStr, $or: [{ classId: { $in: blocks.map(b => String(b.slot.classId)) } }, { room: { $in: [room.hallNo, room.name].filter(Boolean) } }] })
    : [];
  const items = [];
  for (const block of blocks) {
    for (const link of links.filter(l => isInBlock(l, block, room))) {
      if (link.material.kind === 'link' || castProblem(link.material)) continue;
      items.push({
        start: hhmm(block.start),
        autoDisplay: Boolean(link.autoDisplay && !link.autoDoneAt && !isReplaced(link, block)),
        cast: await castInBlock(link, block, keyOf(room))
      });
    }
  }
  return { date: dateStr, items };
}

// ── Auto display ──

const WAITING_MS = 10000;
let waiting = { date: '', at: 0, links: null };

/** Today's files that still have to open by themselves. Every board asks at every bell, so the answer is kept for a moment. */
function waitingLinks(date) {
  const age = Date.now() - waiting.at;
  if (waiting.date !== date || age < 0 || age > WAITING_MS) {
    waiting = { date, at: Date.now(), links: linksOf({ date, autoDisplay: true, autoDoneAt: null }) };
    waiting.links.catch(() => forgetWaiting());
  }
  return waiting.links;
}

function forgetWaiting() {
  waiting = { date: '', at: 0, links: null };
}

/**
 * Open the file that the teacher chose for the class that is on now. Asked by the bell, by a board that is switched on or
 * reaches a new period, and after a file is chosen during the class. Null when nothing has to open.
 */
async function openAutoFile(roomId, context = null) {
  const now = await nowParts();
  const links = roomId ? await waitingLinks(now.dateStr) : [];
  if (!links.length || !boardSocket.isRoomBoardOnline(roomId)) return null;
  const ctx = context || await resolveRoomCurrentContext(roomId);
  const roomKey = keyOf(ctx && ctx.room);
  if (!roomKey || boardCast.getRoomCastState(roomKey)) return null;
  const stopGen = roomStopGen.get(roomKey) || 0;

  const { state, block } = BoardDay.at(ctx, BoardDay.blocksOf(ctx), TaLogic.toMin(now.hhmm));
  const link = state === 'class' && links.find(l => isInBlock(l, block, ctx.room) && !isReplaced(l, block) && !castProblem(l.material));
  if (!link) return null;
  const cast = await castInBlock(link, block, roomKey);
  // Asked again after the waiting: the teacher may just have stopped it, taken attendance or shown another file
  const isStillChosen = await M.SlotMaterialLink.exists({ _id: link._id, autoDisplay: true, autoDoneAt: null });
  if (!isStillChosen || (roomStopGen.get(roomKey) || 0) !== stopGen || boardCast.getRoomCastState(roomKey)) return null;
  const { state: shown, delivered } = putOnBoard(roomKey, { ...cast, isAuto: true });
  await logAction('SYSTEM', 'Smart Board', 'system', 'BOARD_CAST_START',
    `Opened "${cast.title}" (${cast.kind}) by itself on ${roomKey} for ${cast.className}, chosen by ${link.attachedByTrackId} (delivered to ${delivered} board(s))`,
    'data', 'info', '', '', { module: 'teacher' });
  return shown;
}

/** The files of a class do not open by themselves any more: stopped, replaced by another file, or attendance was taken. */
async function markAutoDone({ date, classId, periodNumbers }, exceptMaterialId = null) {
  await M.SlotMaterialLink.updateMany({
    date,
    classId: String(classId),
    periodNumber: { $in: periodNumbers.map(Number) },
    autoDisplay: true,
    autoDoneAt: null,
    ...(exceptMaterialId ? { materialId: { $ne: exceptMaterialId } } : {})
  }, { $set: { autoDoneAt: new Date() } });
  forgetWaiting();
}

/**
 * Attendance starts: the board of this class goes back to its main page, where the code or the class is shown.
 * Never throws, because attendance must start even when the board has a problem.
 */
async function releaseForAttendance({ user, classId, classIds, date, periodNumbers }) {
  try {
    const ids = [...new Set((Array.isArray(classIds) && classIds.length ? classIds : [classId]).filter(Boolean).map(String))];
    const lessons = ids.map(id => ({ date, classId: id, periodNumbers: periodNumbers.map(Number) }));
    const idSet = new Set(ids);
    const pNums = periodNumbers.map(Number);
    const matchCast = (c) => c.date === date && c.periodNumbers.some(p => pNums.includes(p)) &&
      // The same teacher at the same time: the file belongs to the other class of two taught together
      (idSet.has(String(c.classId)) || isSameId(c.castByTrackId, user.trackId));
    const casts = boardCast.runningCasts().filter(matchCast);
    // Mark auto-display done before clearing the board so a concurrent bell tick cannot re-open it right after material_stop
    try {
      await Promise.all([...lessons, ...casts].map(cls => markAutoDone(cls)));
    } finally {
      const toStop = new Map([...casts, ...boardCast.runningCasts().filter(matchCast)].map(c => [`${c.roomKey}:${c.sessionId}`, c]));
      toStop.forEach(c => takeOffBoard(c.roomKey, c.sessionId));
    }
  } catch (err) {
    console.error('[Board files] The board was not released for attendance:', err.message);
  }
}

/**
 * Files of these classes were added, changed or removed: the boards that have one of them today are told, and a file that
 * opens by itself is shown. Never throws, because the change itself is saved already.
 */
async function filesChanged(sessionIds) {
  try {
    forgetWaiting();
    const { dateStr } = await nowParts();
    const sessions = await M.ClassSession.find({ _id: { $in: sessionIds }, date: dateStr }).select(SESSION_FIELDS).lean();
    const roomIds = new Set((await Promise.all(sessions.map(roomOf))).filter(Boolean).map(r => String(r._id)));
    for (const id of roomIds) {
      if (!boardSocket.isRoomBoardOnline(id)) continue;
      const context = await resolveRoomCurrentContext(id);
      await openAutoFile(id, context);
      boardSocket.sendToRoomBoards(id, { type: 'room_files', files: await filesOf(context) });
    }
  } catch (err) {
    console.error('[Board files] The boards were not told about changed files:', err.message);
  }
}

boardSocket.useClassFiles({ open: openAutoFile, list: filesOf });

module.exports = {
  roomKeyOf,
  castProblem,
  castStateOf,
  putOnBoard,
  takeOffBoard,
  filesOf,
  openAutoFile,
  markAutoDone,
  releaseForAttendance,
  filesChanged
};
