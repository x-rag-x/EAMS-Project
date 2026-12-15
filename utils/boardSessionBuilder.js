'use strict';

const QRCode = require('qrcode');
const cfg = require('../config');
const M = require('../models');
const {
  getQrWindowInfo,
  DEFAULT_QR_INTERVAL_SEC,
  DEFAULT_GRACE_PERIOD_SEC,
  encryptSid,
  encryptQid
} = require('./qrCrypto');
const { maskRegNo } = require('./sessionRoomResolver');

async function countClassStudents(classId) {
  if (!classId || !M.Student || typeof M.Student.countDocuments !== 'function') return 0;
  try {
    return await M.Student.countDocuments({ classId, active: { $ne: false } });
  } catch (_) {
    try {
      return await M.Student.countDocuments({ classId });
    } catch (__) {
      return 0;
    }
  }
}

async function buildBoardSessionPayload(roomId) {
  if (!roomId) return null;
  const now = new Date();
  const nowMs = now.getTime();

  // 1) Active Quick Pass session pushed to this room's board
  const qp = await M.QuickPassSession.findOne({
    roomId,
    active: true,
    showOnBoard: true
  }).sort({ boardPushedAt: -1, startedAt: -1 }).lean();

  if (qp) {
    const codeObj = Array.isArray(qp.codes) && qp.codes.length ? qp.codes[qp.codes.length - 1] : null;
    const isExhausted = codeObj && now > new Date(codeObj.expiresAt) && qp.currentRotation >= qp.rotationCount;
    if (!isExhausted && codeObj) {
      const [cls, sub, totalStudents] = await Promise.all([
        qp.classId ? M.Class.findById(qp.classId).select('name').lean() : null,
        qp.subjectId ? M.Subject.findById(qp.subjectId).select('name').lean() : null,
        countClassStudents(qp.classId)
      ]);
      const completed = (qp.records || []).filter(r => r.status === 'completed');
      return {
        type: 'quickpass',
        sessionId: String(qp._id),
        sessionTrackId: qp.sessionTrackId,
        classId: String(qp.classId),
        className: cls?.name || '',
        subjectId: String(qp.subjectId),
        subjectName: sub?.name || '',
        currentCode: codeObj.code,
        currentRotation: qp.currentRotation,
        rotationCount: qp.rotationCount,
        rotationTimeSec: qp.currentRotation > qp.rotationCount && qp.extraPassSeconds ? qp.extraPassSeconds : qp.rotationTimeSec,
        expiresAt: new Date(codeObj.expiresAt).toISOString(),
        extraPass: qp.extraPassUsed ? { used: true, seconds: qp.extraPassSeconds || 0 } : { used: false },
        totalMarked: completed.length,
        totalStudents,
        recentMarks: completed.slice(-60).reverse().map(r => ({
          studentName: r.studentName || 'Student',
          maskedRegNo: maskRegNo(r.regNo),
          markedAt: r.markedAt ? new Date(r.markedAt).toISOString() : null
        }))
      };
    }
  }

  // 2) Active LiveSession (Scan Live QR or Passcode) pushed to this room's board
  const ls = await M.LiveSession.findOne({
    roomId,
    active: true,
    showOnBoard: true,
    expiresAt: { $gt: now }
  }).sort({ boardPushedAt: -1, createdAt: -1 }).lean();

  if (!ls) return null;

  const [cls, sub, totalStudents] = await Promise.all([
    ls.classId ? M.Class.findById(ls.classId).select('name').lean() : null,
    ls.subjectId ? M.Subject.findById(ls.subjectId).select('name').lean() : null,
    countClassStudents(ls.classId)
  ]);

  if (ls.attendanceMode === 'qr') {
    const scanDoc = await M.ScanLiveSession.findOne({ sessionTrackId: ls.trackId }).lean();
    if (scanDoc && scanDoc.active === false) return null;

    const rotCount = scanDoc?.rotationCount || 2;
    const intervalSec = ls.qrIntervalSec || scanDoc?.rotationTimeSec || DEFAULT_QR_INTERVAL_SEC;
    const startMs = scanDoc?.startedAt ? new Date(scanDoc.startedAt).getTime() : new Date(ls.createdAt || nowMs).getTime();
    const extraEndsAt = scanDoc?.extraPassUsed && scanDoc?.extraPassEndsAt ? new Date(scanDoc.extraPassEndsAt).getTime() : null;
    const rotationsEndMs = startMs + rotCount * intervalSec * 1000;
    const effectiveEndMs = extraEndsAt || rotationsEndMs;
    if (nowMs >= effectiveEndMs) return null;

    const intervalMs = intervalSec * 1000;
    const encSid = encryptSid(ls.trackId);
    let baseUrl = cfg.PRODUCTION_DOMAIN || `http://localhost:${cfg.PORT || 3000}`;
    if (baseUrl && !baseUrl.startsWith('http://') && !baseUrl.startsWith('https://')) {
      baseUrl = 'http://' + baseUrl;
    }

    const windows = [];
    const firstWinStart = Math.floor(nowMs / intervalMs) * intervalMs;
    for (let t = firstWinStart; t < effectiveEndMs && windows.length < 20; t += intervalMs) {
      const wInfo = getQrWindowInfo(ls.qrSecret, intervalSec, DEFAULT_GRACE_PERIOD_SEC, t + 1);
      const encQid = encryptQid(wInfo.currentQrTrackId);
      const qrPath = `/index.html?method=att&sid=${encodeURIComponent(encSid)}&qid=${encodeURIComponent(encQid)}`;
      const fullQrUrl = baseUrl + qrPath;
      let qrDataUrl = '';
      try {
        qrDataUrl = await QRCode.toDataURL(fullQrUrl, {
          errorCorrectionLevel: 'M',
          width: 280,
          margin: 2,
          color: { dark: '#000000', light: '#FFFFFF' }
        });
      } catch (_) {}
      windows.push({
        windowIndex: wInfo.currentWindowIndex,
        startsAtMs: t,
        endsAtMs: t + intervalMs,
        qrTrackId: wInfo.currentQrTrackId,
        qrPath,
        qrDataUrl
      });
    }

    const completedAtt = await M.LiveSessionsAtt.find({
      sessionTrackId: ls.trackId,
      status: 'completed'
    }).sort({ markedAt: -1 }).limit(60).lean();
    const totalMarked = await M.LiveSessionsAtt.countDocuments({
      sessionTrackId: ls.trackId,
      status: 'completed'
    });

    const elapsedSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
    const currentRotation = (scanDoc && scanDoc.extraPassUsed) ? rotCount + 1 : Math.min(rotCount, Math.floor(elapsedSec / intervalSec) + 1);

    return {
      type: 'scanlive',
      sessionId: String(ls._id),
      sessionTrackId: ls.trackId,
      classId: String(ls.classId),
      className: cls?.name || '',
      subjectId: String(ls.subjectId),
      subjectName: sub?.name || '',
      intervalSec,
      graceSec: DEFAULT_GRACE_PERIOD_SEC,
      currentRotation,
      totalRotations: (scanDoc && scanDoc.extraPassUsed) ? rotCount + 1 : rotCount,
      rotationsEndAt: new Date(effectiveEndMs).toISOString(),
      extraPass: extraEndsAt ? { used: true, seconds: scanDoc.extraPassSeconds || 0, endsAt: new Date(extraEndsAt).toISOString() } : { used: false },
      windows,
      totalMarked,
      totalStudents,
      recentMarks: (completedAtt || []).map(r => ({
        studentName: r.studentName || 'Student',
        maskedRegNo: maskRegNo(r.regNo),
        markedAt: r.markedAt ? new Date(r.markedAt).toISOString() : null
      }))
    };
  }

  // Legacy LiveSession passcode mode
  const completedStudents = (ls.markedStudents || []).filter(m => m.status !== 'pending');
  const recentRaw = completedStudents.slice(-60).reverse();
  const missingNameIds = recentRaw.filter(m => !m.studentName && m.studentId).map(m => m.studentId);
  const nameMap = new Map();
  if (missingNameIds.length && M.Student && typeof M.Student.find === 'function') {
    try {
      const sDocs = await M.Student.find({ _id: { $in: missingNameIds } }).select('fullName name').lean();
      for (const sd of sDocs) {
        nameMap.set(String(sd._id), sd.fullName || sd.name || 'Student');
      }
    } catch (_) {}
  }

  return {
    type: 'code',
    sessionId: String(ls._id),
    sessionTrackId: ls.trackId,
    classId: String(ls.classId),
    className: cls?.name || '',
    subjectId: String(ls.subjectId),
    subjectName: sub?.name || '',
    currentCode: ls.passcode || '',
    expiresAt: new Date(ls.expiresAt).toISOString(),
    totalMarked: completedStudents.length,
    totalStudents,
    recentMarks: recentRaw.map(m => ({
      studentName: m.studentName || nameMap.get(String(m.studentId || '')) || 'Student',
      maskedRegNo: maskRegNo(m.regNo),
      markedAt: m.time ? new Date(m.time).toISOString() : null
    }))
  };
}

module.exports = { buildBoardSessionPayload };
